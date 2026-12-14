// Needs a dev build: `npm run fetch-gui && npm run build:dev && npm run test:e2e`.
// The dev build exposes window.__mlbEditor = {vm, store} inside the editor frame so the test
// can make an edit through the VM (production builds do not).
import {expect, test} from '@playwright/test';
import {isValidSnapshot} from '../src/bridge.js';
import {MIMI_HEAD_DATA_URI} from '../src/policy.js';
import {checkSb3, fixtureProject, unzip, zip} from '../scripts/lib/sb3.mjs';

const FRAME = 'http://127.0.0.1:4173';
const HOST = 'http://localhost:5173';
const OWN_ORIGINS = new Set([FRAME, HOST, 'http://localhost:5174', 'http://127.0.0.1:5175']);
// Upstream default sprite (Scratch Cat) costume md5s: must never show up.
const CAT_MD5 = ['bcf454acf82e4504149f7ffe07081dbc', '0fb9be3e8397c983338cb71dc84d0b25'];
const FIXTURE_SCRIPT = ['event_whenflagclicked', 'control_forever', 'motion_movesteps', 'motion_ifonedgebounce'];
const NOTICE = 'Tương thích Scratch 3. Dựa trên trình soạn thảo mã nguồn mở Scratch, không phải sản phẩm của Scratch Foundation';

test.use({viewport: {width: 1600, height: 900}});

const status = page => page.evaluate(() => window.hostTest.status);
const result = page => page.evaluate(() => window.hostTest.result);
const events = page => page.evaluate(() => window.hostTest.events);
const opcodesOf = (snapshot, target) => snapshot.blocks.filter(b => b.target === target).map(b => b.opcode);
const ofType = async (page, type) => (await events(page)).filter(e => e.type === type);

const recordRequests = context => {
    const log = [];
    context.on('request', r => log.push(r.url()));
    context.on('requestfailed', r => log.push(r.url()));
    return () => log.filter(u => !u.startsWith('data:') && !u.startsWith('blob:') && !OWN_ORIGINS.has(new URL(u).origin));
};

const editorFrame = page => page.frames().find(f => f.url().startsWith(`${FRAME}/editor`));

const dataSvgText = src => {
    if (!src) return '';
    if (src.startsWith('data:image/svg+xml;base64,')) return Buffer.from(src.split(',', 2)[1], 'base64').toString('utf8');
    if (src.startsWith('data:image/svg+xml,')) return decodeURIComponent(src.split(',', 2)[1]);
    return '';
};

const expectNoUpstreamSpriteIcon = async root => {
    const srcs = await root.locator('img').evaluateAll(imgs => imgs.map(img => img.getAttribute('src') || ''));
    for (const src of srcs) expect(dataSvgText(src)).not.toContain('<title>sprite-library</title>');
};

const createTopBlock = (frame, id) => frame.evaluate(blockId => {
    const {vm} = window.__mlbEditor;
    const mi = vm.runtime.targets.find(t => t.isOriginal && t.getName() === 'Mi');
    mi.blocks.createBlock({
        id: blockId, opcode: 'event_whenkeypressed', next: null, parent: null, inputs: {},
        fields: {KEY_OPTION: {name: 'KEY_OPTION', value: 'space'}}, shadow: false, topLevel: true, x: 300, y: 40
    });
}, id);

