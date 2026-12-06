const { test, expect } = require('@playwright/test');

const step = 0.01;
const initialHero = { x: 100, y: 350, vy: 0, dir: 1, pose: 'idle', t: 0, dead: false };
const respawnLabel = 'Герой / возродить';

function actor(page, name) {
    return page.locator('#actors').getByRole('button', { name, exact: true });
}

async function loadGame(page, manual = true) {
    await page.addInitScript(manual => {
        window.skippedDeathFrames = 0;
        window.deathAudioEvents = [];
        window.deathSnapshot = () => ({
            time: clock, hero: { ...hero }, keys: [...keys], enabled,
            enemies: enemies.map(enemy => ({ ...enemy })),
            shots: shots.map(shot => ({ ...shot })),
            trackedShot: window.deathTrackedShot ? { ...window.deathTrackedShot } : null,
            effects: fx.map(effect => ({ ...effect })),
            status: document.getElementById('status').textContent,
            audio: window.deathAudioEvents.slice()
        });
        if (manual) {
            const schedule = window.requestAnimationFrame.bind(window);
            window.requestAnimationFrame = callback => callback.name === 'loop'
                ? --window.skippedDeathFrames : schedule(callback);
        }
    }, manual);
    expect((await page.goto('/index.html'))?.status()).toBe(200);
    await expect(page.getByRole('status')).toHaveText('Герой готов');
    if (manual) expect(await page.evaluate(() => [window.skippedDeathFrames, clock])).toEqual([-1, 0]);
}

const death = test.extend({
    manual: [true, { option: true }],
    arena: async ({ page, manual }, use, testInfo) => {
        const measurements = [];
        const exceptions = [];
        const errors = [];
        page.on('pageerror', error => exceptions.push(error.message));
        page.on('console', message => {
            if (message.type() === 'error') errors.push(message.text());
        });
        try {
            await loadGame(page, manual);
            const record = async (label, frames = 0) => {
                if (!manual && frames) throw new Error('Cannot advance a running game manually');
                const state = await page.evaluate(({ frames, step }) => {
                    for (let i = 0; i < frames; i++) update(step);
                    return window.deathSnapshot();
                }, { frames, step });
                measurements.push({ label, ...state });
                return state;
            };
            await record('initial');
            await use({
                exceptions, errors,
                read: label => record(label),
                advance: (frames, label) => record(label, frames),
                note: (label, value) => measurements.push({ label, ...value })
            });
        } finally {
            await testInfo.attach('death-measurements', {
                body: JSON.stringify({ measurements, exceptions, errors }, null, 2),
                contentType: 'application/json'
            });
        }
    }
});

async function placeContactEnemy(page, dx = 26) {
    await actor(page, 'Мумия').click();
    await page.evaluate(dx => {
        hero.x = 700;
        Object.assign(enemies[0], { x: 700 + dx, y: 350, pose: 'attack', t: 0 });
    }, dx);
}

async function contactDeath(page, arena) {
    await placeContactEnemy(page);
    const state = await arena.advance(1, 'contact');
    expect(state.time).toBeCloseTo(0.01, 8);
    expect(state.hero).toMatchObject({ x: 700, y: 350, dead: true, pose: 'contactDeath', t: 0 });
    return state;
}

async function addShot(page, { x = 100, y = 307, arrow = false } = {}) {
    await page.evaluate(({ x, y, arrow }) => {
        const v = arrow ? -390 : -760;
        const shot = { x: x - v * 0.01, y, v, arrow, enemy: true };
        shots.push(shot);
        window.deathTrackedShot = shot;
    }, { x, y, arrow });
}

async function projectileDeath(page, arena, arrow = false) {
    await addShot(page, { arrow });
    const state = await arena.advance(1, arrow ? 'arrow contact' : 'bullet contact');
    expect(state.hero).toMatchObject({
        x: 100, y: 350, dead: true, pose: arrow ? 'arrowDeath' : 'bulletDeath', t: 0
    });
    expect(state.trackedShot).toMatchObject({ y: 307, hit: true, arrow, enemy: true });
    expect(state.trackedShot.x).toBeCloseTo(100, 8);
    return state;
}

async function crossEdge(page, arena, frames = 10) {
    await page.evaluate(() => { hero.x = 439; });
    await page.keyboard.down('ArrowRight');
    try {
        return await arena.advance(frames, 'cross left platform edge');
    } finally {
        await page.keyboard.up('ArrowRight');
    }
}

