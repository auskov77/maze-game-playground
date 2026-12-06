const { test: base, expect } = require('@playwright/test');
const { createHash } = require('node:crypto');
const { readFile } = require('node:fs/promises');
const path = require('node:path');

const sha256 = bytes => createHash('sha256').update(bytes).digest('hex');

const test = base.extend({
    game: async ({ page }, use) => {
        const errors = [];
        const responses = new Map();
        const requested = new Set();
        page.on('pageerror', error => errors.push(error.message));
        page.on('console', message => {
            if (message.type() === 'error') errors.push(message.text());
        });
        page.on('request', request => requested.add(request.url()));
        page.on('requestfailed', request => errors.push(request.url()));
        page.on('response', response => {
            responses.set(new URL(response.url()).pathname, response);
            if (response.status() >= 400) errors.push(response.url());
        });
        await page.addInitScript(() => {
            const schedule = window.requestAnimationFrame.bind(window);
            window.requestAnimationFrame = callback => callback.name === 'loop' ? 0 : schedule(callback);

            window.inspectHeroFrames = (samples, readPixels = false) => {
                const original = g.drawImage;
                let call;
                g.drawImage = function (image, ...rect) {
                    const { a, b, c, d, e, f } = this.getTransform();
                    // A reflected transform can report signed zero on the off-diagonal.
                    call = { url: new URL(image.src).pathname, rect, matrix: [a, b, c, d, e, f].map(n => n + 0) };
                    return Reflect.apply(original, this, [image, ...rect]);
                };
                try {
                    return samples.map(sample => {
                        call = null;
                        if (readPixels) g.clearRect(0, 0, g.canvas.width, g.canvas.height);
                        const drawn = drawHeroSprite({ ...hero, ...sample });
                        // Above the ground shadow, so the pixels must come from the sprite.
                        const rendered = readPixels
                            ? g.getImageData(sample.x - 80, sample.y - 110, 160, 95).data
                                .some((value, i) => i % 4 === 3 && value > 0)
                            : undefined;
                        return { drawn, call, rendered };
                    });
                } finally {
                    delete g.drawImage;
                }
            };
        });
        await use({
            page, errors, responses, requested,
            async open() {
                const response = await page.goto('/index.html');
                expect(response.ok()).toBe(true);
            }
        });
    }
});

async function attach(info, name, measurements) {
    await info.attach(name, { body: JSON.stringify(measurements, null, 2), contentType: 'application/json' });
}

async function manifest(page) {
    return page.evaluate(() => Object.entries(spriteManifest.animations).map(([name, animation]) => ({
        name, ...animation,
        urls: sprites[name].map(image => new URL(image.src).pathname)
    })));
}

function frameUrl(frame) {
    return '/assets/hero/' + frame;
}

test('RES-01: live manifest and preload order', async ({ game }, info) => {
    await game.open();
    const animations = await manifest(game.page);
    expect(animations.length).toBeGreaterThan(0);
    for (const { name, frames, fps, loop, urls } of animations) {
        expect(frames.length, name).toBeGreaterThan(0);
        expect(Number.isFinite(fps), name).toBe(true);
        expect(fps, name).toBeGreaterThan(0);
        expect(typeof loop, name).toBe('boolean');
        for (const frame of frames) expect(frame).toMatch(/^[\w-]+\/[\w-]+\.png$/);
        expect(urls, name).toEqual(frames.map(frameUrl));
    }
    await attach(info, 'manifest', animations.map(({ name, frames, fps, loop }) => ({
        name, frames: frames.length, unique: new Set(frames).size, fps, loop
    })));
});