test('editor: ready v2, fixture loads, one projectChanged per edit burst, getProject round-trip, no foreign requests, no Scratch branding', async ({page, context}) => {
    const foreign = recordRequests(context);
    await page.goto(`${HOST}/host-test.html?mode=editor`);
    await expect.poll(() => status(page), {timeout: 120_000, message: 'host-test autotest'}).toMatch(/^(loaded|failed)$/);
    const r = await result(page);
    expect(r.error, JSON.stringify(r)).toBeUndefined();
    expect(r.ready).toEqual({bridgeVersion: 2, mode: 'editor', locale: 'vi'});
    expect(r.loaded).toEqual({ok: true});
    expect(r.locale).toEqual({ok: true});
    expect(r.title).toEqual({ok: true});

    // Snapshot after the load: Learn's canonical shape, blocks in DFS order, green flag not pressed yet.
    const afterLoad = (await ofType(page, 'blocksSnapshot')).at(-1).payload;
    expect(isValidSnapshot(afterLoad)).toBe(true);
    expect(afterLoad.targets).toEqual([
        {name: 'Stage', isStage: true, variables: []},
        {name: 'Mi', isStage: false, variables: []}
    ]);
    expect(opcodesOf(afterLoad, 'Stage')).toEqual([]);
    expect(opcodesOf(afterLoad, 'Mi')).toEqual(FIXTURE_SCRIPT);
    expect(afterLoad.ranGreenFlag).toBe(false);

    // Loading never marks the project as changed.
    await page.waitForTimeout(1500);
    expect(await ofType(page, 'projectChanged')).toHaveLength(0);

    // Two edits 200 ms apart are one change after the 800 ms debounce.
    const frame = editorFrame(page);
    await createTopBlock(frame, 'e2e-a');
    await page.waitForTimeout(200);
    await createTopBlock(frame, 'e2e-b');
    await expect.poll(async () => (await ofType(page, 'projectChanged')).length, {timeout: 10_000}).toBe(1);
    await page.waitForTimeout(1500);
    expect(await ofType(page, 'projectChanged')).toHaveLength(1);
    const afterEdit = (await ofType(page, 'blocksSnapshot')).at(-1).payload;
    expect(isValidSnapshot(afterEdit)).toBe(true);
    expect(opcodesOf(afterEdit, 'Mi')).toEqual([...FIXTURE_SCRIPT, 'event_whenkeypressed', 'event_whenkeypressed']);
    expect(afterEdit.blocks.find(b => b.id === 'e2e-a')).toEqual({
        id: 'e2e-a', target: 'Mi', opcode: 'event_whenkeypressed', parent: null, next: null, topLevel: true,
        inputs: {}, fields: {KEY_OPTION: 'space'}, substack: null, substack2: null
    });
    expect(afterEdit.ranGreenFlag).toBe(false);

    // getProject returns a valid .sb3 with the edit; it reloads after a re-zip in Node.
    const got = await page.evaluate(async () => {
        const {payload} = await window.hostTest.call('getProject');
        return payload.ok ? {ok: true, bytes: Array.from(new Uint8Array(payload.sb3))} : payload;
    });
    expect(got.ok, JSON.stringify(got).slice(0, 300)).toBe(true);
    const files = unzip(Uint8Array.from(got.bytes));
    const {project, problems} = checkSb3(files);
    expect(problems).toEqual([]);
    const mi = project.targets.find(t => t.name === 'Mi');
    expect(Object.values(mi.blocks).filter(b => b.opcode === 'event_whenkeypressed')).toHaveLength(2);
    for (const t of project.targets) {
        for (const c of t.costumes) expect(CAT_MD5).not.toContain(c.assetId);
    }
    const rezipped = zip([...files.entries()]);
    const reloaded = await page.evaluate(async bytes => {
        const buf = new Uint8Array(bytes).buffer;
        return (await window.hostTest.call('loadProject', buf, [buf])).payload;
    }, Array.from(rezipped));
    expect(reloaded).toEqual({ok: true});
    await page.waitForTimeout(1500);
    const afterReload = (await ofType(page, 'blocksSnapshot')).at(-1).payload;
    expect(opcodesOf(afterReload, 'Mi')).toEqual(opcodesOf(afterEdit, 'Mi'));
    expect(afterReload.ranGreenFlag).toBe(false);
    expect(await ofType(page, 'projectChanged')).toHaveLength(1);

    // The green flag flips ranGreenFlag in a fresh snapshot (sent when it flips); the next load resets it.
    expect((await page.evaluate(() => window.hostTest.call('start'))).payload).toEqual({ok: true});
    await expect.poll(async () => (await ofType(page, 'blocksSnapshot')).at(-1).payload.ranGreenFlag, {timeout: 10_000}).toBe(true);
    const afterStart = (await ofType(page, 'blocksSnapshot')).at(-1).payload;
    expect(isValidSnapshot(afterStart)).toBe(true);
    expect(opcodesOf(afterStart, 'Mi')).toEqual(opcodesOf(afterEdit, 'Mi'));
    expect((await page.evaluate(() => window.hostTest.call('stop'))).payload).toEqual({ok: true});

    // Chrome: no menu bar, logo, Share, Tutorials or cat; libraries stay closed; footer + source link.
    const f = page.frameLocator('#frame');
    await expect(f.locator('[class*="blocks-wrapper"]').first()).toBeVisible();
    await expect(f.locator('[role="tab"]').first()).toContainText('Khối lệnh');
    const addSpriteMenu = f.locator('[class*="sprite-selector_add-button_"]');
    const addSpriteMainButton = addSpriteMenu.locator('[class*="action-menu_main-button_"]');
    await expect(addSpriteMainButton.locator('img')).toHaveAttribute('src', MIMI_HEAD_DATA_URI);
    await addSpriteMainButton.hover();
    await expect(addSpriteMenu).toHaveClass(/action-menu_expanded_/);
    await expect(addSpriteMenu.locator('[class*="action-menu_more-button_"]').first()).toBeVisible();
    await expectNoUpstreamSpriteIcon(addSpriteMenu);
    await expect(f.locator('[class*="menu-bar_menu-bar"]')).toHaveCount(0);
    await expect(f.locator('[class*="scratch-logo"]')).toHaveCount(0);
    await expect(f.locator('img[alt="Scratch"]')).toHaveCount(0);
    await expect(f.locator('.tutorials-button, [class*="share-button"], [class*="community-button"]')).toHaveCount(0);
    await expect(f.locator('a[href*="scratch.mit.edu"]')).toHaveCount(0);
    await expect(f.locator('#mlb-footer')).toContainText(NOTICE);
    const href = await f.getByRole('link', {name: 'Mã nguồn'}).getAttribute('href');
    expect(href).toMatch(/^https:\/\/github\.com\/MarkLabs-Software\/marklabs-blocks(\/tree\/[\w.%-]+)?$/);
    const source = await (await page.request.get(`${FRAME}/source.json`)).json();
    if (source.commit) expect(href).toBe(source.sourceUrl);
    await expect(f.locator('ul[class*="action-menu_more-buttons_"] > li:nth-child(2)').first()).toHaveCSS('display', 'none');
    await f.locator('[class*="sprite-selector_add-button_"] [class*="action-menu_main-button_"]').click();
    await page.waitForTimeout(500);
    await expect(f.locator('[class*="library_library-scroll-grid"]')).toHaveCount(0);
    expect(await frame.evaluate(() => window.__mlbEditor.store.getState().scratchGui.modals.spriteLibrary)).toBe(false);
    const names = await frame.evaluate(() => window.__mlbEditor.vm.runtime.targets.filter(t => t.isOriginal).map(t => t.getName()));
    expect(names).toEqual(['Stage', 'Mi']);

    const errs = (await events(page)).filter(e => e.type === 'error');
    expect(errs, 'blocked requests / CSP violations reported by the frame').toEqual([]);
    expect(foreign(), 'requests to other origins').toEqual([]);
    test.info().annotations.push({type: 'timing', description: `ready ${r.readyMs} ms, loadProject ${r.loadProjectMs} ms`});
});

