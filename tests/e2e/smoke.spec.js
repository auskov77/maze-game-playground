const { test, expect } = require('@playwright/test');

const scripts = [
    '/assets/audio/hero/recordings.js',
    '/assets/audio/enemies/recordings.js',
    '/js/audio.js',
    '/js/hero-audio.js',
    '/js/enemy-audio.js'
];
const controls = ['← Влево', '→ Вправо', '↑ Прыжок', '↓ Присесть',
    'Z Выстрел', 'X Кулак', 'C Хлыст', 'B Нога'];
const actors = ['Герой / возродить', 'Мумия', 'Скелет', 'Страж', 'Культист',
    'Наёмник', 'Крокодил', 'Лучник', 'Охранник', 'Сброс', 'Проверить звук'];

function observe(page) {
    const events = { exceptions: [], consoleErrors: [], networkErrors: [], responses: new Map() };
    page.on('pageerror', error => events.exceptions.push(error.stack ?? error.message));
    page.on('console', message => {
        if (message.type() === 'error') events.consoleErrors.push(message.text());
    });
    page.on('requestfailed', request => {
        events.networkErrors.push([new URL(request.url()).pathname, request.failure()?.errorText]);
    });
    page.on('response', response => {
        const path = new URL(response.url()).pathname;
        events.responses.set(path, response.status());
        if (response.status() >= 400) events.networkErrors.push([path, response.status()]);
    });
    return events;
}

async function expectRendered(page) {
    await expect.poll(() => page.locator('#field').evaluate(canvas => {
        const context = canvas.getContext('2d');
        if (!context) return 0;
        const pixels = context.getImageData(0, 0, canvas.width, canvas.height).data;
        const colors = new Set();
        for (let i = 0; i < pixels.length; i += 4) {
            if (pixels[i + 3] === 255) {
                colors.add((pixels[i] << 16) | (pixels[i + 1] << 8) | pixels[i + 2]);
                if (colors.size >= 16) break;
            }
        }
        return colors.size;
    }), { message: 'The game draws a varied, opaque scene on Canvas' }).toBeGreaterThanOrEqual(16);
}

async function expectImages(page, events) {
    const images = await page.evaluate(async () => {
        // The game uses detached Image objects, so document.images misses them.
        const images = [...new Set([
            ...Object.values(sprites).flat(), ...environmentImages, ...flameFrames,
            ...batFrames, ...ratFrames, ...spiderFrames, ...beetleFrames, ...snakeFrames
        ])];
        return Promise.all(images.map(async image => {
            const path = new URL(image.src).pathname;
            try {
                await image.decode();
                return { path, decoded: image.complete && image.naturalWidth > 0 && image.naturalHeight > 0 };
            } catch {
                return { path, decoded: false };
            }
        }));
    });
    expect(images.map(image => image.path)).toEqual(expect.arrayContaining([
        '/assets/environment/background-clean.png', '/assets/environment/platform-left.png',
        '/assets/environment/platform-right.png', '/assets/hero/walk/01.png'
    ]));
    expect(images.filter(image => !image.decoded), 'Images that failed to decode').toEqual([]);
    await expect.poll(() => images.filter(image => events.responses.get(image.path) !== 200)
        .map(image => [image.path, events.responses.get(image.path)]), {
        message: 'Every preloaded image responds with HTTP 200'
    }).toEqual([]);
}

const smoke = test.extend({
    game: async ({ page }, use) => {
        const events = observe(page);
        const response = await page.goto('/index.html');
        await use({ response, events });
    }
});

smoke('SMK-02 game document returns HTTP 200', async ({ game }) => {
    expect(game.response?.status()).toBe(200);
});

smoke('SMK-03 game title matches the document', async ({ page, game }) => {
    await expect(page).toHaveTitle('Побег из лабиринта — полигон');
});

smoke('SMK-04 game Canvas is visible', async ({ page, game }) => {
    await expect(page.locator('#field')).toBeVisible();
});

smoke('SMK-05 Canvas backing dimensions match the game', async ({ page, game }) => {
    const canvas = page.locator('#field');
    await expect(canvas).toHaveJSProperty('width', 1000);
    await expect(canvas).toHaveJSProperty('height', 420);
});

smoke('SMK-06 Canvas 2D context is available', async ({ page, game }) => {
    expect(await page.locator('#field').evaluate(canvas =>
        canvas.getContext('2d') instanceof CanvasRenderingContext2D)).toBe(true);
});

smoke('SMK-07 the game renders a scene into Canvas', async ({ page, game }) => {
    await expectRendered(page);
});

smoke('SMK-08 required scripts load and initialize', async ({ page, game }) => {
    for (const path of scripts) {
        expect(game.events.responses.get(path), path).toBe(200);
    }
    expect(await page.evaluate(() =>
        [window.GameAudio, window.HeroSound, window.EnemySound].every(Boolean))).toBe(true);
});

smoke('SMK-09 preloaded game images respond and decode', async ({ page, game }) => {
    await expectImages(page, game.events);
});

