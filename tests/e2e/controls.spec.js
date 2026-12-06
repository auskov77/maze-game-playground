const { test, expect } = require('@playwright/test');

const start = { x: 100, y: 350, vy: 0, dir: 1, pose: 'idle', t: 0, dead: false };
const step = 0.01;

async function loadGame(page, { manual = true } = {}) {
    if (manual) {
        await page.addInitScript(() => {
            const schedule = window.requestAnimationFrame.bind(window);
            window.skippedGameFrames = 0;
            window.requestAnimationFrame = callback => {
                if (callback.name !== 'loop') return schedule(callback);
                // Omit only the game's automatic tick; leave browser and Playwright frames running.
                return --window.skippedGameFrames;
            };
        });
    }
    expect((await page.goto('/index.html'))?.status()).toBe(200);
    await expect(page.getByRole('status')).toHaveText('Герой готов');
    if (manual) {
        expect(await page.evaluate(() => [window.skippedGameFrames, clock])).toEqual([-1, 0]);
    }
}

function state(page) {
    return page.evaluate(() => ({ ...hero }));
}

function advance(page, frames = 1) {
    return page.evaluate(({ frames, step }) => {
        for (let i = 0; i < frames; i++) update(step);
        return { ...hero };
    }, { frames, step });
}

function moveButton(page) {
    return page.locator('#controls').getByRole('button', { name: '→ Вправо', exact: true });
}

async function mouseDownOnMove(page) {
    await moveButton(page).hover();
    await page.mouse.down();
}

async function jumpWith(page, key) {
    await page.keyboard.press(key);
    const takeoff = await state(page);
    expect(takeoff).toMatchObject({ y: 350, vy: -650, pose: 'jump' });
    const airborne = await advance(page);
    expect(airborne.y).toBeCloseTo(343.605, 8);
    expect(airborne.vy).toBeCloseTo(-639.5, 8);
}

test.describe('Детерминированная логика героя', () => {
    test.beforeEach(async ({ page }) => { await loadGame(page); });

    test('CTRL-01: начальная позиция x=100, y=350', async ({ page }) => {
        expect(await state(page)).toMatchObject({ x: 100, y: 350 });
    });

    test('CTRL-02: герой начинает лицом вправо', async ({ page }) => {
        expect((await state(page)).dir).toBe(1);
    });

    for (const [id, origin, key, edge] of [
        ['CTRL-08', 23, 'ArrowLeft', 22],
        ['CTRL-09', 977, 'ArrowRight', 978]
    ]) {
        test(id + ': герой не выходит за границу x=' + edge, async ({ page }) => {
            await page.evaluate(({ origin, key }) => { hero.x = origin; down(key); }, { origin, key });
            const first = await advance(page);
            const held = await advance(page, 10);
            expect(first).toMatchObject({ x: edge, y: 350, dead: false });
            expect(held).toMatchObject({ x: edge, y: 350, dead: false });
            console.log(id, JSON.stringify({ origin, first: first.x, held: held.x }));
        });
    }

    test('CTRL-10: горизонтальная скорость равна 145 px/с', async ({ page }) => {
        await page.evaluate(() => down('ArrowRight'));
        const initial = await state(page);
        const end = await advance(page, 50);
        const speed = (end.x - initial.x) / (50 * step);
        expect(end.x).toBeCloseTo(172.5, 8);
        expect(speed).toBeCloseTo(145, 8);
        expect(end.y).toBe(350);
        console.log('CTRL-10', JSON.stringify({ x0: initial.x, x1: end.x, seconds: 0.5, speed }));
    });

    test('CTRL-16: вершина прыжка и смена знака вертикальной скорости', async ({ page }) => {
        await page.evaluate(() => action('jump'));
        const rising = await advance(page, 61);
        const falling = await advance(page);
        expect(rising.vy).toBeCloseTo(-9.5, 8);
        expect(falling.vy).toBeCloseTo(1, 8);
        expect(rising.y).toBeCloseTo(152.055, 8);
        expect(falling.y).toBeGreaterThan(rising.y);
        console.log('CTRL-16', JSON.stringify({ rising, falling }));
    });

    test('CTRL-17: платформа останавливает вертикальное движение', async ({ page }) => {
        await page.evaluate(() => action('jump'));
        const before = await advance(page, 122);
        const landed = await advance(page);
        expect(before.y).toBeCloseTo(344.815, 8);
        expect(before.vy).toBeCloseTo(631, 8);
        expect(landed).toMatchObject({ x: 100, y: 350, vy: 0, pose: 'idle' });
        console.log('CTRL-17', JSON.stringify({ before, landed, seconds: 1.23 }));
    });
});