const challenge = {
    initialTarget: {kind: 'stage'},
    tray: {
        stage: {blocks: ['event_whenflagclicked', 'looks_switchbackdropto', 'looks_nextbackdrop', 'control_wait']},
        sprite: {blocks: ['event_whenflagclicked', 'motion_movesteps', 'looks_show', 'looks_hide', 'control_wait']}
    },
    showAllToggle: 'afterFirstRun'
};
const challengeProject = () => {
    const files = unzip(fixtureProject());
    const {project} = checkSb3(files);
    const stage = project.targets.find(t => t.isStage);
    stage.blocks = {
        start: {opcode: 'event_whenflagclicked', next: 'scene', parent: null, inputs: {}, fields: {},
            shadow: false, topLevel: true, x: 40, y: 40},
        scene: {opcode: 'looks_nextbackdrop', next: null, parent: 'start', inputs: {}, fields: {},
            shadow: false, topLevel: false}
    };
    files.set('project.json', JSON.stringify(project));
    return Array.from(zip([...files.entries()]));
};
const loadChallenge = async (page, view, bytes = challengeProject()) => {
    const reply = await page.evaluate(({bytes, view}) => {
        const buf = new Uint8Array(bytes).buffer;
        return window.hostTest.call('loadProject', buf, [buf], view);
    }, {bytes, view});
    expect(reply).toMatchObject({type: 'loaded', payload: {ok: true}});
};
const openChallenge = async (page, view) => {
    await page.goto(`${HOST}/host-test.html?mode=editor&auto=0`);
    await expect.poll(async () => (await ofType(page, 'ready')).length, {timeout: 90_000}).toBeGreaterThan(0);
    await loadChallenge(page, view);
    return editorFrame(page);
};
const command = async (page, type, payload) => {
    const reply = await page.evaluate(([type, payload]) => window.hostTest.call(type, payload), [type, payload]);
    expect(reply).toMatchObject({type: 'ack', payload: {ok: true}});
};
const selectedTarget = frame => frame.evaluate(() => window.__mlbEditor.vm.editingTarget.getName());
const categories = frame => frame.locator('.blocklyToolboxCategoryLabel');
const flyout = frame => frame.locator('.blocklyFlyout .blocklyBlockCanvas > g[data-id]');
const selectMi = frame => frame.locator('[class*="sprite-selector-item_sprite-selector-item_"]').getByText('Mi', {exact: true}).click();
const selectStage = frame => frame.locator('[class*="stage-selector_stage-selector_"]').click();

