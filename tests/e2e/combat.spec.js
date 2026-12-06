const { test, expect } = require('@playwright/test');

const step = 0.01;
const punches = { key: 'x', pose: 'punch', frames: 29, death: 'punchDeath' };
const kicks = { key: 'b', pose: 'kick', frames: 29, death: 'kickDeath' };
const whips = { key: 'c', pose: 'whip', frames: 43, death: 'whipDeath' };
const shooting = { key: 'z', pose: 'shoot', frames: 58 };

async function loadArena(page) {
    await page.addInitScript(() => {
        const schedule = window.requestAnimationFrame.bind(window);
        window.skippedCombatFrames = 0;
        window.requestAnimationFrame = callback => {
            if (callback.name !== 'loop') return schedule(callback);
            return --window.skippedCombatFrames;
        };
        window.combatSnapshot = () => ({
            time: clock,
            hero: { ...hero },
            enemies: enemies.map(enemy => ({ ...enemy })),
            shots: shots.map(shot => ({ ...shot })),
            trackedShot: window.combatTrackedShot ? { ...window.combatTrackedShot } : null,
            sounds: window.combatSounds ?? []
        });
    });
    expect((await page.goto('/index.html'))?.status()).toBe(200);
    await expect(page.getByRole('status')).toHaveText('Герой готов');
    expect(await page.evaluate(() => [window.skippedCombatFrames, clock])).toEqual([-1, 0]);
}

const combat = test.extend({
    arena: async ({ page }, use, testInfo) => {
        const exceptions = [];
        const errors = [];
        const measurements = [];
        page.on('pageerror', error => exceptions.push(error.message));
        page.on('console', message => {
            if (message.type() === 'error') errors.push(message.text());
        });
        try {
            await loadArena(page);
            const record = async (label, frames = 0) => {
                const snapshot = await page.evaluate(({ frames, step }) => {
                    for (let i = 0; i < frames; i++) update(step);
                    return window.combatSnapshot();
                }, { frames, step });
                measurements.push({ label, ...snapshot });
                return snapshot;
            };
            await record('initial');
            await use({
                exceptions, errors,
                read: label => record(label),
                advance: (frames, label) => record(label, frames)
            });
        } finally {
            await testInfo.attach('combat-measurements', {
                body: JSON.stringify({ measurements, exceptions, errors }, null, 2),
                contentType: 'application/json'
            });
        }
    }
});

async function prepare(page, heroState, targets = []) {
    await page.evaluate(({ heroState, targets }) => {
        Object.assign(hero, { x: 200, ...heroState });
        // The existing victory pose stays still and does not attack during these short cases.
        enemies = targets.map(target => ({
            kind: 'Мумия', x: 250, y: 350, dir: -1, pose: 'victory', t: 0,
            dead: false, lifeState: 'alive', cycle: 0, ...target
        }));
    }, { heroState, targets });
}

async function observeSounds(page) {
    await page.evaluate(() => {
        const heroAudio = window.HeroSound;
        const enemyAudio = window.EnemySound;
        window.combatSounds = [];
        window.HeroSound = Object.freeze({
            ...heroAudio,
            cue(...args) {
                window.combatSounds.push({ event: 'HeroSound.cue', name: args[0], time: clock });
                return Reflect.apply(heroAudio.cue, this, args);
            }
        });
        window.EnemySound = Object.freeze({
            ...enemyAudio,
            death(...args) {
                const enemy = args[0];
                window.combatSounds.push({
                    event: 'EnemySound.death', kind: enemy.kind, pose: enemy.pose, time: clock
                });
                return Reflect.apply(enemyAudio.death, this, args);
            }
        });
    });
}

async function attack(page, arena, move) {
    await page.keyboard.press(move.key);
    const started = await arena.read('after key');
    expect(started.hero).toMatchObject({ pose: move.pose, t: 0, fired: false, dead: false });
    return started;
}

async function melee(page, arena, move, expectedDead) {
    const started = await attack(page, arena, move);
    expect(started.enemies.map(enemy => enemy.dead)).toEqual(expectedDead.map(() => false));
    const before = await arena.advance(move.frames - 1, 'before active frame');
    expect(before.hero.fired).toBe(false);
    expect(before.enemies.map(enemy => enemy.dead)).toEqual(expectedDead.map(() => false));
    const active = await arena.advance(1, 'active frame');
    expect(active.time).toBeCloseTo(move.frames * step, 8);
    expect(active.hero).toMatchObject({ fired: true, dead: false });
    expect(active.enemies.map(enemy => enemy.dead)).toEqual(expectedDead);
    for (const [index, enemy] of active.enemies.entries()) {
        expect([enemy.x, enemy.y]).toEqual([started.enemies[index].x, started.enemies[index].y]);
        if (expectedDead[index]) {
            expect(enemy).toMatchObject({
                pose: move.death, lifeState: 'dying', deathDirection: started.hero.dir
            });
        }
    }
    return active;
}

