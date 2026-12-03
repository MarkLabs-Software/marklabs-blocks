import {describe, expect, it} from 'vitest';
import {
    BRIDGE_VERSION, MAX_PROJECT_BYTES, NS, errorText, isAllowedOrigin, isValidEvent, makeMessage, validateRequest
} from '../src/bridge.js';

const ALLOWED = ['https://learn-web-dsc.pages.dev', 'https://main.learn-web-dsc.pages.dev'];
const zipBuf = (size = 64) => {
    const b = new Uint8Array(size);
    b.set([0x50, 0x4b, 0x03, 0x04]);
    return b.buffer;
};
const req = (type, payload, id = 'r1') => ({ns: NS, v: BRIDGE_VERSION, type, id, ...(payload === undefined ? {} : {payload})});

describe('isAllowedOrigin', () => {
    it('accepts exact allowlisted origins', () => {
        expect(isAllowedOrigin('https://learn-web-dsc.pages.dev', ALLOWED)).toBe(true);
        expect(isAllowedOrigin('https://main.learn-web-dsc.pages.dev', ALLOWED)).toBe(true);
    });
    it.each([
        'https://evil.pages.dev',
        'https://preview.learn-web-dsc.pages.dev', // other branch previews are not trusted
        'http://learn-web-dsc.pages.dev', // scheme matters
        'https://learn-web-dsc.pages.dev:8443', // port matters
        'https://learn-web-dsc.pages.dev/', // origins never have a path
        'https://learn-web-dsc.pages.dev.evil.com',
        'HTTPS://LEARN-WEB-DSC.PAGES.DEV',
        'http://localhost:5173', // dev origin is absent from production allowlist
        'null',
        '',
        undefined,
        null,
        42
    ])('rejects %s', origin => {
        expect(isAllowedOrigin(origin, ALLOWED)).toBe(false);
    });
    it('rejects everything when the allowlist is missing', () => {
        expect(isAllowedOrigin('https://learn-web-dsc.pages.dev', undefined)).toBe(false);
    });
});

describe('validateRequest', () => {
    it('accepts loadProject with a zip ArrayBuffer', () => {
        const r = validateRequest(req('loadProject', zipBuf()));
        expect(r.ok).toBe(true);
        expect(r.msg.type).toBe('loadProject');
        expect(r.msg.id).toBe('r1');
    });
    it('accepts start, stop, ping without payload and setLocale vi/en', () => {
        for (const t of ['start', 'stop', 'ping']) expect(validateRequest(req(t)).ok).toBe(true);
        expect(validateRequest(req('setLocale', 'vi')).ok).toBe(true);
        expect(validateRequest(req('setLocale', 'en')).ok).toBe(true);
    });
    it.each([
        ['non-object', 'loadProject'],
        ['array', []],
        ['null', null],
        ['class instance', new (class X {})()],
        ['wrong namespace', {...req('start'), ns: 'other'}],
        ['missing namespace', {v: 1, type: 'start', id: 'a'}]
    ])('rejects %s without echoing an id', (_, data) => {
        const r = validateRequest(data);
        expect(r.ok).toBe(false);
        expect(r.id).toBeUndefined();
    });
    it('rejects other bridge versions but keeps the id for the reply', () => {
        expect(validateRequest({...req('start'), v: 2})).toMatchObject({ok: false, id: 'r1'});
        expect(validateRequest({...req('start'), v: '1'})).toMatchObject({ok: false, id: 'r1'});
    });
    it('rejects unknown and frame->parent types', () => {
        for (const t of ['eval', 'getProject', 'ready', 'loaded', '__proto__']) expect(validateRequest(req(t)).ok).toBe(false);
    });
    it.each([undefined, '', 'a b', 'x'.repeat(65), '../x', 7])('rejects request id %s', id => {
        const r = validateRequest({ns: NS, v: 1, type: 'start', id});
        expect(r.ok).toBe(false);
        expect(r.id).toBeUndefined();
    });
    it('rejects bad loadProject payloads', () => {
        const bad = [
            undefined, 'PK..', new Uint8Array(zipBuf()), new Blob(['x']), {byteLength: 10},
            new ArrayBuffer(0), new Uint8Array([1, 2, 3, 4]).buffer, new Uint8Array([0x50, 0x4b, 0x03]).buffer
        ];
        for (const p of bad) expect(validateRequest(req('loadProject', p))).toMatchObject({ok: false, id: 'r1'});
    });
    it('enforces the project size limit', () => {
        expect(validateRequest(req('loadProject', zipBuf(MAX_PROJECT_BYTES))).ok).toBe(true);
        expect(validateRequest(req('loadProject', zipBuf(MAX_PROJECT_BYTES + 1)))).toMatchObject({ok: false, error: 'project is too large'});
    });
    it('only allows supported locales', () => {
        for (const l of ['fr', 'VI', '', undefined, ['vi']]) expect(validateRequest(req('setLocale', l)).ok).toBe(false);
    });
    it('rejects payloads on commands that take none', () => {
        expect(validateRequest(req('start', {}))).toMatchObject({ok: false, id: 'r1'});
        expect(validateRequest(req('stop', 'now')).ok).toBe(false);
    });
});

describe('frame -> parent events', () => {
    it('builds envelopes with optional id and payload', () => {
        expect(makeMessage('stop')).toEqual({ns: NS, v: 1, type: 'stop'});
        expect(makeMessage('loaded', {ok: true}, 'h1')).toEqual({ns: NS, v: 1, type: 'loaded', id: 'h1', payload: {ok: true}});
    });
    it('validates every event type', () => {
        expect(isValidEvent(makeMessage('ready', {bridgeVersion: 1, locale: 'vi'}))).toBe(true);
        expect(isValidEvent(makeMessage('loaded', {ok: true}, 'h1'))).toBe(true);
        expect(isValidEvent(makeMessage('loaded', {ok: false, error: 'bad zip'}, 'h1'))).toBe(true);
        expect(isValidEvent(makeMessage('projectRunning', {running: true}))).toBe(true);
        expect(isValidEvent(makeMessage('ack', {ok: true}, 'h2'))).toBe(true);
        expect(isValidEvent(makeMessage('error', {code: 'blocked_request', message: 'fetch https://x'}))).toBe(true);
    });
    it('rejects malformed events', () => {
        expect(isValidEvent(makeMessage('ready', {bridgeVersion: 2, locale: 'vi'}))).toBe(false);
        expect(isValidEvent(makeMessage('loaded', {ok: false}))).toBe(false);
        expect(isValidEvent(makeMessage('projectRunning', {running: 'yes'}))).toBe(false);
        expect(isValidEvent(makeMessage('error', {code: 'whatever', message: 'x'}))).toBe(false);
        expect(isValidEvent(makeMessage('loadProject', {}))).toBe(false);
        expect(isValidEvent({...makeMessage('ack', {ok: true}), id: 'bad id'})).toBe(false);
        expect(isValidEvent({...makeMessage('ack', {ok: true}), ns: 'x'})).toBe(false);
    });
    it('errorText is short and single-line', () => {
        expect(errorText(new Error('a\nb'))).toBe('a b');
        expect(errorText('x'.repeat(500))).toHaveLength(300);
        expect(errorText(undefined)).toBe('unknown error');
    });
});
