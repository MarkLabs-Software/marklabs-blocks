import {describe, expect, it} from 'vitest';
import {
    BRIDGE_VERSION, EDITOR_BRIDGE_VERSION, MAX_TITLE_LENGTH, NS, isValidEvent, isValidSnapshot, makeMessage, validateRequest
} from '../src/bridge.js';
import {BLOCKED_MODALS, BUILTIN_EXTENSIONS, EDITOR_LIBRARY_EXTENSIONS, isBlockedAction} from '../src/policy.js';

const V = EDITOR_BRIDGE_VERSION;
const zipBuf = () => {
    const b = new Uint8Array(64);
    b.set([0x50, 0x4b, 0x03, 0x04]);
    return b.buffer;
};
const req = (type, payload, id = 'r1', v = V) => ({ns: NS, v, type, id, ...(payload === undefined ? {} : {payload})});
const ev = (type, payload, id) => makeMessage(type, payload, id, V);

describe('bridge v2 requests (editor)', () => {
    it('accepts every v1 request plus getProject and setTitle', () => {
        expect(validateRequest(req('loadProject', zipBuf()), V).ok).toBe(true);
        for (const t of ['start', 'stop', 'ping', 'getProject']) expect(validateRequest(req(t), V)).toMatchObject({ok: true, msg: {type: t, id: 'r1'}});
        expect(validateRequest(req('setLocale', 'vi'), V).ok).toBe(true);
        expect(validateRequest(req('setTitle', 'Mi nhặt sao'), V)).toMatchObject({ok: true, msg: {payload: 'Mi nhặt sao'}});
        expect(validateRequest(req('setTitle', ''), V).ok).toBe(true);
    });
    it('the editor refuses v1 envelopes and the player refuses v2 ones (ids kept for the reply)', () => {
        expect(validateRequest(req('ping', undefined, 'a', BRIDGE_VERSION), V)).toMatchObject({ok: false, id: 'a'});
        expect(validateRequest(req('ping'), BRIDGE_VERSION)).toMatchObject({ok: false, id: 'r1'});
        expect(validateRequest(req('getProject', undefined, 'r1', BRIDGE_VERSION), BRIDGE_VERSION).ok).toBe(false);
        for (const v of ['2', 2.5, 3, null]) expect(validateRequest({...req('ping'), v}, V).ok).toBe(false);
    });
    it('rejects unknown types, events and prototype keys', () => {
        for (const t of ['eval', 'ready', 'project', 'projectChanged', 'blocksSnapshot', 'getSnapshot', '__proto__', 'constructor']) {
            expect(validateRequest(req(t), V).ok).toBe(false);
        }
    });
    it('validates setTitle payloads', () => {
        expect(validateRequest(req('setTitle', 'x'.repeat(MAX_TITLE_LENGTH)), V).ok).toBe(true);
        for (const p of ['x'.repeat(MAX_TITLE_LENGTH + 1), 'a\nb', 'a\u0000', 'a\u2028', 42, null, undefined, ['t'], {}]) {
            expect(validateRequest(req('setTitle', p), V)).toMatchObject({ok: false, id: 'r1'});
        }
    });
    it('getProject takes no payload; loadProject checks stay the same', () => {
        expect(validateRequest(req('getProject', {}), V)).toMatchObject({ok: false, id: 'r1'});
        expect(validateRequest(req('loadProject', new ArrayBuffer(4)), V).ok).toBe(false);
        expect(validateRequest(req('loadProject', 'PK'), V).ok).toBe(false);
    });
    it('needs a valid request id', () => {
        for (const id of [undefined, '', 'a b', 'x'.repeat(65)]) {
            expect(validateRequest({ns: NS, v: V, type: 'getProject', id}, V)).toEqual({ok: false, error: expect.any(String)});
        }
    });
});

