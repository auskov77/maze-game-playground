/* SND-01: shared Web Audio engine; works when opening index.html locally. */
window.GameAudio = (() => {
    let context = null, master = null, volume = 0.25, muted = false;
    let pending = null, enemyBus = null, enemyVolume = 1;
    const buffers = new Map(), active = new Set();
    function applyVolume() {
        if (master) master.gain.setTargetAtTime(muted ? 0 : volume, context.currentTime, 0.015);
    }
    let guardIntimidationReady, guardVictoryReady, guardPunchFallReady, guardKickFallReady, guardWhipFallReady, guardShotArmorReady, guardShotPainReady, guardShotFloorReady, cultistVictoryReady, cultistPunchLandingReady, cultistKickLandingReady, cultistWhipLandingReady, cultistShotPainReady, cultistShotLandingReady, archerVictoryReady;
    async function unlock() {
        try {
            if (!context) {
                const AudioContext = window.AudioContext || window.webkitAudioContext;
                if (!AudioContext) return false;
                context = new AudioContext();
                master = context.createGain();
                master.gain.value = muted ? 0 : volume;
                enemyBus = context.createGain();
                enemyBus.gain.value = enemyVolume;
                enemyBus.connect(master);
                const limiter = context.createDynamicsCompressor();
                limiter.threshold.value = -18;
                limiter.knee.value = 12;
                limiter.ratio.value = 6;
                limiter.attack.value = 0.003;
                limiter.release.value = 0.15;
                master.connect(limiter);
                limiter.connect(context.destination);
            }
            if (context.state !== 'running') await context.resume();
            prepareRecorded();
            prepareEnemies();
            guardIntimidationReady ??= load('enemy:guardIntimidation','assets/enemies/guard/attack/guard-shout.wav')
                .then(loaded=>{if(!loaded)guardIntimidationReady=undefined;});
            guardVictoryReady ??= load('enemy:guardVictory','assets/enemies/guard/victory/guard-victory-voice.wav')
                .then(loaded=>{if(!loaded)guardVictoryReady=undefined;});
            guardPunchFallReady ??= load('enemy:guardPunchFall','assets/enemies/guard/punchDeath/guard-punch-death.wav')
                .then(loaded=>{if(!loaded)guardPunchFallReady=undefined;});
            guardKickFallReady ??= load('enemy:guardKickFall','assets/enemies/guard/kickDeath/guard-kick-death.wav')
                .then(loaded=>{if(!loaded)guardKickFallReady=undefined;});
            guardWhipFallReady ??= load('enemy:guardWhipFall','assets/enemies/guard/whipDeath/guard-whip-death.wav')
                .then(loaded=>{if(!loaded)guardWhipFallReady=undefined;});
            guardShotArmorReady ??= load('enemy:guardShotArmor','assets/enemies/guard/shotDeath/guard-shot-armor.wav')
                .then(loaded=>{if(!loaded)guardShotArmorReady=undefined;});
            guardShotPainReady ??= load('enemy:guardShotPain','assets/enemies/guard/shotDeath/guard-shot-pain.wav')
                .then(loaded=>{if(!loaded)guardShotPainReady=undefined;});
            guardShotFloorReady ??= load('enemy:guardShotFloor','assets/enemies/guard/shotDeath/guard-shot-floor.wav')
                .then(loaded=>{if(!loaded)guardShotFloorReady=undefined;});
            cultistVictoryReady ??= load('enemy:cultistVictoryLaugh','assets/audio/enemies/cultist-victory-laugh.wav')
                .then(loaded=>{if(!loaded)cultistVictoryReady=undefined;});
            cultistPunchLandingReady ??= load('enemy:cultistPunchLanding','assets/audio/enemies/cultist-punch-landing.wav')
                .then(loaded=>{if(!loaded)cultistPunchLandingReady=undefined;});
            cultistKickLandingReady ??= load('enemy:cultistKickLanding','assets/audio/enemies/cultist-kick-landing.wav')
                .then(loaded=>{if(!loaded)cultistKickLandingReady=undefined;});
            cultistWhipLandingReady ??= load('enemy:cultistWhipLanding','assets/audio/enemies/cultist-whip-landing.wav')
                .then(loaded=>{if(!loaded)cultistWhipLandingReady=undefined;});
            cultistShotPainReady ??= load('enemy:cultistShotPain','assets/audio/enemies/cultist-shot-pain.wav')
                .then(loaded=>{if(!loaded)cultistShotPainReady=undefined;});
            cultistShotLandingReady ??= load('enemy:cultistShotLanding','assets/audio/enemies/cultist-shot-landing.wav')
                .then(loaded=>{if(!loaded)cultistShotLandingReady=undefined;});
            archerVictoryReady ??= load('enemy:archerVictory','assets/audio/enemies/archer-victory-voice.wav')
                .then(loaded=>{if(!loaded)archerVictoryReady=undefined;});
            return context.state === 'running';
        } catch (_) { return false; }
    }
    let recordedReady = null;
    function prepareRecorded() {
        if (!context || !window.HeroRecordedAudio) return Promise.resolve(false);
        if (recordedReady) return recordedReady;
        recordedReady = (async () => {
            const entries = Object.entries(window.HeroRecordedAudio);
            for (const [name, base64] of entries) {
                const bytes = Uint8Array.from(atob(base64), c => c.charCodeAt(0));
                const decoded = await context.decodeAudioData(bytes.buffer);
                buffers.set('recorded:'+name, decoded);
            }
            const voice = buffers.get('recorded:deathVoice');
            const impact = buffers.get('recorded:deathImpact');
            const rate = context.sampleRate;
            const out = context.createBuffer(1, Math.round(rate*0.95), rate);
            const dst = out.getChannelData(0);
            function mix(source, start, gain, fade, limit) {
                const src=source.getChannelData(0);
                const length=Math.min(src.length,Math.floor(rate*limit),dst.length-start);
                for(let i=0;i<length;i++){
                    const envelope=Math.min(1,(length-i)/(rate*fade));
                    dst[start+i]+=src[i]*gain*envelope;
                }
            }
            mix(voice,0,.65,.05,.43);
            mix(impact,Math.round(rate*.40),.48,.12,.55);
            buffers.set('recorded:death',out);
            const fall=buffers.get('recorded:fall');
            const f=fall.getChannelData(0);
            for(let i=0;i<f.length;i++)f[i]*=Math.pow(1-i/f.length,1.25);
            return true;
        })().catch(()=>{recordedReady=null;return false;});
        return recordedReady;
    }
    let enemyReady=null;
    function prepareEnemies(){
        if(!context||!window.EnemyRecordedAudio)return Promise.resolve(false);
        if(enemyReady)return enemyReady;
        enemyReady=Promise.all(Object.entries(window.EnemyRecordedAudio).map(async ([name,base64])=>{
            const bytes=Uint8Array.from(atob(base64),c=>c.charCodeAt(0));
            const buffer=await context.decodeAudioData(bytes.buffer);
            buffers.set('enemy:'+name,buffer);
        })).then(()=>true).catch(()=>{enemyReady=null;return false;});
        return enemyReady;
    }
    function playRecorded(name,options={}) {
        return play('recorded:'+name,options);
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
    function attach(source, gain, channel = 'hero') {
        source.connect(gain); gain.connect(channel === 'enemy' ? enemyBus : master);
        active.add(source);
        source.onended = () => { active.delete(source); source.disconnect(); gain.disconnect(); };
        source.start();
        return source;
    }
    // Procedural PCM samples are cached; no fetch or local server needed.
    function synth(name, duration, render, options = {}) {
        if (!context || context.state !== 'running' || muted) return null;
        if (!buffers.has(name)) {
            const rate = context.sampleRate;
            const buffer = context.createBuffer(1, Math.ceil(rate * duration), rate);
            const data = buffer.getChannelData(0);
            let noise = 0;
            for (let i = 0; i < data.length; i++) {
                const t = i / rate, white = Math.random() * 2 - 1;
                noise += 0.13 * (white - noise);
                const dry = render(t, white, noise);
                const echo = i >= Math.floor(rate * 0.085) ? data[i - Math.floor(rate * 0.085)] * 0.12 : 0;
                const fade = Math.min(1, t / 0.004, (duration - t) / 0.018);
                data[i] = Math.max(-1, Math.min(1, (dry + echo) * Math.max(0, fade)));
            }
            buffers.set(name, buffer);
        }
        return play(name, options);
    }
    function play(name, options = {}) {
        if (!context || context.state !== 'running' || muted || !buffers.has(name)) return null;
        const source = context.createBufferSource(), gain = context.createGain();
        source.buffer = buffers.get(name);
        source.loop = Boolean(options.loop);
        source.playbackRate.value = Math.max(.5,Math.min(2,options.rate??1));
        gain.gain.value = Math.max(0, Math.min(1, options.gain ?? 1));
        const started=attach(source, gain, options.channel);
        if(Number.isFinite(options.duration)&&options.duration>0)started.stop(context.currentTime+options.duration);
        return started;
    }
    function stop(source) { if (source && active.has(source)) { try { source.stop(); } catch (_) {} } }
    function stopAll() { for (const source of active) stop(source); }
    function setVolume(value) { if (Number.isFinite(value)) { volume = Math.max(0, Math.min(1, value)); applyVolume(); } }
    function setEnemyVolume(value) {
        if (!Number.isFinite(value)) return;
        enemyVolume = Math.max(0, Math.min(1, value));
        if (enemyBus) enemyBus.gain.setTargetAtTime(enemyVolume, context.currentTime, 0.015);
    }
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
    return Object.freeze({unlock, load, play, synth, prepareRecorded, playRecorded, stop, stopAll, setVolume, setEnemyVolume, setMuted, testTone});
})();
