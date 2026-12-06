const { test, expect } = require('@playwright/test');

const kinds = ['Мумия', 'Скелет', 'Страж', 'Культист', 'Наёмник', 'Крокодил', 'Лучник', 'Охранник'];
const [mummy, skeleton, guard, cultist, mercenary, crocodile, archer, security] = kinds;
const step = 0.01;

async function loadGame(page, manual) {
    await page.addInitScript(manual => {
        window.skippedEnemyFrames = 0;
        window.enemyEvents = [];
        window.enemySnapshot = () => ({
            time: clock,
            hero: { ...hero },
            enemies: enemies.map(enemy => ({ ...enemy })),
            shots: shots.map(shot => ({ ...shot })),
            sounds: window.enemyEvents.slice(),
            effects: fx.length
        });
        if (manual) {
            const schedule = window.requestAnimationFrame.bind(window);
            window.requestAnimationFrame = callback => callback.name === 'loop'
                ? --window.skippedEnemyFrames : schedule(callback);
        }
    }, manual);
    expect((await page.goto('/index.html'))?.status()).toBe(200);
    await expect(page.getByRole('status')).toHaveText('Герой готов');
    if (manual) {
        expect(await page.evaluate(() => [window.skippedEnemyFrames, clock])).toEqual([-1, 0]);
    }
    await page.evaluate(() => {
        const original = window.EnemySound;
        const observed = { ...original };
        for (const method of ['prepareAttack', 'attack', 'death']) {
            observed[method] = function (...args) {
                const enemy = args[0];
                window.enemyEvents.push({ method, kind: enemy.kind, time: clock, t: enemy.t, pose: enemy.pose });
                return Reflect.apply(original[method], this, args);
            };
        }
        window.EnemySound = Object.freeze(observed);
    });
}

const ens = test.extend({
    manual: [true, { option: true }],
    arena: async ({ page, manual }, use, testInfo) => {
        const exceptions = [];
        const errors = [];
        const measurements = [];
        page.on('pageerror', error => exceptions.push(error.message));
        page.on('console', message => {
            if (message.type() === 'error') errors.push(message.text());
        });
        try {
            await loadGame(page, manual);
            const measure = async (label, frames = 0) => {
                if (!manual && frames) throw new Error('Cannot advance a running game manually');
                const state = await page.evaluate(({ frames, step }) => {
                    for (let i = 0; i < frames; i++) update(step);
                    return window.enemySnapshot();
                }, { frames, step });
                measurements.push({ label, ...state });
                return state;
            };
            await measure('initial');
            await use({
                exceptions, errors,
                read: label => measure(label),
                advance: (frames, label) => measure(label, frames)
            });
        } finally {
            await testInfo.attach('enemy-measurements', {
                body: JSON.stringify({ measurements, exceptions, errors }, null, 2),
                contentType: 'application/json'
            });
        }
    }
});

function button(page, kind) {
    return page.locator('#actors').getByRole('button', { name: kind, exact: true });
}

async function spawn(page, ...requested) {
    for (const kind of requested) await button(page, kind).click();
}

function enemy(state, kind = mummy) {
    const found = state.enemies.find(item => item.kind === kind);
    expect(found, 'enemy ' + kind).toBeDefined();
    return found;
}

function audio(state, method) {
    return state.sounds.filter(event => event.method === method);
}

async function place(page, kind, fields) {
    await page.evaluate(({ kind, fields }) => {
        Object.assign(enemies.find(item => item.kind === kind), fields);
    }, { kind, fields });
}

async function enterAttack(page, arena, kind) {
    await place(page, kind, { x: 800, cycle: 2.3, pose: 'walk' });
    const started = await arena.advance(1, 'enter attack');
    expect(enemy(started, kind)).toMatchObject({ pose: 'attack', t: 0, fired: false });
    return started;
}

async function releaseAttack(page, arena, kind) {
    const started = await enterAttack(page, arena, kind);
    await place(page, kind, { t: 0.54 });
    const boundary = await arena.advance(1, 'attack at exactly 0.55');
    expect(enemy(boundary, kind)).toMatchObject({ t: 0.55, fired: false });
    expect(audio(boundary, 'attack')).toEqual([]);
    const released = await arena.advance(1, 'release at 0.56');
    expect(enemy(released, kind)).toMatchObject({ t: 0.56, fired: true });
    expect(audio(released, 'attack')).toHaveLength(1);
    expect(audio(released, 'attack')[0]).toMatchObject({ kind, t: 0.56 });
    return { started, released };
}