test.describe('Пользовательский ввод с фиксированным шагом игры', () => {
    test.beforeEach(async ({ page }) => { await loadGame(page); });

    test('CTRL-03: ArrowRight перемещает героя вправо', async ({ page }) => {
        await page.keyboard.down('ArrowRight');
        const moved = await advance(page, 20);
        await page.keyboard.up('ArrowRight');
        expect(moved.x).toBeCloseTo(129, 8);
        expect(moved.y).toBe(350);
    });

    test('CTRL-04: ArrowLeft перемещает героя влево', async ({ page }) => {
        await page.keyboard.down('ArrowLeft');
        const moved = await advance(page, 20);
        await page.keyboard.up('ArrowLeft');
        expect(moved.x).toBeCloseTo(71, 8);
        expect(moved.y).toBe(350);
    });

    test('CTRL-05: при смене стороны меняется направление героя', async ({ page }) => {
        await page.keyboard.down('ArrowLeft');
        expect((await advance(page)).dir).toBe(-1);
        await page.keyboard.up('ArrowLeft');
        await page.keyboard.down('ArrowRight');
        expect((await advance(page)).dir).toBe(1);
        await page.keyboard.up('ArrowRight');
    });

    test('CTRL-06: после keyup координата остаётся неизменной', async ({ page }) => {
        await page.keyboard.down('ArrowRight');
        const moved = await advance(page, 10);
        await page.keyboard.up('ArrowRight');
        expect(moved.x).toBeGreaterThan(100);
        expect((await advance(page, 10)).x).toBe(moved.x);
    });

    test('CTRL-07: противоположные клавиши компенсируют движение', async ({ page }) => {
        await page.keyboard.down('ArrowLeft');
        await page.keyboard.down('ArrowRight');
        expect(await advance(page, 10)).toMatchObject({ x: 100, pose: 'idle' });
        await page.keyboard.up('ArrowLeft');
        expect((await advance(page, 10)).x).toBeCloseTo(114.5, 8);
        await page.keyboard.up('ArrowRight');
    });

    test('CTRL-11: движение переводит героя в walk', async ({ page }) => {
        await page.keyboard.down('ArrowRight');
        expect((await advance(page)).pose).toBe('walk');
        await page.keyboard.up('ArrowRight');
    });

    test('CTRL-12: остановка возвращает idle до запуска Idle-анимации', async ({ page }) => {
        await page.keyboard.down('ArrowRight');
        expect((await advance(page)).pose).toBe('walk');
        await page.keyboard.up('ArrowRight');
        expect((await advance(page)).pose).toBe('idle');
        expect((await advance(page, 190)).pose).toBe('idle');
    });

    test('CTRL-13: ArrowUp запускает прыжок с платформы', async ({ page }) => {
        await jumpWith(page, 'ArrowUp');
    });

    test('CTRL-14: Space запускает прыжок с платформы', async ({ page }) => {
        await jumpWith(page, 'Space');
    });

    test('CTRL-15: повторный прыжок в воздухе не сбрасывает скорость', async ({ page }) => {
        await page.keyboard.press('ArrowUp');
        const airborne = await advance(page, 20);
        expect(airborne.y).toBeLessThan(350);
        await page.keyboard.press('Space');
        expect(await state(page)).toEqual(airborne);
        expect((await advance(page)).vy).toBeCloseTo(-429.5, 8);
    });

    test('CTRL-18: направление управляет горизонтальным движением в прыжке', async ({ page }) => {
        await page.keyboard.press('ArrowUp');
        await page.keyboard.down('ArrowRight');
        const airborne = await advance(page, 20);
        await page.keyboard.up('ArrowRight');
        expect(airborne.x).toBeCloseTo(129, 8);
        expect(airborne.y).toBeCloseTo(242.05, 8);
        expect(airborne.pose).toBe('jump');
        console.log('CTRL-18', JSON.stringify(airborne));
    });

    test('CTRL-19: ArrowDown переводит героя в crouch', async ({ page }) => {
        await page.keyboard.down('ArrowDown');
        expect(await advance(page)).toMatchObject({ x: 100, y: 350, pose: 'crouch' });
        await page.keyboard.up('ArrowDown');
    });

    test('CTRL-20: удержание crouch блокирует движение вправо', async ({ page }) => {
        await page.keyboard.down('ArrowDown');
        await page.keyboard.down('ArrowRight');
        expect(await advance(page, 20)).toMatchObject({ x: 100, y: 350, pose: 'crouch' });
        await page.keyboard.up('ArrowRight');
        await page.keyboard.up('ArrowDown');
    });

    test('CTRL-21: отпускание ArrowDown запускает standUp, затем idle', async ({ page }) => {
        await page.keyboard.down('ArrowDown');
        expect((await advance(page, 50)).pose).toBe('crouch');
        await page.keyboard.up('ArrowDown');
        expect((await advance(page)).pose).toBe('standUp');
        expect((await advance(page, 49)).pose).toBe('standUp');
        expect((await advance(page)).pose).toBe('idle');
    });

    test('CTRL-22: ArrowDown прерывает вставание и возвращает crouch', async ({ page }) => {
        await page.keyboard.down('ArrowDown');
        await advance(page, 50);
        await page.keyboard.up('ArrowDown');
        await advance(page);
        const standing = await advance(page, 15);
        expect(standing.pose).toBe('standUp');
        expect(standing.t).toBeCloseTo(0.15, 8);
        await page.keyboard.down('ArrowDown');
        const reversed = await advance(page);
        expect(reversed).toMatchObject({ pose: 'crouch', x: 100, y: 350 });
        expect(reversed.t).toBeCloseTo(0.24, 8);
        await page.keyboard.up('ArrowDown');
    });

    test('CTRL-23: экранная кнопка начинает движение от pointerdown', async ({ page }) => {
        await mouseDownOnMove(page);
        const moved = await advance(page, 20);
        await page.mouse.up();
        expect(moved.x).toBeCloseTo(129, 8);
        expect(moved.pose).toBe('walk');
    });

    test('CTRL-24: pointerup завершает движение даже вне кнопки', async ({ page }) => {
        await mouseDownOnMove(page);
        const moved = await advance(page, 10);
        await page.mouse.move(5, 5);
        await page.mouse.up();
        expect(moved.x).toBeGreaterThan(100);
        expect(await advance(page, 10)).toMatchObject({ x: moved.x, pose: 'idle' });
    });

    test('CTRL-25: реальная отмена touch приводит к pointercancel и остановке', async ({ page, context }) => {
        const button = moveButton(page);
        await button.scrollIntoViewIfNeeded();
        const box = await button.boundingBox();
        expect(box).not.toBeNull();
        await button.evaluate(element => {
            element.addEventListener('pointercancel', event => {
                element.dataset.trustedCancel = String(event.isTrusted);
            }, { once: true });
        });
        const session = await context.newCDPSession(page);
        try {
            await session.send('Emulation.setTouchEmulationEnabled', { enabled: true });
            await session.send('Input.dispatchTouchEvent', {
                type: 'touchStart', touchPoints: [{ x: box.x + box.width / 2, y: box.y + box.height / 2 }]
            });
            const moved = await advance(page, 10);
            expect(moved.x).toBeGreaterThan(100);
            await session.send('Input.dispatchTouchEvent', { type: 'touchCancel', touchPoints: [] });
            await expect(button).toHaveAttribute('data-trusted-cancel', 'true');
            expect(await advance(page, 10)).toMatchObject({ x: moved.x, pose: 'idle' });
        } finally {
            await session.detach();
        }
    });

    test('CTRL-26: при потере фокуса нажатая клавиша очищается', async ({ page }) => {
        await page.evaluate(() => {
            const frame = document.createElement('iframe');
            frame.title = 'Контроль фокуса';
            frame.srcdoc = '<button type="button">Перевести фокус</button>';
            document.body.prepend(frame);
            window.addEventListener('blur', event => {
                document.documentElement.dataset.trustedBlur = String(event.isTrusted);
            }, { once: true });
        });
        await page.keyboard.down('ArrowRight');
        const moved = await advance(page, 10);
        expect(moved.x).toBeGreaterThan(100);
        await page.frameLocator('iframe[title="Контроль фокуса"]')
            .getByRole('button', { name: 'Перевести фокус' }).click();
        await expect(page.locator('html')).toHaveAttribute('data-trusted-blur', 'true');
        expect(await page.evaluate(() => [...keys])).toEqual([]);
        expect(await advance(page, 10)).toMatchObject({ x: moved.x, pose: 'idle' });
        await page.keyboard.up('ArrowRight');
    });

    test('CTRL-27: стрелки на ползунках меняют громкость без движения героя', async ({ page }) => {
        for (const [id, key, value] of [
            ['#game-volume', 'ArrowRight', '26'], ['#enemy-volume', 'ArrowLeft', '99']
        ]) {
            const slider = page.locator(id);
            await slider.focus();
            await page.keyboard.down(key);
            await expect(slider).toHaveValue(value);
            expect(await advance(page, 10)).toMatchObject({ x: 100, y: 350, pose: 'idle' });
            expect(await page.evaluate(() => [...keys])).toEqual([]);
            await page.keyboard.up(key);
        }
    });

    test('CTRL-28: Сброс восстанавливает героя и очищает игровую сцену', async ({ page }) => {
        await page.getByRole('button', { name: 'Мумия', exact: true }).click();
        await page.keyboard.press('z');
        await page.keyboard.down('ArrowRight');
        expect((await advance(page, 58)).x).toBeGreaterThan(100);
        expect(await page.evaluate(() => [enemies.length, shots.length, fx.length, keys.size]))
            .toEqual([1, 1, 1, 1]);
        await page.getByRole('button', { name: 'Сброс', exact: true }).click();
        expect(await state(page)).toEqual(start);
        expect(await page.evaluate(() => [enemies.length, shots.length, fx.length, keys.size, enabled]))
            .toEqual([0, 0, 0, 0, true]);
        await expect(page.getByRole('status')).toHaveText('Герой готов');
        await expect(page.getByRole('button', { name: 'Мумия', exact: true })).not.toHaveClass(/active/);
        await page.keyboard.up('ArrowRight');
    });
});

