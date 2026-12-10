// What the frames allow from upstream scratch-gui (README "Network and sandboxing", ADR-21).

// Builtin extensions are bundled code. Anything else is a URL the VM would load into a
// worker with importScripts, so it is refused before the VM tries.
// faceSensing is refused too: its model files are not shipped (camera is denied anyway).
export const BUILTIN_EXTENSIONS = Object.freeze([
    'pen', 'music', 'videoSensing', 'text2speech', 'translate', 'makeymakey',
    'microbit', 'ev3', 'wedo2', 'boost', 'gdxfor'
]);

// Extensions a child may add from the editor's extension library: the ones that work
// with no server, no camera/microphone and no Scratch Link. Projects that already use
// another builtin still open (BUILTIN_EXTENSIONS applies while a project loads).
export const EDITOR_LIBRARY_EXTENSIONS = Object.freeze(['pen', 'music', 'makeymakey']);

// Modals the editor never opens. The sprite/costume/sound/backdrop libraries hold Scratch
// Foundation media (ADR-21) that would be fetched from assets.scratch.mit.edu; the tips
// library is the Tutorials; telemetry and debug are Scratch-site features; the connection
// modal needs Scratch Link (WebSocket, blocked) and links to scratch.mit.edu; the sound
// recorder needs the microphone, which Permissions-Policy denies.
export const BLOCKED_MODALS = Object.freeze([
    'spriteLibrary', 'costumeLibrary', 'soundLibrary', 'backdropLibrary', 'tipsLibrary',
    'telemetryModal', 'debugModal', 'connectionModal', 'soundRecorder'
]);

const OPEN_MODAL = 'scratch-gui/modals/OPEN_MODAL';
// Tutorial cards (deck = a tutorial).
const CARD_ACTIONS = ['scratch-gui/cards/ACTIVATE_DECK', 'scratch-gui/cards/VIEW_CARDS'];

/** True for a redux action the editor drops before it reaches the GUI store. */
export const isBlockedAction = action => Boolean(action) && typeof action === 'object' && (
    (action.type === OPEN_MODAL && BLOCKED_MODALS.includes(action.modal)) ||
    CARD_ACTIONS.includes(action.type)
);

const UPDATE_LOCALES = 'scratch-gui/locales/UPDATE_LOCALES';
const CODE_TAB_MESSAGE_ID = 'gui.gui.codeTab';
export const VIETNAMESE_CODE_TAB = 'Khối lệnh';

/**
 * Returns the GUI locale map with MarkLabs's Vietnamese corrections. Locale objects are
 * copied before changing them; upstream objects and every other locale keep their contents.
 */
export const withEditorMessageOverrides = messagesByLocale => {
    if (!messagesByLocale || typeof messagesByLocale !== 'object' || !messagesByLocale.vi) return messagesByLocale;
    return {
        ...messagesByLocale,
        vi: {
            ...messagesByLocale.vi,
            [CODE_TAB_MESSAGE_ID]: VIETNAMESE_CODE_TAB
        }
    };
};

/** Action accepted by the GUI's locales reducer (scratch-gui/locales/UPDATE_LOCALES). */
export const updateEditorLocalesAction = messagesByLocale => ({
    type: UPDATE_LOCALES,
    messagesByLocale: withEditorMessageOverrides(messagesByLocale)
});

// MarkLabs's own 20 x 20 Mimi/robot head for the add-sprite button: rounded head, one
// antenna and two round eyes. The white/purple palette matches the upstream button.
export const MIMI_HEAD_SVG = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 20 20">' +
    '<circle cx="10" cy="2" r="1.1" fill="#ffffff"/>' +
    '<path d="M10 3.1v1.9" stroke="#ffffff" stroke-width="1.4" stroke-linecap="round"/>' +
    '<rect x="4" y="5" width="12" height="11" rx="3.2" fill="#ffffff"/>' +
    '<circle cx="7.7" cy="10" r="1.15" fill="#855cd6"/>' +
    '<circle cx="12.3" cy="10" r="1.15" fill="#855cd6"/>' +
    '<path d="M8 13h4" stroke="#855cd6" stroke-width="1.1" stroke-linecap="round"/>' +
    '</svg>';
export const MIMI_HEAD_DATA_URI = `data:image/svg+xml,${encodeURIComponent(MIMI_HEAD_SVG)}`;

// Match upstream's sprite-library icon without storing any of its artwork here. The
// constants describe the exact data URI in the pinned 15.4.0 bundle; the unit test reads
// that bundle and fails if a future GUI update needs these values refreshed.
const UPSTREAM_SPRITE_ICON_LENGTH = 3654;
const UPSTREAM_SPRITE_ICON_FNV1A = 0x9a13caef;

export const fnv1a32 = value => {
    let hash = 0x811c9dc5;
    for (let i = 0; i < value.length; i++) {
        hash ^= value.charCodeAt(i);
        hash = Math.imul(hash, 0x01000193);
    }
    return hash >>> 0;
};

export const isUpstreamSpriteIconSrc = src => typeof src === 'string' &&
    src.length === UPSTREAM_SPRITE_ICON_LENGTH &&
    fnv1a32(src) === UPSTREAM_SPRITE_ICON_FNV1A;

export const replacementForUpstreamSpriteIcon = src =>
    isUpstreamSpriteIconSrc(src) ? MIMI_HEAD_DATA_URI : null;

const replaceImage = img => {
    const replacement = replacementForUpstreamSpriteIcon(img.getAttribute('src'));
    if (replacement) img.setAttribute('src', replacement);
};

const replaceInNode = node => {
    if (!node || node.nodeType !== Node.ELEMENT_NODE) return;
    if (node.tagName === 'IMG') replaceImage(node);
    for (const img of node.querySelectorAll('img')) replaceImage(img);
};

/**
 * Replaces upstream's cat-shaped sprite-library icon wherever the GUI inserts it. React
 * can recreate the action menu after tab, target or locale changes, so this watches only
 * added nodes and image src changes inside the editor document.
 */
export const watchUpstreamSpriteIcons = root => {
    replaceInNode(root);
    const observer = new MutationObserver(records => {
        for (const record of records) {
            if (record.type === 'attributes') replaceInNode(record.target);
            for (const node of record.addedNodes) replaceInNode(node);
        }
    });
    observer.observe(root, {childList: true, subtree: true, attributes: true, attributeFilter: ['src']});
    return observer;
};
