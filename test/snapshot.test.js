import {readFileSync} from 'node:fs';
import {describe, expect, it} from 'vitest';
import {isValidEvent, isValidSnapshot, makeMessage} from '../src/bridge.js';
import {MAX_SNAPSHOT_BYTES, SNAPSHOT_LIMITS, blocksSnapshot} from '../src/snapshot.js';

const project = JSON.parse(readFileSync(new URL('./fixtures/snapshot-project.json', import.meta.url), 'utf8'));

// What editor.js hands to blocksSnapshot for a project.json: scalar variable names and the block map.
const fromProject = (json, edit = t => t) => json.targets.map(t => edit({
    name: t.name, isStage: t.isStage, variables: Object.values(t.variables).map(v => v[0]), blocks: t.blocks
}));
// The same blocks the way the VM keeps them in `target.blocks._blocks`: inputs {name, block, shadow}, fields {name, value}.
// A shadow-only input (type 1) has block === shadow; a block without shadow (type 2) has shadow null.
const toVmBlocks = blocks => Object.fromEntries(Object.entries(blocks).map(([id, b]) => [id, {
    ...b,
    inputs: Object.fromEntries(Object.entries(b.inputs).map(([name, [type, block, shadow]]) => [name, {
        name, block, shadow: type === 1 ? block : type === 3 ? shadow : null
    }])),
    fields: Object.fromEntries(Object.entries(b.fields).map(([name, [value]]) => [name, {name, value}]))
}]));
const toVmTargets = json => fromProject(json, t => ({...t, blocks: toVmBlocks(t.blocks)}));

const snap = blocksSnapshot(fromProject(project));
const byId = id => snap.blocks.find(b => b.id === id);
const ops = s => s.blocks.map(b => b.opcode);
const block = (id, opcode, extra = {}) => ({
    id, target: 'Mi', opcode, parent: null, next: null, topLevel: false, inputs: {}, fields: {}, substack: null, substack2: null, ...extra
});
const bytes = v => new TextEncoder().encode(JSON.stringify(v)).length;