async function projectile(page, arena, kind, dir = -1) {
    await spawn(page, kind);
    await place(page, kind, { dir });
    const { started, released } = await releaseAttack(page, arena, kind);
    expect(released.shots).toHaveLength(1);
    expect(released.shots[0]).toMatchObject({ enemy: true, y: 307 });
    return { started, released, shot: released.shots[0] };
}

async function prepareContact(page, kind, dx, dy = 0) {
    await spawn(page, kind);
    await page.evaluate(({ kind, dx, dy }) => {
        hero.x = 700;
        Object.assign(enemies.find(item => item.kind === kind), {
            x: 700 + dx, y: 350 - dy, pose: 'attack', t: 0
        });
    }, { kind, dx, dy });
}

async function loseToContact(page, arena) {
    await prepareContact(page, mummy, 26);
    const state = await arena.advance(1, 'contact');
    expect(state.hero).toMatchObject({ dead: true, pose: 'contactDeath' });
    expect(enemy(state)).toMatchObject({ dead: false, pose: 'victory', t: 0, cycle: 0 });
    return state;
}

async function killTarget(page, arena) {
    await prepareContact(page, mummy, 40);
    await page.keyboard.press('x');
    const state = await arena.advance(29, 'original punch kills enemy');
    expect(state.hero.dead).toBe(false);
    expect(enemy(state)).toMatchObject({ dead: true, pose: 'punchDeath' });
    return state;
}

for (const [index, kind] of kinds.entries()) {
    ens('ENS-05-' + String(index + 1).padStart(2, '0') + ': кнопка создаёт «' + kind + '»',
        async ({ page, arena }) => {
            await spawn(page, kind);
            const state = await arena.read('created from the actual button');
            expect(state.enemies.map(item => item.kind)).toEqual([kind]);
            await expect(button(page, kind)).toHaveClass(/\bactive\b/);
        });
}

ens('ENS-05-09: координаты появления всех восьми врагов', async ({ page, arena }) => {
    await spawn(page, ...kinds);
    const state = await arena.read('all spawn coordinates');
    expect(state.enemies).toHaveLength(8);
    for (const item of state.enemies) {
        expect(item.x).toBeGreaterThanOrEqual(680);
        expect(item.x).toBeLessThan(860);
        expect(item.y).toBe(350);
    }
});

ens('ENS-05-10: начальные поля всех восьми врагов', async ({ page, arena }) => {
    await spawn(page, ...kinds);
    const state = await arena.read('all initial fields');
    expect(state.enemies.map(item => item.kind)).toEqual(kinds);
    for (const item of state.enemies) {
        expect(item).toMatchObject({ dir: -1, pose: 'walk', dead: false, lifeState: 'alive', cycle: 0, t: 0 });
    }
});

ens('ENS-05-11: повторный клик удаляет живого врага', async ({ page, arena }) => {
    await spawn(page, mummy);
    expect(enemy(await arena.read('before removal')).dead).toBe(false);
    await spawn(page, mummy);
    expect((await arena.read('after removal')).enemies).toEqual([]);
});

ens('ENS-05-12: active меняется только у соответствующей кнопки', async ({ page, arena }) => {
    await expect(button(page, mummy)).not.toHaveClass(/\bactive\b/);
    await spawn(page, skeleton, mummy);
    await expect(button(page, mummy)).toHaveClass(/\bactive\b/);
    await expect(button(page, skeleton)).toHaveClass(/\bactive\b/);
    const before = await arena.read('both buttons active');
    await spawn(page, mummy);
    await expect(button(page, mummy)).not.toHaveClass(/\bactive\b/);
    await expect(button(page, skeleton)).toHaveClass(/\bactive\b/);
    expect((await arena.read('only skeleton stays')).enemies).toEqual([enemy(before, skeleton)]);
});

