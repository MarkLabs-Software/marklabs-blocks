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
