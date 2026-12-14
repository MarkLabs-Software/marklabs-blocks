// marklabs-blocks editor frame: upstream scratch-gui (full editor, no menu bar) + bridge v2.
// The host (Learn) draws the menu, keeps the drafts and talks to the API; this frame never
// makes a request to another origin and keeps no state of its own.
import {
    EDITOR_BRIDGE_VERSION, MAX_PROJECT_BYTES, SUPPORTED_LOCALES, errorText, isAllowedOrigin, makeMessage, validateRequest
} from './bridge.js';
import {BLANK_BACKDROP_ID, BLANK_BACKDROP_SVG, blankProject} from './blank-project.js';
import {ALLOWED_PARENT_ORIGINS, DEV_BUILD} from './config.js';
import {
    BUILTIN_EXTENSIONS, EDITOR_LIBRARY_EXTENSIONS, isBlockedAction, updateEditorLocalesAction, watchUpstreamSpriteIcons
} from './policy.js';
import {blocksSnapshot} from './snapshot.js';
import {createTray, selectInitialTarget} from './tray.js';

const G = window.GUI;
const V = EDITOR_BRIDGE_VERSION;
const CHANGE_DEBOUNCE_MS = 800;
// After vm.loadProject() resolves the GUI still updates the workspace and targets, which can
// fire PROJECT_CHANGED. Changes stay suppressed until this quiet time has passed.
const LOAD_SETTLE_MS = 300;
const SET_PROJECT_TITLE = 'projectTitle/SET_PROJECT_TITLE';

const FOOTER = {
    vi: {
        notice: 'Tương thích Scratch 3. Dựa trên trình soạn thảo mã nguồn mở Scratch, không phải sản phẩm của Scratch Foundation',
        source: 'Mã nguồn',
        showAll: 'Hiện tất cả khối',
        collapse: 'Thu gọn'
    },
    en: {
        notice: 'Scratch 3 compatible. Based on the open source Scratch editor, not a product of the Scratch Foundation',
        source: 'Source code',
        showAll: 'Show all blocks',
        collapse: 'Show fewer blocks'
    }
};

const framed = window.parent !== window;
let parentOrigin = null; // locked to the first allowed origin that talks to us
let vm = null;
let ready = false;
let loading = false;
let changeTimer = null;
let ranGreenFlag = false; // the VM ran the project through the green flag since the last load
const pendingErrors = [];

const msg = (type, payload, id) => makeMessage(type, payload, id, V);
const send = (m, transfer) => {
    if (!framed) return;
    // Before the parent has spoken, post to each allowed origin: the browser drops the
    // copies whose targetOrigin does not match the real parent. Transfers only go to a
    // locked origin (a buffer can only be transferred once).
    if (transfer && transfer.length && !parentOrigin) throw new Error('no parent origin yet');
    for (const origin of parentOrigin ? [parentOrigin] : ALLOWED_PARENT_ORIGINS) {
        window.parent.postMessage(m, origin, transfer || []);
    }
};

const reportError = (code, message, id) => {
    const m = msg('error', {code, message}, id);
    if (ready) send(m); else pendingErrors.push(m);
};

const reportBlocked = ({kind, origin}) =>
    reportError(kind.startsWith('csp:') ? 'csp_violation' : 'blocked_request', `${kind} ${origin}`);
window.addEventListener('mlb:blocked', e => reportBlocked(e.detail));
for (const entry of window.__mlbBlocked || []) reportBlocked(entry);

const toggle = document.getElementById('mlb-tray-toggle');
const renderToggle = (visible, expanded) => {
    toggle.hidden = !visible;
    toggle.setAttribute('aria-expanded', String(expanded));
    const label = FOOTER[document.documentElement.lang][expanded ? 'collapse' : 'showAll'];
    if (toggle.textContent !== label) toggle.textContent = label;
};
const applyLocale = locale => {
    document.documentElement.lang = locale;
    document.getElementById('mlb-notice').textContent = FOOTER[locale].notice;
    document.getElementById('mlb-source').textContent = FOOTER[locale].source;
    renderToggle(!toggle.hidden, toggle.getAttribute('aria-expanded') === 'true');
};
const initialLocale = (() => {
    const q = new URLSearchParams(location.search).get('locale');
    return SUPPORTED_LOCALES.includes(q) ? q : 'vi';
})();
applyLocale(initialLocale);

