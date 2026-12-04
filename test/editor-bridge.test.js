import {describe, expect, it} from 'vitest';
import {
    BRIDGE_VERSION, EDITOR_BRIDGE_VERSION, MAX_TITLE_LENGTH, NS, isValidEvent, isValidSnapshot, makeMessage, validateRequest
} from '../src/bridge.js';
import {BLOCKED_MODALS, BUILTIN_EXTENSIONS, EDITOR_LIBRARY_EXTENSIONS, isBlockedAction} from '../src/policy.js';
import {blocksSnapshot, scriptOpcodes} from '../src/snapshot.js';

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

describe('bridge v2 events (editor)', () => {
    const snap = [{target: 'Stage', isStage: true, scripts: []}, {target: 'Mi', isStage: false, scripts: [['event_whenflagclicked']]}];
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
        expect(isValidEvent(ev('blocksSnapshot', {targets: snap}))).toBe(false);
        expect(isValidEvent({...ev('projectChanged'), v: '2'})).toBe(false);
    });
    it('v1 (player) envelopes never carry editor events', () => {
        for (const t of ['project', 'projectChanged', 'blocksSnapshot']) expect(isValidEvent(makeMessage(t, undefined))).toBe(false);
        expect(isValidEvent(makeMessage('ready', {bridgeVersion: 1, locale: 'vi'}))).toBe(true);
    });
    it('isValidSnapshot checks every level', () => {
        expect(isValidSnapshot([])).toBe(true);
        expect(isValidSnapshot([{target: 'Mi', isStage: false, scripts: [[1]]}])).toBe(false);
        expect(isValidSnapshot([{target: 'Mi', isStage: 'no', scripts: []}])).toBe(false);
        expect(isValidSnapshot([{target: 'Mi', isStage: false, scripts: 'x'}])).toBe(false);
    });
});

// VM-shaped blocks: inputs are {name, block, shadow}.
const blk = (id, opcode, {next = null, parent = null, top = false, shadow = false, inputs = {}} = {}) =>
    [id, {id, opcode, next, parent, topLevel: top, shadow, inputs, fields: {}}];
const sub = block => ({name: 'SUBSTACK', block, shadow: null});
const sub2 = block => ({name: 'SUBSTACK2', block, shadow: null});

describe('blocksSnapshot DFS (same order as the spike)', () => {
    // when flag clicked; forever { if <> then { move (10) } else { say } ; bounce }; stop
    const blocks = Object.fromEntries([
        blk('flag', 'event_whenflagclicked', {next: 'forever', top: true}),
        blk('forever', 'control_forever', {parent: 'flag', inputs: {SUBSTACK: sub('ifelse')}}),
        blk('ifelse', 'control_if_else', {next: 'bounce', parent: 'forever', inputs: {
            CONDITION: {name: 'CONDITION', block: 'touch', shadow: null}, SUBSTACK: sub('move'), SUBSTACK2: sub2('say')
        }}),
        blk('touch', 'sensing_touchingobject', {parent: 'ifelse'}),
        blk('move', 'motion_movesteps', {parent: 'ifelse', inputs: {STEPS: {name: 'STEPS', block: 'num', shadow: 'num'}}}),
        blk('num', 'math_number', {parent: 'move', shadow: true}),
        blk('say', 'looks_say', {parent: 'ifelse'}),
        blk('bounce', 'motion_ifonedgebounce', {parent: 'ifelse'}),
        blk('loose', 'motion_turnright', {top: true}),
        blk('shadowTop', 'math_number', {top: true, shadow: true})
    ]);

    it('walks block, SUBSTACK, SUBSTACK2, then next; skips reporters in other inputs and shadows', () => {
        expect(scriptOpcodes(blocks, 'flag')).toEqual([
            'event_whenflagclicked', 'control_forever', 'control_if_else', 'motion_movesteps', 'looks_say', 'motion_ifonedgebounce'
        ]);
    });
    it('one script per top-level non-shadow block, per original target', () => {
        expect(blocksSnapshot([{name: 'Stage', isStage: true, blocks: {}}, {name: 'Mi', isStage: false, blocks}])).toEqual([
            {target: 'Stage', isStage: true, scripts: []},
            {target: 'Mi', isStage: false, scripts: [
                ['event_whenflagclicked', 'control_forever', 'control_if_else', 'motion_movesteps', 'looks_say', 'motion_ifonedgebounce'],
                ['motion_turnright']
            ]}
        ]);
    });
    it('a shadow in a chain ends the chain, as in the spike', () => {
        const b = Object.fromEntries([
            blk('a', 'event_whenflagclicked', {next: 's', top: true}),
            blk('s', 'math_number', {next: 'c', shadow: true}),
            blk('c', 'motion_movesteps')
        ]);
        expect(scriptOpcodes(b, 'a')).toEqual(['event_whenflagclicked']);
    });
    it('reads project.json style inputs ([type, id]) too', () => {
        const b = {
            f: {opcode: 'control_forever', next: null, topLevel: true, shadow: false, inputs: {SUBSTACK: [2, 'm']}},
            m: {opcode: 'motion_movesteps', next: null, topLevel: false, shadow: false, inputs: {STEPS: [1, [4, '10']]}}
        };
        expect(blocksSnapshot([{name: 'Mi', isStage: false, blocks: b}])[0].scripts).toEqual([['control_forever', 'motion_movesteps']]);
    });
    it('survives cycles, dangling ids, prototype keys and deep nesting', () => {
        const cyc = Object.fromEntries([
            blk('a', 'event_whenflagclicked', {next: 'b', top: true}),
            blk('b', 'control_forever', {next: 'a', inputs: {SUBSTACK: sub('b'), SUBSTACK2: sub2('missing')}})
        ]);
        expect(scriptOpcodes(cyc, 'a')).toEqual(['event_whenflagclicked', 'control_forever']);
        expect(scriptOpcodes({}, '__proto__')).toEqual([]);
        const deep = {};
        const n = 50000;
        for (let i = 0; i < n; i++) {
            deep[`c${i}`] = {opcode: 'control_repeat', next: null, topLevel: i === 0, shadow: false, inputs: i + 1 < n ? {SUBSTACK: sub(`c${i + 1}`)} : {}};
        }
        expect(scriptOpcodes(deep, 'c0')).toHaveLength(n);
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
