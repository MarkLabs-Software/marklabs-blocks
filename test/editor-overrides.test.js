import fs from 'node:fs';
import {describe, expect, it} from 'vitest';
import {
    MIMI_HEAD_DATA_URI,
    MIMI_HEAD_SVG,
    VIETNAMESE_CODE_TAB,
    fnv1a32,
    isUpstreamSpriteIconSrc,
    replacementForUpstreamSpriteIcon,
    updateEditorLocalesAction,
    withEditorMessageOverrides
} from '../src/policy.js';

let bundleText;
const upstreamBundle = () => {
    bundleText ||= fs.readFileSync(new URL('../vendor/gui-dist/scratch-gui-standalone.js', import.meta.url), 'utf8');
    return bundleText;
};

const upstreamSpriteIconSrc = () => {
    for (const match of upstreamBundle().matchAll(/data:image\/svg\+xml;base64,[A-Za-z0-9+/=]+/g)) {
        const uri = match[0];
        const svg = Buffer.from(uri.split(',', 2)[1], 'base64').toString('utf8');
        if (svg.includes('<title>sprite-library</title>')) return uri;
    }
    throw new Error('upstream sprite-library icon not found');
};

it('the pinned GUI still dispatches toolbox XML and supplies both dynamic categories', () => {
    const bundle = upstreamBundle();
    expect(bundle).toContain('scratch-gui/toolbox/UPDATE_TOOLBOX');
    expect(bundle).toContain('toolbox.toolboxXML');
    expect(bundle).toContain('custom="VARIABLE"');
    expect(bundle).toContain('custom="PROCEDURE"');
});

describe('Vietnamese editor messages', () => {
    it('matches the pinned upstream vi message and locale reducer action', () => {
        expect(upstreamBundle()).toContain('"gui.gui.codeTab":"code"');
        expect(upstreamBundle()).toContain('scratch-gui/locales/UPDATE_LOCALES');
    });
    it('overrides only the vi code tab label and copies the locale objects', () => {
        const en = {'gui.gui.codeTab': 'Code'};
        const vi = {'gui.gui.codeTab': 'code', 'gui.gui.costumesTab': 'Trang phục'};
        const source = {en, vi};
        const result = withEditorMessageOverrides(source);
        expect(result).not.toBe(source);
        expect(result.en).toBe(en);
        expect(result.vi).not.toBe(vi);
        expect(result.vi).toEqual({'gui.gui.codeTab': VIETNAMESE_CODE_TAB, 'gui.gui.costumesTab': 'Trang phục'});
        expect(vi['gui.gui.codeTab']).toBe('code');
    });
    it('builds the UPDATE_LOCALES action accepted by the GUI reducer', () => {
        const action = updateEditorLocalesAction({en: {}, vi: {}});
        expect(action.type).toBe('scratch-gui/locales/UPDATE_LOCALES');
        expect(action.messagesByLocale.vi['gui.gui.codeTab']).toBe(VIETNAMESE_CODE_TAB);
        expect(action.messagesByLocale.en['gui.gui.codeTab']).toBeUndefined();
    });
    it('leaves a missing or incomplete locale map alone', () => {
        for (const value of [undefined, null, {en: {}}]) expect(withEditorMessageOverrides(value)).toBe(value);
    });
});

describe('Mimi replacement icon', () => {
    it('is original inline SVG with a rounded head, one antenna and two round eyes', () => {
        expect(MIMI_HEAD_DATA_URI).toBe(`data:image/svg+xml,${encodeURIComponent(MIMI_HEAD_SVG)}`);
        expect(MIMI_HEAD_SVG).toContain('viewBox="0 0 20 20"');
        expect(MIMI_HEAD_SVG.match(/<rect[^>]+rx="3\.2"/)).toBeTruthy();
        expect(MIMI_HEAD_SVG.match(/<circle cx="10" cy="2"/)).toBeTruthy();
        expect(MIMI_HEAD_SVG.match(/<circle /g)).toHaveLength(3);
        expect(MIMI_HEAD_SVG).toContain('fill="#855cd6"');
        expect(MIMI_HEAD_SVG.toLowerCase()).not.toContain('cat');
    });
    it('matches the sprite-library icon embedded in the pinned upstream bundle', () => {
        const upstream = upstreamSpriteIconSrc();
        expect(isUpstreamSpriteIconSrc(upstream)).toBe(true);
        expect(replacementForUpstreamSpriteIcon(upstream)).toBe(MIMI_HEAD_DATA_URI);
    });
    it('does not replace other image sources', () => {
        for (const src of [undefined, null, '', 'data:,', MIMI_HEAD_DATA_URI, `${upstreamSpriteIconSrc()}x`]) {
            expect(replacementForUpstreamSpriteIcon(src)).toBeNull();
        }
    });
    it('uses the documented FNV-1a 32-bit hash', () => {
        expect(fnv1a32('abc')).toBe(0x1a47e90b);
        expect(fnv1a32('')).toBe(0x811c9dc5);
    });
});