async function fallingAtLimit(page) {
    await page.evaluate(() => {
        Object.assign(hero, { x: 500, y: 539.895, vy: 0, inPit: true, pose: 'fall' });
    });
}

async function pitDeath(page, arena) {
    await fallingAtLimit(page);
    const state = await arena.advance(2, 'below pit death line');
    expect(state.hero).toMatchObject({ x: 500, dead: true, inPit: true, pose: 'fall' });
    expect(state.hero.y).toBeCloseTo(540.21, 8);
    return state;
}

async function observeAudio(page) {
    await page.evaluate(() => {
        for (const [api, method] of [['GameAudio', 'stopAll'], ['EnemySound', 'reset'], ['HeroSound', 'reset']]) {
            const original = window[api];
            window[api] = Object.freeze({
                ...original,
                [method](...args) {
                    window.deathAudioEvents.push(api + '.' + method);
                    return Reflect.apply(original[method], original, args);
                }
            });
        }
    });
}

async function sampleNotice(page, arena, label) {
    const notice = await page.evaluate(() => {
        const calls = { fillText: [], fillRect: [] };
        const originals = {};
        const descriptors = {};
        for (const method of Object.keys(calls)) {
            originals[method] = g[method];
            descriptors[method] = Object.getOwnPropertyDescriptor(g, method);
            g[method] = function (...args) {
                calls[method].push(args);
                return Reflect.apply(originals[method], this, args);
            };
        }
        const alpha = () => g.getImageData(0, 0, 1, 1).data[3];
        try {
            g.clearRect(0, 0, 1000, 420);
            const before = alpha();
            drawDeathNotice();
            return { ...calls, alphaBefore: before, alphaAfter: alpha(), t: hero.t, pose: hero.pose };
        } finally {
            for (const method of Object.keys(calls)) {
                if (descriptors[method]) Object.defineProperty(g, method, descriptors[method]);
                else delete g[method];
            }
        }
    });
    arena.note(label, notice);
    return notice;
}

function expectNotice(notice, reason) {
    expect(notice.fillText.map(([message]) => message)).toEqual(['ГЕРОЙ ПОГИБ', reason, respawnLabel]);
    expect(notice.fillRect).toHaveLength(2);
    expect(notice.fillRect[0]).toEqual([0, 0, 1000, 420]);
    expect(notice.alphaBefore).toBe(0);
    expect(notice.alphaAfter).toBeGreaterThan(0);
}

death('DTH-01: обычный враг вызывает контактную гибель', async ({ page, arena }) => {
    const state = await contactDeath(page, arena);
    expect(state.enemies[0].x - state.hero.x).toBe(26);
    expect(state.effects).toEqual([{ x: 700, y: 310, t: 0.01 }]);
});

death('DTH-02: при столкновении dead меняется с false на true', async ({ page, arena }) => {
    expect((await arena.read('alive before contact')).hero.dead).toBe(false);
    expect((await contactDeath(page, arena)).hero.dead).toBe(true);
});

death('DTH-03: контакт устанавливает contactDeath', async ({ page, arena }) => {
    expect((await contactDeath(page, arena)).hero.pose).toBe('contactDeath');
});

death('DTH-04: контактная гибель очищает удерживаемую клавишу', async ({ page, arena }) => {
    await placeContactEnemy(page);
    await page.keyboard.down('ArrowRight');
    try {
        expect((await arena.read('before hit')).keys).toEqual(['ArrowRight']);
        const state = await arena.advance(1, 'keys cleared by contact');
        expect(state.hero).toMatchObject({ dead: true, pose: 'contactDeath' });
        expect(state.hero.x).toBeCloseTo(701.45, 8);
        expect(state.keys).toEqual([]);
    } finally {
        await page.keyboard.up('ArrowRight');
    }
});

death('DTH-05: победившая мумия получает victory', async ({ page, arena }) => {
    const state = await contactDeath(page, arena);
    expect(state.enemies[0]).toMatchObject({ pose: 'victory', t: 0, cycle: 0, dead: false });
});

death('DTH-06: второй враг рядом с трупом не повторяет смерть', async ({ page, arena }) => {
    const first = await contactDeath(page, arena);
    await actor(page, 'Скелет').click();
    await page.evaluate(() => Object.assign(enemies[1], { x: 726, y: 350, pose: 'attack', t: 0 }));
    const again = await arena.advance(1, 'overlap after death');
    expect(again.hero).toMatchObject({ dead: true, pose: 'contactDeath', t: 0.01 });
    expect(again.enemies[1].pose).toBe('attack');
    expect(first.effects).toHaveLength(1);
    expect(again.effects).toEqual([{ x: 700, y: 310, t: 0.02 }]);
});

