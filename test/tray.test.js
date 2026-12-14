import {DOMParser, XMLSerializer} from '@xmldom/xmldom';
import {afterEach, beforeEach, describe, expect, it, vi} from 'vitest';
import {createTray, filterToolbox, selectInitialTarget} from '../src/tray.js';

describe('initial editing target', () => {
    const stage = {isStage: true, id: 'stage', isOriginal: true, getName: () => 'Stage'};
    const mi = {id: 'mi', isStage: false, isOriginal: true, getName: () => 'Mi'};
    const clone = {...mi, id: 'clone', isOriginal: false};
    const vmFor = (...targets) => ({
        runtime: {targets, getTargetForStage: () => targets.find(t => t.isStage)},
        editingTarget: targets[1] || targets[0],
        setEditingTarget: vi.fn()
    });
    it('selects the stage or exactly one original by name, ignoring clones', () => {
        const vm = vmFor(stage, mi);
        selectInitialTarget(vm, {kind: 'stage'});
        expect(vm.setEditingTarget.mock.calls).toEqual([['stage']]);
        const other = vmFor(stage, {...mi, id: 'b', getName: () => 'Mimi'}, clone, mi);
        selectInitialTarget(other, {kind: 'sprite', name: 'Mi'});
        expect(other.setEditingTarget.mock.calls).toEqual([['mi']]);
    });
    it('keeps the default if absent, already selected, missing, a clone only or ambiguous', () => {
        for (const [vm, target] of [
            [vmFor(stage, mi)], [vmFor(stage), {kind: 'stage'}], [vmFor(mi), {kind: 'stage'}],
            [vmFor(stage, mi), {kind: 'sprite', name: 'Mi'}],
            [vmFor(stage, mi), {kind: 'sprite', name: 'mi'}],
            [vmFor(stage, mi), {kind: 'sprite', name: 'Stage'}],
            [vmFor(stage, clone), {kind: 'sprite', name: 'Mi'}],
            [vmFor(stage, mi, {...mi, id: 'other'}), {kind: 'sprite', name: 'Mi'}]
        ]) {
            selectInitialTarget(vm, target);
            expect(vm.setEditingTarget).not.toHaveBeenCalled();
        }
    });
});

const menu = '<value name="BACKDROP"><shadow type="looks_backdrops"><field name="BACKDROP">A &amp; B</field></shadow></value>';
const xml = `<xml style="display: none">
    <category toolboxitemid="motion"><label text="No motion blocks"/></category><sep/>
    <category toolboxitemid="looks" name="Looks" colour="blue">
        <sep/><label text="Backdrops"/><block type="looks_switchbackdropto">${menu}</block>
        <sep gap="36"/><block type="looks_hide"/><sep/><block type="looks_show"/><sep/>
    </category><sep/>
    <category toolboxitemid="sound"><block type="sound_play"/></category><sep/>
    <category toolboxitemid="events"><block type="event_whenflagclicked"/><block type="event_broadcast"/><sep/></category>
    <sep/><category toolboxitemid="variables" custom="VARIABLE"/>
    <sep/><category toolboxitemid="myBlocks" custom="PROCEDURE"/>
    <sep/><category toolboxitemid="pen"><block type="pen_clear"/></category>
</xml>`;
const stage = {blocks: ['looks_show', 'looks_switchbackdropto'], categories: ['events']};
const sprite = {blocks: ['sound_play']};
const action = toolboxXML => ({type: 'scratch-gui/toolbox/UPDATE_TOOLBOX', toolboxXML});

beforeEach(() => {
    vi.stubGlobal('DOMParser', DOMParser);
    vi.stubGlobal('XMLSerializer', XMLSerializer);
});
afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
});

