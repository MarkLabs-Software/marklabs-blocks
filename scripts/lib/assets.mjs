// Which upstream files the player ships.

const LOCALE_OR_DIR = /\.(LTR|RTL|am|ar|en|es|fr|ja|pt_BR|sw|tr|uk|zh_CN|zh_TW|zu)\.[0-9a-f]{20}\.(png|gif|jpg)$/;

// Tutorial and "getting started" card images: per-locale/per-direction PNG/GIF/JPG plus the
// JPG card thumbnails. Extension icons (PNG without a locale) and unsupported.png stay.
export const isTutorialAsset = name => LOCALE_OR_DIR.test(name) || /\.[0-9a-f]{20}\.jpg$/.test(name);

// Paths relative to the upstream dist/ that the player does not need.
// - scratch-gui.js: non-standalone build
// - types/: TypeScript declarations
// - libraries/: sprite/costume/sound/backdrop library catalogs (ADR-21: library disabled)
// - *.hex: micro:bit firmware for the editor's connection flow
// - chunks/mediapipe/: Face Sensing model + wasm (13 MB); the player refuses that extension
//   because it needs the camera, which Permissions-Policy denies anyway
export const isExcludedGuiFile = rel =>
    rel.endsWith('.map') ||
    rel === '.integrity' ||
    rel.startsWith('scratch-gui.js') ||
    rel.startsWith('types/') ||
    rel.startsWith('libraries/') ||
    rel.startsWith('chunks/mediapipe/') ||
    rel.endsWith('.hex');
