import fs from 'node:fs';
import {describe, expect, it} from 'vitest';
import {EDITOR_PATHS, allowedOrigins, csp, editorCsp, renderHeaders} from '../scripts/lib/config.mjs';
import {MAX_FILES, MAX_FILE_BYTES, MiB, limitProblems} from '../scripts/lib/limits.mjs';
import {checkSb3, fixtureProject, unzip, zip} from '../scripts/lib/sb3.mjs';
import {REPOSITORY, sourceInfo} from '../scripts/lib/source.mjs';
import {headersFor, parseHeaders} from '../scripts/serve.mjs';

const origins = JSON.parse(fs.readFileSync(new URL('../config/origins.json', import.meta.url), 'utf8'));

describe('/editor headers', () => {
    const ancestors = allowedOrigins(origins);
    const rules = parseHeaders(renderHeaders(ancestors, 'scratch-gui-standalone.abc123.js'));

    it('editor CSP: connect-src self only, same frame-ancestors as the player', () => {
        const policy = editorCsp(ancestors);
        expect(policy).toContain("connect-src 'self';");
        expect(policy).not.toMatch(/connect-src[^;]*(data:|blob:|https?:)/);
        expect(policy).toMatch(/frame-ancestors https:\/\/learn-web-dsc\.pages\.dev https:\/\/main\.learn-web-dsc\.pages\.dev$/);
        expect(policy.replace("connect-src 'self'", '')).toBe(csp(ancestors).replace("connect-src 'self' data: blob:", ''));
    });
    it('/editor and /editor.html get exactly one CSP, the editor one', () => {
        for (const p of EDITOR_PATHS) {
            const h = headersFor(rules, p);
            expect(h.get('content-security-policy')).toBe(editorCsp(ancestors));
            expect(h.get('x-content-type-options')).toBe('nosniff');
            expect(h.get('referrer-policy')).toBe('no-referrer');
            expect(h.get('cross-origin-resource-policy')).toBe('same-origin');
        }
        for (const p of ['/', '/player.html', '/editor.js', '/editors']) {
            expect(headersFor(rules, p).get('content-security-policy')).toBe(csp(ancestors));
        }
    });
    it('no rule sets cookies (C1)', () => {
        const text = renderHeaders(ancestors, 'b.js');
        expect(text.toLowerCase()).not.toContain('set-cookie');
    });
    it('dev build adds localhost:5173 to the editor frame-ancestors only in dev', () => {
        expect(editorCsp(allowedOrigins(origins, {dev: true}))).toMatch(/frame-ancestors [^;]*http:\/\/localhost:5173$/);
        expect(editorCsp(ancestors)).not.toContain('localhost');
    });
});

describe('deployment limits (C8)', () => {
    const f = (n, size = 1) => Array.from({length: n}, (_, i) => ({rel: `f${i}`, size}));
    it('passes a normal build', () => {
        expect(limitProblems([...f(300, 1000), {rel: 'bundle.js', size: 17 * MiB}])).toEqual([]);
    });
    it('file count must stay below 20,000', () => {
        expect(limitProblems(f(MAX_FILES - 1))).toEqual([]);
        expect(limitProblems(f(MAX_FILES))).toHaveLength(1);
    });
    it('every file must stay below 25 MiB', () => {
        expect(limitProblems([{rel: 'a', size: MAX_FILE_BYTES - 1}])).toEqual([]);
        expect(limitProblems([{rel: 'a', size: MAX_FILE_BYTES}])[0]).toMatch(/^a is/);
    });
});

describe('source link (C7)', () => {
    const fakeGit = answers => args => answers[args.join(' ')] ?? '';
    const sha = 'a'.repeat(40);
    it('prefers a tag that points at the commit', () => {
        const s = sourceInfo({env: {}, git: fakeGit({'rev-parse HEAD': sha, [`tag --points-at ${sha}`]: 'v0.2.0\nv0.2.0-rc1'})});
        expect(s).toMatchObject({commit: sha, tag: 'v0.2.0', dirty: false, url: `${REPOSITORY}/tree/v0.2.0`});
    });
    it('falls back to the full commit; CI uses GITHUB_SHA and tag refs', () => {
        expect(sourceInfo({env: {}, git: fakeGit({'rev-parse HEAD': sha})}).url).toBe(`${REPOSITORY}/tree/${sha}`);
        expect(sourceInfo({env: {GITHUB_SHA: sha}, git: fakeGit({})}).url).toBe(`${REPOSITORY}/tree/${sha}`);
        expect(sourceInfo({env: {GITHUB_SHA: sha, GITHUB_REF_TYPE: 'tag', GITHUB_REF_NAME: 'v1.0.0'}, git: fakeGit({})}).url).toBe(`${REPOSITORY}/tree/v1.0.0`);
    });
    it('reports a dirty tree and no URL without git', () => {
        expect(sourceInfo({env: {}, git: fakeGit({'rev-parse HEAD': sha, 'status --porcelain --untracked-files=no': ' M src/editor.js'})}).dirty).toBe(true);
        expect(sourceInfo({env: {}, git: fakeGit({})})).toMatchObject({commit: null, url: null});
    });
});

describe('sb3 zip round trip', () => {
    it('unzip(fixture) passes checkSb3 and re-zips to the same files', () => {
        const files = unzip(fixtureProject());
        const {project, problems} = checkSb3(files);
        expect(problems).toEqual([]);
        expect(project.targets.map(t => t.name)).toEqual(['Stage', 'Mi']);
        const again = unzip(zip([...files.entries()]));
        expect([...again.keys()]).toEqual([...files.keys()]);
        for (const [k, v] of files) expect(again.get(k).equals(v)).toBe(true);
    });
    it('checkSb3 finds missing and wrong assets', () => {
        const files = unzip(fixtureProject());
        const [svg] = [...files.keys()].filter(k => k.endsWith('.svg'));
        files.set(svg, Buffer.from('<svg/>'));
        expect(checkSb3(files).problems).toEqual([expect.stringMatching(/md5 mismatch/)]);
        files.delete(svg);
        expect(checkSb3(files).problems).toEqual([expect.stringMatching(/missing/)]);
    });
    it('unzip rejects corrupt data', () => {
        const z = Buffer.from(fixtureProject());
        expect(() => unzip(z.subarray(0, 40))).toThrow();
        const bad = Buffer.from(z);
        bad[30 + 'project.json'.length + 5] ^= 0xff; // inside the first file's compressed data
        expect(() => unzip(bad)).toThrow();
    });
});
