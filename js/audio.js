/* SND-01: shared Web Audio engine; works when opening index.html locally. */
window.GameAudio = (() => {
    let context = null, master = null, volume = 0.65, muted = false;
    let pending = null;
    const buffers = new Map(), active = new Set();
    function applyVolume() {
        if (master) master.gain.setTargetAtTime(muted ? 0 : volume, context.currentTime, 0.015);
    }
    async function unlock() {
        try {
            if (!context) {
                const AudioContext = window.AudioContext || window.webkitAudioContext;
                if (!AudioContext) return false;
                context = new AudioContext();
                master = context.createGain();
                master.gain.value = muted ? 0 : volume;
                master.connect(context.destination);
            }
            if (context.state !== 'running') await context.resume();
            return context.state === 'running';
        } catch (_) { return false; }
    }
    function load(name, url) {
        if (!context) return Promise.resolve(false);
        return fetch(url).then(r => {
            if (!r.ok) throw new Error('Audio unavailable');
            return r.arrayBuffer();
        }).then(data => context.decodeAudioData(data)).then(buffer => {
            buffers.set(name, buffer); return true;
        }).catch(() => false);
    }
    function attach(source, gain, loop = false) {
        source.connect(gain); gain.connect(master);
        active.add(source);
        source.onended = () => { active.delete(source); source.disconnect(); gain.disconnect(); };
        source.start();
        return source;
    }
    function play(name, options = {}) {
        if (!context || context.state !== 'running' || muted || !buffers.has(name)) return null;
        const source = context.createBufferSource(), gain = context.createGain();
        source.buffer = buffers.get(name);
        source.loop = Boolean(options.loop);
        gain.gain.value = Math.max(0, Math.min(1, options.gain ?? 1));
        return attach(source, gain);
    }
    function stop(source) { if (source && active.has(source)) { try { source.stop(); } catch (_) {} } }
    function stopAll() { for (const source of active) stop(source); }
    function setVolume(value) { if (Number.isFinite(value)) { volume = Math.max(0, Math.min(1, value)); applyVolume(); } }
    function setMuted(value) { muted = Boolean(value); applyVolume(); }
    function testTone() {
        if (pending) return pending;
        pending = (async () => {
            if (!await unlock() || muted) return false;
            const source = context.createOscillator(), gain = context.createGain();
            const t = context.currentTime;
            source.type = 'sine'; source.frequency.value = 440;
            gain.gain.setValueAtTime(0, t);
            gain.gain.linearRampToValueAtTime(0.18, t + 0.02);
            gain.gain.exponentialRampToValueAtTime(0.001, t + 0.22);
            attach(source, gain); source.stop(t + 0.24);
            return true;
        })().finally(() => { pending = null; });
        return pending;
    }
    return Object.freeze({unlock, load, play, stop, stopAll, setVolume, setMuted, testTone});
})();