async function fireOnce(page, arena) {
    await attack(page, arena, shooting);
    const before = await arena.advance(shooting.frames - 1, 'before fire frame');
    expect(before.shots).toEqual([]);
    expect(before.hero.fired).toBe(false);
    const created = await arena.advance(1, 'fire frame');
    expect(created.time).toBeCloseTo(0.58, 8);
    expect(created.hero.fired).toBe(true);
    expect(created.shots).toHaveLength(1);
    return created;
}

async function trackProjectile(page) {
    await page.evaluate(() => { window.combatTrackedShot = shots[0]; });
}

for (const [id, move, name] of [
    ['CBT-01', punches, 'кулак по X'], ['CBT-02', kicks, 'нога по B'],
    ['CBT-03', whips, 'хлыст по C'], ['CBT-04', shooting, 'выстрел по Z']
]) {
    combat(id + ': начинается ' + name, async ({ page, arena }) => {
        const started = await attack(page, arena, move);
        expect(started.hero).toMatchObject({ x: 100, y: 350, dir: 1 });
        expect(started.shots).toEqual([]);
    });
}

combat('CBT-05: активная атака не заменяется новой', async ({ page, arena }) => {
    await attack(page, arena, punches);
    const before = await arena.advance(10, 'punch in progress');
    await page.keyboard.press('b');
    const after = await arena.read('after pressing B');
    expect(after.hero).toEqual(before.hero);
    expect(after.hero.pose).toBe('punch');
    expect((await arena.advance(19, 'original active frame')).hero.fired).toBe(true);
});

combat('CBT-06: погибший герой не начинает атаки', async ({ page, arena }) => {
    await prepare(page, { dead: true, pose: 'contactDeath' });
    for (const move of [punches, kicks, whips, shooting]) await page.keyboard.press(move.key);
    const after = await arena.advance(58, 'dead hero after all attack keys');
    expect(after.hero).toMatchObject({ dead: true, pose: 'contactDeath', x: 200, y: 350 });
    expect(after.shots).toEqual([]);
});

for (const [id, move, direction, x, hit, name] of [
    ['CBT-07', punches, 1, 240, true, 'цель справа при направлении вправо'],
    ['CBT-08', punches, -1, 160, true, 'цель слева при направлении влево'],
    ['CBT-09', punches, 1, 250, true, 'кулак на 50 px'],
    ['CBT-10', punches, 1, 251, false, 'кулак на 51 px'],
    ['CBT-11', kicks, 1, 275, true, 'нога на 75 px'],
    ['CBT-12', kicks, 1, 276, false, 'нога на 76 px'],
    ['CBT-13', whips, 1, 340, true, 'хлыст на 140 px'],
    ['CBT-14', whips, 1, 341, false, 'хлыст на 141 px'],
    ['CBT-15', punches, 1, 160, false, 'цель позади героя']
]) {
    combat(id + ': ' + name, async ({ page, arena }) => {
        await prepare(page, { dir: direction }, [{ x }]);
        const active = await melee(page, arena, move, [hit]);
        expect(active.hero).toMatchObject({ x: 200, dir: direction });
        expect(active.enemies[0].x).toBe(x);
    });
}

combat('CBT-16: разница высот 35 px допустима, 36 px — нет', async ({ page, arena }) => {
    for (const [y, hit] of [[314, false], [315, true]]) {
        await page.getByRole('button', { name: 'Сброс', exact: true }).click();
        await prepare(page, {}, [{ x: 240, y }]);
        // Reset restores the actors, but the page clock keeps running.
        const start = await arena.read('height setup');
        await attack(page, arena, punches);
        const before = await arena.advance(28, 'before height check');
        expect(before.enemies[0].dead).toBe(false);
        const after = await arena.advance(1, 'height check active frame');
        expect(after.time - start.time).toBeCloseTo(0.29, 8);
        expect(after.hero).toMatchObject({ x: 200, y: 350, dead: false, fired: true });
        expect(after.enemies[0]).toMatchObject({ x: 240, y, dead: hit });
    }
});

for (const [id, move, hit] of [
    ['CBT-17', punches, false], ['CBT-18', kicks, false], ['CBT-19', whips, true]
]) {
    combat(id + ': атака ' + move.pose + ' против крокодила на 50 px', async ({ page, arena }) => {
        await prepare(page, {}, [{ kind: 'Крокодил', x: 250 }]);
        await melee(page, arena, move, [hit]);
    });
}

