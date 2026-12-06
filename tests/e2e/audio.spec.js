const { test, expect } = require('@playwright/test');

const kinds = ['Мумия', 'Скелет', 'Страж', 'Культист', 'Наёмник', 'Крокодил', 'Лучник', 'Охранник'];

async function openGame(page, manual = true) {
    await page.addInitScript(manual => {
        const probe = { gains: [], edges: [], targets: [], starts: [], stops: [], events: [], decoded: 0, skipped: 0 };
        const ids = new WeakMap();
        function id(object) {
            if (!ids.has(object)) ids.set(object, ++probe.lastId);
            return ids.get(object);
        }
        probe.lastId = 0;
        window.audioProbe = probe;
        function observe(prototype, method, record) {
            const original = prototype[method];
            prototype[method] = function (...args) {
                const result = Reflect.apply(original, this, args);
                record(this, args, result);
                return result;
            };
        }
        observe(BaseAudioContext.prototype, 'createGain', (_, args, gain) => probe.gains.push(gain));
        observe(BaseAudioContext.prototype, 'decodeAudioData', (_, args, result) => {
            result?.then(() => probe.decoded++, () => {});
        });
        observe(AudioNode.prototype, 'connect', (from, [to]) => {
            probe.edges.push({ from: id(from), to: id(to), fromType: from.constructor.name, toType: to.constructor.name });
        });
        observe(AudioParam.prototype, 'setTargetAtTime', (param, [value]) => {
            probe.targets.push({ param: id(param), value });
        });
        observe(AudioBufferSourceNode.prototype, 'start', source => probe.starts.push(id(source)));
        observe(AudioScheduledSourceNode.prototype, 'stop', source => probe.stops.push(id(source)));
        Object.defineProperty(window, 'GameAudio', {
            configurable: true,
            set(original) {
                const observed = { ...original };
                for (const method of ['synth', 'play', 'playRecorded']) {
                    observed[method] = function (...args) {
                        const source = Reflect.apply(original[method], original, args);
                        const buffer = source?.buffer;
                        probe.events.push({
                            method, name: args[0], source: source ? id(source) : null,
                            duration: buffer?.duration ?? 0,
                            signal: buffer?.getChannelData(0).some(sample => sample !== 0) ?? false,
                            options: (method === 'synth' ? args[3] : args[1]) ?? {}
                        });
                        return source;
                    };
                }
                Object.defineProperty(window, 'GameAudio', {
                    configurable: true, writable: true, value: Object.freeze(observed)
                });
            }
        });
        window.audioSnapshot = () => ({
            context: probe.gains[0]?.context.state,
            sampleRate: probe.gains[0]?.context.sampleRate,
            contextCount: new Set(probe.gains.map(gain => gain.context)).size,
            decoded: probe.decoded,
            gains: probe.gains.slice(0, 2).map(gain => ({ node: id(gain), param: id(gain.gain), value: gain.gain.value })),
            edges: probe.edges, targets: probe.targets, starts: probe.starts, stops: probe.stops,
            events: probe.events, time: clock, pose: hero.pose
        });
        if (manual) {
            const schedule = window.requestAnimationFrame.bind(window);
            window.requestAnimationFrame = callback => callback.name === 'loop' ? --probe.skipped : schedule(callback);
        }
    }, manual);
    expect((await page.goto('/index.html'))?.status()).toBe(200);
    await expect(page.getByRole('status')).toHaveText('Герой готов');
    if (manual) expect(await page.evaluate(() => [window.audioProbe.skipped, clock])).toEqual([-1, 0]);
    await page.locator('#field').click();
    await expect.poll(() => page.evaluate(() => window.audioSnapshot().context)).toBe('running');
    expect(await page.evaluate(() => window.GameAudio.prepareRecorded())).toBe(true);
    await expect.poll(() => page.evaluate(() => window.audioProbe.decoded)).toBe(26);
}

const audio = test.extend({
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
            await openGame(page, manual);
            const snap = async (label, frames = 0) => {
                if (!manual && frames) throw new Error('Cannot advance the automatic loop manually');
                const state = await page.evaluate(frames => {
                    for (let i = 0; i < frames; i++) {
                        update(0.01);
                        window.HeroSound.update(hero, enabled, floor);
                        window.EnemySound.update(enemies, hero);
                    }
                    return window.audioSnapshot();
                }, frames);
                measurements.push({ label, ...state });
                return state;
            };
            await snap('native audio context ready');
            await use({ snap, exceptions, errors, note: (label, state) => measurements.push({ label, ...state }) });
        } finally {
            await testInfo.attach('audio-measurements', {
                body: JSON.stringify({ measurements, exceptions, errors }, null, 2),
                contentType: 'application/json'
            });
        }
    }
});