death('DTH-07: точная горизонтальная граница 27 px исключает контакт', async ({ page, arena }) => {
    await placeContactEnemy(page, 27);
    const state = await arena.advance(1, 'contact boundary');
    expect(state.enemies[0].x - state.hero.x).toBe(27);
    expect(state.hero.dead).toBe(false);
    expect(state.effects).toEqual([]);
});

death('DTH-08: пуля вызывает bulletDeath', async ({ page, arena }) => {
    expect((await projectileDeath(page, arena)).hero.pose).toBe('bulletDeath');
});

death('DTH-09: стрела вызывает arrowDeath', async ({ page, arena }) => {
    expect((await projectileDeath(page, arena, true)).hero.pose).toBe('arrowDeath');
});

death('DTH-10: снаряд с hit=true удалён на том же шаге', async ({ page, arena }) => {
    const state = await projectileDeath(page, arena);
    expect(state.trackedShot.hit).toBe(true);
    expect(state.shots).toEqual([]);
});

death('DTH-11: границы стоячего хитбокса исключены', async ({ page, arena }) => {
    for (const point of [{ x: 118, y: 307 }, { x: 100, y: 285 }, { x: 100, y: 335 }]) {
        await actor(page, 'Сброс').click();
        await addShot(page, point);
        const state = await arena.advance(1, 'outside standing hitbox');
        expect(state.hero.dead).toBe(false);
        expect(state.shots).toHaveLength(1);
        expect(state.trackedShot.x).toBeCloseTo(point.x, 8);
        expect(state.trackedShot.y).toBe(point.y);
    }
});

death('DTH-12: неподвижного героя поражает снаряд внутри хитбокса', async ({ page, arena }) => {
    await addShot(page, { x: 117, y: 286 });
    const state = await arena.advance(1, 'inside standing hitbox');
    expect(state.hero).toMatchObject({ x: 100, y: 350, vy: 0, dead: true, pose: 'bulletDeath' });
    expect(state.trackedShot).toMatchObject({ x: 117, y: 286, hit: true });
});

death('DTH-13: crouch пропускает снаряд на высоте головы', async ({ page, arena }) => {
    await page.keyboard.down('ArrowDown');
    try {
        expect((await arena.advance(1, 'crouch')).hero.pose).toBe('crouch');
        await addShot(page, { y: 307 });
        const state = await arena.advance(1, 'head height while crouching');
        expect(state.hero).toMatchObject({ dead: false, pose: 'crouch' });
        expect(state.shots).toHaveLength(1);
    } finally {
        await page.keyboard.up('ArrowDown');
    }
});

death('DTH-14: обе вертикальные границы crouch включены', async ({ page, arena }) => {
    for (const y of [320, 350]) {
        await actor(page, 'Сброс').click();
        await page.keyboard.down('ArrowDown');
        try {
            expect((await arena.advance(1, 'crouch')).hero.pose).toBe('crouch');
            await addShot(page, { y });
            const state = await arena.advance(1, 'crouch edge impact');
            expect(state.trackedShot).toMatchObject({ y, hit: true });
            expect(state.hero).toMatchObject({ dead: true, pose: 'bulletDeath' });
        } finally {
            await page.keyboard.up('ArrowDown');
        }
    }
});

death('DTH-15: standUp расширяет хитбокс до рассчитанной высоты', async ({ page, arena }) => {
    for (const [time, y, hit] of [[0.19, 302.49, false], [0.19, 302.5, true],
        [0.39, 284.99, false], [0.39, 285, true]]) {
        await actor(page, 'Сброс').click();
        await page.evaluate(time => Object.assign(hero, { pose: 'standUp', t: time }), time);
        await addShot(page, { y });
        const state = await arena.advance(1, 'standUp ' + time + ' + 0.01, shot y=' + y);
        expect(state.hero.dead).toBe(hit);
        expect(state.hero.pose).toBe(hit ? 'bulletDeath' : 'standUp');
        expect(Boolean(state.trackedShot.hit)).toBe(hit);
        if (!hit) expect(state.hero.t).toBeCloseTo(time + 0.01, 8);
    }
});