combat('CBT-20: одна атака поражает максимум одного врага', async ({ page, arena }) => {
    await prepare(page, {}, [{ x: 240 }, { x: 245 }]);
    const active = await melee(page, arena, punches, [true, false]);
    expect(active.enemies[0].lifeState).toBe('dying');
    expect(active.enemies[1].lifeState).toBe('alive');
});

combat('CBT-21: последующие тики той же атаки не наносят второй удар', async ({ page, arena }) => {
    await observeSounds(page);
    await prepare(page, {}, [{ x: 240 }, { x: 245 }]);
    await melee(page, arena, punches, [true, false]);
    const after = await arena.advance(21, 'same punch at 0.50 s');
    expect(after.hero).toMatchObject({ pose: 'punch', fired: true });
    expect(after.enemies.map(enemy => enemy.dead)).toEqual([true, false]);
    expect(after.sounds.filter(sound => sound.event === 'EnemySound.death')).toHaveLength(1);
});

combat('CBT-22: погибший враг пропускается без повторной смерти', async ({ page, arena }) => {
    await observeSounds(page);
    await prepare(page, {}, [
        { x: 240, dead: true, pose: 'kickDeath', lifeState: 'dead', t: 1.2, deathDirection: -1 },
        { x: 245 }
    ]);
    await attack(page, arena, punches);
    const after = await arena.advance(29, 'dead enemy skipped, living enemy hit');
    expect(after.hero.dead).toBe(false);
    expect(after.enemies[0]).toMatchObject({ dead: true, pose: 'kickDeath', t: 1.2, deathDirection: -1 });
    expect(after.enemies[1]).toMatchObject({ dead: true, pose: 'punchDeath', deathDirection: 1 });
    expect(after.sounds.filter(sound => sound.event === 'EnemySound.death').map(sound => sound.pose))
        .toEqual(['punchDeath']);
});

for (const [id, move] of [['CBT-23', punches], ['CBT-24', kicks], ['CBT-25', whips]]) {
    combat(id + ': попадание вызывает ' + move.death, async ({ page, arena }) => {
        await prepare(page, {}, [{ x: 250 }]);
        const active = await melee(page, arena, move, [true]);
        expect(active.enemies[0].pose).toBe(move.death);
    });
}

combat('CBT-26: снаряд впервые появляется на шаге 0.58 с', async ({ page, arena }) => {
    await prepare(page, {});
    const created = await fireOnce(page, arena);
    expect(created.shots[0]).toMatchObject({ y: 307, enemy: false, arrow: false });
    expect(created.shots[0].x).toBeCloseTo(234.6, 8);
});

combat('CBT-27: скорость снаряда измеряется по фактическому перемещению', async ({ page, arena }) => {
    await prepare(page, {});
    const created = await fireOnce(page, arena);
    const later = await arena.advance(10, 'projectile after 0.10 s');
    expect(later.shots).toHaveLength(1);
    expect(created.shots[0].v).toBe(760);
    expect(later.shots[0].x).toBeCloseTo(310.6, 8);
    expect((later.shots[0].x - created.shots[0].x) / 0.1).toBeCloseTo(760, 8);
});

combat('CBT-28: снаряд летит в сторону взгляда героя', async ({ page, arena }) => {
    await prepare(page, { dir: -1 });
    const created = await fireOnce(page, arena);
    const next = await arena.advance(1, 'leftward flight');
    expect(created.shots[0].v).toBe(-760);
    expect(created.shots[0].x).toBeCloseTo(165.4, 8);
    expect(next.shots[0].x).toBeCloseTo(157.8, 8);
    expect(next.shots[0].x).toBeLessThan(created.shots[0].x);
});

async function projectileContact(page, arena) {
    await prepare(page, {}, [{ x: 300 }]);
    await fireOnce(page, arena);
    await trackProjectile(page);
    const before = await arena.advance(5, 'immediately before hit');
    expect(before.time).toBeCloseTo(0.63, 8);
    expect(before.enemies[0]).toMatchObject({ x: 300, y: 350, dead: false });
    expect(before.shots[0].x).toBeCloseTo(272.6, 8);
    const impact = await arena.advance(1, 'first hit');
    expect(impact.time).toBeCloseTo(0.64, 8);
    expect(impact.trackedShot.x).toBeCloseTo(280.2, 8);
    expect(impact.trackedShot.y).toBe(307);
    return impact;
}