test('RES-02: PNG dimensions, transparency, pixels and served bytes', async ({ game }, info) => {
    await game.open();
    const images = await game.page.evaluate(async () => {
        const canvas = document.createElement('canvas');
        const ctx = canvas.getContext('2d', { willReadFrequently: true });
        const groups = [
            ['hero', Object.values(sprites).flat(), spriteManifest.size],
            ['background', environmentImages.slice(0, 1), [g.canvas.width, g.canvas.height]],
            ['platform', environmentImages.slice(1), [840, 140]],
            ['bat', batFrames, [192, 120]],
            ['rat', ratFrames, [192, 80]],
            ['spider', spiderFrames, [192, 128]],
            ['beetle', beetleFrames, [192, 96]],
            ['snake', snakeFrames, [192, 64]],
            ['flame', flameFrames, [96, 190]]
        ];
        const result = new Map();
        for (const [group, frames, size] of groups) {
            for (const image of frames) {
                const url = new URL(image.src).pathname;
                if (result.has(url)) continue;
                await image.decode();
                canvas.width = image.naturalWidth;
                canvas.height = image.naturalHeight;
                ctx.drawImage(image, 0, 0);
                const rgba = ctx.getImageData(0, 0, canvas.width, canvas.height).data;
                let transparent = 0;
                let visible = 0;
                for (let i = 3; i < rgba.length; i += 4) {
                    if (rgba[i] === 0) transparent++;
                    else visible++;
                }
                result.set(url, { group, url, size, width: canvas.width, height: canvas.height, transparent, visible });
            }
        }
        return [...result.values()];
    });
    expect(images.length).toBeGreaterThan(0);
    for (const image of images) {
        const { url, group, size, width, height, visible, transparent } = image;
        expect([width, height], url).toEqual(size);
        expect(visible, url).toBeGreaterThan(0);
        const response = game.responses.get(url);
        expect(response, url).toBeDefined();
        expect(response.headers()['content-type'], url).toBe('image/png');
        const body = await response.body();
        expect(body.subarray(0, 16).toString('hex'), url).toBe('89504e470d0a1a0a0000000d49484452');
        expect([body.readUInt32BE(16), body.readUInt32BE(20)], url).toEqual(size);
        image.colorType = body[25];
        if (group !== 'background') {
            expect(image.colorType, url).toBe(6);
            expect(transparent, url).toBeGreaterThan(0);
        }
        expect(url).toMatch(/^\/assets\/(?:[\w-]+\/)+[\w-]+\.png$/);
        image.sha256 = sha256(body);
        const local = path.join(__dirname, '../..', url.slice(1));
        expect(sha256(await readFile(local)), url).toBe(image.sha256);
    }
    await attach(info, 'png-inventory', images);
});

test('RES-03: actual frame sequence, looping and terminal frames', async ({ game }, info) => {
    await game.open();
    const animations = (await manifest(game.page)).filter(animation => animation.name !== 'crouch');
    const samples = animations.flatMap(({ name, frames, fps, loop }) => [
        ...frames.map((frame, i) => ({ pose: name, t: (i + 0.25) / fps, frame })),
        { pose: name, t: (frames.length * 2 + 0.25) / fps, frame: loop ? frames[0] : frames.at(-1) }
    ]);
    const draws = await game.page.evaluate(samples => window.inspectHeroFrames(samples), samples);
    for (const [i, sample] of samples.entries()) {
        expect(draws[i].drawn, sample.pose).toBe(true);
        expect(draws[i].call.url, sample.pose + ' at t=' + sample.t).toBe(frameUrl(sample.frame));
    }
    await attach(info, 'frame-selection', samples);
});

test('RES-04: alias frame selection, reflection and ground anchor', async ({ game }, info) => {
    await game.open();
    const { anchor, size, floorY, animations } = await game.page.evaluate(() => ({
        ...spriteManifest, floorY: floor
    }));
    const { walk, crouch, bulletDeath } = animations;
    const samples = [
        { pose: 'idle', t: 20, dir: 1, x: 100, y: floorY, offset: 3, frame: walk.frames[0] },
        { pose: 'idle', t: 20, dir: -1, x: 700, y: floorY, offset: 2, frame: walk.frames[0] },
        { pose: 'arrowDeath', t: 1.25 / bulletDeath.fps, dir: 1, x: 100, y: floorY - 20,
            offset: 0, frame: bulletDeath.frames[1] }
    ];
    for (const [pose, start] of [['crouch', 0], ['standUp', 5]]) {
        for (const i of [0, 1, 2, 3, 4, 20]) {
            samples.push({ pose, t: (i + 0.25) / crouch.fps, dir: 1, x: 100, y: floorY,
                offset: 3, frame: crouch.frames[start + Math.min(i, 4)] });
        }
    }
    const draws = await game.page.evaluate(samples => window.inspectHeroFrames(samples, true), samples);
    const rect = [...anchor.map(n => -n * 0.8), ...size.map(n => n * 0.8)];
    for (const [i, sample] of samples.entries()) {
        expect(draws[i], sample.pose + ' at t=' + sample.t).toEqual({
            drawn: true, rendered: true,
            call: { url: frameUrl(sample.frame), rect, matrix: [sample.dir, 0, 0, 1, sample.x, sample.y + sample.offset] }
        });
    }
    await attach(info, 'hero-draws', draws);
});

