#!/usr/bin/env node
// Downloads the pinned scratch-gui-standalone tarball with `npm pack`, verifies its
// sha512 against gui.lock.json and extracts dist/ (without source maps) into vendor/gui-dist.
// Usage: node scripts/fetch-gui.mjs [--keep-tutorial-assets]
import {execFileSync} from 'node:child_process';
import {createHash} from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {isTutorialAsset} from './lib/assets.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const lock = JSON.parse(fs.readFileSync(path.join(root, 'gui.lock.json'), 'utf8'));
const vendor = path.join(root, 'vendor');
const outDir = path.join(vendor, 'gui-dist');
const marker = path.join(outDir, '.integrity');
const keepTutorials = process.argv.includes('--keep-tutorial-assets');
const tgzName = `${lock.name.replace(/^@/, '').replace('/', '-')}-${lock.version}.tgz`;
const tgz = path.join(vendor, tgzName);

const sri = file => `sha512-${createHash('sha512').update(fs.readFileSync(file)).digest('base64')}`;
const stamp = `${lock.integrity} tutorials=${keepTutorials ? 'kept' : 'dropped'}`;

fs.mkdirSync(vendor, {recursive: true});

if (fs.existsSync(marker) && fs.readFileSync(marker, 'utf8') === stamp) {
    console.log(`fetch-gui: ${lock.name}@${lock.version} already extracted and verified`);
    process.exit(0);
}

if (!fs.existsSync(tgz) || sri(tgz) !== lock.integrity) {
    console.log(`fetch-gui: npm pack ${lock.name}@${lock.version}`);
    execFileSync('npm', [
        'pack', `${lock.name}@${lock.version}`,
        '--pack-destination', vendor,
        '--cache', path.join(root, '.npm-cache'),
        '--silent'
    ], {cwd: root, stdio: ['ignore', 'inherit', 'inherit'], shell: process.platform === 'win32'});
}

const actual = sri(tgz);
if (actual !== lock.integrity) {
    fs.rmSync(tgz, {force: true});
    console.error(`fetch-gui: INTEGRITY MISMATCH for ${tgzName}\n  expected ${lock.integrity}\n  actual   ${actual}`);
    process.exit(1);
}
console.log(`fetch-gui: integrity OK (${actual.slice(0, 30)}...)`);

const tmp = path.join(vendor, 'extract');
fs.rmSync(tmp, {recursive: true, force: true});
fs.rmSync(outDir, {recursive: true, force: true});
fs.mkdirSync(tmp, {recursive: true});
execFileSync('tar', ['-xzf', tgz, '-C', tmp, '--exclude=*.map', 'package/dist', 'package/LICENSE', 'package/TRADEMARK'], {stdio: 'inherit'});
fs.renameSync(path.join(tmp, 'package', 'dist'), outDir);
for (const f of ['LICENSE', 'TRADEMARK']) fs.renameSync(path.join(tmp, 'package', f), path.join(outDir, `UPSTREAM-${f}`));
fs.rmSync(tmp, {recursive: true, force: true});

let dropped = 0;
let droppedBytes = 0;
if (!keepTutorials) {
    const assets = path.join(outDir, 'static', 'assets');
    for (const name of fs.readdirSync(assets)) {
        if (!isTutorialAsset(name)) continue;
        droppedBytes += fs.statSync(path.join(assets, name)).size;
        fs.rmSync(path.join(assets, name));
        dropped++;
    }
}
fs.writeFileSync(marker, stamp);
console.log(`fetch-gui: extracted to vendor/gui-dist (source maps excluded; ${dropped} tutorial images dropped, ${(droppedBytes / 2 ** 20).toFixed(1)} MiB)`);
