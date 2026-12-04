// marklabs-blocks bridge protocol (pure functions, shared by the frames, host-test and tests).
//
// Every message is a plain object {ns: 'marklabs-blocks', v, type, id?, payload?}.
// v1 = player (player.html), v2 = editor (editor.html). A frame only accepts its own version.
//
// v1 parent -> frame (requests, `id` required):
//   loadProject  payload: ArrayBuffer (.sb3 zip, <= MAX_PROJECT_BYTES)   reply: loaded
//   start        (green flag)                                            reply: ack
//   stop                                                                 reply: ack
//   setLocale    payload: one of SUPPORTED_LOCALES                       reply: ack
//   ping         (asks the frame to repeat `ready` if it is ready)       reply: ready
// v1 frame -> parent (events, `id` set when replying to a request):
//   ready           payload: {bridgeVersion: 1, locale}
//   loaded          payload: {ok: true} | {ok: false, error}
//   projectRunning  payload: {running: boolean}
//   ack             payload: {ok: true} | {ok: false, error}
//   error           payload: {code, message}
//
// v2 (editor) = every v1 request and event, plus:
//   getProject   parent -> frame                                      reply: project
//   setTitle     parent -> frame, payload: string <= MAX_TITLE_LENGTH reply: ack
//   ready           payload: {bridgeVersion: 2, mode: 'editor', locale}
//   project         payload: {ok: true, sb3: ArrayBuffer} | {ok: false, error}
//   projectChanged  no payload (debounced, never sent while a project is loading)
//   blocksSnapshot  payload: {targets, blocks, ranGreenFlag}, Learn's contract (see snapshot.js, isValidSnapshot)

export const NS = 'marklabs-blocks';
export const BRIDGE_VERSION = 1;
export const EDITOR_BRIDGE_VERSION = 2;
export const MAX_PROJECT_BYTES = 20 * 1024 * 1024;
export const MAX_TITLE_LENGTH = 100;
export const SUPPORTED_LOCALES = Object.freeze(['vi', 'en']);
export const REQUEST_TYPES = Object.freeze(['loadProject', 'start', 'stop', 'setLocale', 'ping']);
export const EVENT_TYPES = Object.freeze(['ready', 'loaded', 'projectRunning', 'ack', 'error']);
export const EDITOR_REQUEST_TYPES = Object.freeze([...REQUEST_TYPES, 'getProject', 'setTitle']);
export const EDITOR_EVENT_TYPES = Object.freeze([...EVENT_TYPES, 'project', 'projectChanged', 'blocksSnapshot']);
export const ERROR_CODES = Object.freeze([
    'bad_message', 'not_ready', 'busy', 'load_failed', 'blocked_request', 'csp_violation', 'internal'
]);

// Maps, not objects: `v: '1'` (a string) must not match version 1.
const REQUESTS = new Map([[BRIDGE_VERSION, REQUEST_TYPES], [EDITOR_BRIDGE_VERSION, EDITOR_REQUEST_TYPES]]);
const EVENTS = new Map([[BRIDGE_VERSION, EVENT_TYPES], [EDITOR_BRIDGE_VERSION, EDITOR_EVENT_TYPES]]);

const ID_RE = /^[A-Za-z0-9_-]{1,64}$/;
// eslint-disable-next-line no-control-regex
const CONTROL_RE = /[\u0000-\u001f\u007f-\u009f\u2028\u2029]/;

const isPlainObject = v => v !== null && typeof v === 'object' && !Array.isArray(v) &&
    (Object.getPrototypeOf(v) === Object.prototype || Object.getPrototypeOf(v) === null);

// ArrayBuffers cloned by postMessage come from the receiving realm, but tests and
// other realms may hand us a foreign one, so check the tag instead of instanceof.
const isArrayBuffer = v => Object.prototype.toString.call(v) === '[object ArrayBuffer]';

const isZip = buf => {
    if (buf.byteLength < 4) return false;
    const b = new Uint8Array(buf, 0, 4);
    return b[0] === 0x50 && b[1] === 0x4b && b[2] === 0x03 && b[3] === 0x04;
};

/**
 * Exact-match origin check. Only origins from the build-time allowlist are accepted;
 * the opaque origin "null" and anything that is not a string are rejected.
 * @param {unknown} origin MessageEvent.origin
 * @param {readonly string[]} allowed allowlist from config.js
 * @returns {boolean}
 */
export const isAllowedOrigin = (origin, allowed) =>
    typeof origin === 'string' && origin !== 'null' && Array.isArray(allowed) && allowed.includes(origin);

/**
 * Validates a parent -> frame request.
 * @param {unknown} data MessageEvent.data
 * @param {1 | 2} [version] protocol version the receiving frame speaks (player 1, editor 2)
 * @returns {{ok: true, msg: {type: string, id: string, payload?: unknown}} | {ok: false, id?: string, error: string}}
 */
