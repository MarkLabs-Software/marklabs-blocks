// marklabs-blocks player frame: upstream scratch-gui in player-only mode + postMessage bridge.
import {
    BRIDGE_VERSION, SUPPORTED_LOCALES, errorText, isAllowedOrigin, makeMessage, validateRequest
} from './bridge.js';
import {BLANK_BACKDROP_ID, BLANK_BACKDROP_SVG, blankProject} from './blank-project.js';
import {ALLOWED_PARENT_ORIGINS} from './config.js';

const G = window.GUI;

// Builtin extensions are bundled code. Anything else is a URL the VM would load into a
// worker with importScripts, so it is refused before the VM tries (see README, "Network").
// faceSensing is refused too: its model files are not shipped (camera is denied anyway).
const BUILTIN_EXTENSIONS = new Set([
    'pen', 'music', 'videoSensing', 'text2speech', 'translate', 'makeymakey',
    'microbit', 'ev3', 'wedo2', 'boost', 'gdxfor'
]);

const framed = window.parent !== window;
let parentOrigin = null; // locked to the first allowed origin that talks to us
let vm = null;
let ready = false;
let loading = false;
const pendingErrors = [];

const send = (msg, transfer) => {
    if (!framed) return;
    // Before the parent has spoken, post to each allowed origin: the browser drops the
    // copies whose targetOrigin does not match the real parent.
    for (const origin of parentOrigin ? [parentOrigin] : ALLOWED_PARENT_ORIGINS) {
        window.parent.postMessage(msg, origin, transfer || []);
    }
};

const reportError = (code, message, id) => {
    const msg = makeMessage('error', {code, message}, id);
    if (ready) send(msg); else pendingErrors.push(msg);
};

window.addEventListener('mlb:blocked', e => {
    const {kind, origin} = e.detail;
    reportError(kind.startsWith('csp:') ? 'csp_violation' : 'blocked_request', `${kind} ${origin}`);
});
for (const entry of window.__mlbBlocked || []) {
    reportError(entry.kind.startsWith('csp:') ? 'csp_violation' : 'blocked_request', `${entry.kind} ${entry.origin}`);
}

const initialLocale = (() => {
    const q = new URLSearchParams(location.search).get('locale');
    return SUPPORTED_LOCALES.includes(q) ? q : 'vi';
})();
document.documentElement.lang = initialLocale;

// Storage with no web stores: assets only come from the builtin helper (blank project)
// or from the .sb3 the parent sends. Nothing is ever fetched from a project/asset server.
const scratchStorage = new G.ScratchStorage();
const {AssetType, DataFormat} = scratchStorage;
scratchStorage.builtinHelper._store(AssetType.Project, DataFormat.JSON, JSON.stringify(blankProject()), G.defaultProjectId);
scratchStorage.builtinHelper._store(AssetType.ImageVector, DataFormat.SVG, new TextEncoder().encode(BLANK_BACKDROP_SVG), BLANK_BACKDROP_ID);
const storage = {
    scratchStorage,
    saveProject: () => Promise.reject(new Error('the player is read-only')),
    getLibraryAssetUrl: () => 'data:,'
};

const state = new G.EditorState({isPlayerOnly: true, locale: initialLocale}, () => ({storage}));
const store = state.store;
const gui = () => store.getState().scratchGui;

const onReady = () => {
    ready = true;
    vm = gui().vm;
    const origLoadExtensionURL = vm.extensionManager.loadExtensionURL.bind(vm.extensionManager);
    vm.extensionManager.loadExtensionURL = id => (BUILTIN_EXTENSIONS.has(id) ?
        origLoadExtensionURL(id) :
        Promise.reject(new Error(`extension not allowed: ${String(id).slice(0, 80)}`)));
    vm.on('PROJECT_RUN_START', () => send(makeMessage('projectRunning', {running: true})));
    vm.on('PROJECT_RUN_STOP', () => send(makeMessage('projectRunning', {running: false})));
    send(makeMessage('ready', {bridgeVersion: BRIDGE_VERSION, locale: store.getState().locales.locale}));
    pendingErrors.splice(0).forEach(m => send(m));
};

// Root cause of the spike's missing `ready` (see README): the standalone build exports
// `LoadingStates` (an array of names), not the `LoadingState` enum, so compare strings;
// and the GUI only leaves NOT_LOADED once a projectId is set (projectId: '0' below).
const unsubscribe = store.subscribe(() => {
    if (!ready && gui().projectState.loadingState === 'SHOWING_WITHOUT_ID') {
        unsubscribe();
        onReady();
    }
});

const app = document.getElementById('app');
G.setAppElement(app);
G.createStandaloneRoot(state, app).render({
    projectId: G.defaultProjectId,
    isPlayerOnly: true,
    canSave: false,
    canShare: false,
    canRemix: false,
    canCreateCopy: false,
    canCreateNew: false,
    canEditTitle: false,
    canUseCloud: false,
    canChangeLanguage: false,
    canManageFiles: false,
    enableCommunity: false,
    showComingSoon: false,
    backpackVisible: false,
    menuBarHidden: true,
    accountMenuOptions: {canHaveSession: false}
});

const handlers = {
    async loadProject (buf) {
        const loadingState = gui().projectState.loadingState;
        if (loading || !loadingState.startsWith('SHOWING_')) throw Object.assign(new Error('a project is loading'), {code: 'busy'});
        loading = true;
        vm.stopAll();
        // Not G.requestProjectUpload(): SBFileUploaderHOC cancels an upload state it did not
        // start itself. Load straight into the VM and only show the GUI's loader overlay.
        state.dispatch(G.openLoadingProject());
        try {
            await vm.loadProject(buf);
        } finally {
            state.dispatch(G.closeLoadingProject());
            loading = false;
        }
        // The VM is not started in player mode until the flag is clicked; draw the first frame.
        setTimeout(() => vm.renderer && vm.renderer.draw());
    },
    async start () {
        vm.start();
        vm.greenFlag();
    },
    async stop () {
        vm.stopAll();
    },
    async setLocale (locale) {
        state.dispatch(G.selectLocale(locale));
        document.documentElement.lang = locale;
    }
};

window.addEventListener('message', async e => {
    if (!framed || e.source !== window.parent || !isAllowedOrigin(e.origin, ALLOWED_PARENT_ORIGINS)) return;
    if (parentOrigin && e.origin !== parentOrigin) return;
    parentOrigin = e.origin;

    const v = validateRequest(e.data);
    if (!v.ok) {
        reportError('bad_message', v.error, v.id);
        return;
    }
    const {type, id, payload} = v.msg;
    if (type === 'ping') {
        if (ready) send(makeMessage('ready', {bridgeVersion: BRIDGE_VERSION, locale: store.getState().locales.locale}, id));
        else reportError('not_ready', 'player is still starting', id);
        return;
    }
    const reply = type === 'loadProject' ? 'loaded' : 'ack';
    if (!ready) {
        send(makeMessage(reply, {ok: false, error: 'not_ready'}, id));
        return;
    }
    try {
        await handlers[type](payload);
        send(makeMessage(reply, {ok: true}, id));
    } catch (err) {
        send(makeMessage(reply, {ok: false, error: err && err.code === 'busy' ? 'busy' : errorText(err)}, id));
    }
});