describe('editor loadProject view', () => {
    const view = {
        initialTarget: {kind: 'stage'},
        tray: {
            stage: {blocks: ['looks_nextbackdrop', 'event_whenflagclicked'], categories: ['control']},
            sprite: {categories: ['variables', 'myBlocks']}
        },
        showAllToggle: 'afterFirstRun'
    };
    const load = value => validateRequest({...req('loadProject', zipBuf()), view: value}, V);

    it('keeps the old request, transferable and ready shape; view is optional and separate', () => {
        const payload = zipBuf();
        const old = req('loadProject', payload);
        expect(validateRequest(old, V)).toStrictEqual({ok: true, msg: {type: 'loadProject', id: 'r1', payload}});
        const next = validateRequest({...old, view}, V);
        expect(next.msg.payload).toBe(payload);
        expect(next.msg.view).toEqual(view);
        expect(validateRequest(req('loadProject', {sb3: payload, view}), V).ok).toBe(false);
        expect(ev('ready', {bridgeVersion: 2, mode: 'editor', locale: 'vi'})).toEqual({
            ns: NS, v: 2, type: 'ready', payload: {bridgeVersion: 2, mode: 'editor', locale: 'vi'}
        });
    });
    it('accepts independent options, partial trays and the protocol limits', () => {
        for (const showAllToggle of ['always', 'afterFirstRun', 'never']) {
            expect(load({showAllToggle}).ok).toBe(true);
        }
        expect(load({initialTarget: {kind: 'sprite', name: 'Ế'.repeat(100)}}).ok).toBe(true);
        expect(load({tray: {sprite: {blocks: ['motion_movesteps']}}}).ok).toBe(true);
        const categories = ['motion', 'looks', 'sound', 'events', 'control', 'sensing', 'operators', 'variables', 'myBlocks'];
        expect(load({tray: {stage: {categories}}}).ok).toBe(true);
    });
    it('rejects extra keys, misplaced view, and invalid values even when the rest is valid', () => {
        for (const data of [
            {...req('loadProject', zipBuf()), view, xml: '<xml/>'},
            {...req('loadProject', zipBuf(), 'p', BRIDGE_VERSION), view},
            {...req('start'), view}, {...req('setLocale', 'vi'), view}, {...req('getProject'), view}
        ]) expect(validateRequest(data, data.v)).toMatchObject({ok: false, id: data.id});
        for (const invalid of [
            null, undefined, [], {}, 'stage', new Date(), {...view, extra: true},
            {...view, showAllToggle: true}, {showAllToggle: 'later'}, {showAllToggle: undefined},
            {initialTarget: {kind: 'stage', name: 'Stage'}}, {initialTarget: {kind: 'sprite'}},
            {initialTarget: {kind: 'other'}}, {initialTarget: {kind: 'sprite', name: 'Mi', id: '1'}},
            {tray: {}}, {tray: {stage: {}}}, {tray: {sprite: null}}, {tray: {...view.tray, other: {}}},
            {tray: {stage: {...view.tray.stage, ['__proto__']: {}}}},
            {tray: {stage: {...view.tray.stage, xml: '<xml/>'}}}
        ]) expect(load(invalid)).toMatchObject({ok: false, id: 'r1'});
    });
    it('requires a bounded, nonblank plain-text sprite name', () => {
        for (const name of [
            1, '', '   ', 'x'.repeat(101), 'Mi\n', 'a\u0000', 'a\u0085', 'a\u2029',
            '<xml/>', '<b>Mi</b>', 'https://example.org', 'javascript:alert(1)', 'alert(1)'
        ]) expect(load({initialTarget: {kind: 'sprite', name}}).ok).toBe(false);
    });
    it('accepts only dense, unique lists of known static blocks and whole categories', () => {
        const blocks = `motion_movesteps motion_turnright motion_turnleft motion_goto motion_gotoxy
            motion_glideto motion_glidesecstoxy motion_pointindirection motion_pointtowards motion_changexby
            motion_setx motion_changeyby motion_sety motion_ifonedgebounce motion_setrotationstyle
            motion_xposition motion_yposition motion_direction looks_say looks_show looks_hide looks_size
            looks_nextcostume looks_nextbackdrop looks_think sound_play event_broadcast control_stop
            operator_join sensing_answer event_whenflagclicked control_wait`.split(/\s+/);
        expect(blocks).toHaveLength(32);
        expect(load({tray: {sprite: {blocks}}}).ok).toBe(true);
        for (const stage of [
            {blocks: [...blocks, 'control_if']}, {blocks: []}, {blocks: 'control_wait'},
            {blocks: ['control_wait', 'control_wait']}, {blocks: Array(1)}, {blocks: ['motion_fake']},
            {blocks: ['procedures_call']}, {blocks: ['data_variable']}, {blocks: ['math_number']},
            {blocks: ['pen_clear']}, {blocks: ['<block/>']}, {blocks: ['__proto__']},
            {categories: []}, {categories: ['events', 'events']}, {categories: ['VARIABLE']},
            {categories: ['pen']}, {categories: [1]}, {categories: ['motion'], blocks: undefined}
        ]) expect(load({tray: {stage}})).toMatchObject({ok: false, id: 'r1'});
    });
});

