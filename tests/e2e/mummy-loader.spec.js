const { test, expect } = require('@playwright/test');

const manifestUrl = '**/assets/enemies/mummy/manifest.json';
const assetPrefix = '/assets/enemies/mummy/';
const animationNames = ['idle', 'walk', 'attack', 'punchDeath', 'kickDeath', 'whipDeath', 'shotDeath', 'victory'];

function installErrorObservers(page) {
    const pageErrors = [];
    page.on('pageerror', error => pageErrors.push(error.message));
    return page.addInitScript(() => {
        window.__mummyUnhandledRejections = [];
        window.addEventListener('unhandledrejection', event => {
            window.__mummyUnhandledRejections.push(String(event.reason));
        });
    }).then(() => pageErrors);
}

async function observeGameFallback(page) {
    await page.getByRole('button', { name: 'Мумия', exact: true }).click();
    return page.evaluate(prefix => {
        const mummy = eval("enemies.find(enemy => enemy.kind === 'Мумия')");
        if (!mummy) throw new Error('Mummy did not spawn');

        const ctx = eval('g');
        const originalFillRect = ctx.fillRect;
        const originalDrawImage = ctx.drawImage;
        const bandages = [];
        const pngCalls = [];
        ctx.fillRect = function (x, y, width, height) {
            if (this.fillStyle === '#e2d4af' && x === -10 && width === 20 && height === 2) {
                bandages.push(y);
            }
            return originalFillRect.call(this, x, y, width, height);
        };
        ctx.drawImage = function (image, ...args) {
            const source = image.currentSrc || image.src;
            if (source && new URL(source, location.href).pathname.startsWith(prefix)) {
                pngCalls.push(source);
            }
            return originalDrawImage.call(this, image, ...args);
        };
        try {
            // Freeze the animation at the first idle frame and draw only this enemy.
            const idleMummy = { ...mummy, pose: 'idle', t: 0 };
            eval('draw(idleMummy, false)');
        } finally {
            ctx.fillRect = originalFillRect;
            ctx.drawImage = originalDrawImage;
        }
        return { bandages, pngCalls };
    }, assetPrefix);
}

async function expectProceduralFallback(page) {
    const { bandages, pngCalls } = await observeGameFallback(page);
    expect(bandages).toEqual([-51, -46, -41, -36, -31]);
    expect(pngCalls).toEqual([]);
}

async function observeResourceRequests(page) {
    const requests = new Map();
    // Routing disables the HTTP cache so duplicate requests are observable.
    await page.route(url => url.pathname.startsWith(assetPrefix), route => {
        const { pathname } = new URL(route.request().url());
        requests.set(pathname, (requests.get(pathname) ?? 0) + 1);
        return route.fallback();
    });
    return requests;
}

function expectResourceRequests(requests, manifest) {
    const expectedPaths = [
        assetPrefix + 'manifest.json',
        ...Object.values(manifest.animations).flatMap(({ frames }) =>
            frames.map(frame => new URL(frame, 'http://localhost' + assetPrefix).pathname)
        )
    ];
    expect(expectedPaths).toHaveLength(89);
    expect(new Set(expectedPaths).size).toBe(expectedPaths.length);
    expect([...requests.entries()].sort()).toEqual(
        expectedPaths.sort().map(path => [path, 1])
    );
}

test('MLOAD-01–04: all required mummy images load and decode', async ({ page }) => {
    const pageErrors = await installErrorObservers(page);
    const requests = await observeResourceRequests(page);
    await page.goto('/index.html');
    const result = await page.evaluate(async () => {
        await window.MummyResources.promise;
        const manifest = window.MummyResources.manifest;
        const decoded = await Promise.all([...window.MummyResources.images].map(async ([key, image]) => {
            let decodedSuccessfully = false;
            try { await image.decode(); decodedSuccessfully = true; } catch {}
            return { key, complete: image.complete, width: image.naturalWidth, height: image.naturalHeight, decodedSuccessfully };
        }));
        return { manifest, decoded, failed: [...window.MummyResources.failed], unhandled: [...window.__mummyUnhandledRejections] };
    });
    expect(Object.keys(result.manifest.animations).sort()).toEqual([...animationNames].sort());
    expect(result.decoded).toHaveLength(88);
    expect(result.failed).toEqual([]);
    for (const image of result.decoded) {
        expect(image.complete, image.key).toBe(true);
        expect(image.width, image.key).toBe(512);
        expect(image.height, image.key).toBe(512);
        expect(image.decodedSuccessfully, image.key).toBe(true);
    }
    expectResourceRequests(requests, result.manifest);
    expect(pageErrors).toEqual([]);
    expect(result.unhandled).toEqual([]);
});