death('DTH-16: стрела после гибели от пули не меняет позу', async ({ page, arena }) => {
    await projectileDeath(page, arena);
    await addShot(page, { arrow: true });
    const state = await arena.advance(1, 'arrow after death');
    expect(state.hero).toMatchObject({ dead: true, pose: 'bulletDeath', t: 0.01 });
    expect(state.shots).toHaveLength(1);
    expect(state.trackedShot.hit).toBeUndefined();
    expect(state.effects).toHaveLength(1);
});

death('DTH-17: первый шаг за x=440 запускает вертикальное движение', async ({ page, arena }) => {
    const state = await crossEdge(page, arena, 1);
    expect(state.hero.x).toBeCloseTo(440.45, 8);
    expect(state.hero.y).toBeCloseTo(350.105, 8);
    expect(state.hero.vy).toBeCloseTo(10.5, 8);
    expect(state.hero.dead).toBe(false);
});

death('DTH-18: inPit устанавливается после строгого порога y>355', async ({ page, arena }) => {
    await page.evaluate(() => Object.assign(hero, { x: 500, y: 354.895 }));
    const edge = await arena.advance(1, 'exact pit entry boundary');
    expect(edge.hero.y).toBe(355);
    expect(edge.hero.inPit).toBeUndefined();
    const inside = await arena.advance(1, 'below pit entry boundary');
    expect(inside.hero.y).toBeCloseTo(355.21, 8);
    expect(inside.hero.inPit).toBe(true);
});

death('DTH-19: после входа в пропасть состояние меняется на fall', async ({ page, arena }) => {
    const state = await crossEdge(page, arena);
    expect(state.hero).toMatchObject({ pose: 'fall', inPit: true, dead: false });
    expect(state.hero.x).toBeCloseTo(453.5, 8);
    expect(state.hero.y).toBeCloseTo(355.775, 8);
});

death('DTH-20: ускорение падения составляет 1050 px/с²', async ({ page, arena }) => {
    const start = await crossEdge(page, arena);
    const next = await arena.advance(10, 'another 0.10 s of falling');
    expect(start.hero.vy).toBeCloseTo(105, 8);
    expect(next.hero.vy).toBeCloseTo(210, 8);
    expect((next.hero.vy - start.hero.vy) / 0.1).toBeCloseTo(1050, 8);
});

death('DTH-21: герой жив при точном y=540', async ({ page, arena }) => {
    await fallingAtLimit(page);
    const state = await arena.advance(1, 'exact death line');
    expect(state.hero).toMatchObject({ y: 540, dead: false, inPit: true, pose: 'fall' });
});

death('DTH-22: после превышения y=540 герой погибает', async ({ page, arena }) => {
    const state = await pitDeath(page, arena);
    expect(state.time).toBeCloseTo(0.02, 8);
    expect(state.hero.vy).toBe(21);
    await expect(page.getByRole('status')).toContainText('Герой упал в пропасть');
});

death('DTH-23: удержание клавиши после смерти не двигает героя', async ({ page, arena }) => {
    const before = await contactDeath(page, arena);
    await page.keyboard.down('ArrowRight');
    try {
        const state = await arena.advance(20, 'movement while dead');
        expect(state.hero).toMatchObject({ x: before.hero.x, y: before.hero.y, dead: true });
    } finally {
        await page.keyboard.up('ArrowRight');
    }
});

death('DTH-24: погибший герой не начинает четыре вида атак', async ({ page, arena }) => {
    await contactDeath(page, arena);
    for (const key of ['x', 'b', 'c', 'z']) {
        await page.keyboard.press(key);
        expect((await arena.advance(1, 'attack key ' + key)).hero.pose).toBe('contactDeath');
    }
});

death('DTH-25: после смерти ArrowUp и Space не запускают прыжок', async ({ page, arena }) => {
    await contactDeath(page, arena);
    for (const key of ['ArrowUp', 'Space']) {
        await page.keyboard.press(key);
        expect((await arena.advance(1, 'jump key ' + key)).hero).toMatchObject({ y: 350, vy: 0, pose: 'contactDeath' });
    }
});

death('DTH-26: смерть очищает игровые клавиши и новые нажатия не добавляются', async ({ page, arena }) => {
    await placeContactEnemy(page);
    await page.keyboard.down('ArrowRight');
    try {
        expect((await arena.read('held key before death')).keys).toEqual(['ArrowRight']);
        expect((await arena.advance(1, 'keys at death')).keys).toEqual([]);
        await page.keyboard.down('ArrowLeft');
        try {
            expect((await arena.read('new key while dead')).keys).toEqual([]);
        } finally {
            await page.keyboard.up('ArrowLeft');
        }
    } finally {
        await page.keyboard.up('ArrowRight');
    }
});

