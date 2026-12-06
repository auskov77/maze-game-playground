const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { test } = require('node:test');
const { Script } = require('node:vm');

const filename = path.resolve(__dirname, '../../js/audio.js');
const engine = new Script(fs.readFileSync(filename, 'utf8'), { filename });

function parameter() {
    return {
        value: 0,
        targets: [],
        setTargetAtTime(value, time, constant) { this.targets.push({ value, time, constant }); }
    };
}

function node(fields = {}) {
    return {
        connections: [], starts: 0, stops: 0, disconnected: false,
        connect(destination) { this.connections.push(destination); },
        disconnect() { this.disconnected = true; },
        start() { this.starts++; },
        stop() { this.stops++; },
        ...fields
    };
}

function buffer(length, sampleRate) {
    const samples = new Float32Array(length);
    return { length, duration: length / sampleRate, getChannelData: () => samples };
}

function setup({ recordings } = {}) {
    const contexts = [];
    class AudioContext {
        state = 'suspended';
        currentTime = 1;
        sampleRate = 1000;
        destination = node();
        gains = [];
        compressors = [];
        buffers = [];
        decoded = [];
        sources = [];
        resumes = 0;
        constructor() { contexts.push(this); }
        async resume() { this.resumes++; this.state = 'running'; }
        createGain() {
            const gain = node({ gain: parameter() });
            this.gains.push(gain);
            return gain;
        }
        createDynamicsCompressor() {
            const stage = node(Object.fromEntries(
                ['threshold', 'knee', 'ratio', 'attack', 'release'].map(key => [key, parameter()])
            ));
            this.compressors.push(stage);
            return stage;
        }
        createBufferSource() {
            const source = node({ playbackRate: parameter() });
            this.sources.push(source);
            return source;
        }
        createBuffer(channels, length, rate) {
            assert.equal(channels, 1);
            const pcm = buffer(length, rate);
            this.buffers.push(pcm);
            return pcm;
        }
        async decodeAudioData(bytes) {
            const pcm = buffer(500, this.sampleRate);
            pcm.getChannelData(0).fill(new Uint8Array(bytes)[0] / 10);
            this.decoded.push(pcm);
            return pcm;
        }
    }
    const window = { AudioContext, HeroRecordedAudio: recordings };
    engine.runInNewContext({ window, atob });
    return { api: window.GameAudio, contexts };
}

async function opened(options) {
    const fixture = setup(options);
    assert.equal(await fixture.api.unlock(), true);
    const [context] = fixture.contexts;
    const [master, enemyBus] = context.gains;
    return { ...fixture, context, master, enemyBus };
}

function target(gain, value) {
    assert.deepEqual(gain.gain.targets.at(-1), { value, time: 1, constant: 0.015 });
}

test('AUD-01: public API is complete and immutable', () => {
    const { api } = setup();
    assert.ok(Object.isFrozen(api));
    assert.deepEqual(Object.keys(api).sort(), [
        'unlock','load','play','synth','prepareRecorded','playRecorded','stop','stopAll',
        'setVolume','setEnemyVolume','setMuted','testTone'
    ].sort());
    assert.ok(Object.values(api).every(method => typeof method === 'function'));
});

test('AUD-02: unlock creates and resumes an AudioContext', async () => {
    const { api, contexts } = setup();
    assert.equal(contexts.length, 0);
    assert.equal(await api.unlock(), true);
    assert.equal(contexts.length, 1);
    assert.equal(contexts[0].state, 'running');
    assert.equal(contexts[0].resumes, 1);
});

test('AUD-03: repeated unlock reuses the running context', async () => {
    const { api, contexts, context } = await opened();
    assert.equal(await api.unlock(), true);
    assert.deepEqual(contexts, [context]);
    assert.equal(context.resumes, 1);
});

test('AUD-04: master and enemy bus are distinct gain nodes', async () => {
    const { context, master, enemyBus } = await opened();
    assert.equal(context.gains.length, 2);
    assert.notEqual(master, enemyBus);
});

test('AUD-05: enemy bus is connected to master', async () => {
    const { master, enemyBus } = await opened();
    assert.deepEqual(enemyBus.connections, [master]);
});

test('AUD-06: master reaches destination through the compressor', async () => {
    const { context, master } = await opened();
    assert.equal(context.compressors.length, 1);
    const [compressor] = context.compressors;
    assert.deepEqual(master.connections, [compressor]);
    assert.deepEqual(compressor.connections, [context.destination]);
    assert.equal(compressor.threshold.value, -18);
    assert.equal(compressor.ratio.value, 6);
});

test('AUD-07: recorded cue uses the decoded recording and reuses preparation', async () => {
    const { api, context } = await opened({
        recordings: { shot: 'AQ==', fall: 'Ag==', deathVoice: 'Aw==', deathImpact: 'BA==' }
    });
    const prepare = api.prepareRecorded();
    assert.equal(api.prepareRecorded(), prepare);
    assert.equal(await prepare, true);
    assert.equal(context.decoded.length, 4);
    const shot = api.playRecorded('shot');
    assert.equal(shot.buffer, context.decoded[0]);
    assert.ok(shot.buffer.getChannelData(0)[0] > 0);
    assert.equal(shot.starts, 1);
});