for (const [id, kind, speed] of [[13, mummy, 65], [14, crocodile, 85]]) {
    ens('ENS-05-' + id + ': скорость патруля ' + speed + ' px/с', async ({ page, arena }) => {
        await spawn(page, kind);
        await place(page, kind, { x: 800 });
        const before = enemy(await arena.read('start'), kind);
        const after = enemy(await arena.advance(50, 'after 0.50 s'), kind);
        expect(after.pose).toBe('walk');
        expect(after.x).toBeCloseTo(800 - speed / 2, 8);
        expect((before.x - after.x) / 0.5).toBeCloseTo(speed, 8);
    });
}

for (const [id, x, dir, edge] of [[15, 610.1, -1, 610], [16, 959.9, 1, 960]]) {
    ens('ENS-05-' + id + ': разворот на границе x=' + edge, async ({ page, arena }) => {
        await spawn(page, mummy);
        await place(page, mummy, { x, dir });
        expect(enemy(await arena.advance(1, 'clamped edge'))).toMatchObject({ x: edge, dir: -dir, pose: 'walk' });
    });
}

ens('ENS-05-17: следующий шаг идёт в противоположную сторону', async ({ page, arena }) => {
    await spawn(page, mummy);
    await place(page, mummy, { x: 610.1 });
    expect(enemy(await arena.advance(1, 'turn')).dir).toBe(1);
    expect(enemy(await arena.advance(1, 'first step after turn')).x).toBeCloseTo(610.65, 8);
});

ens('ENS-05-18: при патруле всех типов y остаётся равным 350', async ({ page, arena }) => {
    await spawn(page, ...kinds);
    const state = await arena.advance(80, 'patrol after 0.80 s');
    expect(state.enemies).toHaveLength(8);
    for (const item of state.enemies) expect(item).toMatchObject({ y: 350, pose: 'walk' });
});

ens('ENS-05-19: после смерти патруль прекращается', async ({ page, arena }) => {
    await spawn(page, mummy);
    const moving = enemy(await arena.advance(10, 'moving before death'));
    await page.evaluate(() => kill(enemies[0], 'punchDeath'));
    const after = enemy(await arena.advance(10, 'unchanged position during death'));
    expect(after).toMatchObject({ dead: true, lifeState: 'dying', x: moving.x, dir: moving.dir });
});

ens('ENS-05-20: два патруля движутся независимо', async ({ page, arena }) => {
    await spawn(page, mummy, crocodile);
    await place(page, mummy, { x: 610.1, dir: -1 });
    await place(page, crocodile, { x: 800, dir: -1 });
    const state = await arena.advance(2, 'one enemy turned');
    expect(enemy(state, mummy).dir).toBe(1);
    expect(enemy(state, mummy).x).toBeCloseTo(610.65, 8);
    expect(enemy(state, crocodile).dir).toBe(-1);
    expect(enemy(state, crocodile).x).toBeCloseTo(798.3, 8);
});

ens('ENS-05-21: обычный цикл walk переходит в attack после 2.30 с', async ({ page, arena }) => {
    await spawn(page, mummy);
    expect(enemy(await arena.advance(230, '230 steps')).pose).toBe('walk');
    const after = await arena.advance(1, '231 steps');
    expect(after.time).toBeCloseTo(2.31, 8);
    expect(enemy(after).cycle).toBeGreaterThan(2.3);
    expect(enemy(after)).toMatchObject({ pose: 'attack', t: 0, fired: false });
});

ens('ENS-05-22: точное cycle=2.3 ещё допускает только walk', async ({ page, arena }) => {
    await spawn(page, mummy);
    await place(page, mummy, { cycle: 2.29 });
    expect(enemy(await arena.advance(1, 'exact cycle=2.3'))).toMatchObject({ cycle: 2.3, pose: 'walk' });
    expect(enemy(await arena.advance(1, 'past cycle=2.3')).pose).toBe('attack');
});

ens('ENS-05-23: начало attack сбрасывает t и fired', async ({ page, arena }) => {
    await spawn(page, mummy);
    await place(page, mummy, { cycle: 2.3, t: 0.8, fired: true });
    const after = await arena.advance(1, 'new attack clears the previous state');
    expect(enemy(after)).toMatchObject({ t: 0, fired: false, pose: 'attack' });
});

