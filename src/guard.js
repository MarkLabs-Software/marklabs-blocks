// Network guard. Classic script, loaded BEFORE the GUI bundle so every API is wrapped
// before upstream code can capture the originals. CSP (_headers) is the real wall; this
// layer turns attempts into explicit failures and records them so the bridge can report
// them (and tests can assert there were none).
(() => {
    'use strict';
    const own = location.origin;
    const log = [];
    const record = (kind, target) => {
        // Absolute URLs are reduced to their origin; CSP keywords such as "eval" or "inline" stay as-is.
        let origin = String(target).slice(0, 40);
        try { origin = new URL(String(target)).origin; } catch (e) { /* not an absolute URL */ }
        const entry = {kind, origin, t: Math.round(performance.now())};
        log.push(entry);
        window.dispatchEvent(new CustomEvent('mlb:blocked', {detail: entry}));
    };
    const isLocal = target => {
        try {
            const u = new URL(String(target), location.href);
            return u.origin === own || u.protocol === 'data:' || u.protocol === 'blob:';
        } catch (e) {
            return false;
        }
    };
    const blockedError = () => new DOMException('Blocked by marklabs-blocks network policy', 'SecurityError');

    const origFetch = window.fetch;
    window.fetch = function (input, init) {
        const url = input && typeof input === 'object' && 'url' in input ? input.url : input;
        if (!isLocal(url)) {
            record('fetch', url);
            return Promise.reject(blockedError());
        }
        return origFetch.call(this, input, init);
    };

    const origOpen = XMLHttpRequest.prototype.open;
    XMLHttpRequest.prototype.open = function (method, url, ...rest) {
        if (!isLocal(url)) {
            record('xhr', url);
            throw blockedError();
        }
        return origOpen.call(this, method, url, ...rest);
    };

    const origBeacon = navigator.sendBeacon && navigator.sendBeacon.bind(navigator);
    if (origBeacon) {
        navigator.sendBeacon = (url, data) => {
            if (!isLocal(url)) {
                record('beacon', url);
                return false;
            }
            return origBeacon(url, data);
        };
    }

    // The player never needs sockets or server-sent events (cloud variables, Scratch Link).
    for (const name of ['WebSocket', 'EventSource']) {
        if (!window[name]) continue;
        window[name] = new Proxy(window[name], {
            construct (target, args) {
                record(name.toLowerCase(), args[0]);
                throw blockedError();
            }
        });
    }

    // Workers must come from this origin (fetch-worker chunk, extension-worker.js).
    for (const name of ['Worker', 'SharedWorker']) {
        if (!window[name]) continue;
        window[name] = new Proxy(window[name], {
            construct (target, args, newTarget) {
                if (!isLocal(args[0])) {
                    record(name.toLowerCase(), args[0]);
                    throw blockedError();
                }
                return Reflect.construct(target, args, newTarget);
            }
        });
    }

    document.addEventListener('securitypolicyviolation', e => {
        record(`csp:${e.effectiveDirective}`, e.blockedURI);
    });

    Object.defineProperty(window, '__mlbBlocked', {value: log});
})();
