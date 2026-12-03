#!/usr/bin/env node
// Writes the fixture project to the given path (default: fixtures/test.sb3).
import fs from 'node:fs';
import path from 'node:path';
import {fixtureProject} from './lib/sb3.mjs';

const out = path.resolve(process.argv[2] || 'fixtures/test.sb3');
fs.mkdirSync(path.dirname(out), {recursive: true});
fs.writeFileSync(out, fixtureProject());
console.log(`wrote ${out}`);
