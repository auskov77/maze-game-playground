const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const path = require('node:path');
const { test } = require('node:test');
const { Script } = require('node:vm');

const filename = path.resolve(__dirname, '../../js/hero-audio.js');
const gameScript = new Script(readFileSync(filename, 'utf8'), { filename });
const floor = 350;

function loadHeroSound({ recording = null } = {}) {
    const calls = [];
    const window = {
        GameAudio: {
            playRecorded(name, options) {
                calls.push({ kind: 'recorded', name, options: { ...options } });
                return recording;
            },
            synth(name, duration, render, options) {
                const source = { name };
                calls.push({ kind: 'synth', name, duration, render, options: { ...options }, source });
                return source;
            },
            stop(source) {
                if (source) calls.push({ kind: 'stop', source });
            }
        }
    };
    gameScript.runInNewContext({ window });
    return { api: window.HeroSound, calls };
}

function walkingHero() {
    return { pose: 'walk', x: 0, y: floor, t: 0, dead: false };
}

test('uses the recorded shot with the scaled gain and original options', () => {
    const recording = { name: 'shot recording' };
    const { api, calls } = loadHeroSound({ recording });
    const options = { gain: 0.5, rate: 1.25 };

    assert.equal(api.cue('shot', options), recording);
    assert.deepEqual(calls, [{ kind: 'recorded', name: 'shot', options: { gain: 0.325, rate: 1.25 } }]);
    assert.deepEqual(options, { gain: 0.5, rate: 1.25 });
});

test('falls back to a real procedural shot when the recording is unavailable', () => {
    const { api, calls } = loadHeroSound();
    const source = api.cue('shot', { gain: 0 });

    assert.deepEqual(calls.map(call => [call.kind, call.name]), [
        ['recorded', 'shot'], ['synth', 'hero:shot']
    ]);
    const synth = calls[1];
    assert.equal(source, synth.source);
    assert.equal(synth.options.gain, 0);
    assert.equal(synth.duration, 0.85);
    for (const time of [0, synth.duration / 2, synth.duration]) {
        assert.ok(Number.isFinite(synth.render(time, 0.5, 0.25)));
    }
});

test('ignores an unknown sound without calling the audio engine', () => {
    const { api, calls } = loadHeroSound();
    assert.equal(api.cue('unknown-cue'), undefined);
    assert.deepEqual(calls, []);
});

test('plays a step at 30 pixels and retains distance after crossing the threshold', () => {
    const { api, calls } = loadHeroSound();
    const hero = walkingHero();
    for (const [x, steps] of [[0, 0], [29, 0], [30, 1], [61, 2], [89, 2], [90, 3]]) {
        hero.x = x;
        api.update(hero, true, floor);
        assert.deepEqual(calls.map(call => call.name), Array(steps).fill('hero:step'), 'x = ' + x);
    }
});

test('walking above the floor or after death produces no step cue', () => {
    const { api, calls } = loadHeroSound();
    const hero = { ...walkingHero(), y: floor - 1 };
    api.update(hero, true, floor);
    hero.x = 40;
    api.update(hero, true, floor);
    hero.dead = true;
    hero.y = floor;
    hero.x = 80;
    api.update(hero, true, floor);
    assert.deepEqual(calls, []);
});

test('plays the jump and landing cues once per transition', () => {
    const { api, calls } = loadHeroSound();
    const hero = { ...walkingHero(), pose: 'idle' };
    api.update(hero, true, floor);
    hero.pose = 'jump';
    hero.y = floor - 1;
    api.update(hero, true, floor);
    api.update(hero, true, floor);
    hero.pose = 'idle';
    hero.y = floor;
    api.update(hero, true, floor);
    api.update(hero, true, floor);
    assert.deepEqual(calls.map(call => call.name), ['hero:jump', 'hero:land']);
});

test('disabling the hero resets pending step distance', () => {
    const { api, calls } = loadHeroSound();
    const hero = walkingHero();
    api.update(hero, true, floor);
    hero.x = 29;
    api.update(hero, true, floor);
    api.update(hero, false, floor);
    hero.x = 30;
    api.update(hero, true, floor);
    assert.deepEqual(calls, []);
    hero.x = 60;
    api.update(hero, true, floor);
    assert.deepEqual(calls.map(call => call.name), ['hero:step']);
});

test('starts one torch loop and stops it at the extinguish boundary', () => {
    const { api, calls } = loadHeroSound();
    const hero = { ...walkingHero(), pose: 'torch' };
    function advance(time) {
        hero.t = time;
        api.update(hero, true, floor);
    }

    advance(0.499);
    assert.deepEqual(calls, []);
    advance(0.5);
    advance(0.649);
    assert.deepEqual(calls.map(call => call.name), ['hero:ignite']);
    advance(0.65);
    advance(2.299);
    assert.deepEqual(calls.map(call => call.name), ['hero:ignite', 'hero:flame']);
    const flame = calls[1];
    assert.equal(flame.options.loop, true);
    advance(2.3);
    advance(2.31);
    assert.deepEqual(calls.map(call => call.name ?? call.kind), [
        'hero:ignite', 'hero:flame', 'stop', 'hero:extinguish'
    ]);
    assert.equal(calls[2].source, flame.source);
});

test('independent script instances do not share step distance or audio calls', () => {
    const first = loadHeroSound();
    const second = loadHeroSound();
    const hero = walkingHero();
    first.api.update(hero, true, floor);
    hero.x = 29;
    first.api.update(hero, true, floor);
    second.api.update(hero, true, floor);
    hero.x = 30;
    first.api.update(hero, true, floor);
    second.api.update(hero, true, floor);
    assert.deepEqual(first.calls.map(call => call.name), ['hero:step']);
    assert.deepEqual(second.calls, []);
});
