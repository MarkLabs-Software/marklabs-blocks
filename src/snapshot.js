// blocksSnapshot, bridge v2: the canonical shape of Learn's contract (packages/contracts/src/blocks-bridge.ts):
//   {targets: [{name, isStage, variables}],
//    blocks: [{id, target, opcode, parent, next, topLevel, inputs, fields, substack, substack2}],
//    ranGreenFlag}
//
// - One entry per non-shadow block of each original target. Shadows are skipped.
// - `inputs` maps an input name to the non-shadow block plugged into it (`SUBSTACK` and `SUBSTACK2`
//   included), or null when only a shadow or nothing is there. `substack`/`substack2` repeat those two.
// - `fields` holds the block's own field values plus the fields of the shadow blocks in its inputs
//   (menus such as TOUCHINGOBJECTMENU, and literals such as NUM), as Learn's step rules read them
//   (packages/sb3/src/steps.ts, scriptsFromBlocks).
// - Order: each top-level non-shadow block (a script), depth first: the block, the blocks in its other
//   inputs, its SUBSTACK mouths, then its `next`. The walk is iterative and visits each id once, so a
//   crafted project with cycles or 50k-deep nesting cannot hang the frame or overflow the stack.
//
// Size bound (Learn drops snapshots above 64 KB, and the zod schema caps targets, blocks, inputs, text):
//   1. Everything above is sent when it fits in MAX_SNAPSHOT_BYTES.
//   2. Otherwise the literal values go: fields folded from literal shadows (math_number, text, ...) and
//      inputs that hold only a shadow (null). Block references and menu fields stay.
//   3. Otherwise whole scripts are kept in order (target order, then script order) while they fit; a script
//      that does not fit is dropped.
// Text longer than 200 characters is cut. A block whose id or opcode is empty or longer than 200 is
// treated as missing, and links to a block that is not in the snapshot become null.

export const SNAPSHOT_LIMITS = Object.freeze({maxTargets: 100, maxBlocks: 10000, maxInputs: 20, maxText: 200, maxVariables: 500});
// Learn's cap is 64 KB for the whole message; the envelope and a safety margin take the rest.
export const MAX_SNAPSHOT_BYTES = 64 * 1024 - 1024;

const LITERAL_SHADOWS = new Set([
    'math_number', 'math_positive_number', 'math_whole_number', 'math_integer', 'math_angle', 'text', 'colour_picker', 'note'
]);

const has = (o, k) => Object.prototype.hasOwnProperty.call(o, k);
const isObj = v => v !== null && typeof v === 'object' && !Array.isArray(v);
const cut = s => (s.length > SNAPSHOT_LIMITS.maxText ? s.slice(0, SNAPSHOT_LIMITS.maxText) : s);
const validId = v => typeof v === 'string' && v.length > 0 && v.length <= SNAPSHOT_LIMITS.maxText;
const encoder = new TextEncoder();
const jsonBytes = v => encoder.encode(JSON.stringify(v)).length;

// VM blocks store inputs as {name, block, shadow}; project.json stores [type, blockId, shadowId?] where
// type 1 is "shadow only" and 3 is "block over a shadow".
const inputRefs = input => {
    if (Array.isArray(input)) return input[0] === 1 ? {block: null, shadow: input[1]} : {block: input[1], shadow: input[0] === 3 ? input[2] : null};
    return isObj(input) ? {block: input.block, shadow: input.shadow} : {block: null, shadow: null};
};
// VM fields are {name, value}; project.json fields are [value, id?].
const fieldValue = f => {
    const x = Array.isArray(f) ? f[0] : isObj(f) ? f.value : null;
    return typeof x === 'string' || typeof x === 'number' ? String(x) : null;
};

/**
 * @param {Record<string, any>} blocks block map of one target (VM `target.blocks._blocks` or project.json `blocks`)
 * @param {string} target name of the owning target
 * @returns {Array<Object>} snapshot blocks of every script, `literalFields` names the fields folded from literal shadows
 */
