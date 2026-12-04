// Minimal zip writer (deflate) and reader, .sb3 checks, and the fixture project used by
// host-test.html and e2e.
// Same project as marklabs-spikes/scratch-editor/make_sb3.py: stage + sprite "Mi",
// when flag clicked -> forever { move 10 steps; if on edge, bounce }.
import {createHash} from 'node:crypto';
import zlib from 'node:zlib';

const md5 = b => createHash('md5').update(b).digest('hex');

export const zip = files => {
    const locals = [];
    const centrals = [];
    let offset = 0;
    for (const [name, content] of files) {
        const data = Buffer.from(content);
        const comp = zlib.deflateRawSync(data);
        const nameBuf = Buffer.from(name, 'utf8');
        const crc = zlib.crc32(data);
        const local = Buffer.alloc(30);
        local.writeUInt32LE(0x04034b50, 0);
        local.writeUInt16LE(20, 4);
        local.writeUInt16LE(0x0800, 6); // utf-8 names
        local.writeUInt16LE(8, 8); // deflate
        local.writeUInt32LE(0, 10); // dos time/date 1980-01-00
        local.writeUInt32LE(crc, 14);
        local.writeUInt32LE(comp.length, 18);
        local.writeUInt32LE(data.length, 22);
        local.writeUInt16LE(nameBuf.length, 26);
        local.writeUInt16LE(0, 28);
        const central = Buffer.alloc(46);
        central.writeUInt32LE(0x02014b50, 0);
        central.writeUInt16LE(20, 4);
        central.writeUInt16LE(20, 6);
        central.writeUInt16LE(0x0800, 8);
        central.writeUInt16LE(8, 10);
        central.writeUInt32LE(0, 12);
        central.writeUInt32LE(crc, 16);
        central.writeUInt32LE(comp.length, 20);
        central.writeUInt32LE(data.length, 24);
        central.writeUInt16LE(nameBuf.length, 28);
        central.writeUInt32LE(offset, 42);
        locals.push(local, nameBuf, comp);
        centrals.push(central, nameBuf);
        offset += local.length + nameBuf.length + comp.length;
    }
    const cd = Buffer.concat(centrals);
    const end = Buffer.alloc(22);
    end.writeUInt32LE(0x06054b50, 0);
    end.writeUInt16LE(files.length, 8);
    end.writeUInt16LE(files.length, 10);
    end.writeUInt32LE(cd.length, 12);
    end.writeUInt32LE(offset, 16);
    return Buffer.concat([...locals, cd, end]);
};

/**
 * Minimal zip reader (stored + deflate, via the central directory) for tests: reads what
 * `zip()` and the VM's JSZip (`saveProjectSb3`) write. Checks every CRC.
 * @param {Uint8Array} input
 * @returns {Map<string, Buffer>}
 */
export const unzip = input => {
    const buf = Buffer.from(input.buffer, input.byteOffset, input.byteLength);
    let eocd = -1;
    for (let i = buf.length - 22; i >= Math.max(0, buf.length - 22 - 0xffff); i--) {
        if (buf.readUInt32LE(i) === 0x06054b50) { eocd = i; break; }
    }
    if (eocd < 0) throw new Error('not a zip: no end of central directory');
    const count = buf.readUInt16LE(eocd + 10);
    let p = buf.readUInt32LE(eocd + 16);
    const files = new Map();
    for (let n = 0; n < count; n++) {
        if (buf.readUInt32LE(p) !== 0x02014b50) throw new Error('bad central directory entry');
        const method = buf.readUInt16LE(p + 10);
        const crc = buf.readUInt32LE(p + 16);
        const compSize = buf.readUInt32LE(p + 20);
        const nameLen = buf.readUInt16LE(p + 28);
        const extraLen = buf.readUInt16LE(p + 30);
        const commentLen = buf.readUInt16LE(p + 32);
        const local = buf.readUInt32LE(p + 42);
        const name = buf.toString('utf8', p + 46, p + 46 + nameLen);
        if (buf.readUInt32LE(local) !== 0x04034b50) throw new Error(`bad local header for ${name}`);
        const start = local + 30 + buf.readUInt16LE(local + 26) + buf.readUInt16LE(local + 28);
        const raw = buf.subarray(start, start + compSize);
        let data;
        if (method === 0) data = Buffer.from(raw);
        else if (method === 8) data = zlib.inflateRawSync(raw);
        else throw new Error(`${name}: unsupported compression method ${method}`);
        if (zlib.crc32(data) !== crc) throw new Error(`${name}: CRC mismatch`);
        files.set(name, data);
        p += 46 + nameLen + extraLen + commentLen;
    }
    return files;
};

