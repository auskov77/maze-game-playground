
const { test, expect } = require('@playwright/test');
const fs = require('node:fs');
const path = require('node:path');

const visualDir = 'tmp/anm-02.02.C/visual-fixed';

function saveCanvas(name, dataUrl) {
    fs.mkdirSync(visualDir, { recursive: true });

    fs.writeFileSync(
        path.join(visualDir, name),
        Buffer.from(dataUrl.split(',')[1], 'base64')
    );
}

async function prepareGame(page) {
    await page.goto('/index.html');

    await page.evaluate(async () => {
        await window.MummyResources.promise;
    });

    await page.getByRole('button', {
        name: 'Мумия',
        exact: true
    }).click();
}

async function captureMummy(page, direction, diagnostic = false) {
    return page.evaluate(({ direction, diagnostic }) => {
        const canvas = document.querySelector('#field');
        const ctx = eval('g');
        const gameEnemies = eval('enemies');

        const mummy = gameEnemies.find(
            enemy => enemy.kind === 'Мумия' && !enemy.dead
        );

        if (!mummy) {
            throw new Error('Living mummy not found');
        }

        mummy.x = 780;
	mummy.y = eval('floor');
	mummy.dir = direction;
        mummy.pose = 'idle';
        mummy.t = 0;

        const calls = [];
        const originalDrawImage = ctx.drawImage;

        ctx.drawImage = function (image, ...args) {
            const src = image.currentSrc || image.src || '';

            if (src.includes('/assets/enemies/mummy/')) {
                const matrix = this.getTransform();

                calls.push({
                    src,
                    args,
                    matrix: {
                        a: matrix.a,
                        b: matrix.b,
                        c: matrix.c,
                        d: matrix.d,
                        e: matrix.e,
                        f: matrix.f
                    }
                });
            }

            return originalDrawImage.call(
                this,
                image,
                ...args
            );
        };

        try {
            eval('paint()');
        } finally {
            ctx.drawImage = originalDrawImage;
        }

        if (diagnostic) {
            ctx.save();

            ctx.setTransform(1, 0, 0, 1, 0, 0);

            ctx.strokeStyle = '#00ff00';
            ctx.lineWidth = 1;

            ctx.strokeRect(
                mummy.x - 51.2,
                mummy.y - 94.4,
                102.4,
                102.4
            );

            ctx.beginPath();
            ctx.moveTo(mummy.x - 80, mummy.y);
            ctx.lineTo(mummy.x + 80, mummy.y);
            ctx.stroke();

            ctx.fillStyle = '#ff0000';
            ctx.beginPath();
            ctx.arc(mummy.x, mummy.y, 3, 0, Math.PI * 2);
            ctx.fill();

            ctx.restore();
        }

        return {
            calls,
            x: mummy.x,
            y: mummy.y,
            dir: mummy.dir,
            canvas: canvas.toDataURL('image/png'),
            failed: [...window.MummyResources.failed]
        };
    }, { direction, diagnostic });
}

test('MC-01–03: actual PNG rendering and orientation', async ({ page }) => {
    await prepareGame(page);

    const right = await captureMummy(page, 1);
    const left = await captureMummy(page, -1);

    saveCanvas('mummy-right.png', right.canvas);
    saveCanvas('mummy-left.png', left.canvas);

    expect(right.calls).toHaveLength(1);
    expect(left.calls).toHaveLength(1);

    const rightCall = right.calls[0];
    const leftCall = left.calls[0];

    expect(rightCall.src).toContain('/idle/01.png');
    expect(leftCall.src).toBe(rightCall.src);

    const expectedArgs = [
        -51.2,
        -94.4,
        102.4,
        102.4
    ];

    expect(rightCall.args).toHaveLength(4);
    expect(leftCall.args).toHaveLength(4);

    for (let i = 0; i < expectedArgs.length; i++) {
        expect(rightCall.args[i]).toBeCloseTo(expectedArgs[i], 5);
        expect(leftCall.args[i]).toBeCloseTo(expectedArgs[i], 5);
    }

    expect(right.x).toBe(left.x);
    expect(right.y).toBe(left.y);

    expect(rightCall.matrix.a).toBe(1);
    expect(leftCall.matrix.a).toBe(-1);

    expect(rightCall.matrix.d).toBe(1);
    expect(leftCall.matrix.d).toBe(1);

    expect(rightCall.matrix.e).toBeCloseTo(right.x);
    expect(leftCall.matrix.e).toBeCloseTo(left.x);

    expect(rightCall.matrix.f).toBeCloseTo(right.y);
    expect(leftCall.matrix.f).toBeCloseTo(left.y);

    expect(right.failed).not.toContain('draw');
    expect(left.failed).not.toContain('draw');

    console.log('RIGHT:', rightCall);
    console.log('LEFT:', leftCall);

    const diagnostic = await captureMummy(page, 1, true);

    saveCanvas(
        'mummy-ground-diagnostic.png',
        diagnostic.canvas
    );
});

test('MC-04: unavailable PNG activates fallback', async ({ page }) => {
    await page.route(
        '**/assets/enemies/mummy/idle/01.png',
        route => route.abort()
    );

    await prepareGame(page);

    const fallback = await captureMummy(page, 1);

    saveCanvas('mummy-fallback.png', fallback.canvas);

    expect(fallback.failed).toContain('idle/idle/01.png');
    expect(fallback.calls).toHaveLength(0);

    expect(fallback.failed).not.toContain('draw');

    console.log('Fallback resources:', fallback.failed);
});