describe('blocksSnapshot, canonical shape', () => {
    it('is valid against the contract (plain-JS copy of the zod schema) as a bridge event too', () => {
        expect(isValidSnapshot(snap)).toBe(true);
        expect(isValidEvent(makeMessage('blocksSnapshot', snap, undefined, 2))).toBe(true);
        expect(Object.keys(snap)).toEqual(['targets', 'blocks', 'ranGreenFlag']);
        for (const b of snap.blocks) expect(Object.keys(b)).toEqual(['id', 'target', 'opcode', 'parent', 'next', 'topLevel', 'inputs', 'fields', 'substack', 'substack2']);
    });
    it('lists targets with their scalar variable names (lists are not variables)', () => {
        expect(snap.targets).toEqual([
            {name: 'Stage', isStage: true, variables: ['score']},
            {name: 'Mi', isStage: false, variables: ['lives']}
        ]);
    });
    it('skips shadows and walks a script depth first: block, other inputs, SUBSTACK mouths, next', () => {
        expect(ops(snap)).toEqual([
            'event_whenflagclicked', 'data_setvariableto',
            'event_whenflagclicked', 'control_forever', 'control_if_else', 'sensing_touchingobject', 'motion_movesteps',
            'control_repeat', 'looks_say', 'data_changevariableby', 'operator_add', 'motion_ifonedgebounce',
            'motion_turnright'
        ]);
        for (const shadowOpcode of ['text', 'math_number', 'math_whole_number', 'sensing_touchingobjectmenu']) expect(ops(snap)).not.toContain(shadowOpcode);
        expect(snap.blocks.map(b => b.target)).toEqual(['Stage', 'Stage', ...Array(11).fill('Mi')]);
    });
    it('has parent, next, topLevel, inputs and substack for a C-block with nested substacks', () => {
        expect(byId('flag')).toEqual(block('flag', 'event_whenflagclicked', {next: 'forever', topLevel: true}));
        expect(byId('forever')).toEqual(block('forever', 'control_forever', {parent: 'flag', inputs: {SUBSTACK: 'ifelse'}, substack: 'ifelse'}));
        expect(byId('ifelse')).toEqual(block('ifelse', 'control_if_else', {
            parent: 'forever', next: 'bounce', inputs: {CONDITION: 'touch', SUBSTACK: 'move', SUBSTACK2: 'repeat'}, substack: 'move', substack2: 'repeat'
        }));
        expect(byId('repeat')).toMatchObject({parent: 'ifelse', inputs: {TIMES: null, SUBSTACK: 'say'}, substack: 'say', substack2: null});
        expect(byId('say')).toMatchObject({parent: 'repeat', next: 'change', substack: null});
        expect(byId('loose')).toMatchObject({parent: null, topLevel: true});
    });
    it('puts a shadow-only input as null and a block over a shadow as the block id', () => {
        expect(byId('move').inputs).toEqual({STEPS: null});
        expect(byId('change').inputs).toEqual({VALUE: 'add'});
    });
    it('folds menu and literal shadow fields into the parent fields, next to its own', () => {
        expect(byId('touch').fields).toEqual({TOUCHINGOBJECTMENU: 'Star'});
        expect(byId('move').fields).toEqual({NUM: '10'});
        expect(byId('say').fields).toEqual({TEXT: 'xin chào'});
        expect(byId('change').fields).toEqual({VARIABLE: 'lives', NUM: '1'});
        expect(byId('sset').fields).toEqual({VARIABLE: 'score', TEXT: '0'});
        expect(byId('flag').fields).toEqual({});
    });
    it('gives the same snapshot for blocks in the VM shape as for project.json', () => {
        expect(blocksSnapshot(toVmTargets(project))).toEqual(snap);
    });
    it('carries ranGreenFlag as given', () => {
        expect(blocksSnapshot(fromProject(project)).ranGreenFlag).toBe(false);
        expect(blocksSnapshot(fromProject(project), true).ranGreenFlag).toBe(true);
        expect(isValidSnapshot(blocksSnapshot(fromProject(project), true))).toBe(true);
    });
    it('an empty project is valid', () => {
        const empty = blocksSnapshot([{name: 'Stage', isStage: true, variables: [], blocks: {}}]);
        expect(empty).toEqual({targets: [{name: 'Stage', isStage: true, variables: []}], blocks: [], ranGreenFlag: false});
        expect(isValidSnapshot(empty)).toBe(true);
    });
    it('a shadow in a chain ends the chain', () => {
        const b = {
            a: {opcode: 'event_whenflagclicked', next: 's', topLevel: true, inputs: {}, fields: {}},
            s: {opcode: 'math_number', next: 'c', shadow: true, inputs: {}, fields: {}},
            c: {opcode: 'motion_movesteps', next: null, parent: 's', topLevel: false, inputs: {}, fields: {}}
        };
        const s = blocksSnapshot([{name: 'Mi', isStage: false, blocks: b}]);
        expect(ops(s)).toEqual(['event_whenflagclicked']);
        expect(s.blocks[0].next).toBeNull();
    });
});

