// scratch-gui-standalone 15.4.0: containers/blocks.jsx sends the same action for
// workspace (including target/locale), EXTENSION_ADDED and BLOCKSINFO_UPDATE.
const UPDATE_TOOLBOX = 'scratch-gui/toolbox/UPDATE_TOOLBOX';

export const selectInitialTarget = (vm, target) => {
    if (!target) return;
    let match;
    if (target.kind === 'stage') {
        match = vm.runtime.getTargetForStage();
    } else {
        const matches = vm.runtime.targets.filter(t => t.isOriginal && !t.isStage && t.getName() === target.name);
        if (matches.length === 1) match = matches[0];
    }
    if (match && match.id !== vm.editingTarget?.id) vm.setEditingTarget(match.id);
};

// Keep just one separator between surviving items, never at either end.
const tidySeparators = parent => {
    let hasItem = false;
    let pending = null;
    for (const child of Array.from(parent.children)) {
        if (child.localName !== 'sep') {
            hasItem = true;
            pending = null;
        } else if (!hasItem || pending) {
            parent.removeChild(child);
        } else {
            pending = child;
        }
    }
    if (pending) parent.removeChild(pending);
};

const keepCategory = (category, tray) => {
    const id = category.getAttribute('toolboxitemid');
    const whole = tray.categories?.includes(id);
    const custom = category.getAttribute('custom');
    if (custom) {
        return whole && ((id === 'variables' && custom === 'VARIABLE') || (id === 'myBlocks' && custom === 'PROCEDURE'));
    }
    let kept = false;
    for (const child of Array.from(category.children)) {
        if (child.localName !== 'block') continue;
        // Never walk the contents of a block: values, menus and shadows belong to it.
        if (whole || tray.blocks?.includes(child.getAttribute('type'))) kept = true;
        else category.removeChild(child);
    }
    if (kept) tidySeparators(category);
    return kept;
};

export const filterToolbox = (xml, tray) => {
    if (!tray) return xml;
    try {
        const doc = new DOMParser().parseFromString(xml, 'application/xml');
        const root = doc.documentElement;
        if (root.localName !== 'xml' || doc.getElementsByTagName('parsererror').length) return xml;
        let kept = false;
        for (const child of Array.from(root.children)) {
            if (child.localName === 'sep') continue;
            if (child.localName !== 'category') return xml;
            if (keepCategory(child, tray)) kept = true;
            else root.removeChild(child);
        }
        if (!kept) return xml;
        tidySeparators(root);
        return new XMLSerializer().serializeToString(root);
    } catch {
        // A tray is guidance, not a project load requirement.
        return xml;
    }
};

export const createTray = (dispatch, getTarget, renderToggle) => {
    let original;
    let view;
    let expanded = false;
    let ran = false;
    let last;

    const currentTray = () => {
        const target = getTarget();
        const kind = target?.isStage ? 'stage' : 'sprite';
        return {kind, config: target && view?.tray?.[kind]};
    };
    const updateToggle = config => {
        const mode = view?.showAllToggle;
        const visible = config && (mode === 'always' || (mode === 'afterFirstRun' && ran));
        renderToggle(Boolean(visible), expanded);
    };
    const update = () => {
        const {kind, config} = currentTray();
        updateToggle(config);
        if (!original) return;
        if (!config || expanded) return dispatch(original);
        const xml = original.toolboxXML;
        if (!last || last.xml !== xml || last.kind !== kind || last.config !== config) {
            last = {xml, kind, config, filtered: filterToolbox(xml, config)};
        }
        return dispatch({...original, toolboxXML: last.filtered});
    };

    return {
        reset (nextView) {
            const wasFiltered = view?.tray && !expanded;
            view = nextView;
            expanded = false;
            ran = false;
            last = undefined;
            renderToggle(false, false);
            if (wasFiltered && original) dispatch(original);
            original = undefined;
        },
        firstRun () {
            ran = true;
            if (view?.showAllToggle === 'afterFirstRun') updateToggle(currentTray().config);
        },
        toggle () {
            expanded = !expanded;
            update();
        },
        dispatch (action) {
            if (!view?.tray) return dispatch(action);
            if (action?.type === UPDATE_TOOLBOX) {
                original = action;
                return update();
            }
            // The library can select even an already-loaded extension synchronously.
            // Restore all categories before it tries to select one by ID.
            if (action?.type === 'scratch-gui/modals/OPEN_MODAL' && action.modal === 'extensionLibrary' && !expanded) {
                expanded = true;
                update();
            }
            return dispatch(action);
        }
    };
};