combat('CBT-29: снаряд убивает при первом пересечении области попадания', async ({ page, arena }) => {
    const impact = await projectileContact(page, arena);
    expect(impact.enemies[0]).toMatchObject({ dead: true, pose: 'shotDeath', deathDirection: 1 });
    expect(impact.trackedShot.hit).toBe(true);
});

combat('CBT-30: попавший снаряд удаляется на том же шаге', async ({ page, arena }) => {
    const impact = await projectileContact(page, arena);
    expect(impact.enemies[0].dead).toBe(true);
    expect(impact.trackedShot.hit).toBe(true);
    expect(impact.shots).toEqual([]);
});

combat('CBT-31: снаряд удаляется после пересечения x=1000', async ({ page, arena }) => {
    await prepare(page, { x: 950 });
    await fireOnce(page, arena);
    await trackProjectile(page);
    const inside = await arena.advance(2, 'inside right edge');
    expect(inside.shots).toHaveLength(1);
    expect(inside.shots[0].x).toBeCloseTo(999.8, 8);
    const outside = await arena.advance(1, 'outside right edge');
    expect(outside.trackedShot.x).toBeCloseTo(1007.4, 8);
    expect(outside.time).toBeCloseTo(0.61, 8);
    expect(outside.shots).toEqual([]);
    expect(outside.hero).toMatchObject({ x: 950, y: 350, dead: false });
});

combat('CBT-32: весь цикл shoot содержит ровно один экземпляр снаряда', async ({ page, arena }) => {
    await prepare(page, {});
    await fireOnce(page, arena);
    await trackProjectile(page);
    for (let frame = 59; frame <= 116; frame++) {
        const after = await arena.advance(1, 'frame ' + frame);
        expect(after.shots).toHaveLength(1);
        expect(after.shots[0]).toEqual(after.trackedShot);
    }
    expect((await arena.read('action complete')).hero.pose).toBe('idle');
});

combat('CBT-33: замах вызывает оригинальный HeroSound.cue', async ({ page, arena }) => {
    await observeSounds(page);
    await prepare(page, {}, [{ x: 251 }]);
    const active = await melee(page, arena, punches, [false]);
    expect(active.sounds.map(({ event, name }) => [event, name])).toEqual([['HeroSound.cue', 'punch']]);
    expect(active.sounds[0].time).toBeCloseTo(0.29, 8);
});

combat('CBT-34: попадание вызывает удар и оригинальный EnemySound.death', async ({ page, arena }) => {
    await observeSounds(page);
    await prepare(page, {}, [{ x: 275 }]);
    const active = await melee(page, arena, kicks, [true]);
    expect(active.sounds.map(({ time, ...event }) => event)).toEqual([
        { event: 'HeroSound.cue', name: 'kick' },
        { event: 'HeroSound.cue', name: 'heavyHit' },
        { event: 'EnemySound.death', kind: 'Мумия', pose: 'kickDeath' }
    ]);
    for (const event of active.sounds) expect(event.time).toBeCloseTo(0.29, 8);
});

combat('CBT-35: последовательность боевых действий не вызывает ошибок браузера', async ({ page, arena }) => {
    await prepare(page, {}, [{ x: 250 }]);
    for (const [move, frames] of [[punches, 87], [kicks, 87], [whips, 87], [shooting, 116]]) {
        await attack(page, arena, move);
        const ended = await arena.advance(frames, 'finished ' + move.pose);
        expect(ended.hero).toMatchObject({ pose: 'idle', dead: false });
        await page.evaluate(() => paint());
    }
    expect(arena.exceptions).toEqual([]);
    expect(arena.errors).toEqual([]);
});

combat('CBT-36: контексты не разделяют врагов, снаряды и состояние героя', async ({ page, arena, browser, baseURL }) => {
    const initial = await arena.read('fresh first context');
    expect(initial).toMatchObject({ hero: { x: 100, pose: 'idle' }, enemies: [], shots: [] });
    await prepare(page, {}, [{ x: 300 }]);
    const changed = await fireOnce(page, arena);
    const other = await browser.newContext({ baseURL });
    try {
        const second = await other.newPage();
        await loadArena(second);
        expect(await second.evaluate(() => window.combatSnapshot())).toMatchObject({
            hero: { x: 100, pose: 'idle' }, enemies: [], shots: []
        });
        await second.keyboard.press('b');
        expect(await second.evaluate(() => window.combatSnapshot())).toMatchObject({
            hero: { x: 100, pose: 'kick' }, enemies: [], shots: []
        });
        expect(await arena.read('first context unchanged')).toEqual(changed);
    } finally {
        await other.close();
    }
});