death('DTH-27: повторный вызов оригинального kill не добавляет эффект', async ({ page, arena }) => {
    const before = await contactDeath(page, arena);
    await page.evaluate(() => kill(hero, 'bulletDeath'));
    const state = await arena.read('repeated kill');
    expect(state.hero).toEqual(before.hero);
    expect(state.effects).toEqual(before.effects);
});

death('DTH-28: нажатие Z после гибели не создаёт снаряд', async ({ page, arena }) => {
    await contactDeath(page, arena);
    await page.keyboard.press('z');
    const state = await arena.advance(60, 'past normal shoot threshold');
    expect(state.shots).toEqual([]);
    expect(state.hero.pose).toBe('contactDeath');
});

death('DTH-29: контактная гибель сообщает как возродиться', async ({ page, arena }) => {
    await contactDeath(page, arena);
    await expect(page.getByRole('status')).toHaveText(
        'Герой погиб — нажмите «Герой / возродить» для повторного появления'
    );
});

death('DTH-30: падение сообщает о пропасти', async ({ page, arena }) => {
    await pitDeath(page, arena);
    await expect(page.getByRole('status')).toHaveText('Герой упал в пропасть — нажмите «Герой» для возрождения');
});

death('DTH-31: Canvas-уведомление отсутствует до конца анимации', async ({ page, arena }) => {
    for (const [cause, frames] of [['contact', 71], ['bullet', 85], ['arrow', 85]]) {
        await actor(page, 'Сброс').click();
        if (cause === 'contact') await contactDeath(page, arena);
        else await projectileDeath(page, arena, cause === 'arrow');
        await arena.advance(frames, 'last sample before animation end');
        const notice = await sampleNotice(page, arena, cause + ' before threshold');
        expect(notice.t).toBeCloseTo(frames * step, 8);
        expect(notice.fillText).toEqual([]);
        expect(notice.fillRect).toEqual([]);
        expect(notice.alphaAfter).toBe(0);
    }
});

death('DTH-32: Canvas-уведомление появляется на первом шаге после конца анимации', async ({ page, arena }) => {
    for (const [cause, frames, reason] of [
        ['contact', 72, 'Столкновение'], ['bullet', 86, 'Попадание снаряда'],
        ['arrow', 86, 'Попадание снаряда']
    ]) {
        await actor(page, 'Сброс').click();
        if (cause === 'contact') await contactDeath(page, arena);
        else await projectileDeath(page, arena, cause === 'arrow');
        await arena.advance(frames, 'first sample after animation end');
        const notice = await sampleNotice(page, arena, cause + ' after threshold');
        expect(notice.t).toBeCloseTo(frames * step, 8);
        expectNotice(notice, reason);
    }
});

death('DTH-33: Canvas показывает причину, а пропасть не ждёт анимацию', async ({ page, arena }) => {
    await contactDeath(page, arena);
    await arena.advance(72, 'contact animation over');
    expectNotice(await sampleNotice(page, arena, 'contact reason'), 'Столкновение');
    await actor(page, 'Сброс').click();
    await projectileDeath(page, arena);
    await arena.advance(86, 'bullet animation over');
    expectNotice(await sampleNotice(page, arena, 'projectile reason'), 'Попадание снаряда');
    await actor(page, 'Сброс').click();
    await pitDeath(page, arena);
    const notice = await sampleNotice(page, arena, 'pit reason on death step');
    expect(notice.t).toBeCloseTo(0.02, 8);
    expectNotice(notice, 'Падение в пропасть');
});

death('DTH-34: кнопка возрождения восстанавливает начальные поля героя', async ({ page, arena }) => {
    await contactDeath(page, arena);
    await actor(page, respawnLabel).click();
    const state = await arena.read('respawned');
    expect(state.hero).toEqual(initialHero);
    expect(state.enabled).toBe(true);
    await expect(page.getByRole('status')).toHaveText('Герой готов');
});

death('DTH-35: после возрождения снова работают движение и прыжок', async ({ page, arena }) => {
    await contactDeath(page, arena);
    await actor(page, respawnLabel).click();
    await page.keyboard.down('ArrowRight');
    try {
        expect((await arena.advance(10, 'move after respawn')).hero.x).toBeCloseTo(114.5, 8);
    } finally {
        await page.keyboard.up('ArrowRight');
    }
    await page.keyboard.press('ArrowUp');
    const state = await arena.advance(1, 'jump after respawn');
    expect(state.hero).toMatchObject({ dead: false, pose: 'jump' });
    expect(state.hero.y).toBeCloseTo(343.605, 8);
});