test('RES-05: fallback is restricted to crouch and standUp', async ({ game }, info) => {
    const { page } = game;
    const missing = new Set();
    for (const file of ['crouch/01.png', 'crouch/06.png', 'walk/01.png']) {
        await page.route('**/assets/hero/' + file, route => {
            missing.add(file);
            return route.abort();
        });
    }
    await game.open();
    expect([...missing].sort()).toEqual(['crouch/01.png', 'crouch/06.png', 'walk/01.png']);
    const samples = ['crouch', 'standUp', 'walk'].map(pose => ({ pose, t: 0 }));
    const [crouch, standUp, walk] = await page.evaluate(samples => window.inspectHeroFrames(samples), samples);
    await attach(info, 'fallback-draws', { crouch, standUp, walk });
    for (const [pose, draw] of Object.entries({ crouch, standUp })) {
        expect(draw.drawn, pose).toBe(true);
        expect(draw.call.url, pose).toBe(frameUrl('shoot/01.png'));
        // Chromium represents the Canvas transform at single precision.
        expect(draw.call.matrix[3], pose).toBeCloseTo(0.55, 7);
    }
    expect(walk).toEqual({ drawn: false, call: null });
});

test('RES-06: embedded recordings have valid WAV data and decode locally', async ({ game }, info) => {
    await game.open();
    const recordings = await game.page.evaluate(async () => {
        const context = new OfflineAudioContext(1, 1, 48000);
        const banks = { hero: window.HeroRecordedAudio, enemies: window.EnemyRecordedAudio };
        const measurements = [];
        for (const [bank, entries] of Object.entries(banks)) {
            for (const [name, encoded] of Object.entries(entries)) {
                const binary = atob(encoded);
                const bytes = Uint8Array.from(binary, char => char.charCodeAt(0));
                const view = new DataView(bytes.buffer);
                const chunks = {};
                let offset = 12;
                while (offset + 8 <= bytes.length) {
                    const id = binary.slice(offset, offset + 4);
                    const size = view.getUint32(offset + 4, true);
                    chunks[id] = size;
                    offset += 8 + size + (size % 2);
                }
                const header = [binary.slice(0, 4), binary.slice(8, 12)];
                const riffLength = view.getUint32(4, true) + 8;
                const decoded = await context.decodeAudioData(bytes.buffer);
                measurements.push({ bank, name, header, riffLength, chunks, end: offset,
                    bytes: binary.length, canonical: btoa(binary) === encoded,
                    duration: decoded.duration, channels: decoded.numberOfChannels });
            }
        }
        return measurements;
    });
    await attach(info, 'recordings', recordings);
    expect(recordings.filter(item => item.bank === 'hero')).toHaveLength(4);
    expect(recordings.filter(item => item.bank === 'enemies')).toHaveLength(22);
    for (const item of recordings) {
        const label = item.bank + '/' + item.name;
        expect(item.canonical, label).toBe(true);
        expect(item.header, label).toEqual(['RIFF', 'WAVE']);
        expect(item.riffLength, label).toBe(item.bytes);
        expect(item.end, label).toBe(item.bytes);
        expect(item.chunks['fmt '], label).toBeGreaterThanOrEqual(16);
        expect(item.chunks.data, label).toBeGreaterThan(0);
        expect(item.channels, label).toBeGreaterThan(0);
        expect(item.duration, label).toBeGreaterThan(0);
    }
    const origin = new URL(game.page.url()).origin;
    expect([...game.requested].filter(url => new URL(url).origin !== origin)).toEqual([]);
});

test('RES-07: game loads and renders without errors and private files remain unavailable', async ({ game, request }, info) => {
    await game.open();
    await game.page.evaluate(() => {
        update(0.01);
        paint();
    });
    expect(game.errors).toEqual([]);
    const publicPaths = ['/index.html', '/js/audio.js', '/assets/audio/hero/recordings.js', '/assets/audio/enemies/recordings.js'];
    for (const url of publicPaths) {
        const response = game.responses.get(url);
        expect(response?.ok(), url).toBe(true);
        expect(response.headers()['content-type'], url).toMatch(url.endsWith('.js') ? /^text\/javascript/ : /^text\/html/);
    }
    const protectedPaths = ['/AGENTS.md', '/.git/HEAD', '/package.json', '/assets/', '/js/',
        '/tests/e2e/resources.spec.js', '/node_modules/@playwright/test/package.json', '/reports/audio-licenses-report.json'];
    const denials = [];
    for (const url of protectedPaths) {
        const response = await request.get(url);
        denials.push({ url, status: response.status() });
        expect(response.status(), url).toBe(404);
        expect(await response.body(), url).toHaveLength(0);
    }
    await attach(info, 'http-paths', { publicPaths, denials, errors: game.errors });
});