describe('toolbox XML', () => {
    it('unions blocks and categories in GUI order, preserving labels, inputs, shadows and only interior gaps', () => {
        expect(filterToolbox(xml, stage).replace(/>\s+</g, '><')).toBe(
            '<xml style="display: none"><category toolboxitemid="looks" name="Looks" colour="blue">' +
            `<label text="Backdrops"/><block type="looks_switchbackdropto">${menu}</block>` +
            '<sep gap="36"/><block type="looks_show"/></category><sep/>' +
            '<category toolboxitemid="events"><block type="event_whenflagclicked"/>' +
            '<block type="event_broadcast"/></category></xml>'
        );
    });
    it('retains dynamic callbacks only as explicitly selected whole categories, even without blocks', () => {
        const categories = ['myBlocks', 'variables', 'motion'];
        expect(filterToolbox(xml, {categories}).replace(/>\s+</g, '><')).toBe(
            '<xml style="display: none"><category toolboxitemid="variables" custom="VARIABLE"/>' +
            '<sep/><category toolboxitemid="myBlocks" custom="PROCEDURE"/></xml>'
        );
        expect(filterToolbox(xml, {categories: ['variables']})).not.toContain('PROCEDURE');
        expect(filterToolbox(xml, {categories: ['myBlocks']})).not.toContain('VARIABLE');
    });
    it('fails open on a missing/empty tray, invalid XML or failed serialization', () => {
        expect(filterToolbox(xml)).toBe(xml);
        expect(filterToolbox(xml, {blocks: ['control_wait']})).toBe(xml);
        for (const invalid of ['<xml/>', '<parsererror/>', '<xml><parsererror/></xml>', '<toolbox/>']) {
            expect(filterToolbox(invalid, stage)).toBe(invalid);
        }
        vi.spyOn(XMLSerializer.prototype, 'serializeToString').mockImplementation(() => { throw new Error(); });
        expect(filterToolbox(xml, stage)).toBe(xml);
    });
});

describe('toolbox dispatch', () => {
    const setup = () => {
        const dispatch = vi.fn(a => a);
        const toggle = vi.fn();
        const target = {isStage: true};
        return {tray: createTray(dispatch, () => target, toggle), dispatch, toggle, target};
    };
    it('memoises only the latest XML, kind and config; no filtering without a matching tray', () => {
        const {tray, target} = setup();
        const parse = vi.spyOn(DOMParser.prototype, 'parseFromString');
        const original = action(xml);
        expect(tray.dispatch(original)).toBe(original);
        tray.reset({tray: {stage}});
        target.isStage = false;
        expect(tray.dispatch(original)).toBe(original);
        expect(parse).not.toHaveBeenCalled();
        target.isStage = true;
        expect(tray.dispatch(original).toolboxXML).not.toContain('sound_play');
        tray.dispatch(action(xml));
        expect(parse).toHaveBeenCalledTimes(1);
        tray.reset({tray: {stage, sprite}});
        tray.dispatch(original);
        target.isStage = false;
        expect(tray.dispatch(original).toolboxXML).not.toContain('looks_show');
        const localized = action(xml.replace('Looks', 'Hiển thị'));
        expect(tray.dispatch(localized).toolboxXML).not.toContain('pen_clear');
        expect(parse).toHaveBeenCalledTimes(4);
        tray.reset();
        expect(tray.dispatch(original)).toBe(original);
    });
    it('replays the most recent original, expands before library selection and resets on a draft load', () => {
        const {tray, dispatch, toggle} = setup();
        const view = {tray: {stage}, showAllToggle: 'afterFirstRun'};
        tray.reset(view);
        tray.dispatch(action(xml));
        expect(toggle).toHaveBeenLastCalledWith(false, false);
        tray.firstRun();
        expect(toggle).toHaveBeenLastCalledWith(true, false);
        tray.toggle();
        expect(dispatch).toHaveBeenLastCalledWith(action(xml));
        const localized = action(xml.replace('Looks', 'Hiển thị'));
        expect(tray.dispatch(localized)).toBe(localized);
        tray.toggle();
        expect(dispatch.mock.lastCall[0].toolboxXML).toContain('Hiển thị');
        expect(dispatch.mock.lastCall[0].toolboxXML).not.toContain('pen_clear');
        const open = {type: 'scratch-gui/modals/OPEN_MODAL', modal: 'extensionLibrary'};
        tray.dispatch(open);
        expect(dispatch.mock.calls.slice(-2)).toEqual([[localized], [open]]);
        tray.reset(view);
        expect(tray.dispatch(localized).toolboxXML).not.toContain('pen_clear');
        expect(toggle).toHaveBeenLastCalledWith(false, false);
    });
    it('shows the toggle only on configured targets and only under the requested policy', () => {
        const {tray, toggle, target} = setup();
        for (const showAllToggle of [undefined, 'never', 'always']) {
            tray.reset({tray: {stage}, showAllToggle});
            target.isStage = true;
            tray.dispatch(action(xml));
            expect(toggle).toHaveBeenLastCalledWith(showAllToggle === 'always', false);
            tray.firstRun();
            expect(toggle).toHaveBeenLastCalledWith(showAllToggle === 'always', false);
            target.isStage = false;
            tray.dispatch(action(xml));
            expect(toggle).toHaveBeenLastCalledWith(false, false);
        }
    });
});
