// Local test host (dev builds only). Embeds the player or the editor from another origin,
// drives the bridge and records everything in window.hostTest for the Playwright tests.
// Query: ?mode=editor (bridge v2, default frame http://127.0.0.1:4173/editor; otherwise the
// player with bridge v1 at http://127.0.0.1:4173/player.html), ?frame=<URL>, ?auto=0 to skip the autotest.
import {BRIDGE_VERSION, EDITOR_BRIDGE_VERSION, isValidEvent, makeMessage} from './bridge.js';

const params = new URLSearchParams(location.search);
const editor = params.get('mode') === 'editor';
const version = editor ? EDITOR_BRIDGE_VERSION : BRIDGE_VERSION;
const frameSrc = params.get('frame') || `http://127.0.0.1:4173/${editor ? 'editor' : 'player.html'}`;
const frameOrigin = new URL(frameSrc).origin;
const $ = id => document.getElementById(id);

const hostTest = {events: [], result: {}, status: 'starting'};
window.hostTest = hostTest;
const setStatus = s => {
    hostTest.status = s;
    $('status').textContent = s;
};
const log = line => {
    $('log').textContent += `[${Math.round(performance.now())}] ${line}\n`;
};

const iframe = document.createElement('iframe');
iframe.id = 'frame';
iframe.title = editor ? 'MarkLabs Blocks editor' : 'MarkLabs Blocks player';
if (editor) iframe.className = 'editor';
iframe.src = frameSrc;
const t0 = performance.now();

const pending = new Map();
const listeners = new Map();
let seq = 0;
const on = (type, fn) => listeners.set(type, [...(listeners.get(type) || []), fn]);
const waitFor = (type, pred = () => true, ms = 60000) => new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`timeout waiting for ${type}`)), ms);
    on(type, p => {
        if (!pred(p)) return;
        clearTimeout(timer);
        resolve(p);
    });
});

window.addEventListener('message', e => {
    if (e.origin !== frameOrigin || e.source !== iframe.contentWindow) return;
    if (!isValidEvent(e.data) || e.data.v !== version) {
        log(`invalid event ignored: ${JSON.stringify(e.data).slice(0, 200)}`);
        return;
    }
    const m = e.data;
    // The .sb3 itself is only handed to the caller; the event log keeps its size.
    const logged = m.type === 'project' && m.payload.ok ? {ok: true, bytes: m.payload.sb3.byteLength} : m.payload;
    hostTest.events.push({type: m.type, id: m.id, payload: logged, t: Math.round(performance.now() - t0)});
    log(`${m.type}${m.id ? ` #${m.id}` : ''} ${JSON.stringify(logged)}`);
    if (m.id && pending.has(m.id)) {
        pending.get(m.id)(m);
        pending.delete(m.id);
    }
    (listeners.get(m.type) || []).forEach(fn => fn(m.payload));
});

const call = (type, payload, transfer, view) => {
    const id = `h${++seq}`;
    return new Promise(resolve => {
        pending.set(id, resolve);
        const message = makeMessage(type, payload, id, version);
        if (view !== undefined) message.view = view;
        iframe.contentWindow.postMessage(message, frameOrigin, transfer || []);
    });
};
hostTest.call = call;

const loadFixture = async () => {
    const buf = await (await fetch('./fixtures/test.sb3')).arrayBuffer();
    const t = performance.now();
    const reply = await call('loadProject', buf, [buf]);
    hostTest.result.loadProjectMs = Math.round(performance.now() - t);
    hostTest.result.loaded = reply.payload;
    return reply;
};

$('load').onclick = () => loadFixture();
$('start').onclick = async () => {
    const running = waitFor('projectRunning', p => p.running === true, 10000)
        .then(() => { hostTest.result.running = true; setStatus('running'); })
        .catch(() => { hostTest.result.running = false; setStatus('start-failed'); });
    hostTest.result.startAck = (await call('start')).payload;
    await running;
};
$('stop').onclick = async () => {
    const stopped = waitFor('projectRunning', p => p.running === false, 10000)
        .then(() => { hostTest.result.stopped = true; setStatus('stopped'); })
        .catch(() => { hostTest.result.stopped = false; });
    hostTest.result.stopAck = (await call('stop')).payload;
    await stopped;
};
$('vi').onclick = async () => { hostTest.result.locale = (await call('setLocale', 'vi')).payload; };
$('get').onclick = async () => {
    const {payload} = await call('getProject');
    hostTest.result.project = payload.ok ? {ok: true, bytes: payload.sb3.byteLength} : payload;
};

if (params.get('auto') !== '0') (async () => {
    try {
        const ready = await waitFor('ready');
        hostTest.result.ready = ready;
        hostTest.result.readyMs = Math.round(performance.now() - t0);
        setStatus('ready');
        const loaded = await loadFixture();
        if (!loaded.payload.ok) throw new Error(`loaded failed: ${loaded.payload.error}`);
        hostTest.result.locale = (await call('setLocale', 'vi')).payload;
        if (editor) hostTest.result.title = (await call('setTitle', 'Mi nhặt sao')).payload;
        setStatus('loaded');
    } catch (err) {
        hostTest.result.error = String(err && err.message || err);
        setStatus('failed');
    }
})();

$('stage').appendChild(iframe);