describe('blocksSnapshot, hostile input', () => {
    const b = (opcode, extra = {}) => ({opcode, next: null, parent: null, topLevel: false, shadow: false, inputs: {}, fields: {}, ...extra});
    const one = blocks => blocksSnapshot([{name: 'Mi', isStage: false, blocks}]);

    it('survives cycles, dangling ids and prototype keys', () => {
        const s = one({
            a: b('event_whenflagclicked', {next: 'b', topLevel: true}),
            b: b('control_forever', {next: 'a', inputs: {SUBSTACK: [2, 'b'], SUBSTACK2: [2, 'missing']}})
        });
        expect(ops(s)).toEqual(['event_whenflagclicked', 'control_forever']);
        expect(isValidSnapshot(s)).toBe(true);
        expect(one({}).blocks).toEqual([]);
        expect(one({constructor: b('motion_turnright', {topLevel: true, next: 'toString'}), toString: b('motion_turnleft', {parent: 'constructor'})}).blocks.map(x => x.id)).toEqual(['constructor', 'toString']);
        const proto = one({a: b('looks_say', {topLevel: true, fields: {['__proto__']: ['x']}, inputs: {['__proto__']: [2, 'a']}})});
        expect(isValidSnapshot(proto)).toBe(true);
    });
    it('does not overflow the stack on 50k nested C-blocks', () => {
        const deep = {};
        const n = 50000;
        for (let i = 0; i < n; i++) deep[`c${i}`] = b('control_repeat', {topLevel: i === 0, inputs: i + 1 < n ? {SUBSTACK: [2, `c${i + 1}`]} : {}});
        const s = one(deep);
        expect(isValidSnapshot(s)).toBe(true);
        expect(bytes(s)).toBeLessThanOrEqual(MAX_SNAPSHOT_BYTES);
    });
    it('cuts long text and treats blocks with unusable ids or opcodes as missing', () => {
        const long = 'x'.repeat(300);
        const s = blocksSnapshot([{name: long, isStage: false, variables: [long, 'a', 'a'], blocks: {
            a: b('looks_say', {topLevel: true, next: long, fields: {MESSAGE: [long], [long]: ['dropped']}, inputs: {X: [2, long], [long]: [2, 'a']}}),
            [long]: b('motion_turnright'),
            '': b('motion_turnright', {topLevel: true}),
            noop: b('', {topLevel: true})
        }}]);
        expect(isValidSnapshot(s)).toBe(true);
        expect(s.targets[0].name).toHaveLength(200);
        expect(s.targets[0].variables).toEqual(['x'.repeat(200), 'a']);
        expect(s.blocks).toHaveLength(1);
        expect(s.blocks[0]).toMatchObject({id: 'a', target: 'x'.repeat(200), next: null, inputs: {X: null}});
        expect(s.blocks[0].fields.MESSAGE).toHaveLength(200);
        expect(Object.keys(s.blocks[0].fields)).toEqual(['MESSAGE']);
    });
    it('keeps at most 20 inputs and 20 fields per block, and at most 100 targets', () => {
        const many = Object.fromEntries(Array.from({length: 30}, (_, i) => [`K${i}`, [1, 'x']]));
        const s = one({a: b('looks_say', {topLevel: true, inputs: many, fields: Object.fromEntries(Array.from({length: 30}, (_, i) => [`F${i}`, ['v']]))})});
        expect(Object.keys(s.blocks[0].inputs)).toHaveLength(SNAPSHOT_LIMITS.maxInputs);
        expect(Object.keys(s.blocks[0].fields)).toHaveLength(SNAPSHOT_LIMITS.maxInputs);
        expect(isValidSnapshot(s)).toBe(true);
        const targets = Array.from({length: 150}, (_, i) => ({name: `t${i}`, isStage: i === 0, variables: [], blocks: {}}));
        expect(blocksSnapshot(targets).targets).toHaveLength(SNAPSHOT_LIMITS.maxTargets);
    });
});

describe('blocksSnapshot, size bound', () => {
    // n scripts: when flag clicked, say <text of `len` characters>, with literal shadows in the inputs.
    const scripts = (n, len) => {
        const blocks = {};
        for (let i = 0; i < n; i++) {
            blocks[`h${i}`] = {opcode: 'event_whenflagclicked', next: `s${i}`, parent: null, topLevel: true, shadow: false, inputs: {}, fields: {}};
            blocks[`s${i}`] = {opcode: 'looks_say', next: null, parent: `h${i}`, topLevel: false, shadow: false, inputs: {MESSAGE: [1, `t${i}`]}, fields: {}};
            blocks[`t${i}`] = {opcode: 'text', next: null, parent: `s${i}`, topLevel: false, shadow: true, inputs: {}, fields: {TEXT: ['y'.repeat(len)]}};
        }
        return [{name: 'Mi', isStage: false, variables: [], blocks}];
    };

    it('sends everything while it fits in 64 KB', () => {
        const s = blocksSnapshot(scripts(50, 20));
        expect(s.blocks).toHaveLength(100);
        expect(bytes(s)).toBeLessThanOrEqual(MAX_SNAPSHOT_BYTES);
        expect(s.blocks[1].fields).toEqual({TEXT: 'y'.repeat(20)});
        expect(s.blocks[1].inputs).toEqual({MESSAGE: null});
    });
    it('first drops literal values (literal shadow fields, shadow-only inputs) and keeps every block', () => {
        const s = blocksSnapshot(scripts(130, 190));
        expect(s.blocks).toHaveLength(260);
        expect(s.blocks[1].fields).toEqual({});
        expect(s.blocks[1].inputs).toEqual({});
        expect(s.blocks[0].opcode).toBe('event_whenflagclicked');
        expect(bytes(s)).toBeLessThanOrEqual(MAX_SNAPSHOT_BYTES);
        expect(isValidSnapshot(s)).toBe(true);
    });
    it('then keeps whole scripts, in order, and stays valid', () => {
        const s = blocksSnapshot(scripts(1000, 190));
        expect(s.blocks.length).toBeGreaterThan(0);
        expect(s.blocks.length).toBeLessThan(2000);
        expect(s.blocks.length % 2).toBe(0);
        expect(s.blocks.map(x => x.id).slice(0, 4)).toEqual(['h0', 's0', 'h1', 's1']);
        expect(s.blocks.at(-1).next).toBeNull();
        expect(bytes(s)).toBeLessThanOrEqual(MAX_SNAPSHOT_BYTES);
        expect(bytes(makeMessage('blocksSnapshot', s, undefined, 2))).toBeLessThan(64 * 1024);
        expect(isValidSnapshot(s)).toBe(true);
    });
});

