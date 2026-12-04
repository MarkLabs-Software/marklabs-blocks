#!/usr/bin/env node
// Local static server for dist/, used by the Playwright test and for manual checks.
//   --frame <port>  serves dist/ WITH dist/_headers applied (the player origin)
//   --host <port>   serves dist/ without _headers (a parent origin for host-test.html); repeatable
// Listens on 127.0.0.1 and ::1 only. Logs every request to stdout.
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import {fileURLToPath} from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', 'dist');

const TYPES = {
    '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8',
    '.json': 'application/json', '.svg': 'image/svg+xml', '.png': 'image/png', '.gif': 'image/gif', '.jpg': 'image/jpeg',
    '.cur': 'image/x-icon', '.wav': 'audio/wav', '.mp3': 'audio/mpeg', '.woff2': 'font/woff2', '.txt': 'text/plain; charset=utf-8',
    '.sb3': 'application/x.scratch.sb3', '.wasm': 'application/wasm'
};

/** Parses Cloudflare Pages _headers: [{pattern: RegExp, set: [[name, value]], detach: [name]}]. */
export const parseHeaders = text => {
    const rules = [];
    for (const raw of text.split('\n')) {
        const line = raw.replace(/\s+$/, '');
        if (!line || line.trimStart().startsWith('#')) continue;
        if (!/^\s/.test(line)) {
            const re = line.split('*').map(s => s.replace(/[.+?^${}()|[\]\\]/g, '\\$&')).join('.*');
            rules.push({pattern: new RegExp(`^${re}$`), set: [], detach: []});
            continue;
        }
        const rule = rules[rules.length - 1];
        const t = line.trim();
        if (t.startsWith('!')) rule.detach.push(t.slice(1).trim().toLowerCase());
        else {
            const i = t.indexOf(':');
            rule.set.push([t.slice(0, i).trim().toLowerCase(), t.slice(i + 1).trim()]);
        }
    }
    return rules;
};

/** Headers for a path: rules in order, `!` removes what earlier rules set, repeats are joined. */
export const headersFor = (rules, pathname) => {
    const out = new Map();
    for (const rule of rules) {
        if (!rule.pattern.test(pathname)) continue;
        for (const name of rule.detach) out.delete(name);
        for (const [name, value] of rule.set) out.set(name, out.has(name) ? `${out.get(name)}, ${value}` : value);
    }
    return out;
};

const serve = (port, withHeaders) => {
    const handler = (req, res) => {
        const url = new URL(req.url, `http://${req.headers.host}`);
        let pathname = decodeURIComponent(url.pathname);
        console.log(`${port} ${req.method} ${url.pathname}${url.search} origin=${req.headers.origin || '-'}`);
        if (pathname.endsWith('/')) pathname += 'index.html';
        // Pages "pretty URLs": /editor serves editor.html (headers still match the request path).
        let file = path.join(root, pathname);
        if (!path.extname(pathname) && fs.existsSync(`${file}.html`)) file += '.html';
        if (!file.startsWith(root + path.sep) || !fs.existsSync(file) || !fs.statSync(file).isFile() || pathname === '/_headers') {
            res.writeHead(404, {'content-type': 'text/plain'}).end('not found');
            return;
        }
        const headers = {'content-type': TYPES[path.extname(file)] || 'application/octet-stream', 'x-content-type-options': 'nosniff'};
        if (withHeaders) {
            const rules = parseHeaders(fs.readFileSync(path.join(root, '_headers'), 'utf8'));
            for (const [k, v] of headersFor(rules, pathname)) headers[k] = v;
        }
        res.writeHead(200, headers);
        fs.createReadStream(file).pipe(res);
    };
    for (const host of ['127.0.0.1', '::1']) {
        http.createServer(handler).listen(port, host).on('error', e => {
            if (host === '::1') return; // no IPv6 loopback
            throw e;
        });
    }
    console.log(`serve: http://127.0.0.1:${port} and http://localhost:${port} (${withHeaders ? 'with _headers' : 'plain'})`);
};

if (process.argv[1] === fileURLToPath(import.meta.url)) {
    const args = process.argv.slice(2);
    let any = false;
    for (let i = 0; i < args.length; i += 2) {
        if (args[i] === '--frame') serve(Number(args[i + 1]), true);
        else if (args[i] === '--host') serve(Number(args[i + 1]), false);
        else throw new Error(`unknown argument ${args[i]}`);
        any = true;
    }
    if (!any) serve(4173, true);
}