test('challenge trays: real categories and flyout track target, tabs, locale, Pen and the next load', async ({page, context}) => {
    const foreign = recordRequests(context);
    const frame = await openChallenge(page, {...challenge, showAllToggle: 'always'});
    const toggle = frame.locator('#mlb-tray-toggle');
    expect(await selectedTarget(frame)).toBe('Stage');
    await expect(categories(frame)).toHaveText(['Hiển thị', 'Sự kiện', 'Điều khiển']);
    await expect(flyout(frame)).toHaveCount(4);
    await expect(flyout(frame).filter({hasText: 'backdrop1'})).toHaveCount(1);
    await expect(toggle).toHaveText('Hiện tất cả khối');

    const invalid = await page.evaluate(async () => {
        const buf = await (await fetch('./fixtures/test.sb3')).arrayBuffer();
        return window.hostTest.call('loadProject', buf, [buf], {initialTarget: {kind: 'stage', extra: true}});
    });
    expect(invalid).toMatchObject({type: 'error', id: expect.any(String), payload: {code: 'bad_message'}});
    expect(await selectedTarget(frame)).toBe('Stage');
    await expect(categories(frame)).toHaveCount(3);
    await expect(toggle).toBeVisible();

    await selectMi(frame);
    await expect(categories(frame)).toHaveText(['Chuyển động', 'Hiển thị', 'Sự kiện', 'Điều khiển']);
    await expect(flyout(frame)).toHaveCount(5);
    await expect(flyout(frame).filter({hasText: '10'})).toHaveCount(1);
    // The currently selected category disappears when switching back to the stage.
    // The category row, not its label, takes the click.
    await frame.locator('.blocklyToolboxCategory').first().click();
    await selectStage(frame);
    await expect(categories(frame)).toHaveText(['Hiển thị', 'Sự kiện', 'Điều khiển']);
    await command(page, 'setLocale', 'en');
    await expect(categories(frame)).toHaveText(['Looks', 'Events', 'Control']);
    await expect(toggle).toHaveText('Show all blocks');
    await frame.getByRole('tab').nth(1).click();
    await frame.getByRole('tab').first().click();
    await expect(flyout(frame)).toHaveCount(4);
    await expect(categories(frame)).toHaveText(['Looks', 'Events', 'Control']);
    await toggle.click();
    await expect(categories(frame)).toHaveCount(9);
    await toggle.click();
    await expect(categories(frame)).toHaveCount(3);
    await page.waitForTimeout(1100);
    expect(await ofType(page, 'projectChanged')).toHaveLength(0);

    await selectMi(frame);
    await expect(categories(frame)).toHaveText(['Motion', 'Looks', 'Events', 'Control']);
    await frame.getByRole('button', {name: 'Add Extension', exact: true}).click();
    await frame.locator('button#pen').click();
    await expect(categories(frame)).toHaveCount(10);
    await expect(categories(frame).last()).toHaveText('Pen');
    await expect(toggle).toHaveText('Show fewer blocks');
    await toggle.click();
    await expect(categories(frame)).toHaveText(['Motion', 'Looks', 'Events', 'Control']);
    await command(page, 'setLocale', 'vi');
    await expect(categories(frame)).toHaveText(['Chuyển động', 'Hiển thị', 'Sự kiện', 'Điều khiển']);
    await expect(flyout(frame)).toHaveCount(5);
    await toggle.click();
    await expect(categories(frame)).toHaveCount(10);
    await expect(toggle).toHaveText('Thu gọn');
    await toggle.click();
    await expect(categories(frame)).toHaveCount(4);

    await loadChallenge(page, {tray: {sprite: {categories: ['events']}}, showAllToggle: 'never'});
    await expect(categories(frame)).toHaveText(['Sự kiện']);
    await expect(toggle).toBeHidden();
    await loadChallenge(page); // old parent: no view, full toolbox and default target
    expect(await selectedTarget(frame)).toBe('Mi');
    // The VM can retain Pen across loads; all nine core categories must be back.
    await expect.poll(() => categories(frame).count()).toBeGreaterThanOrEqual(9);
    await expect(categories(frame).first()).toHaveText('Chuyển động');
    await expect(toggle).toBeHidden();
    expect((await ofType(page, 'error')).map(e => e.payload)).toEqual([invalid.payload]);
    expect(foreign()).toEqual([]);
});