/**
 * Structural checks of an .sb3 (a subset of the spike's verify_sb3.py): project.json parses,
 * has a stage, and every costume/sound file is present with an md5 matching its name.
 * @param {Map<string, Buffer>} files result of unzip()
 * @returns {{project: any, problems: string[]}}
 */
export const checkSb3 = files => {
    const problems = [];
    if (!files.has('project.json')) return {project: null, problems: ['project.json missing']};
    const project = JSON.parse(files.get('project.json').toString('utf8'));
    if (!Array.isArray(project.targets) || project.targets.filter(t => t.isStage).length !== 1) problems.push('need exactly one stage');
    for (const t of project.targets || []) {
        for (const a of [...(t.costumes || []), ...(t.sounds || [])]) {
            const file = a.md5ext || `${a.assetId}.${a.dataFormat}`;
            if (!files.has(file)) problems.push(`${t.name}: ${file} missing`);
            else if (md5(files.get(file)) !== a.assetId) problems.push(`${t.name}: ${file} md5 mismatch`);
        }
    }
    return {project, problems};
};

const STAGE_SVG = '<svg xmlns="http://www.w3.org/2000/svg" width="480" height="360" viewBox="0 0 480 360"><rect width="480" height="360" fill="#ffffff"/></svg>';
const SPRITE_SVG = '<svg xmlns="http://www.w3.org/2000/svg" width="60" height="60" viewBox="0 0 60 60"><circle cx="30" cy="30" r="28" fill="#ff8800" stroke="#333" stroke-width="2"/></svg>';

const costume = (name, id, cx, cy) => ({
    name, assetId: id, md5ext: `${id}.svg`, dataFormat: 'svg', bitmapResolution: 1, rotationCenterX: cx, rotationCenterY: cy
});

export const fixtureProject = () => {
    const stageId = md5(STAGE_SVG);
    const spriteId = md5(SPRITE_SVG);
    const blocks = {
        flag: {opcode: 'event_whenflagclicked', next: 'forever', parent: null, inputs: {}, fields: {}, shadow: false, topLevel: true, x: 40, y: 40},
        forever: {opcode: 'control_forever', next: null, parent: 'flag', inputs: {SUBSTACK: [2, 'move']}, fields: {}, shadow: false, topLevel: false},
        move: {opcode: 'motion_movesteps', next: 'bounce', parent: 'forever', inputs: {STEPS: [1, [4, '10']]}, fields: {}, shadow: false, topLevel: false},
        bounce: {opcode: 'motion_ifonedgebounce', next: null, parent: 'move', inputs: {}, fields: {}, shadow: false, topLevel: false}
    };
    const project = {
        targets: [
            {isStage: true, name: 'Stage', variables: {}, lists: {}, broadcasts: {}, blocks: {}, comments: {}, currentCostume: 0,
                costumes: [costume('backdrop1', stageId, 240, 180)], sounds: [], volume: 100, layerOrder: 0, tempo: 60,
                videoTransparency: 50, videoState: 'off', textToSpeechLanguage: null},
            {isStage: false, name: 'Mi', variables: {}, lists: {}, broadcasts: {}, blocks, comments: {}, currentCostume: 0,
                costumes: [costume('ball', spriteId, 30, 30)], sounds: [], volume: 100, layerOrder: 1, visible: true,
                x: 0, y: 0, size: 100, direction: 90, draggable: false, rotationStyle: 'all around'}
        ],
        monitors: [],
        extensions: [],
        meta: {semver: '3.0.0', vm: '15.4.0', agent: 'marklabs-blocks fixture'}
    };
    return zip([
        ['project.json', JSON.stringify(project)],
        [`${stageId}.svg`, STAGE_SVG],
        [`${spriteId}.svg`, SPRITE_SVG]
    ]);
};