const targetBlocks = (blocks, target) => {
    const get = id => (validId(id) && has(blocks, id) && isObj(blocks[id]) ? blocks[id] : null);
    const real = id => {
        const b = get(id);
        return b && !b.shadow && validId(b.opcode) ? b : null;
    };
    const scripts = [];
    const seen = new Set();
    for (const topId of Object.keys(blocks)) {
        const top = real(topId);
        if (!top || !(top.topLevel === true || top.parent == null)) continue;
        const script = [];
        const stack = [topId];
        while (stack.length) {
            const id = stack.pop();
            const b = real(id);
            if (!b || seen.has(id)) continue;
            seen.add(id);
            const fields = Object.create(null);
            const literalFields = [];
            for (const [name, f] of Object.entries(isObj(b.fields) ? b.fields : {})) {
                const v = fieldValue(f);
                if (v !== null && name.length <= SNAPSHOT_LIMITS.maxText) fields[name] = cut(v);
            }
            const inputs = Object.create(null);
            const reporters = [];
            const subs = [];
            for (const [name, raw] of Object.entries(isObj(b.inputs) ? b.inputs : {})) {
                if (name.length > SNAPSHOT_LIMITS.maxText) continue;
                const {block, shadow} = inputRefs(raw);
                const menu = get(shadow);
                if (menu && menu.shadow === true && isObj(menu.fields)) {
                    for (const [fname, f] of Object.entries(menu.fields)) {
                        const v = fieldValue(f);
                        if (v === null || fname.length > SNAPSHOT_LIMITS.maxText) continue;
                        fields[fname] = cut(v);
                        if (LITERAL_SHADOWS.has(menu.opcode)) literalFields.push(fname);
                    }
                }
                const child = real(block);
                inputs[name] = child ? block : null;
                if (child) (name.startsWith('SUBSTACK') ? subs : reporters).push(block);
            }
            script.push({
                id,
                target,
                opcode: b.opcode,
                parent: real(b.parent) ? b.parent : null,
                next: real(b.next) ? b.next : null,
                topLevel: b.topLevel === true,
                inputs,
                fields,
                substack: inputs.SUBSTACK || null,
                substack2: inputs.SUBSTACK2 || null,
                literalFields
            });
            // Popped in reverse: reporters, then SUBSTACK mouths, then next.
            if (real(b.next)) stack.push(b.next);
            for (let i = subs.length - 1; i >= 0; i--) stack.push(subs[i]);
            for (let i = reporters.length - 1; i >= 0; i--) stack.push(reporters[i]);
        }
        if (script.length) scripts.push(script);
    }
    return scripts;
};

const finishBlock = (b, withLiterals) => {
    const pick = (o, keep) => Object.fromEntries(Object.entries(o).filter(([k, v]) => keep(k, v)).slice(0, SNAPSHOT_LIMITS.maxInputs));
    return {
        id: b.id,
        target: b.target,
        opcode: b.opcode,
        parent: b.parent,
        next: b.next,
        topLevel: b.topLevel,
        inputs: pick(b.inputs, (k, v) => withLiterals || v !== null),
        fields: pick(b.fields, k => withLiterals || !b.literalFields.includes(k)),
        substack: b.substack,
        substack2: b.substack2
    };
};

/**
 * @param {Array<{name: string, isStage: boolean, variables?: string[], blocks: Record<string, any>}>} targets original targets, in VM order
 * @param {boolean} ranGreenFlag the VM ran the project through the green flag since the last load
 * @returns {{targets: Array<{name: string, isStage: boolean, variables: string[]}>, blocks: Object[], ranGreenFlag: boolean}}
 */
export const blocksSnapshot = (targets, ranGreenFlag = false) => {
    const kept = targets.slice(0, SNAPSHOT_LIMITS.maxTargets).map(({name, isStage, variables, blocks}) => {
        const tname = cut(String(name));
        return {
            info: {
                name: tname,
                isStage: Boolean(isStage),
                variables: [...new Set((variables || []).filter(v => typeof v === 'string').map(cut))].slice(0, SNAPSHOT_LIMITS.maxVariables)
            },
            scripts: targetBlocks(blocks || {}, tname)
        };
    });
    const build = withLiterals => {
        const snapshotBlocks = [];
        for (const {scripts} of kept) {
            for (const script of scripts) {
                if (snapshotBlocks.length + script.length > SNAPSHOT_LIMITS.maxBlocks) continue;
                snapshotBlocks.push(...script.map(b => finishBlock(b, withLiterals)));
            }
        }
        return {targets: kept.map(k => k.info), blocks: snapshotBlocks, ranGreenFlag: Boolean(ranGreenFlag)};
    };

    let snapshot = build(true);
    if (jsonBytes(snapshot) <= MAX_SNAPSHOT_BYTES) return snapshot;
    snapshot = build(false);
    if (jsonBytes(snapshot) <= MAX_SNAPSHOT_BYTES) return snapshot;

    // Still too big: keep whole scripts, in order, while they fit.
    const head = jsonBytes({targets: snapshot.targets, blocks: [], ranGreenFlag: snapshot.ranGreenFlag});
    let total = head;
    const out = [];
    for (const {scripts} of kept) {
        for (const script of scripts) {
            const entries = script.map(b => finishBlock(b, false));
            const size = entries.reduce((n, e) => n + jsonBytes(e) + 1, 0);
            if (total + size > MAX_SNAPSHOT_BYTES || out.length + entries.length > SNAPSHOT_LIMITS.maxBlocks) continue;
            total += size;
            out.push(...entries);
        }
    }
    return {targets: snapshot.targets, blocks: out, ranGreenFlag: snapshot.ranGreenFlag};
};