death('DTH-36: кнопка возрождения очищает клавиши и сбрасывает аудио', async ({ page, arena }) => {
    await contactDeath(page, arena);
    await observeAudio(page);
    await actor(page, respawnLabel).click();
    const respawned = await arena.read('death followed by respawn');
    const resets = ['GameAudio.stopAll', 'EnemySound.reset', 'HeroSound.reset'];
    expect(respawned.keys).toEqual([]);
    expect(respawned.audio).toEqual(resets);

    // The same button is available while alive; a held real key must not survive resetting the hero.
    await page.keyboard.down('ArrowRight');
    try {
        expect((await arena.read('held key before pressing hero button')).keys).toEqual(['ArrowRight']);
        await actor(page, respawnLabel).click();
        const resetHero = await arena.read('hero button while a key is held');
        expect(resetHero.hero).toEqual(initialHero);
        expect(resetHero.audio).toEqual([...resets, ...resets]);
        const next = await arena.advance(1, 'one step after pressing hero button');
        expect.soft(resetHero.keys, 'hero button must clear held keys').toEqual([]);
        expect(next.hero.x, 'hero should stay at the spawn coordinate until a new keydown').toBe(100);
    } finally {
        await page.keyboard.up('ArrowRight');
    }
});

death('DTH-37: возрождение сохраняет существующих врагов и снаряды', async ({ page, arena }) => {
    await contactDeath(page, arena);
    await addShot(page, { x: 650, y: 307 });
    const before = await arena.read('enemy and projectile before respawn');
    expect(before.enemies[0].x).toBe(726);
    expect(before.shots).toHaveLength(1);
    await actor(page, respawnLabel).click();
    const state = await arena.read('scene after respawn');
    expect(state.hero).toEqual(initialHero);
    expect(state.enemies).toEqual(before.enemies);
    expect(state.shots).toEqual(before.shots);
    expect((await arena.advance(1, 'safe next step')).hero.dead).toBe(false);
});

death('DTH-38: Сброс полностью очищает игровую сцену', async ({ page, arena }) => {
    await contactDeath(page, arena);
    await addShot(page, { x: 650, y: 307 });
    const before = await arena.read('populated scene');
    expect([before.enemies.length, before.shots.length, before.effects.length]).toEqual([1, 1, 1]);
    await actor(page, 'Сброс').click();
    const state = await arena.read('empty scene after reset');
    expect(state).toMatchObject({ hero: initialHero, enemies: [], shots: [], effects: [], keys: [] });
    await expect(actor(page, 'Мумия')).not.toHaveClass(/\bactive\b/);
});

death.describe('Штатный цикл', () => {
    death.use({ manual: false });
    death('DTH-39: штатный цикл обрабатывает гибель и возрождение без ошибок', async ({ page, arena }) => {
        await placeContactEnemy(page);
        await expect(page.getByRole('status')).toContainText('Герой погиб');
        expect((await arena.read('live contact')).hero.pose).toBe('contactDeath');
        await actor(page, respawnLabel).click();
        await expect(page.getByRole('status')).toHaveText('Герой готов');
        await page.keyboard.down('ArrowRight');
        try {
            await expect.poll(() => page.evaluate(() => hero.x)).toBeGreaterThan(103);
        } finally {
            await page.keyboard.up('ArrowRight');
        }
        expect((await arena.read('live respawn and movement')).hero.dead).toBe(false);
        expect(arena.exceptions).toEqual([]);
        expect(arena.errors).toEqual([]);
    });
});

death('DTH-40: смерть и возрождение изолированы между контекстами', async ({ page, arena, browser, baseURL }) => {
    await contactDeath(page, arena);
    const other = await browser.newContext({ baseURL });
    try {
        const second = await other.newPage();
        await loadGame(second);
        expect(await second.evaluate(() => window.deathSnapshot().hero)).toEqual(initialHero);
        await placeContactEnemy(second);
        await second.evaluate(() => update(0.01));
        expect(await second.evaluate(() => hero.dead)).toBe(true);
        await actor(second, respawnLabel).click();
        expect(await second.evaluate(() => window.deathSnapshot().hero)).toEqual(initialHero);
        expect((await arena.read('first context still dead')).hero.pose).toBe('contactDeath');
        await actor(page, respawnLabel).click();
        expect((await arena.read('first context independently respawned')).hero).toEqual(initialHero);
    } finally {
        await other.close();
    }
});
