// blocksSnapshot: the opcodes of every script, in the order the spike produced them
// (marklabs-spikes/scratch-editor/www/editor.html, chainOf/snapshot). For each top-level
// non-shadow block, walk depth-first: the block, then its SUBSTACK, then its SUBSTACK2,
// then `next`. Shadow blocks are skipped, and a shadow in a chain ends that chain.
//
// Differences from the spike, same output for valid projects: the walk is iterative and
// visits each block id at most once, so a crafted project with a `next` cycle or very deep
// nesting cannot hang the frame or overflow the stack.

const BRANCHES = ['SUBSTACK', 'SUBSTACK2'];

// VM blocks store inputs as {name, block, shadow}; project.json stores [type, blockId, ...].
const inputBlockId = input => {
    if (Array.isArray(input)) return typeof input[1] === 'string' ? input[1] : null;
    return input && typeof input.block === 'string' ? input.block : null;
};

/**
 * @param {Record<string, any>} blocks block map of one target (VM `target.blocks._blocks` or project.json `blocks`)
 * @param {string} topId id of a top-level block
 * @returns {string[]} opcodes in DFS order
 */
export const scriptOpcodes = (blocks, topId) => {
    const out = [];
    const seen = new Set();
    const stack = [topId];
    while (stack.length) {
        const id = stack.pop();
        const b = typeof id === 'string' && Object.prototype.hasOwnProperty.call(blocks, id) ? blocks[id] : null;
        if (!b || typeof b !== 'object' || b.shadow || seen.has(id)) continue;
        seen.add(id);
        if (typeof b.opcode === 'string') out.push(b.opcode);
        // Pushed in reverse so SUBSTACK is visited first, then SUBSTACK2, then next.
        if (b.next) stack.push(b.next);
        for (const name of [...BRANCHES].reverse()) {
            const child = inputBlockId(b.inputs && b.inputs[name]);
            if (child) stack.push(child);
        }
    }
    return out;
};

/**
 * @param {Array<{name: string, isStage: boolean, blocks: Record<string, any>}>} targets original targets, in VM order
 * @returns {Array<{target: string, isStage: boolean, scripts: string[][]}>}
 */
export const blocksSnapshot = targets => targets.map(({name, isStage, blocks}) => ({
    target: String(name),
    isStage: Boolean(isStage),
    scripts: Object.keys(blocks)
        .filter(id => blocks[id] && blocks[id].topLevel && !blocks[id].shadow)
        .map(id => scriptOpcodes(blocks, id))
}));