function played(state, name) {
    const event = state.events.find(item => item.name === name && item.source !== null);
    expect(event, name).toBeDefined();
    expect(event.duration).toBeGreaterThan(0);
    expect(event.signal, name + ' buffer signal').toBe(true);
    expect(state.starts).toContain(event.source);
    return event;
}

function pathToOutput(state, source, channel) {
    const [master, enemy] = state.gains;
    function destination(id) {
        const edge = state.edges.find(edge => edge.from === id);
        expect(edge, 'connection from node ' + id).toBeDefined();
        return edge;
    }
    const gain = destination(source);
    expect(gain.toType).toBe('GainNode');
    expect(destination(gain.to).to).toBe(channel === 'enemy' ? enemy.node : master.node);
    if (channel === 'enemy') expect(destination(enemy.node).to).toBe(master.node);
    const compressor = destination(master.node);
    expect(compressor.toType).toBe('DynamicsCompressorNode');
    expect(destination(compressor.to).toType).toBe('AudioDestinationNode');
}

async function setEnemies(page, names, state = {}) {
    await page.evaluate(({ names, state }) => {
        enemies = names.map((kind, index) => ({
            kind, x: 780 + index * 10, y: 350, dir: -1, t: 0, cycle: 0,
            pose: 'walk', lifeState: 'alive', dead: false, ...state
        }));
    }, { names, state });
}

async function enemySteps(page, distance) {
    await page.evaluate(distance => {
        enemies.forEach((enemy, index) => { enemy.x += Array.isArray(distance) ? distance[index] : distance; });
        window.EnemySound.update(enemies, hero);
    }, distance);
}

audio('AUD-22: native hero source is routed through master', async ({ page, arena }) => {
    await page.evaluate(() => window.HeroSound.cue('jump'));
    const state = await arena.snap('hero signal and native node connections');
    const event = played(state, 'hero:jump');
    pathToOutput(state, event.source, 'hero');
});

audio('AUD-23: native enemy source flows through enemy bus and master', async ({ page, arena }) => {
    await setEnemies(page, [kinds[0]], { pose: 'attack', t: 0.55 });
    const state = await arena.snap('enemy signal and native node connections', 1);
    const event = played(state, 'enemy:mummyAttack');
    pathToOutput(state, event.source, 'enemy');
});

audio('AUD-24: starting a jump produces a real jump buffer', async ({ page, arena }) => {
    await page.keyboard.press('ArrowUp');
    const state = await arena.snap('jump entered', 1);
    expect(state.pose).toBe('jump');
    expect(played(state, 'hero:jump').duration).toBeCloseTo(0.32, 3);
});

audio('AUD-25: the landing sound starts at ground contact', async ({ page, arena }) => {
    await page.keyboard.press('ArrowUp');
    const airborne = await arena.snap('last airborne step', 122);
    expect(airborne.pose).toBe('jump');
    expect(airborne.events.some(e => e.name === 'hero:land')).toBe(false);
    const landed = await arena.snap('ground contact', 1);
    expect(landed.pose).toBe('idle');
    expect(landed.time).toBeCloseTo(1.23, 8);
    played(landed, 'hero:land');
});

audio('AUD-26: a real step buffer is played after crossing 30 px', async ({ page, arena }) => {
    await page.evaluate(() => window.HeroSound.update(hero, enabled, floor));
    await page.keyboard.down('ArrowRight');
    try {
        const before = await arena.snap('below 30 px', 20);
        expect(before.events.some(e => e.name === 'hero:step')).toBe(false);
        const after = await arena.snap('above 30 px', 1);
        expect(await page.evaluate(() => hero.x)).toBeCloseTo(130.45, 8);
        played(after, 'hero:step');
    } finally {
        await page.keyboard.up('ArrowRight');
    }
});

audio('AUD-27: punch, kick, whip and shoot play their own sounds', async ({ page, arena }) => {
    for (const [key, frames, name] of [['x',87,'hero:punch'],['b',87,'hero:kick'],['c',87,'hero:whip'],['z',116,'shot']]) {
        await page.keyboard.press(key);
        const state = await arena.snap(name, frames);
        expect(state.pose).toBe('idle');
        const sound = played(state, name);
        expect(sound.method).toBe(key === 'z' ? 'playRecorded' : 'synth');
    }
});

