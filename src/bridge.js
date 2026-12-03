// marklabs-blocks bridge protocol v1 (pure functions, shared by the player frame and tests).
//
// Every message is a plain object {ns: 'marklabs-blocks', v: 1, type, id?, payload?}.
// parent -> frame (requests, `id` required):
//   loadProject  payload: ArrayBuffer (.sb3 zip, <= MAX_PROJECT_BYTES)   reply: loaded
//   start        (green flag)                                            reply: ack
//   stop                                                                 reply: ack
//   setLocale    payload: one of SUPPORTED_LOCALES                       reply: ack
//   ping         (asks the frame to repeat `ready` if it is ready)       reply: ready
// frame -> parent (events, `id` set when replying to a request):
//   ready           payload: {bridgeVersion, locale}
//   loaded          payload: {ok: true} | {ok: false, error}
//   projectRunning  payload: {running: boolean}
//   ack             payload: {ok: true} | {ok: false, error}
//   error           payload: {code, message}

export const NS = 'marklabs-blocks';
export const BRIDGE_VERSION = 1;
export const MAX_PROJECT_BYTES = 20 * 1024 * 1024;
export const SUPPORTED_LOCALES = Object.freeze(['vi', 'en']);
export const REQUEST_TYPES = Object.freeze(['loadProject', 'start', 'stop', 'setLocale', 'ping']);
export const EVENT_TYPES = Object.freeze(['ready', 'loaded', 'projectRunning', 'ack', 'error']);
export const ERROR_CODES = Object.freeze([
    'bad_message', 'not_ready', 'busy', 'load_failed', 'blocked_request', 'csp_violation', 'internal'
]);

const ID_RE = /^[A-Za-z0-9_-]{1,64}$/;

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
 * @returns {{ok: true, msg: {type: string, id: string, payload?: unknown}} | {ok: false, id?: string, error: string}}
 */
export const validateRequest = data => {
    if (!isPlainObject(data)) return {ok: false, error: 'message must be a plain object'};
    if (data.ns !== NS) return {ok: false, error: 'wrong namespace'};
    const id = typeof data.id === 'string' && ID_RE.test(data.id) ? data.id : undefined;
    if (data.v !== BRIDGE_VERSION) return {ok: false, id, error: `unsupported bridge version ${String(data.v)}`};
    if (!REQUEST_TYPES.includes(data.type)) return {ok: false, id, error: 'unknown request type'};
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
    default:
        if (payload !== undefined) return {ok: false, id, error: `${type} takes no payload`};
        return {ok: true, msg: {type, id}};
    }
};

/**
 * Validates a frame -> parent event (used by hosts such as host-test.html and Learn's EditorBridge).
 * @param {unknown} data MessageEvent.data
 * @returns {boolean}
 */
export const isValidEvent = data => {
    if (!isPlainObject(data) || data.ns !== NS || data.v !== BRIDGE_VERSION) return false;
    if (!EVENT_TYPES.includes(data.type)) return false;
    if (data.id !== undefined && !(typeof data.id === 'string' && ID_RE.test(data.id))) return false;
    const p = data.payload;
    switch (data.type) {
    case 'ready': return isPlainObject(p) && p.bridgeVersion === BRIDGE_VERSION && typeof p.locale === 'string';
    case 'loaded':
    case 'ack': return isPlainObject(p) && typeof p.ok === 'boolean' && (p.ok || typeof p.error === 'string');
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
 */
export const makeMessage = (type, payload, id) => {
    const msg = {ns: NS, v: BRIDGE_VERSION, type};
    if (id !== undefined) msg.id = id;
    if (payload !== undefined) msg.payload = payload;
    return msg;
};

/** Short, single-line error text that is safe to send to the parent. */
export const errorText = err => String((err && err.message) || err || 'unknown error').replace(/\s+/g, ' ').slice(0, 300);