ens('ENS-05-24: эффект не вызывается при t=0.54 и точном t=0.55', async ({ page, arena }) => {
    await spawn(page, mummy);
    await enterAttack(page, arena, mummy);
    await place(page, mummy, { t: 0.53 });
    for (const time of [0.54, 0.55]) {
        const state = await arena.advance(1, 'no attack effect at ' + time);
        expect(enemy(state)).toMatchObject({ t: time, pose: 'attack', fired: false });
        expect(audio(state, 'attack')).toEqual([]);
        expect(state.shots).toEqual([]);
    }
});

ens('ENS-05-25: после точного порога наступает единственный эффект', async ({ page, arena }) => {
    await spawn(page, mummy);
    await releaseAttack(page, arena, mummy);
    const after = await arena.advance(30, 'remain in same attack');
    expect(enemy(after)).toMatchObject({ pose: 'attack', fired: true });
    expect(audio(after, 'attack')).toHaveLength(1);
});

ens('ENS-05-26: при выходе из attack таймеры сбрасываются', async ({ page, arena }) => {
    await spawn(page, mummy);
    await releaseAttack(page, arena, mummy);
    await place(page, mummy, { t: 1.04 });
    expect(enemy(await arena.advance(1, 'exact attack end boundary'))).toMatchObject({ t: 1.05, pose: 'attack' });
    expect(enemy(await arena.advance(1, 'after boundary'))).toMatchObject({ pose: 'walk', t: 0, cycle: 0 });
});

ens('ENS-05-27: после нового полного патруля наступает вторая атака', async ({ page, arena }) => {
    await spawn(page, mummy);
    const first = await arena.advance(231, 'first natural attack');
    expect(enemy(first).pose).toBe('attack');
    const walk = await arena.advance(105, 'full attack finishes');
    expect(enemy(walk)).toMatchObject({ pose: 'walk', t: 0, cycle: 0 });
    const second = await arena.advance(231, 'second natural attack');
    expect(enemy(second)).toMatchObject({ pose: 'attack', t: 0, fired: false });
    expect(second.time - walk.time).toBeCloseTo(2.31, 8);
    const released = await arena.advance(55, 'second effect');
    const effects = audio(released, 'attack');
    expect(effects.map(event => event.kind)).toEqual([mummy, mummy]);
    expect(effects[0].time).toBeCloseTo(2.86, 8);
    expect(effects[1].time).toBeCloseTo(6.22, 8);
});

for (const [id, group] of [
    [28, [mummy, skeleton]], [29, [guard, cultist, crocodile]], [30, [mercenary, archer, security]]
]) {
    ens('ENS-05-' + id + ': оригинальный EnemySound.attack для ' + group.join(', '), async ({ page, arena }) => {
        await spawn(page, ...group);
        for (const kind of group) await place(page, kind, { x: 800, cycle: 2.3 });
        await arena.advance(1, 'all enter attack');
        const before = await arena.advance(54, 'all before effect');
        expect(audio(before, 'attack')).toEqual([]);
        const after = await arena.advance(1, 'all attack');
        expect(audio(after, 'attack').map(event => event.kind)).toEqual(group);
        for (const event of audio(after, 'attack')) {
            expect(event.pose).toBe('attack');
            expect(event.t).toBeCloseTo(0.55, 8);
        }
    });
}

for (const [id, kind, arrow] of [[31, mercenary, false], [32, security, false], [33, archer, true]]) {
    ens('ENS-05-' + id + ': создание снаряда — ' + kind, async ({ page, arena }) => {
        const { shot, started } = await projectile(page, arena, kind);
        expect(shot.arrow).toBe(arrow);
        expect(shot.x).toBeCloseTo(enemy(started, kind).x - (arrow ? 30.9 : 34.6), 8);
    });
}

for (const [id, kind, speed] of [[34, archer, 390], [35, mercenary, 760]]) {
    ens('ENS-05-' + id + ': скорость снаряда ' + speed + ' px/с', async ({ page, arena }) => {
        const { shot } = await projectile(page, arena, kind);
        const later = await arena.advance(10, 'projectile after 0.10 s');
        expect(later.shots).toHaveLength(1);
        expect(Math.abs(shot.v)).toBe(speed);
        expect(Math.abs(later.shots[0].x - shot.x) / 0.1).toBeCloseTo(speed, 8);
    });
}