describe('isValidSnapshot (copy of the zod blocksSnapshotSchema)', () => {
    const ok = () => structuredClone(snap);
    const bad = mutate => {
        const s = ok();
        mutate(s);
        return isValidSnapshot(s);
    };
    it('rejects the old shape, missing keys and extra keys (strict objects)', () => {
        expect(isValidSnapshot([{target: 'Mi', isStage: false, scripts: [['event_whenflagclicked']]}])).toBe(false);
        expect(isValidSnapshot(null)).toBe(false);
        expect(bad(s => delete s.ranGreenFlag)).toBe(false);
        expect(bad(s => delete s.blocks)).toBe(false);
        expect(bad(s => { s.extra = 1; })).toBe(false);
        expect(bad(s => { s.targets[0].scripts = []; })).toBe(false);
        expect(bad(s => delete s.targets[0].variables)).toBe(false);
        expect(bad(s => { s.blocks[0].shadow = false; })).toBe(false);
        expect(bad(s => delete s.blocks[0].substack2)).toBe(false);
    });
    it('rejects wrong types and values', () => {
        expect(bad(s => { s.ranGreenFlag = 'yes'; })).toBe(false);
        expect(bad(s => { s.targets[0].isStage = 1; })).toBe(false);
        expect(bad(s => { s.targets[0].variables = [1]; })).toBe(false);
        expect(bad(s => { s.blocks[0].id = ''; })).toBe(false);
        expect(bad(s => { s.blocks[0].opcode = ''; })).toBe(false);
        expect(bad(s => { s.blocks[0].parent = ''; })).toBe(false);
        expect(bad(s => { s.blocks[0].parent = undefined; })).toBe(false);
        expect(bad(s => { s.blocks[0].topLevel = 'true'; })).toBe(false);
        expect(bad(s => { s.blocks[0].inputs = {A: 3}; })).toBe(false);
        expect(bad(s => { s.blocks[0].inputs = {A: ''}; })).toBe(false);
        expect(bad(s => { s.blocks[0].fields = {A: null}; })).toBe(false);
        expect(bad(s => { s.blocks[0].fields = []; })).toBe(false);
        expect(bad(s => { s.blocks[0].substack = 4; })).toBe(false);
    });
    it('enforces the limits', () => {
        const rec = n => Object.fromEntries(Array.from({length: n}, (_, i) => [`k${i}`, null]));
        expect(bad(s => { s.blocks[0].inputs = rec(20); })).toBe(true);
        expect(bad(s => { s.blocks[0].inputs = rec(21); })).toBe(false);
        expect(bad(s => { s.blocks[0].fields = {...rec(21)}; })).toBe(false);
        expect(bad(s => { s.blocks[0].target = 'x'.repeat(200); })).toBe(true);
        expect(bad(s => { s.blocks[0].target = 'x'.repeat(201); })).toBe(false);
        expect(bad(s => { s.blocks[0].id = 'x'.repeat(201); })).toBe(false);
        expect(bad(s => { s.targets[0].name = 'x'.repeat(201); })).toBe(false);
        expect(bad(s => { s.targets[0].variables = Array(500).fill('v'); })).toBe(true);
        expect(bad(s => { s.targets[0].variables = Array(501).fill('v'); })).toBe(false);
        expect(bad(s => { s.targets = Array(100).fill(s.targets[0]); })).toBe(true);
        expect(bad(s => { s.targets = Array(101).fill(s.targets[0]); })).toBe(false);
        expect(bad(s => { s.blocks = Array(10000).fill(s.blocks[0]); })).toBe(true);
        expect(bad(s => { s.blocks = Array(10001).fill(s.blocks[0]); })).toBe(false);
    });
});