audio('AUD-28: melee hits generate hit or heavyHit buffers', async ({ page, arena }) => {
    for (const [key, name] of [['x','hero:hit'],['b','hero:heavyHit']]) {
        await page.evaluate(() => reset());
        await setEnemies(page, [kinds[0]], { x: 150, pose: 'attack' });
        await page.keyboard.press(key);
        const state = await arena.snap(name, 29);
        expect(await page.evaluate(() => enemies[0].dead)).toBe(true);
        played(state, name);
    }
});

audio('AUD-29: death and fall use different recorded buffers', async ({ page, arena }) => {
    await page.evaluate(() => kill(hero, 'contactDeath'));
    const death = await arena.snap('contact death buffer', 1);
    const dead = played(death, 'death');
    expect(dead.method).toBe('playRecorded');
    expect(dead.duration).toBeCloseTo(0.95, 3);
    await page.evaluate(() => { reset(); Object.assign(hero, { x: 500, y: 356 }); });
    const fall = await arena.snap('fall buffer', 1);
    expect(fall.pose).toBe('fall');
    const falling = played(fall, 'fall');
    expect(falling.method).toBe('playRecorded');
    expect(falling.source).not.toBe(dead.source);
});

audio('AUD-30: swapping the hero and resetting stop old looping audio', async ({ page, arena }) => {
    for (const action of ['replace', 'reset']) {
        await page.evaluate(() => { hero.pose = 'torch'; hero.t = 0.64; });
        const before = await arena.snap('torch loop before ' + action, 1);
        const loops = before.events.filter(event => event.name === 'hero:flame' && event.source !== null);
        const loop = loops.at(-1);
        expect(loop.options.loop).toBe(true);
        expect(before.starts).toContain(loop.source);
        expect(before.stops).not.toContain(loop.source);
        await page.evaluate(action => {
            if (action === 'reset') reset();
            else hero = { ...hero, pose: 'idle', t: 0 };
        }, action);
        const after = await arena.snap('stopped after ' + action, 1);
        expect(after.stops).toContain(loop.source);
    }
});

audio('AUD-31: all eight enemy profiles play the expected step cues', async ({ page, arena }) => {
    await setEnemies(page, kinds);
    await enemySteps(page, 0);
    await enemySteps(page, [36,32,38,30,33,42,31,35]);
    const state = await arena.snap('all profile steps');
    expect(state.events.map(event => event.name)).toEqual([
        'enemy:stepAlt','enemy:bones','enemy:armor','enemy:stepAlt',
        'enemy:step','enemy:stepAlt','enemy:stepAlt','enemy:step'
    ]);
    for (const [index, event] of state.events.entries()) {
        expect(event.signal).toBe(true);
        expect(state.starts).toContain(event.source);
        expect(event.options.channel).toBe('enemy');
        expect(event.options.gain).toBe(index === 3 ? 0.18 : 0.30);
        const rate = [0.7,1.55,0.85,1.12,0.96,0.58,1.3,0.83][index];
        expect(event.options.rate).toBeGreaterThanOrEqual(rate * 0.94);
        expect(event.options.rate).toBeLessThanOrEqual(rate * 1.06);
    }
});

audio('AUD-32: enemy steps are driven by displacement, not elapsed time', async ({ page, arena }) => {
    await setEnemies(page, [kinds[0]]);
    await enemySteps(page, 0);
    await enemySteps(page, 35);
    expect((await arena.snap('one pixel short')).events).toEqual([]);
    await enemySteps(page, -1);
    played(await arena.snap('36 pixels total in both directions'), 'enemy:stepAlt');
    await enemySteps(page, 0);
    expect((await arena.snap('stationary')).events).toHaveLength(1);
});

for (const [id, actors, names] of [
    ['33', [kinds[0], kinds[1]], ['enemy:mummyAttack','enemy:skeletonAttack']],
    ['34', [kinds[2], kinds[3], kinds[5]], ['enemy:guardAttack','enemy:swish','enemy:cultistAttack','enemy:crocodileAttack']],
    ['35', [kinds[4], kinds[7]], ['enemy:mercenaryAttack','enemy:securityAttack']]
]) {
    audio('AUD-' + id + ': original attacks play the expected enemy recordings', async ({ page, arena }) => {
        await setEnemies(page, actors, { pose: 'attack', t: 0.55 });
        const state = await arena.snap('attack effects', 1);
        expect(state.events.map(event => event.name)).toEqual(names);
        for (const name of names) {
            const event = played(state, name);
            expect(event.options.channel).toBe('enemy');
        }
    });
}