test('AUD-08: synth generates a finite mono buffer of the requested length', async () => {
    const { api } = await opened();
    const source = api.synth('pulse', 0.2, () => 2);
    const data = source.buffer.getChannelData(0);
    assert.equal(data.length, 200);
    assert.equal(data[0], 0);
    assert.equal(data[50], 1);
    assert.ok(data.every(sample => Number.isFinite(sample) && Math.abs(sample) <= 1));
});

test('AUD-09: synth caches samples while creating a fresh source', async () => {
    const { api, context } = await opened();
    const first = api.synth('pulse', 0.2, () => 0.25);
    const second = api.synth('pulse', 0.2, () => assert.fail('cached samples should not be regenerated'));
    assert.notEqual(first, second);
    assert.equal(first.buffer, second.buffer);
    assert.equal(context.buffers.length, 1);
    assert.equal(second.starts, 1);
});

test('AUD-10: play starts BufferSource with the supplied playback options', async () => {
    const { api, context } = await opened();
    const seed = api.synth('pulse', 0.2, () => 0.25);
    const source = api.play('pulse', { loop: true, gain: 0.3, rate: 1.5 });
    assert.equal(context.sources.at(-1), source);
    assert.notEqual(source, seed);
    assert.equal(source.buffer, seed.buffer);
    assert.equal(source.starts, 1);
    assert.equal(source.loop, true);
    assert.equal(source.playbackRate.value, 1.5);
    assert.equal(source.connections[0].gain.value, 0.3);
    assert.equal(api.play('unknown'), null);
});

test('AUD-11: stop calls the active source and ended removes it', async () => {
    const { api } = await opened();
    const source = api.synth('pulse', 0.2, () => 0.25);
    api.stop(source);
    assert.equal(source.stops, 1);
    source.onended();
    api.stop(source);
    assert.equal(source.stops, 1);
    assert.ok(source.disconnected);
    assert.ok(source.connections[0].disconnected);
});

test('AUD-12: stopAll stops all active sources', async () => {
    const { api } = await opened();
    const hero = api.synth('pulse', 0.2, () => 0.25);
    const enemy = api.play('pulse', { channel: 'enemy' });
    const ended = api.play('pulse');
    ended.onended();
    api.stopAll();
    assert.deepEqual([hero.stops, enemy.stops, ended.stops], [1, 1, 0]);
});

test('AUD-13: initial master gain is 25%', async () => {
    const { master } = await opened();
    assert.equal(master.gain.value, 0.25);
});

test('AUD-14: initial enemy gain is 100%', async () => {
    const { enemyBus } = await opened();
    assert.equal(enemyBus.gain.value, 1);
});

test('AUD-15: setVolume schedules the master gain only', async () => {
    const { api, master, enemyBus } = await opened();
    api.setVolume(0.6);
    target(master, 0.6);
    assert.deepEqual(enemyBus.gain.targets, []);
});

test('AUD-16: setEnemyVolume schedules only the enemy bus', async () => {
    const { api, master, enemyBus } = await opened();
    api.setEnemyVolume(0.4);
    target(enemyBus, 0.4);
    assert.deepEqual(master.gain.targets, []);
});

test('AUD-17: both buses clamp finite gain to 0–1', async () => {
    const { api, master, enemyBus } = await opened();
    for (const [input, expected] of [[-2, 0], [0, 0], [1, 1], [2, 1]]) {
        api.setVolume(input);
        api.setEnemyVolume(input);
        target(master, expected);
        target(enemyBus, expected);
    }
});

test('AUD-18: non-numeric and non-finite gain inputs are ignored', async () => {
    const { api, master, enemyBus } = await opened();
    for (const value of ['0.5', null, undefined, true, NaN, Infinity, -Infinity]) {
        api.setVolume(value);
        api.setEnemyVolume(value);
    }
    assert.deepEqual(master.gain.targets, []);
    assert.deepEqual(enemyBus.gain.targets, []);
});

test('AUD-19: mute sets the master target to zero', async () => {
    const { api, master, enemyBus } = await opened();
    api.setMuted(true);
    target(master, 0);
    assert.deepEqual(enemyBus.gain.targets, []);
});

test('AUD-20: unmute restores even a volume changed while muted', async () => {
    const { api, master } = await opened();
    api.setVolume(0.6);
    api.setMuted(true);
    api.setVolume(0.4);
    target(master, 0);
    api.setMuted(false);
    target(master, 0.4);
});

test('AUD-21: mute suppresses new effects and test tone', async () => {
    const { api, context } = await opened();
    api.synth('pulse', 0.2, () => 0.25);
    api.setMuted(true);
    assert.equal(api.play('pulse'), null);
    assert.equal(api.synth('another', 0.2, () => assert.fail('muted render')), null);
    assert.equal(await api.testTone(), false);
    assert.equal(context.sources.length, 1);
    assert.equal(context.buffers.length, 1);
});