describe('bridge v2 events (editor)', () => {
    const snap = {
        targets: [{name: 'Stage', isStage: true, variables: []}, {name: 'Mi', isStage: false, variables: ['điểm']}],
        blocks: [{
            id: 'a', target: 'Mi', opcode: 'event_whenflagclicked', parent: null, next: null, topLevel: true,
            inputs: {}, fields: {}, substack: null, substack2: null
        }],
        ranGreenFlag: false
    };
    it('accepts the editor events', () => {
        expect(isValidEvent(ev('ready', {bridgeVersion: 2, mode: 'editor', locale: 'vi'}))).toBe(true);
        expect(isValidEvent(ev('project', {ok: true, sb3: zipBuf()}, 'h1'))).toBe(true);
        expect(isValidEvent(ev('project', {ok: false, error: 'busy'}, 'h1'))).toBe(true);
        expect(isValidEvent(ev('projectChanged'))).toBe(true);
        expect(isValidEvent(ev('blocksSnapshot', snap))).toBe(true);
        expect(isValidEvent(ev('loaded', {ok: true}, 'h2'))).toBe(true);
        expect(isValidEvent(ev('ack', {ok: true}, 'h3'))).toBe(true);
        expect(isValidEvent(ev('error', {code: 'bad_message', message: 'x'}))).toBe(true);
    });
    it('rejects malformed editor events', () => {
        expect(isValidEvent(ev('ready', {bridgeVersion: 2, locale: 'vi'}))).toBe(false); // mode missing
        expect(isValidEvent(ev('ready', {bridgeVersion: 1, mode: 'editor', locale: 'vi'}))).toBe(false);
        expect(isValidEvent(ev('project', {ok: true}))).toBe(false);
        expect(isValidEvent(ev('project', {ok: true, sb3: new Uint8Array(4)}))).toBe(false);
        expect(isValidEvent(ev('projectChanged', {}))).toBe(false);
        expect(isValidEvent(ev('blocksSnapshot', {targets: snap.targets}))).toBe(false);
        expect(isValidEvent(ev('blocksSnapshot', [{target: 'Mi', isStage: false, scripts: []}]))).toBe(false); // the v1 spike shape
        expect(isValidEvent({...ev('projectChanged'), v: '2'})).toBe(false);
    });
    it('v1 (player) envelopes never carry editor events', () => {
        for (const t of ['project', 'projectChanged', 'blocksSnapshot']) expect(isValidEvent(makeMessage(t, undefined))).toBe(false);
        expect(isValidEvent(makeMessage('ready', {bridgeVersion: 1, locale: 'vi'}))).toBe(true);
    });
});

describe('editor policy', () => {
    it('blocks library, tutorial, telemetry and Scratch Link modals, keeps the rest', () => {
        for (const modal of BLOCKED_MODALS) expect(isBlockedAction({type: 'scratch-gui/modals/OPEN_MODAL', modal})).toBe(true);
        for (const modal of ['extensionLibrary', 'loadingProject']) expect(isBlockedAction({type: 'scratch-gui/modals/OPEN_MODAL', modal})).toBe(false);
        expect(isBlockedAction({type: 'scratch-gui/modals/CLOSE_MODAL', modal: 'spriteLibrary'})).toBe(false);
        expect(isBlockedAction({type: 'scratch-gui/cards/ACTIVATE_DECK', activeDeckId: 'intro-move-sayhello'})).toBe(true);
        expect(isBlockedAction({type: 'projectTitle/SET_PROJECT_TITLE', title: 'x'})).toBe(false);
        expect(isBlockedAction(() => {})).toBe(false);
        expect(isBlockedAction(null)).toBe(false);
    });
    it('library extensions are a subset of the builtins, without devices, camera or servers', () => {
        for (const id of EDITOR_LIBRARY_EXTENSIONS) expect(BUILTIN_EXTENSIONS).toContain(id);
        for (const id of ['faceSensing', 'videoSensing', 'text2speech', 'translate', 'microbit', 'ev3', 'wedo2', 'boost', 'gdxfor']) {
            expect(EDITOR_LIBRARY_EXTENSIONS).not.toContain(id);
        }
        expect(BUILTIN_EXTENSIONS).not.toContain('faceSensing');
    });
});