audio('AUD-36: archer draw and release play distinct recordings in order', async ({ page, arena }) => {
    await setEnemies(page, [kinds[6]], { cycle: 2.3 });
    const draw = await arena.snap('archer enters attack', 1);
    expect(draw.events.map(event => event.name)).toEqual(['enemy:archerDraw']);
    const source = played(draw, 'enemy:archerDraw');
    const release = await arena.snap('archer releases after windup', 55);
    expect(release.events.map(event => event.name)).toEqual(['enemy:archerDraw','enemy:archerRelease']);
    expect(release.stops).toContain(source.source);
    expect(played(release, 'enemy:archerRelease').source).not.toBe(source.source);
});

audio('AUD-37: defeating an enemy plays the corresponding death recording', async ({ page, arena }) => {
    await setEnemies(page, kinds.slice(0, 3));
    await page.evaluate(() => enemies.forEach(enemy => kill(enemy, 'punchDeath')));
    const state = await arena.snap('enemy death buffers');
    expect(state.events.map(event => event.name)).toEqual(['enemy:mummyDeath','enemy:skeletonDeath','enemy:guardDeath']);
    for (const event of state.events) played(state, event.name);
});

audio('AUD-38: removing an enemy stops its sources and preserves other enemies audio', async ({ page, arena }) => {
    await setEnemies(page, kinds.slice(0, 2), { pose: 'attack', t: 0.55 });
    const playing = await arena.snap('both enemies playing', 1);
    const mummy = played(playing, 'enemy:mummyAttack');
    const skeleton = played(playing, 'enemy:skeletonAttack');
    await page.evaluate(() => {
        enemies = enemies.filter(enemy => enemy.kind !== 'Мумия');
        window.EnemySound.update(enemies, hero);
    });
    const after = await arena.snap('one enemy removed');
    const count = (state, source) => state.stops.filter(id => id === source).length;
    // Attack recordings already have a scheduled stop before either enemy is removed.
    expect(count(after, mummy.source)).toBe(count(playing, mummy.source) + 1);
    expect(count(after, skeleton.source)).toBe(count(playing, skeleton.source));
});

audio.describe('Live audio integration', () => {
    audio.use({ manual: false });
    audio('AUD-39: live events and sliders drive the native graph without errors', async ({ page, arena }) => {
        await page.locator('#game-volume').press('ArrowRight');
        await page.locator('#enemy-volume').press('ArrowLeft');
        await page.locator('#enemy-volume').blur();
        await page.keyboard.press('ArrowUp');
        await expect.poll(() => page.evaluate(() => window.audioProbe.events.some(e => e.name === 'hero:jump')))
            .toBe(true);
        const state = await arena.snap('live jump and gain automation');
        const [master, enemy] = state.gains;
        expect(state.targets).toContainEqual({ param: master.param, value: 0.26 });
        expect(state.targets).toContainEqual({ param: enemy.param, value: 0.99 });
        played(state, 'hero:jump');
        await page.getByRole('button', { name: 'Выключить звук', exact: true }).click();
        const muted = await arena.snap('muted');
        expect(muted.targets.at(-1)).toEqual({ param: master.param, value: 0 });
        await expect(page.getByRole('button', { name: 'Включить звук', exact: true })).toHaveAttribute('aria-pressed', 'true');
        await page.getByRole('button', { name: 'Включить звук', exact: true }).click();
        const restored = await arena.snap('unmuted');
        expect(restored.targets.at(-1)).toEqual({ param: master.param, value: 0.26 });
        expect(arena.exceptions).toEqual([]);
        expect(arena.errors).toEqual([]);
    });
});

audio('AUD-40: context keeps independent mute, gain and source state', async ({ page, arena, browser, baseURL }) => {
    await page.locator('#game-volume').press('ArrowRight');
    await page.getByRole('button', { name: 'Выключить звук', exact: true }).click();
    const first = await arena.snap('first context muted');
    expect(first.targets.at(-1)).toEqual({ param: first.gains[0].param, value: 0 });
    expect(await page.evaluate(() => window.GameAudio.playRecorded('shot'))).toBeNull();

    const other = await browser.newContext({ baseURL });
    try {
        const second = await other.newPage();
        await openGame(second);
        const defaultGains = await second.evaluate(() => window.audioSnapshot().gains.map(g => g.value));
        expect(defaultGains).toEqual([0.25, 1]);
        await expect(second.getByRole('button', { name: 'Выключить звук', exact: true }))
            .toHaveAttribute('aria-pressed', 'false');
        await second.evaluate(() => window.GameAudio.playRecorded('shot'));
        const state = await second.evaluate(() => window.audioSnapshot());
        played(state, 'shot');
        arena.note('isolated context', state);
        const stillMuted = await arena.snap('first context after second played');
        expect(stillMuted.starts).toEqual(first.starts);
        expect(stillMuted.targets).toEqual(first.targets);
    } finally {
        await other.close();
    }
});