// GUIStorage with no web stores: the only assets are the builtin blank project and what
// arrives inside the .sb3 from the host. Library thumbnails resolve to an empty data URL,
// saving goes through the bridge (getProject), and there is no backpack or cloud storage.
const scratchStorage = new G.ScratchStorage();
const {AssetType, DataFormat} = scratchStorage;
scratchStorage.builtinHelper._store(AssetType.Project, DataFormat.JSON, JSON.stringify(blankProject()), G.defaultProjectId);
scratchStorage.builtinHelper._store(AssetType.ImageVector, DataFormat.SVG, new TextEncoder().encode(BLANK_BACKDROP_SVG), BLANK_BACKDROP_ID);
const storage = {
    scratchStorage,
    saveProject: () => Promise.reject(new Error('projects are saved by the host page')),
    getLibraryAssetUrl: () => 'data:,'
};

const state = new G.EditorState({locale: initialLocale, showTelemetryModal: false}, () => ({storage}));
const store = state.store;
// The upstream vi messages leave gui.gui.codeTab as "code". Updating the locale map once
// keeps the correction when setLocale changes away from vi and back; other locales are untouched.
state.dispatch(updateEditorLocalesAction(store.getState().locales.messagesByLocale));
const gui = () => store.getState().scratchGui;

// Drop library, tutorial, telemetry and Scratch Link actions before they reach the GUI.
// react-redux reads store.dispatch when components connect, so this must run before render.
const tray = createTray(store.dispatch, () => vm?.editingTarget, renderToggle);
store.dispatch = action => (isBlockedAction(action) ? action : tray.dispatch(action));
toggle.addEventListener('click', tray.toggle);

// Scalar variables only (VM Variable.SCALAR_TYPE is ''), as in project.json `variables`: lists and broadcasts are not.
const variableNames = t => Object.values(t.variables).filter(v => v && v.type === '').map(v => v.name);

const sendSnapshot = () => send(msg('blocksSnapshot', blocksSnapshot(
    vm.runtime.targets.filter(t => t.isOriginal).map(t => ({
        name: t.getName(), isStage: t.isStage, variables: variableNames(t), blocks: t.blocks._blocks
    })),
    ranGreenFlag
)));

const onProjectChanged = () => {
    if (loading) return;
    clearTimeout(changeTimer);
    changeTimer = setTimeout(() => {
        changeTimer = null;
        send(msg('projectChanged'));
        sendSnapshot();
    }, CHANGE_DEBOUNCE_MS);
};

const readyPayload = () => ({bridgeVersion: V, mode: 'editor', locale: store.getState().locales.locale});

const onReady = () => {
    ready = true;
    vm = gui().vm;
    const origLoadExtensionURL = vm.extensionManager.loadExtensionURL.bind(vm.extensionManager);
    // While a project loads, any builtin it uses is allowed; from the extension library
    // only the ones that work offline without devices.
    vm.extensionManager.loadExtensionURL = id => ((loading ? BUILTIN_EXTENSIONS : EDITOR_LIBRARY_EXTENSIONS).includes(id) ?
        origLoadExtensionURL(id) :
        Promise.reject(new Error(`extension not allowed: ${String(id).slice(0, 80)}`)));
    vm.on('PROJECT_CHANGED', onProjectChanged);
    // VM.greenFlag() emits PROJECT_START. The first one after a load is reported at once: running
    // the project does not always raise PROJECT_CHANGED.
    vm.on('PROJECT_START', () => {
        if (loading || ranGreenFlag) return;
        ranGreenFlag = true;
        tray.firstRun();
        sendSnapshot();
    });
    vm.on('PROJECT_RUN_START', () => send(msg('projectRunning', {running: true})));
    vm.on('PROJECT_RUN_STOP', () => send(msg('projectRunning', {running: false})));
    if (DEV_BUILD) window.__mlbEditor = {vm, store};
    send(msg('ready', readyPayload()));
    pendingErrors.splice(0).forEach(m => send(m));
};

