const { test, expect } = require('@playwright/test');

async function observeMummyRender(page) {
    await page.goto('/index.html');
    await page.evaluate(() => window.MummyResources.promise);
    await page.getByRole('button', { name: 'Мумия', exact: true }).click();

    return page.evaluate(() => {
        const mummy = eval("enemies.find(enemy => enemy.kind === 'Мумия')");
        if (!mummy) throw new Error('Mummy did not spawn');

        const floorY = eval('floor');
        const ctx = eval('g');
        const originalDrawImage = ctx.drawImage;
        const originalFillRect = ctx.fillRect;
        const pngCalls = [];
        const bandages = [];
        ctx.drawImage = function (image, ...args) {
            const source = image.currentSrc || image.src || '';
            if (source.includes('/assets/enemies/mummy/')) {
                const { a, b, c, d, e, f } = this.getTransform();
                pngCalls.push({ source, args, matrix: [a, Math.abs(b), Math.abs(c), d, e, f] });
            }
            return originalDrawImage.call(this, image, ...args);
        };
        ctx.fillRect = function (x, y, width, height) {
            if (this.fillStyle === '#e2d4af' && x === -10 && width === 20 && height === 2) {
                bandages.push(y);
            }
            return originalFillRect.call(this, x, y, width, height);
        };
        try {
            for (const dir of [1, -1]) {
                const idleMummy = { ...mummy, x: 780, y: floorY, dir, pose: 'idle', t: 0 };
                eval('draw(idleMummy, false)');
            }
        } finally {
            ctx.drawImage = originalDrawImage;
            ctx.fillRect = originalFillRect;
        }
        return { floor: floorY, pngCalls, bandages, failed: [...window.MummyResources.failed] };
    });
}

test('MREN: game renders the idle PNG at floor level in both directions', async ({ page }) => {
    const { floor, pngCalls, bandages, failed } = await observeMummyRender(page);
    expect(failed).toEqual([]);
    expect(bandages).toEqual([]);
    expect(pngCalls).toHaveLength(2);
    for (const [index, dir] of [1, -1].entries()) {
        const call = pngCalls[index];
        expect(new URL(call.source).pathname).toBe('/assets/enemies/mummy/idle/01.png');
        expect(call.matrix).toEqual([dir, 0, 0, 1, 780, floor]);
        const [x, y, width, height] = call.args;
        expect(x).toBeCloseTo(-51.2);
        expect(y).toBeCloseTo(-94.4);
        expect(width).toBeCloseTo(102.4);
        expect(height).toBeCloseTo(102.4);
    }
});

test('MREN: missing idle PNG uses the procedural mummy in both directions', async ({ page }) => {
    await page.route('**/assets/enemies/mummy/idle/01.png', route => route.abort());
    const { pngCalls, bandages, failed } = await observeMummyRender(page);
    expect(failed).toEqual(['idle/idle/01.png']);
    expect(pngCalls).toEqual([]);
    expect(bandages).toEqual([-51, -46, -41, -36, -31, -51, -46, -41, -36, -31]);
});