test('challenge draft: drag a real block, run to unlock show-all, save and reopen on Stage', async ({page, context}) => {
    const foreign = recordRequests(context);
    const frame = await openChallenge(page, challenge);
    const toggle = frame.locator('#mlb-tray-toggle');
    await expect(toggle).toBeHidden();
    const snapshot = async () => (await ofType(page, 'blocksSnapshot')).at(-1).payload;
    const stageScript = ['event_whenflagclicked', 'looks_nextbackdrop'];
    expect(opcodesOf(await snapshot(), 'Stage')).toEqual(stageScript);
    await selectMi(frame);
    await command(page, 'setLocale', 'en');
    await expect(categories(frame)).toHaveText(['Motion', 'Looks', 'Events', 'Control']);
    await expect(toggle).toBeHidden();
    const move = flyout(frame).filter({hasText: /move/i});
    await expect(move).toContainText('10');
    const from = await move.boundingBox();
    const workspace = await frame.locator('.blocklyMainBackground').boundingBox();
    // Grab the body, not the editable number. Drop as a new stack away from Mi's script.
    await page.mouse.move(from.x + 10, from.y + from.height / 2);
    await page.mouse.down();
    await page.mouse.move(from.x + from.width + 25, from.y + from.height / 2, {steps: 12});
    await page.mouse.move(workspace.x + workspace.width - 170, workspace.y + workspace.height / 2, {steps: 18});
    await page.mouse.up();
    await expect.poll(async () => opcodesOf(await snapshot(), 'Mi'), {timeout: 10_000})
        .toEqual([...FIXTURE_SCRIPT, 'motion_movesteps']);
    expect((await snapshot()).blocks.find(b => b.topLevel && b.opcode === 'motion_movesteps').fields.NUM).toBe('10');
    await expect(toggle).toBeHidden();
    await command(page, 'start');
    await expect.poll(async () => (await snapshot()).ranGreenFlag).toBe(true);
    await expect(toggle).toBeVisible();
    await command(page, 'stop');
    await toggle.click();
    await expect(categories(frame)).toHaveCount(9);
    await toggle.click();
    await expect(flyout(frame)).toHaveCount(5);
    expect(await selectedTarget(frame)).toBe('Mi');
    const draft = await page.evaluate(async () => {
        const {payload} = await window.hostTest.call('getProject');
        if (!payload.ok) throw new Error(payload.error);
        return Array.from(new Uint8Array(payload.sb3));
    });
    const {project, problems} = checkSb3(unzip(Uint8Array.from(draft)));
    expect(problems).toEqual([]);
    expect(Object.values(project.targets.find(t => t.name === 'Mi').blocks)
        .filter(b => b.opcode === 'motion_movesteps')).toHaveLength(2);
    await loadChallenge(page, challenge, draft);
    expect(await selectedTarget(frame)).toBe('Stage');
    await expect(categories(frame)).toHaveText(['Looks', 'Events', 'Control']);
    await expect(toggle).toBeHidden();
    const reopened = await snapshot();
    expect(reopened.ranGreenFlag).toBe(false);
    expect(opcodesOf(reopened, 'Stage')).toEqual(stageScript);
    expect(opcodesOf(reopened, 'Mi')).toEqual([...FIXTURE_SCRIPT, 'motion_movesteps']);
    expect(await ofType(page, 'error')).toEqual([]);
    expect(foreign()).toEqual([]);
});