smoke('SMK-10 embedded audio decodes after a real user gesture', async ({ page, game }) => {
    for (const path of scripts.slice(0, 2)) {
        expect(game.events.responses.get(path), path).toBe(200);
    }
    await page.getByRole('button', { name: 'Проверить звук', exact: true }).click();
    await expect(page.getByRole('status')).toHaveText('Проверка звука: сигнал воспроизведён');

    expect(await page.evaluate(() => Object.keys(window.HeroRecordedAudio).sort()))
        .toEqual(['deathImpact', 'deathVoice', 'fall', 'shot']);
    expect(await page.evaluate(() => window.GameAudio.prepareRecorded())).toBe(true);
    const enemyCues = await page.evaluate(() => Object.keys(window.EnemyRecordedAudio).sort());
    expect(enemyCues).toEqual([
        'archerDraw', 'archerRelease', 'armor', 'beastDeath', 'bones', 'crocodileAttack',
        'growl', 'grunt', 'guardAttack', 'guardDeath', 'hiss', 'impact',
        'mercenaryAttack', 'mummyAttack', 'mummyDeath', 'securityAttack',
        'skeletonAttack', 'skeletonDeath', 'step', 'stepAlt', 'swish', 'cultistAttack'
    ].sort());
    // Playback through the real engine succeeds only after a cue is decoded.
    await expect.poll(() => page.evaluate(names => names.filter(name => {
        const source = window.GameAudio.play('enemy:' + name, { channel: 'enemy', gain: 0 });
        if (source) window.GameAudio.stop(source);
        return !source || source.buffer.duration <= 0;
    }), enemyCues), { message: 'Enemy cues without a playable decoded buffer' }).toEqual([]);
});

smoke('SMK-11 game startup has no unhandled JavaScript exceptions', async ({ page, game }) => {
    await expectRendered(page);
    await expectImages(page, game.events);
    expect(game.events.exceptions).toEqual([]);
});

smoke('SMK-12 game startup has no console or network errors', async ({ page, game }) => {
    await expectRendered(page);
    await expectImages(page, game.events);
    expect.soft(game.events.consoleErrors, 'Browser console errors').toEqual([]);
    expect(game.events.networkErrors, 'Failed requests and HTTP errors').toEqual([]);
});

smoke('SMK-13 gameplay controls and actor buttons are visible', async ({ page, game }) => {
    for (const name of controls) {
        await expect(page.locator('#controls').getByRole('button', { name, exact: true })).toBeVisible();
    }
    for (const name of actors) {
        await expect(page.locator('#actors').getByRole('button', { name, exact: true })).toBeVisible();
    }
});

smoke('SMK-14 volume controls are available', async ({ page, game }) => {
    for (const [name, value] of [['Общая громкость: 25%', '25'], ['Громкость врагов: 100%', '100']]) {
        const slider = page.getByRole('slider', { name, exact: true });
        await expect(slider).toBeVisible();
        await expect(slider).toBeEnabled();
        await expect(slider).toHaveAttribute('min', '0');
        await expect(slider).toHaveAttribute('max', '100');
        await expect(slider).toHaveValue(value);
    }
    await expect(page.getByRole('button', { name: 'Выключить звук', exact: true })).toBeEnabled();
});

smoke('SMK-15 keyboard input changes both sliders and their labels', async ({ page, game }) => {
    for (const [id, label, value] of [
        ['#game-volume', 'Общая громкость', '26'],
        ['#enemy-volume', 'Громкость врагов', '99']
    ]) {
        const slider = page.locator(id);
        await slider.press(id === '#game-volume' ? 'ArrowRight' : 'ArrowLeft');
        await expect(slider).toHaveValue(value);
        await expect(slider).toHaveAccessibleName(label + ': ' + value + '%');
    }
});

smoke('SMK-16 reload initializes controls and renders again', async ({ page, game }) => {
    await expectRendered(page);
    await page.locator('#game-volume').press('ArrowRight');
    await expect(page.locator('#game-volume')).toHaveValue('26');

    expect((await page.reload())?.status()).toBe(200);
    await expect(page.getByRole('status')).toHaveText('Герой готов');
    await expect(page.locator('#game-volume')).toHaveValue('25');
    await expect(page.locator('#enemy-volume')).toHaveValue('100');
    await expectRendered(page);
    expect(game.events.exceptions).toEqual([]);
});

smoke('SMK-17 browser contexts isolate volume and origin storage', async ({ page, game, browser, baseURL }) => {
    await page.locator('#game-volume').press('ArrowRight');
    await expect(page.locator('#game-volume')).toHaveValue('26');
    await page.evaluate(() => localStorage.setItem('smoke-context-marker', 'first'));

    const otherContext = await browser.newContext({ baseURL });
    try {
        const otherPage = await otherContext.newPage();
        const events = observe(otherPage);
        expect((await otherPage.goto('/index.html'))?.status()).toBe(200);
        await expect(otherPage.locator('#game-volume')).toHaveValue('25');
        expect(await otherPage.evaluate(() => localStorage.getItem('smoke-context-marker'))).toBeNull();
        await expectRendered(otherPage);
        expect(events.exceptions).toEqual([]);
        await expect(page.locator('#game-volume')).toHaveValue('26');
    } finally {
        await otherContext.close();
    }
});
