import {createHash} from 'node:crypto';
import fs from 'node:fs';
import {describe, expect, it} from 'vitest';
import {BLANK_BACKDROP_ID, BLANK_BACKDROP_SVG, blankProject} from '../src/blank-project.js';
import {isExcludedGuiFile, isTutorialAsset} from '../scripts/lib/assets.mjs';
import {allowedOrigins, csp, renderHeaders} from '../scripts/lib/config.mjs';
import {headersFor, parseHeaders} from '../scripts/serve.mjs';

const origins = JSON.parse(fs.readFileSync(new URL('../config/origins.json', import.meta.url), 'utf8'));

describe('allowed parent origins (build-time config)', () => {
    it('production build has only the two Learn web origins', () => {
        expect(allowedOrigins(origins)).toEqual(['https://learn-web-dsc.pages.dev', 'https://main.learn-web-dsc.pages.dev']);
    });
    it('dev build adds localhost:5173', () => {
        expect(allowedOrigins(origins, {dev: true})).toEqual([
            'https://learn-web-dsc.pages.dev', 'https://main.learn-web-dsc.pages.dev', 'http://localhost:5173'
        ]);
    });
    it.each([
        ['http on a public host', {production: ['http://learn.example']}],
        ['a path', {production: ['https://learn.example/app']}],
        ['a wildcard', {production: ['https://*.pages.dev']}],
        ['a trailing slash', {production: ['https://learn.example/']}],
        ['localhost in production', {production: ['http://localhost:5173']}]
    ])('refuses %s', (_, cfg) => {
        expect(() => allowedOrigins(cfg)).toThrow();
    });
});

describe('_headers', () => {
    const ancestors = allowedOrigins(origins);
    const rules = parseHeaders(renderHeaders(ancestors, 'scratch-gui-standalone.abc123.js'));

    it('CSP: self only, frame-ancestors = allowed origins, documented eval exception', () => {
        const policy = csp(ancestors);
        expect(policy).toContain("default-src 'self'");
        expect(policy).toContain("script-src 'self' 'unsafe-eval'");
        expect(policy).toContain("object-src 'none'");
        expect(policy).toMatch(/frame-ancestors https:\/\/learn-web-dsc\.pages\.dev https:\/\/main\.learn-web-dsc\.pages\.dev$/);
        expect(policy).not.toMatch(/https?:\/\/(?!learn-web-dsc|main\.learn-web-dsc)/);
        expect(policy).not.toContain('localhost');
        expect(policy.match(/script-src[^;]*/)[0]).not.toContain('unsafe-inline'); // styles only
    });
    it('every path gets CSP, CORP, nosniff', () => {
        for (const p of ['/', '/player.html', '/player.js', '/chunks/x.js', '/static/assets/a.png']) {
            const h = headersFor(rules, p);
            expect(h.get('content-security-policy')).toBeTruthy();
            expect(h.get('x-content-type-options')).toBe('nosniff');
            expect(h.get('cross-origin-resource-policy')).toMatch(/^(same-origin|cross-origin)$/);
        }
    });
    it('hashed assets are immutable, entry points are not', () => {
        expect(headersFor(rules, '/scratch-gui-standalone.abc123.js').get('cache-control')).toContain('immutable');
        expect(headersFor(rules, '/chunks/fetch-worker.59d3e6bb6684d18cbf9b.js').get('cache-control')).toContain('immutable');
        expect(headersFor(rules, '/static/assets/x.1234.svg').get('cache-control')).toContain('immutable');
        for (const p of ['/', '/player.html', '/player.js', '/config.js', '/extension-worker.js']) {
            expect(headersFor(rules, p).get('cache-control')).toBeUndefined();
        }
    });
    it('static/assets detaches same-origin CORP instead of sending two values', () => {
        expect(headersFor(rules, '/static/assets/measure-svg.144915fd839c8ff56b8d.js').get('cross-origin-resource-policy')).toBe('cross-origin');
        expect(headersFor(rules, '/player.js').get('cross-origin-resource-policy')).toBe('same-origin');
    });
});

describe('assets', () => {
    it('blank project backdrop id is the md5 of its SVG', () => {
        expect(createHash('md5').update(BLANK_BACKDROP_SVG).digest('hex')).toBe(BLANK_BACKDROP_ID);
        const p = blankProject();
        expect(p.targets).toHaveLength(1); // stage only: no sprite, so no cat
        expect(p.targets[0].costumes[0].assetId).toBe(BLANK_BACKDROP_ID);
    });
    it('drops tutorial images, keeps UI images', () => {
        expect(isTutorialAsset('add-effects.vi.271fe87512284ea5a176.png')).toBe(false); // no vi tutorial exists upstream
        expect(isTutorialAsset('add-effects.en.271fe87512284ea5a176.png')).toBe(true);
        expect(isTutorialAsset('add-sprite.LTR.42ed010d53b81aec0679.gif')).toBe(true);
        expect(isTutorialAsset('pong.48845e5afc905e2ebbd0.jpg')).toBe(true);
        expect(isTutorialAsset('unsupported.aa52a97a8ebf84287c83.png')).toBe(false);
        expect(isTutorialAsset('pen.a7fa73e1f7b8e8e6acfb.png')).toBe(false);
        expect(isTutorialAsset('runner.e0ba7d73faa96c15441d.js')).toBe(false);
    });
    it('excludes maps, libraries, non-standalone build', () => {
        for (const p of ['scratch-gui.js', 'scratch-gui.js.LICENSE.txt', 'libraries/sprites.json', 'chunks/a.js.map', 'types/index.d.ts', 'chunks/mediapipe/face_detection/x.wasm']) {
            expect(isExcludedGuiFile(p)).toBe(true);
        }
        for (const p of ['scratch-gui-standalone.js', 'scratch-gui-standalone.js.LICENSE.txt', 'extension-worker.js', 'chunks/fetch-worker.59d3e6bb6684d18cbf9b.js']) {
            expect(isExcludedGuiFile(p)).toBe(false);
        }
    });
});
