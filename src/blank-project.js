// The project the GUI loads as its "default project" (id '0') before the parent sends one.
// It replaces upstream's default project so the Scratch cat never appears (ADR-07):
// a stage with a plain white backdrop and no sprites.

export const BLANK_BACKDROP_SVG = '<svg xmlns="http://www.w3.org/2000/svg" width="480" height="360" viewBox="0 0 480 360"><rect width="480" height="360" fill="#ffffff"/></svg>';
// md5 of BLANK_BACKDROP_SVG (checked by test/blank-project.test.js)
export const BLANK_BACKDROP_ID = 'ff3f2e0196df3c7d286c4c13e441b003';

export const blankProject = () => ({
    targets: [{
        isStage: true,
        name: 'Stage',
        variables: {},
        lists: {},
        broadcasts: {},
        blocks: {},
        comments: {},
        currentCostume: 0,
        costumes: [{
            name: 'backdrop1',
            assetId: BLANK_BACKDROP_ID,
            md5ext: `${BLANK_BACKDROP_ID}.svg`,
            dataFormat: 'svg',
            bitmapResolution: 1,
            rotationCenterX: 240,
            rotationCenterY: 180
        }],
        sounds: [],
        volume: 100,
        layerOrder: 0,
        tempo: 60,
        videoTransparency: 50,
        videoState: 'off',
        textToSpeechLanguage: null
    }],
    monitors: [],
    extensions: [],
    meta: {semver: '3.0.0', vm: '15.4.0', agent: 'marklabs-blocks'}
});
