// Needs a dev build: `npm run fetch-gui && npm run build:dev && npm run test:e2e`.
import {expect, test} from '@playwright/test';

const PLAYER = 'http://127.0.0.1:4173';
const HOST = 'http://localhost:5173';
const OWN_ORIGINS = new Set([PLAYER, HOST, 'http://localhost:5174', 'http://127.0.0.1:5175']);

const status = page => page.evaluate(() => window.hostTest.status);
const result = page => page.evaluate(() => window.hostTest.result);
const events = page => page.evaluate(() => window.hostTest.events);

// Every request of every frame in the context, plus failures (CSP-blocked loads show up here).
const recordRequests = context => {
    const log = [];
    context.on('request', r => log.push(r.url()));
    context.on('requestfailed', r => log.push(r.url()));
    return () => log.filter(u => !u.startsWith('data:') && !u.startsWith('blob:') && !OWN_ORIGINS.has(new URL(u).origin));
};

test('bridge round trip: ready, loaded ok, start -> projectRunning, no foreign requests', async ({page, context}) => {
    const foreign = recordRequests(context);
    const consoleErrors = [];
    page.on('console', m => { if (m.type() === 'error') consoleErrors.push(m.text()); });

    await page.goto(`${HOST}/host-test.html`);
    await expect.poll(() => status(page), {timeout: 90_000, message: 'host-test autotest'}).toMatch(/^(loaded|failed)$/);
    const r = await result(page);
    expect(r.error, JSON.stringify(r)).toBeUndefined();
    expect(r.ready).toEqual({bridgeVersion: 1, locale: 'vi'});
    expect(r.loaded).toEqual({ok: true});
    expect(r.locale).toEqual({ok: true});

    await page.click('#start');
    await expect.poll(() => status(page), {timeout: 15_000}).toBe('running');
    expect((await result(page)).startAck).toEqual({ok: true});

    await page.click('#stop');
    await expect.poll(() => status(page), {timeout: 15_000}).toBe('stopped');

    // Player-only chrome: stage + green flag + stop + fullscreen; no menu bar, no Scratch links.
    const frame = page.frameLocator('#frame');
    // scratch-gui renders the stage canvas plus a helper canvas, so check the stage is visible.
    await expect(frame.locator('canvas').first()).toBeVisible();
    // Class names match both the button and its icon, so count by accessible role instead.
    await expect(frame.getByRole('button', {name: 'Start project'})).toHaveCount(1);
    await expect(frame.getByRole('button', {name: 'Stop project'})).toHaveCount(1);
    await expect(frame.locator('[class*="menu-bar_menu-bar"]')).toHaveCount(0);
    await expect(frame.locator('a[href*="scratch.mit.edu"]')).toHaveCount(0);
    await expect(frame.locator('img[alt="Scratch"]')).toHaveCount(0);

    const errs = (await events(page)).filter(e => e.type === 'error');
    expect(errs, 'blocked requests / CSP violations reported by the frame').toEqual([]);
    expect(foreign(), 'requests to other origins').toEqual([]);
    test.info().annotations.push({type: 'timing', description: `ready ${r.readyMs} ms, loadProject ${r.loadProjectMs} ms`});
    if (consoleErrors.length) test.info().annotations.push({type: 'console errors', description: consoleErrors.join('\n').slice(0, 2000)});
});

test('the frame ignores a parent origin that is not allowlisted', async ({page}) => {
    // Player copy without CSP, so only the bridge's origin check stands in the way.
    await page.goto('http://localhost:5174/host-test.html?auto=0&frame=http://127.0.0.1:5175/player.html');
    const frame = page.frameLocator('#frame');
    await expect(frame.locator('canvas').first()).toBeVisible({timeout: 60_000});
    const reply = await page.evaluate(() => Promise.race([
        window.hostTest.call('ping').then(() => 'replied'),
        new Promise(r => setTimeout(() => r('silent'), 3000))
    ]));
    expect(reply).toBe('silent');
    expect(await events(page)).toEqual([]);
});

test('CSP frame-ancestors refuses to render inside a non-allowlisted parent', async ({page}) => {
    await page.goto(`http://localhost:5174/host-test.html?auto=0&frame=${PLAYER}/player.html`);
    await page.waitForTimeout(3000);
    await expect(page.frameLocator('#frame').locator('#app')).toHaveCount(0);
    expect(await events(page)).toEqual([]);
});

test('the player sends nothing when opened top-level', async ({page, context}) => {
    const foreign = recordRequests(context);
    await page.goto(`${PLAYER}/player.html`);
    await expect(page.locator('canvas').first()).toBeVisible({timeout: 60_000});
    expect(foreign()).toEqual([]);
});