ens('ENS-05-36: левый и правый снаряды следуют dir врага', async ({ page, arena }) => {
    await spawn(page, mercenary, security);
    await place(page, mercenary, { x: 800, dir: -1, cycle: 2.3 });
    await place(page, security, { x: 800, dir: 1, cycle: 2.3 });
    await arena.advance(1, 'opposite facing at attack entry');
    const fired = await arena.advance(55, 'two opposite projectiles');
    expect(fired.shots.map(shot => shot.v)).toEqual([-760, 760]);
    const later = await arena.advance(1, 'separation increases');
    expect(later.shots[0].x).toBeLessThan(fired.shots[0].x);
    expect(later.shots[1].x).toBeGreaterThan(fired.shots[1].x);
});

ens('ENS-05-37: лучник сначала готовит лук, затем выпускает стрелу', async ({ page, arena }) => {
    await spawn(page, archer);
    const draw = await arena.advance(231, 'archer begins draw');
    expect(draw.shots).toEqual([]);
    expect(draw.sounds.map(({ method, kind }) => [method, kind])).toEqual([['prepareAttack', archer]]);
    expect(draw.sounds[0].time).toBeCloseTo(2.31, 8);
    const release = await arena.advance(55, 'archer releases arrow');
    expect(release.shots).toHaveLength(1);
    expect(release.shots[0].arrow).toBe(true);
    expect(release.sounds.map(({ method, kind }) => [method, kind]))
        .toEqual([['prepareAttack', archer], ['attack', archer]]);
    expect(release.sounds[1].time).toBeCloseTo(2.86, 8);
});

ens('ENS-05-38: обычный враг убивает при горизонтальной дистанции 26 px', async ({ page, arena }) => {
    await loseToContact(page, arena);
    await expect(page.getByRole('status')).toContainText('Герой погиб');
});

ens('ENS-05-39: обычный враг не убивает на точной границе 27 px', async ({ page, arena }) => {
    await prepareContact(page, mummy, 27);
    const state = await arena.advance(1, 'ordinary enemy at excluded edge');
    expect(state.hero.dead).toBe(false);
    expect(enemy(state).x - state.hero.x).toBe(27);
});

ens('ENS-05-40: крокодил убивает на 45 px, но не на 46 px', async ({ page, arena }) => {
    await prepareContact(page, crocodile, 46);
    const outside = await arena.advance(1, 'crocodile at excluded edge');
    expect(outside.hero.dead).toBe(false);
    expect(enemy(outside, crocodile).x - outside.hero.x).toBe(46);
    await place(page, crocodile, { x: 745 });
    expect((await arena.advance(1, 'crocodile inside edge')).hero.pose).toBe('contactDeath');
});

ens('ENS-05-41: вертикальная граница 48 px исключается, 47 px допускается', async ({ page, arena }) => {
    await prepareContact(page, mummy, 26, 48);
    const outside = await arena.advance(1, 'height difference 48');
    expect(outside.hero.dead).toBe(false);
    expect(outside.hero.y - enemy(outside).y).toBe(48);
    await place(page, mummy, { y: 303 });
    const inside = await arena.advance(1, 'height difference 47');
    expect(inside.hero.y - enemy(inside).y).toBe(47);
    expect(inside.hero.pose).toBe('contactDeath');
});

ens('ENS-05-42: после контакта живой враг переходит в victory', async ({ page, arena }) => {
    const state = await loseToContact(page, arena);
    expect(enemy(state)).toMatchObject({ pose: 'victory', dead: false, lifeState: 'alive', t: 0, cycle: 0 });
});

ens('ENS-05-43: победа героя переводит врага в dying', async ({ page, arena }) => {
    const state = await killTarget(page, arena);
    expect(enemy(state)).toMatchObject({ dead: true, lifeState: 'dying', pose: 'punchDeath' });
    expect(audio(state, 'death')).toHaveLength(1);
});