test('MLOAD-05–07: repeated calls reuse the original Promise and image cache', async ({ page }) => {
    const pageErrors = await installErrorObservers(page);
    const requests = await observeResourceRequests(page);
    let releaseManifest;
    const gate = new Promise(resolve => { releaseManifest = resolve; });
    let signalManifestRequest;
    const requested = new Promise(resolve => { signalManifestRequest = resolve; });
    await page.route(manifestUrl, async route => {
        signalManifestRequest();
        await gate;
        await route.fallback();
    });

    try {
        await page.goto('/index.html', { waitUntil: 'domcontentloaded' });
        await requested;
        const during = await page.evaluate(() => {
            const original = window.MummyResources.promise;

            window.__mummyOriginalPromise = original;

            const first = window.loadMummyResources();
            const second = window.loadMummyResources();

            return {
                same: original === first && first === second
            };
        });

        expect(during.same).toBe(true);

        releaseManifest();

        await page.evaluate(() => window.__mummyOriginalPromise);
        const requestsBeforeReuse = new Map(requests);

        const after = await page.evaluate(async () => {
            const original = window.__mummyOriginalPromise;
            const before = new Map(window.MummyResources.images);
            const first = window.loadMummyResources();
            const second = window.loadMummyResources();
            await Promise.all([first, second]);
            return {
                manifest: window.MummyResources.manifest,
                promiseSame:
                    original === first &&
                    first === second &&
                    first === window.MummyResources.promise,
                imageCountBefore: before.size,
                imageCountAfter: window.MummyResources.images.size,
                imagesSame: [...before].every(([key, image]) => window.MummyResources.images.get(key) === image)
            };
        });
        const requestsAfterReuse = new Map(requests);
        expect(after.promiseSame).toBe(true);
        expect(after.imageCountBefore).toBe(88);
        expect(after.imageCountAfter).toBe(88);
        expect(after.imagesSame).toBe(true);
        expect(requestsAfterReuse).toEqual(requestsBeforeReuse);
        expectResourceRequests(requests, after.manifest);
        expect(pageErrors).toEqual([]);
        expect(await page.evaluate(() => window.__mummyUnhandledRejections)).toEqual([]);
    } finally {
        releaseManifest();
        await page.unroute(manifestUrl);
    }
});

test('MLOAD-08: delayed manifest leaves game on procedural mummy fallback', async ({ page }) => {
    const pageErrors = await installErrorObservers(page);
    let releaseManifest;
    const gate = new Promise(resolve => { releaseManifest = resolve; });
    let requestedSignal;
    const requested = new Promise(resolve => { requestedSignal = resolve; });
    await page.route(manifestUrl, async route => {
        requestedSignal();
        await gate;
        await route.fallback();
    });
    try {
        await page.goto('/index.html', { waitUntil: 'domcontentloaded' });
        await requested;
        const state = await page.evaluate(() => ({
            manifest: window.MummyResources.manifest,
            size: window.MummyResources.images.size,
            promise: window.MummyResources.promise instanceof Promise
        }));
        expect(state.manifest).toBeNull();
        expect(state.size).toBe(0);
        expect(state.promise).toBe(true);
        await expectProceduralFallback(page);
        expect(pageErrors).toEqual([]);
        expect(await page.evaluate(() => window.__mummyUnhandledRejections)).toEqual([]);
        releaseManifest();
        await page.evaluate(() => window.MummyResources.promise);
        expect(await page.evaluate(() => window.MummyResources.images.size)).toBe(88);
    } finally {
        releaseManifest();
        await page.unroute(manifestUrl);
    }
});

async function manifestFailure(page, status, body, contentType = 'application/json') {
    const pageErrors = await installErrorObservers(page);
    await page.route(manifestUrl, route => route.fulfill({ status, contentType, body }));
    await page.goto('/index.html');
    const state = await page.evaluate(async () => {
        await window.MummyResources.promise;
        return { manifest: window.MummyResources.manifest, size: window.MummyResources.images.size, failed: [...window.MummyResources.failed], unhandled: [...window.__mummyUnhandledRejections] };
    });
    expect(state.manifest).toBeNull();
    expect(state.size).toBe(0);
    expect(state.failed).toContain('manifest');
    await expectProceduralFallback(page);
    expect(pageErrors).toEqual([]);
    expect(state.unhandled).toEqual([]);
}

test('MLOAD-09: HTTP 503 manifest is contained', async ({ page }) => {
    await manifestFailure(page, 503, 'unavailable');
});

test('MLOAD-10: malformed JSON is contained', async ({ page }) => {
    await manifestFailure(page, 200, '{bad json');
});

const invalidManifestCases = [
    ['id', m => { m.id = 'other'; }],
    ['width', m => { m.width = 256; }],
    ['height', m => { m.height = 256; }],
    ['missing required animation', m => { delete m.animations.attack; }],
    ['empty frame list', m => { m.animations.idle.frames = []; }]
];

for (const [label, edit] of invalidManifestCases) {
    test('MLOAD-11: rejects invalid manifest (' + label + ')', async ({ page }) => {
        const pageErrors = await installErrorObservers(page);
        await page.route(manifestUrl, async route => {
            const real = await route.fetch();
            const manifest = await real.json();
            edit(manifest);
            await route.fulfill({ response: real, body: JSON.stringify(manifest) });
        });
        await page.goto('/index.html');
        const state = await page.evaluate(async () => {
            await window.MummyResources.promise;
            return { manifest: window.MummyResources.manifest, size: window.MummyResources.images.size, failed: [...window.MummyResources.failed], unhandled: [...window.__mummyUnhandledRejections] };
        });
        expect(state.manifest).toBeNull();
        expect(state.size).toBe(0);
        expect(state.failed).toContain('manifest');
        expect(pageErrors).toEqual([]);
        expect(state.unhandled).toEqual([]);
    });
}

test('MLOAD-12: unavailable idle PNG falls back and other 87 images load', async ({ page }) => {
    const pageErrors = await installErrorObservers(page);
    await page.route('**/assets/enemies/mummy/idle/01.png', route => route.abort());
    await page.goto('/index.html');
    const state = await page.evaluate(async () => {
        await window.MummyResources.promise;
        return {
            size: window.MummyResources.images.size,
            failed: [...window.MummyResources.failed],
            unhandled: [...window.__mummyUnhandledRejections]
        };
    });
    expect(state.size).toBe(87);
    expect(state.failed).toContain('idle/idle/01.png');
    await expectProceduralFallback(page);
    expect(pageErrors).toEqual([]);
    expect(state.unhandled).toEqual([]);
});
