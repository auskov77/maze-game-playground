const { test, expect } = require('@playwright/test');

const idleBothWays = [{ dir: 1 }, { dir: -1 }];

async function observeMummyRender(page, poses = idleBothWays) {
    await page.goto('/index.html');
    await page.evaluate(() => window.MummyResources.promise);
    await page.getByRole('button', { name: 'Мумия', exact: true }).click();

    return page.evaluate(poses => {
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
            for (const pose of poses) {
                const renderedMummy = { ...mummy, x: 780, y: floorY, pose: 'idle', t: 0, ...pose };
                eval('draw(renderedMummy, false)');
            }
        } finally {
            ctx.drawImage = originalDrawImage;
            ctx.fillRect = originalFillRect;
        }
        return { floor: floorY, pngCalls, bandages, failed: [...window.MummyResources.failed] };
    }, poses);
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


test('MREN: gameplay poses select frames with looping and terminal frames', async ({ page }) => {
    const poses = [
        [{ pose: 'idle', t: 0.2 }, 'idle/01.png'],
        [{ pose: 'idle', t: 1 }, 'idle/01.png'],
        [{ pose: 'walk', t: 0.35 }, 'walk/04.png'],
        [{ pose: 'walk', t: 1.2 }, 'walk/01.png'],
        [{ pose: 'attack', t: 0.6 }, 'attack/08.png'],
        [{ pose: 'attack', t: 1.05 }, 'attack/12.png'],
        [{ pose: 'victory', t: 0.5 }, 'victory/05.png'],
        [{ pose: 'victory', t: 1.5 }, 'victory/10.png']
    ];
    for (const [pose, duration, frames] of [
        ['punchDeath', 0.8, 10],
        ['kickDeath', 1.2, 14],
        ['whipDeath', 1, 12],
        ['shotDeath', 0.8, 12]
    ]) {
        const dying = { pose, dead: true, lifeState: 'dying' };
        poses.push(
            [{ ...dying, t: 0 }, pose + '/01.png'],
            [{ ...dying, t: duration / 2 },
                pose + '/' + String(frames / 2 + 1).padStart(2, '0') + '.png'],
            [{ ...dying, t: duration, lifeState: 'dead' }, pose + '/' + frames + '.png']
        );
    }

    const { pngCalls, bandages, failed } = await observeMummyRender(page, poses.map(([pose]) => pose));
    expect(pngCalls.map(call => new URL(call.source).pathname)).toEqual(
        poses.map(([, frame]) => '/assets/enemies/mummy/' + frame)
    );
    expect(bandages).toEqual([]);
    expect(failed).toEqual([]);
});

test('MREN-15: sprite anchor shares the collision boundary in both directions', async ({ page }) => {
    await page.goto('/index.html');
    await page.evaluate(() => window.MummyResources.promise);
    await page.getByRole('button', { name: 'Мумия', exact: true }).click();

    const result = await page.evaluate(() => {
        const mummy = enemies.find(enemy => enemy.kind === 'Мумия' && !enemy.dead);
        const floorY = floor;
        const originalDrawImage = g.drawImage;
        const rendered = [];
        g.drawImage = function (image, ...args) {
            if ((image.currentSrc || image.src || '').includes('/assets/enemies/mummy/')) {
                const { a, b, c, d, e, f } = this.getTransform();
                rendered.push({ args, matrix: { a, b, c, d, e, f } });
            }
            return originalDrawImage.call(this, image, ...args);
        };
        try {
            const contacts = [];
            for (const dir of [1, -1]) {
                Object.assign(mummy, { x: 780, y: floorY, dir, pose: 'attack', t: 0, fired: false });
                draw(mummy, false);
                function touches(dx) {
                    Object.assign(hero, {
                        x: mummy.x + dir * dx, y: floorY, vy: 0,
                        dead: false, inPit: false, pose: 'idle'
                    });
                    Object.assign(mummy, { pose: 'attack', t: 0, fired: false });
                    update(0);
                    return hero.dead;
                }
                contacts.push({ atBoundary: touches(27), inside: touches(26) });
            }
            return { rendered, contacts, floorY, mummyX: mummy.x };
        } finally {
            g.drawImage = originalDrawImage;
        }
    });

    expect(result.rendered).toHaveLength(2);
    for (const [index, dir] of [1, -1].entries()) {
        expect(result.rendered[index].matrix).toEqual({
            a: dir, b: 0, c: 0, d: 1, e: result.mummyX, f: result.floorY
        });
        expect(result.rendered[index].args).toEqual([-51.2, -94.4, 102.4, 102.4]);
    }
    expect(result.contacts).toEqual([
        { atBoundary: false, inside: true },
        { atBoundary: false, inside: true }
    ]);
});

test('MREN: missing selected walk frame uses fallback just for that frame', async ({ page }) => {
    await page.route('**/assets/enemies/mummy/walk/04.png', route => route.abort());
    const { pngCalls, bandages, failed } = await observeMummyRender(page, [
        { pose: 'walk', t: 0.35 },
        { pose: 'walk', t: 0.45 }
    ]);
    expect(failed).toEqual(['walk/walk/04.png']);
    expect(pngCalls.map(call => new URL(call.source).pathname)).toEqual([
        '/assets/enemies/mummy/walk/05.png'
    ]);
    expect(bandages).toEqual([-51, -46, -41, -36, -31]);
});