test('CTRL-29: игровой цикл обрабатывает ввод без ошибок браузера', async ({ page }) => {
    const exceptions = [];
    const errors = [];
    page.on('pageerror', error => exceptions.push(error.message));
    page.on('console', message => {
        if (message.type() === 'error') errors.push(message.text());
    });
    await loadGame(page, { manual: false });
    await page.keyboard.down('ArrowLeft');
    try {
        await expect.poll(async () => (await state(page)).x).toBeLessThan(97);
    } finally {
        await page.keyboard.up('ArrowLeft');
    }
    await expect.poll(async () => (await state(page)).pose).toBe('idle');
    await page.keyboard.press('ArrowUp');
    await expect.poll(async () => (await state(page)).y).toBeLessThan(340);
    await expect.poll(async () => (await state(page)).y).toBe(350);
    await page.keyboard.down('ArrowDown');
    try {
        await expect.poll(async () => (await state(page)).pose).toBe('crouch');
    } finally {
        await page.keyboard.up('ArrowDown');
    }
    await expect.poll(async () => (await state(page)).pose).toBe('idle');
    expect(exceptions).toEqual([]);
    expect(errors).toEqual([]);
});

test('CTRL-30: контексты не разделяют координаты и нажатые клавиши', async ({ page, browser, baseURL }) => {
    await loadGame(page);
    expect(await state(page)).toEqual(start);
    await page.keyboard.down('ArrowRight');
    const changed = await advance(page, 20);
    expect(changed.x).toBeCloseTo(129, 8);

    const other = await browser.newContext({ baseURL });
    try {
        const second = await other.newPage();
        await loadGame(second);
        expect(await state(second)).toEqual(start);
        expect(await second.evaluate(() => [...keys])).toEqual([]);
        await second.keyboard.down('ArrowLeft');
        expect((await advance(second, 10)).x).toBeCloseTo(85.5, 8);
        await second.keyboard.up('ArrowLeft');
        expect(await state(page)).toEqual(changed);
        expect(await page.evaluate(() => [...keys])).toEqual(['ArrowRight']);
    } finally {
        await other.close();
        await page.keyboard.up('ArrowRight');
    }
});
