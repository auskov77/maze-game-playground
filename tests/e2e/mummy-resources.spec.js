const { test, expect } = require('@playwright/test');
const fs = require('node:fs');
const path = require('node:path');
const { createHash } = require('node:crypto');

const root = path.resolve(__dirname, '../../assets/enemies/mummy');
const manifest = require(path.join(root, 'manifest.json'));
const hashes = require(path.join(root, 'sha256.json'));
const groups = {
    idle: [6, 6, true], walk: [12, 10, true], attack: [12, 12, false],
    punchDeath: [10, 10, false], kickDeath: [14, 12, false],
    whipDeath: [12, 12, false], shotDeath: [12, 12, false], victory: [10, 8, false]
};
const filesFor = (name, count) => Array.from({ length: count }, (_, index) =>
    name + '/' + String(index + 1).padStart(2, '0') + '.png');
const files = Object.entries(groups).flatMap(([name, [count]]) => filesFor(name, count));
const approved = /^(kickDeath\/(06|07|08|11)|whipDeath\/07|shotDeath\/0[5-8])\.png$/;
const sha = bytes => createHash('sha256').update(bytes).digest('hex');
const read = file => fs.readFileSync(path.join(root, file));

test('MRES-01–02: complete, numbered PNG set', () => {
    const actual = fs.readdirSync(root, { recursive: true })
        .map(file => file.replaceAll(path.sep, '/')).filter(file => /\.png$/i.test(file));
    expect(actual.sort()).toEqual([...files].sort());
    expect(actual).toHaveLength(88);
});

test('MRES-03–04: PNG signature, dimensions and 8-bit RGBA', () => {
    for (const file of files) {
        const bytes = read(file);
        expect(bytes.subarray(0, 16).toString('hex'), file).toBe('89504e470d0a1a0a0000000d49484452');
        expect([bytes.readUInt32BE(16), bytes.readUInt32BE(20), bytes[24], bytes[25]], file)
            .toEqual([512, 512, 8, 6]);
    }
});

test('MRES-08, MRES-14–15: frozen original and approved frame hashes', () => {
    expect(Object.keys(hashes).sort()).toEqual([...files].sort());
    const victory = files.filter(file => file.startsWith('victory/'));
    const corrected = files.filter(file => approved.test(file));
    expect(victory).toHaveLength(10);
    expect(corrected).toHaveLength(9);
    for (const file of [...victory, ...corrected, ...files.filter(file =>
        !file.startsWith('victory/') && !approved.test(file))]) {
        expect(sha(read(file)), file).toBe(hashes[file]);
    }
});

test('MRES-09–11: manifest schema, paths and playback order', () => {
    expect(manifest).toEqual({
        id: 'mummy', width: 512, height: 512,
        animations: Object.fromEntries(Object.entries(groups).map(([name, [count, fps, loop]]) =>
            [name, { fps, loop, frames: filesFor(name, count) }]))
    });
    for (const { frames } of Object.values(manifest.animations)) {
        for (const file of frames) expect(fs.statSync(path.join(root, file)).isFile(), file).toBe(true);
    }
});

test('MRES-05–07, MRES-12: HTTP PNG, browser decoding, alpha border and visible pixels', async ({ page }) => {
    await page.goto('/index.html');
    const results = await page.evaluate(async files => {
        const canvas = document.createElement('canvas');
        canvas.width = canvas.height = 512;
        const ctx = canvas.getContext('2d', { willReadFrequently: true });
        const results = [];
        for (const file of files) {
            const response = await fetch('/assets/enemies/mummy/' + file);
            const mime = response.headers.get('content-type');
            if (response.status !== 200 || mime?.split(';')[0] !== 'image/png') {
                throw new Error(file + ': ' + response.status + ' ' + mime);
            }
            const objectURL = URL.createObjectURL(await response.blob());
            try {
                const image = new Image();
                image.src = objectURL;
                await image.decode().catch(error => { throw new Error(file + ': ' + error.message); });
                ctx.clearRect(0, 0, 512, 512);
                ctx.drawImage(image, 0, 0);
                const pixels = ctx.getImageData(0, 0, 512, 512).data;
                let visible = 0;
                let border = 0;
                for (let i = 0; i < 512 * 512; i++) {
                    if (!pixels[4 * i + 3]) continue;
                    visible++;
                    if (i < 512 || i >= 511 * 512 || i % 512 === 0 || i % 512 === 511) border++;
                }
                results.push({ file, width: image.naturalWidth, height: image.naturalHeight, visible, border });
            } finally {
                URL.revokeObjectURL(objectURL);
            }
        }
        return results;
    }, files);
    expect(results).toHaveLength(88);
    for (const { file, width, height, border, visible } of results) {
        expect([width, height, border], file).toEqual([512, 512, 0]);
        expect(visible, file).toBeGreaterThan(0);
    }
});