ens('ENS-05-44: четыре длительности смерти переводят dying в dead', async ({ page, arena }) => {
    const poses = ['punchDeath', 'shotDeath', 'whipDeath', 'kickDeath'];
    await spawn(page, mummy, skeleton, guard, cultist);
    await page.evaluate(poses => enemies.forEach((item, index) => kill(item, poses[index])), poses);
    for (const [frames, elapsed, states] of [
        [79, 0.79, ['dying', 'dying', 'dying', 'dying']],
        [1, 0.80, ['dead', 'dead', 'dying', 'dying']],
        [20, 1.00, ['dead', 'dead', 'dead', 'dying']],
        [20, 1.20, ['dead', 'dead', 'dead', 'dead']]
    ]) {
        const state = await arena.advance(frames, 'death timers at ' + elapsed);
        expect(state.time).toBeCloseTo(elapsed, 8);
        expect(state.enemies.map(item => item.lifeState)).toEqual(states);
    }
});

ens('ENS-05-45: погибший враг не патрулирует и не атакует', async ({ page, arena }) => {
    await spawn(page, mercenary);
    await place(page, mercenary, { x: 800, cycle: 2.29, fired: false });
    await page.evaluate(() => kill(enemies[0], 'shotDeath'));
    const state = await arena.advance(300, 'past patrol and attack timers');
    expect(enemy(state, mercenary)).toMatchObject({
        x: 800, dir: -1, cycle: 2.29, lifeState: 'dead', pose: 'shotDeath', t: 0.8
    });
    expect(audio(state, 'attack')).toEqual([]);
    expect(state.shots).toEqual([]);
});

ens('ENS-05-46: повторный kill не создаёт второе событие смерти', async ({ page, arena }) => {
    const before = await killTarget(page, arena);
    await page.evaluate(() => kill(enemies[0], 'kickDeath'));
    const after = await arena.read('repeated kill');
    expect(enemy(after)).toEqual(enemy(before));
    expect(after.effects).toBe(before.effects);
    expect(audio(after, 'death')).toHaveLength(1);
});

ens('ENS-05-47: victory завершается только после 1.50 с', async ({ page, arena }) => {
    const won = await loseToContact(page, arena);
    await place(page, mummy, { t: 1.49 });
    expect(enemy(await arena.advance(1, 'victory at exactly 1.50'))).toMatchObject({ t: 1.5, pose: 'victory' });
    const walk = enemy(await arena.advance(1, 'victory ends'));
    expect(walk).toMatchObject({ t: 0, pose: 'walk', dead: false, x: enemy(won).x });
    expect(enemy(await arena.advance(1, 'patrol resumes')).x).not.toBe(walk.x);
});

ens('ENS-05-48: кнопка Сброс удаляет врагов и снаряды', async ({ page, arena }) => {
    const { released } = await projectile(page, arena, mercenary);
    expect(released.enemies).toHaveLength(1);
    expect(released.shots).toHaveLength(1);
    await page.getByRole('button', { name: 'Сброс', exact: true }).click();
    const state = await arena.read('after reset');
    expect(state).toMatchObject({ enemies: [], shots: [], hero: { x: 100, y: 350, dead: false } });
    await expect(button(page, mercenary)).not.toHaveClass(/\bactive\b/);
});

ens.describe('Штатный цикл', () => {
    ens.use({ manual: false });
    ens('ENS-05-49: штатный цикл всех врагов без ошибок браузера', async ({ page, arena }) => {
        await spawn(page, ...kinds);
        await expect.poll(() => page.evaluate(() => [...new Set(window.enemyEvents
            .filter(event => event.method === 'attack').map(event => event.kind))].sort()), {
            timeout: 10000
        }).toEqual([...kinds].sort());
        const state = await arena.read('all eight produced an attack in the live loop');
        expect(state.enemies).toHaveLength(8);
        expect(arena.exceptions).toEqual([]);
        expect(arena.errors).toEqual([]);
    });
});

ens('ENS-05-50: контексты не разделяют врагов и их патруль', async ({ page, arena, browser, baseURL }) => {
    await spawn(page, mummy);
    const first = await arena.advance(10, 'first context after patrol');
    const other = await browser.newContext({ baseURL });
    try {
        const second = await other.newPage();
        await loadGame(second, true);
        expect(await second.evaluate(() => window.enemySnapshot())).toMatchObject({ enemies: [], shots: [], time: 0 });
        await spawn(second, crocodile);
        expect(await second.evaluate(() => enemies.map(item => item.kind))).toEqual([crocodile]);
        expect(await arena.read('first context unchanged')).toEqual(first);
    } finally {
        await other.close();
    }
});