test('editor opened top-level: blank stage only (no cat), Vietnamese, no foreign requests', async ({page, context}) => {
    const foreign = recordRequests(context);
    await page.goto(`${FRAME}/editor`);
    await expect(page.locator('[class*="blocks-wrapper"]').first()).toBeVisible({timeout: 90_000});
    await expect(page.locator('html')).toHaveAttribute('lang', 'vi');
    await expect(page.locator('[role="tab"]').first()).toContainText('Khối lệnh');
    await expect(page.locator('[class*="sprite-selector_add-button_"] [class*="action-menu_main-button_"] img'))
        .toHaveAttribute('src', MIMI_HEAD_DATA_URI);
    await expectNoUpstreamSpriteIcon(page);
    // No parent, so no bridge; dev builds still expose the VM for this check.
    await expect.poll(() => page.evaluate(() => Boolean(window.__mlbEditor)), {timeout: 30_000}).toBe(true);
    const targets = await page.evaluate(() => window.__mlbEditor.vm.runtime.targets.map(t => ({
        name: t.getName(), isStage: t.isStage, costumes: t.getCostumes().map(c => c.assetId)
    })));
    expect(targets).toEqual([{name: 'Stage', isStage: true, costumes: ['ff3f2e0196df3c7d286c4c13e441b003']}]);
    expect(await page.evaluate(() => window.__mlbBlocked)).toEqual([]);
    expect(foreign()).toEqual([]);
});

test('editor opened top-level in English keeps the upstream Code tab label', async ({page}) => {
    await page.goto(`${FRAME}/editor?locale=en`);
    await expect(page.locator('[class*="blocks-wrapper"]').first()).toBeVisible({timeout: 90_000});
    await expect(page.locator('html')).toHaveAttribute('lang', 'en');
    await expect(page.locator('[role="tab"]').first()).toContainText('Code');
    await expect(page.locator('[role="tab"]').first()).not.toContainText('Khối lệnh');
});

test('the editor ignores a parent origin that is not allowlisted', async ({page}) => {
    // Editor copy without CSP, so only the bridge's origin check stands in the way.
    await page.goto('http://localhost:5174/host-test.html?mode=editor&auto=0&frame=http://127.0.0.1:5175/editor');
    await expect(page.frameLocator('#frame').locator('[class*="blocks-wrapper"]').first()).toBeVisible({timeout: 90_000});
    const reply = await page.evaluate(() => Promise.race([
        window.hostTest.call('ping').then(() => 'replied'),
        new Promise(r => setTimeout(() => r('silent'), 3000))
    ]));
    expect(reply).toBe('silent');
    expect(await events(page)).toEqual([]);
});

test('CSP frame-ancestors keeps the editor out of a non-allowlisted parent', async ({page}) => {
    await page.goto(`http://localhost:5174/host-test.html?mode=editor&auto=0&frame=${FRAME}/editor`);
    await page.waitForTimeout(3000);
    await expect(page.frameLocator('#frame').locator('#app')).toHaveCount(0);
    expect(await events(page)).toEqual([]);
});

test('/editor is served with connect-src \'self\' and no cookies', async ({request}) => {
    const res = await request.get(`${FRAME}/editor`);
    expect(res.status()).toBe(200);
    const h = res.headers();
    expect(h['content-security-policy']).toContain("connect-src 'self';");
    expect(h['content-security-policy']).toContain('frame-ancestors https://learn-web-dsc.pages.dev https://main.learn-web-dsc.pages.dev http://localhost:5173');
    expect(h['set-cookie']).toBeUndefined();
});