// Same readiness rule as the player (README, "Why the spike's ready never arrived").
const unsubscribe = store.subscribe(() => {
    if (!ready && gui().projectState.loadingState === 'SHOWING_WITHOUT_ID') {
        unsubscribe();
        onReady();
    }
});

const app = document.getElementById('app');
// Modals can be portaled outside #app; the exact-match replacement is safe to watch for
// in the whole editor document.
watchUpstreamSpriteIcons(document.body);
G.setAppElement(app);
G.createStandaloneRoot(state, app).render({
    projectId: G.defaultProjectId,
    canSave: false,
    canShare: false,
    canRemix: false,
    canCreateCopy: false,
    canCreateNew: false,
    canEditTitle: false,
    canUseCloud: false,
    canChangeLanguage: false,
    canChangeColorMode: false,
    canChangeTheme: false,
    canManageFiles: false,
    enableCommunity: false,
    showComingSoon: false,
    showSaveToComputer: false,
    showNewFeatureCallouts: false,
    backpackVisible: false,
    menuBarHidden: true,
    // The host decides about unsaved work; a beforeunload prompt from the frame would
    // block Learn's own navigation.
    noBeforeUnloadHandler: true,
    accountMenuOptions: {canHaveSession: false}
});

const busy = () => Object.assign(new Error('a project is loading'), {code: 'busy'});

const handlers = {
    async loadProject (buf, view) {
        if (loading || !gui().projectState.loadingState.startsWith('SHOWING_')) throw busy();
        loading = true;
        ranGreenFlag = false;
        tray.reset(view);
        clearTimeout(changeTimer);
        changeTimer = null;
        vm.stopAll();
        // Not G.requestProjectUpload(): SBFileUploaderHOC cancels an upload state it did not
        // start itself. Load straight into the VM and only show the GUI's loader overlay.
        state.dispatch(G.openLoadingProject());
        try {
            await vm.loadProject(buf);
            selectInitialTarget(vm, view?.initialTarget);
            await new Promise(resolve => setTimeout(resolve, LOAD_SETTLE_MS));
        } catch (err) {
            tray.reset();
            throw err;
        } finally {
            state.dispatch(G.closeLoadingProject());
            clearTimeout(changeTimer);
            changeTimer = null;
            loading = false;
        }
        sendSnapshot();
    },
    async getProject () {
        if (loading) throw busy();
        const sb3 = await (await vm.saveProjectSb3()).arrayBuffer();
        if (sb3.byteLength > MAX_PROJECT_BYTES) throw new Error('project is too large');
        return sb3;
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
        applyLocale(locale);
    },
    async setTitle (title) {
        state.dispatch({type: SET_PROJECT_TITLE, title});
        document.title = title ? `${title} - MarkLabs Blocks` : 'MarkLabs Blocks';
    }
};

const REPLY = {loadProject: 'loaded', getProject: 'project'};

window.addEventListener('message', async e => {
    if (!framed || e.source !== window.parent || !isAllowedOrigin(e.origin, ALLOWED_PARENT_ORIGINS)) return;
    if (parentOrigin && e.origin !== parentOrigin) return;
    parentOrigin = e.origin;

    const v = validateRequest(e.data, V);
    if (!v.ok) {
        reportError('bad_message', v.error, v.id);
        return;
    }
    const {type, id, payload, view} = v.msg;
    if (type === 'ping') {
        if (ready) send(msg('ready', readyPayload(), id));
        else reportError('not_ready', 'editor is still starting', id);
        return;
    }
    const reply = REPLY[type] || 'ack';
    if (!ready) {
        send(msg(reply, {ok: false, error: 'not_ready'}, id));
        return;
    }
    try {
        const result = await handlers[type](payload, view);
        if (type === 'getProject') send(msg(reply, {ok: true, sb3: result}, id), [result]);
        else send(msg(reply, {ok: true}, id));
    } catch (err) {
        send(msg(reply, {ok: false, error: err && err.code === 'busy' ? 'busy' : errorText(err)}, id));
    }
});