export const validateRequest = (data, version = BRIDGE_VERSION) => {
    if (!isPlainObject(data)) return {ok: false, error: 'message must be a plain object'};
    if (data.ns !== NS) return {ok: false, error: 'wrong namespace'};
    const id = typeof data.id === 'string' && ID_RE.test(data.id) ? data.id : undefined;
    if (data.v !== version || !REQUESTS.has(version)) return {ok: false, id, error: `unsupported bridge version ${String(data.v)}`};
    if (!REQUESTS.get(version).includes(data.type)) return {ok: false, id, error: 'unknown request type'};
    if (!id) return {ok: false, error: 'id must match [A-Za-z0-9_-]{1,64}'};
    const {type, payload} = data;
    switch (type) {
    case 'loadProject':
        if (!isArrayBuffer(payload)) return {ok: false, id, error: 'payload must be an ArrayBuffer'};
        if (payload.byteLength === 0) return {ok: false, id, error: 'project is empty'};
        if (payload.byteLength > MAX_PROJECT_BYTES) return {ok: false, id, error: 'project is too large'};
        if (!isZip(payload)) return {ok: false, id, error: 'project is not an .sb3 (zip) file'};
        return {ok: true, msg: {type, id, payload}};
    case 'setLocale':
        if (!SUPPORTED_LOCALES.includes(payload)) return {ok: false, id, error: 'unsupported locale'};
        return {ok: true, msg: {type, id, payload}};
    case 'setTitle':
        if (typeof payload !== 'string') return {ok: false, id, error: 'title must be a string'};
        if (payload.length > MAX_TITLE_LENGTH) return {ok: false, id, error: 'title is too long'};
        if (CONTROL_RE.test(payload)) return {ok: false, id, error: 'title contains control characters'};
        return {ok: true, msg: {type, id, payload}};
    default:
        if (payload !== undefined) return {ok: false, id, error: `${type} takes no payload`};
        return {ok: true, msg: {type, id}};
    }
};

const isResult = p => isPlainObject(p) && typeof p.ok === 'boolean' && (p.ok || typeof p.error === 'string');

// Plain-JS copy of Learn's zod schema (packages/contracts/src/blocks-bridge.ts: blocksSnapshotSchema,
// strict objects). Keep the numbers in step with BLOCKS_SNAPSHOT_LIMITS there.
const SNAPSHOT_MAX = Object.freeze({targets: 100, blocks: 10000, inputs: 20, text: 200, variables: 500});
const hasOnly = (o, keys) => isPlainObject(o) && Object.keys(o).length === keys.length && keys.every(k => Object.prototype.hasOwnProperty.call(o, k));
const isText = (v, min = 0) => typeof v === 'string' && v.length >= min && v.length <= SNAPSHOT_MAX.text;
const isNullable = (v, ok) => v === null || ok(v);
const isRecord = (o, ok) => isPlainObject(o) && Object.keys(o).length <= SNAPSHOT_MAX.inputs &&
    Object.keys(o).every(k => isText(k) && ok(o[k]));
const BLOCK_KEYS = ['id', 'target', 'opcode', 'parent', 'next', 'topLevel', 'inputs', 'fields', 'substack', 'substack2'];
const isSnapshotBlock = b => hasOnly(b, BLOCK_KEYS) && isText(b.id, 1) && isText(b.target) && isText(b.opcode, 1) &&
    isNullable(b.parent, v => isText(v, 1)) && isNullable(b.next, v => isText(v, 1)) && typeof b.topLevel === 'boolean' &&
    isRecord(b.inputs, v => isNullable(v, x => isText(x, 1))) && isRecord(b.fields, v => isText(v)) &&
    isNullable(b.substack, v => isText(v, 1)) && isNullable(b.substack2, v => isText(v, 1));
const isSnapshotTarget = t => hasOnly(t, ['name', 'isStage', 'variables']) && isText(t.name) && typeof t.isStage === 'boolean' &&
    Array.isArray(t.variables) && t.variables.length <= SNAPSHOT_MAX.variables && t.variables.every(v => isText(v));

/** blocksSnapshot payload: {targets: [{name, isStage, variables}], blocks: [{id, target, opcode, ...}], ranGreenFlag}. */
export const isValidSnapshot = p => hasOnly(p, ['targets', 'blocks', 'ranGreenFlag']) && typeof p.ranGreenFlag === 'boolean' &&
    Array.isArray(p.targets) && p.targets.length <= SNAPSHOT_MAX.targets && p.targets.every(isSnapshotTarget) &&
    Array.isArray(p.blocks) && p.blocks.length <= SNAPSHOT_MAX.blocks && p.blocks.every(isSnapshotBlock);

/**
 * Validates a frame -> parent event (used by hosts such as host-test.html and Learn's EditorBridge).
 * @param {unknown} data MessageEvent.data
 * @returns {boolean}
 */
export const isValidEvent = data => {
    if (!isPlainObject(data) || data.ns !== NS || !EVENTS.has(data.v)) return false;
    if (!EVENTS.get(data.v).includes(data.type)) return false;
    if (data.id !== undefined && !(typeof data.id === 'string' && ID_RE.test(data.id))) return false;
    const p = data.payload;
    switch (data.type) {
    case 'ready':
        if (!isPlainObject(p) || p.bridgeVersion !== data.v || typeof p.locale !== 'string') return false;
        return data.v === BRIDGE_VERSION || p.mode === 'editor';
    case 'loaded':
    case 'ack': return isResult(p);
    case 'project': return isResult(p) && (!p.ok || isArrayBuffer(p.sb3));
    case 'projectChanged': return p === undefined;
    case 'blocksSnapshot': return isValidSnapshot(p);
    case 'projectRunning': return isPlainObject(p) && typeof p.running === 'boolean';
    case 'error': return isPlainObject(p) && ERROR_CODES.includes(p.code) && typeof p.message === 'string';
    default: return false;
    }
};

/**
 * Builds an envelope. `id` is only included when given.
 * @param {string} type
 * @param {unknown} [payload]
 * @param {string} [id]
 * @param {1 | 2} [version]
 */
export const makeMessage = (type, payload, id, version = BRIDGE_VERSION) => {
    const msg = {ns: NS, v: version, type};
    if (id !== undefined) msg.id = id;
    if (payload !== undefined) msg.payload = payload;
    return msg;
};

/** Short, single-line error text that is safe to send to the parent. */
export const errorText = err => String((err && err.message) || err || 'unknown error').replace(/\s+/g, ' ').slice(0, 300);
