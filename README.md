# marklabs-blocks

Sandboxed frames for Scratch 3 compatible (`.sb3`) projects, used by
[MarkLabs Learn](https://github.com/MarkLabs-Software/marklabs-learn):

- **Player** (`/`, `/player.html`): teachers play submitted projects. The unmodified upstream
  Scratch GUI in player-only mode (stage, green flag, stop, full screen). Bridge protocol v1.
- **Editor** (`/editor`, "MarkLabs Blocks"): children build projects inside a Learn lesson. The
  full upstream editor with its menu bar hidden (Learn draws its own menu). Bridge protocol v2.
  See [Editor](#editor).

Neither frame has links to scratch.mit.edu, a Scratch logo or the cat. Both are served from their
own origin (Cloudflare Pages project `learn-blocks`) and talk to the parent page only through
`postMessage`.

MarkLabs is not affiliated with or endorsed by the Scratch Foundation. See [NOTICE](NOTICE).

## License and Corresponding Source (AGPL-3.0)

This repository is licensed under the [GNU AGPL v3](LICENSE). Every deployment ships `LICENSE.txt`,
`NOTICE.txt` and `source.json` (this repo, commit, upstream version and integrity) at its root.
The Corresponding Source of a deployment consists of:

- this repository at the commit in `/source.json` (player and editor code, build scripts,
  headers). The editor footer link "Mã nguồn" points at the same place: the tag on the built
  commit if there is one, otherwise the full commit hash (`scripts/lib/source.mjs`; production
  builds fail when neither is known);
- the upstream GUI, used unmodified: `@scratch/scratch-gui-standalone@15.4.0`, pinned in
  [gui.lock.json](gui.lock.json) with integrity
  `sha512-FKdUAwIbw3LQBAEhxAwXyOfWZLSiSQ6bSvvkko+CtM4GEVgNGDzwL5QkCsT/q7O/kBAGUv6fvk5sVDc6LTeyBA==`.
  Its source is the [scratch-editor monorepo at tag v15.4.0](https://github.com/scratchfoundation/scratch-editor/tree/v15.4.0).
  The MarkLabs spike found that building that tag gives a bundle byte-identical to the npm file
  (same md5).

`scripts/fetch-gui.mjs` refuses any tarball whose sha512 does not match the lock file.

To rebuild the upstream bundle from source (the procedure the spike used,
`marklabs-spikes/scratch-editor/REPORT.md`): clone the monorepo at tag `v15.4.0`, run
`PLAYWRIGHT_SKIP_BROWSER_DOWNLOAD=1 npm ci --ignore-scripts`, build the packages scratch-gui
depends on first, then scratch-gui's `build:dist-standalone`. Compare the md5 of the resulting
`dist/scratch-gui-standalone.js` with `vendor/gui-dist/scratch-gui-standalone.js`. scratch-gui's
`prepare` step downloads the micro:bit firmware; offline, copy the `.hex` file from the npm package.

## Embedding (Learn side)

```html
<iframe src="https://learn-blocks.pages.dev/?locale=vi" title="Trình chơi dự án"
        width="482" height="412" referrerpolicy="no-referrer"></iframe>
```

The frame only renders inside the origins in [config/origins.json](config/origins.json) (CSP
`frame-ancestors`). It only accepts messages from those exact origins, with
`event.source === window.parent`. After the first valid message it locks to that origin.
Production builds allow `https://learn-web-dsc.pages.dev` and `https://main.learn-web-dsc.pages.dev`.
`npm run build:dev` also allows `http://localhost:5173`. The deployed hostname may get a suffix
(for example `learn-blocks-xyz.pages.dev`) if Pages assigns one.

Protocol v1 ([src/bridge.js](src/bridge.js)). Every message is `{ns: 'marklabs-blocks', v: 1, type, id?, payload?}`.

| Direction | type | payload | reply |
|---|---|---|---|
| parent → frame | `loadProject` | `ArrayBuffer` .sb3 (zip, ≤ 20 MiB), transferable | `loaded {ok, error?}` |
| parent → frame | `start` / `stop` | none | `ack {ok, error?}` |
| parent → frame | `setLocale` | `'vi'` or `'en'` | `ack` |
| parent → frame | `ping` | none | `ready` (if ready) |
| frame → parent | `ready` | `{bridgeVersion: 1, locale}` | |
| frame → parent | `projectRunning` | `{running: boolean}` | |
| frame → parent | `error` | `{code, message}` (`bad_message`, `not_ready`, `blocked_request`, `csp_violation`, …) | |

Requests carry an `id` (`[A-Za-z0-9_-]{1,64}`), and the reply has the same `id`. Wait for `ready`
before sending anything else (or send `ping`). The parent must check `event.origin` (the player's
origin), `event.source === iframe.contentWindow` and the envelope, as `src/host-test.js` does.

## Editor

```html
<iframe src="https://learn-blocks.pages.dev/editor?locale=vi" title="MarkLabs Blocks"
        referrerpolicy="no-referrer" style="width:100%;height:100%"></iframe>
```

The upstream editor (min. width 1024 px) with `menuBarHidden`. Same origin allowlist, origin lock
and `event.source` check as the player ([config/origins.json](config/origins.json); dev builds add
`http://localhost:5173`). Vietnamese by default (`?locale=en` or `setLocale`). A footer line reads
"Tương thích Scratch 3. Dựa trên trình soạn thảo mã nguồn mở Scratch, không phải sản phẩm của
Scratch Foundation" with a "Mã nguồn" link to this repo at the built tag or commit.

What is off, and where:

- **No Scratch media (ADR-21).** The sprite, costume, sound and backdrop libraries never open
  (`src/policy.js` drops their `OPEN_MODAL` actions before the GUI store sees them). The
  "Surprise" and "Choose" entries of the add menus are hidden (`src/editor.css`). Upload,
  paint and the built-in costume/sound editors stay.
- **No Tutorials, telemetry, debug modal or Scratch Link connection modal.** The menu bar
  (logo, Share, Tutorials, account) is not rendered. The default project is our blank stage, so
  there is no cat. `noBeforeUnloadHandler` is on, so the frame never blocks Learn's navigation.
- **Extensions:** the extension library offers only pen, music and Makey Makey (no server,
  device, camera or microphone). The others are hidden there and refused if picked anyway. A
  project that already uses another builtin still loads (same list as the player).
- **Storage:** a GUIStorage with no web stores. Assets come only from the .sb3 the host sends.
  Library thumbnails resolve to an empty `data:` URL. `saveProject` always rejects: saving is
  the host's job (`getProject`). There is no backpack and no cloud variables. `guard.js` runs
  first, as in the player.
- **CSP** for `/editor` (and `/editor.html`): the player's policy with `connect-src 'self'` only.
  `_headers` detaches the global CSP first, so the document gets exactly one policy. No rule
  sets a cookie, and the frame makes no credentialed requests.

Protocol v2 ([src/bridge.js](src/bridge.js)): the same envelope with `v: 2`. The editor only
accepts v2, and the player only v1. All v1 requests and events work as above, plus:

| Direction | type | payload | reply |
|---|---|---|---|
| parent → frame | `loadProject` | same transferable `.sb3` as v1; optional **sibling** `view` (see below) | `loaded {ok: true}` or `loaded {ok: false, error}` |
| parent → frame | `getProject` | none | `project {ok, sb3?: ArrayBuffer, error?}` (transferred) |
| parent → frame | `setTitle` | string, ≤ 100 chars, no control characters | `ack` |
| frame → parent | `ready` | `{bridgeVersion: 2, mode: 'editor', locale}` | |
| frame → parent | `projectChanged` | none. Sent 800 ms after the last change; never caused by `loadProject` | |
| frame → parent | `blocksSnapshot` | `{targets: [{name, isStage, variables}], blocks: [{id, target, opcode, parent, next, topLevel, inputs, fields, substack, substack2}], ranGreenFlag}` after each load, with each `projectChanged`, and when the green flag is first pressed after a load | |

### Challenge view (optional, editor v2 only)

After `ready`, send the view on **each** challenge load, including local/server drafts and
restores. Omit it for standalone files. Do not wrap `payload`: an older v2 frame ignores
`view` and still opens the project; an older parent gets the default target and full toolbox.
There is no new handshake, event, storage or player option.

```js
// sb3 is an ArrayBuffer; frameOrigin is the exact origin of the editor.
iframe.contentWindow.postMessage({
    ns: 'marklabs-blocks', v: 2, type: 'loadProject', id: 'p1', payload: sb3,
    view: {
        initialTarget: {kind: 'stage'},
        tray: {
            stage: {blocks: ['event_whenflagclicked', 'looks_switchbackdropto', 'looks_nextbackdrop', 'control_wait']},
            sprite: {blocks: ['event_whenflagclicked', 'motion_movesteps', 'looks_show', 'looks_hide', 'control_wait']}
        },
        showAllToggle: 'afterFirstRun'
    }
}, frameOrigin, [sb3]);
```

- All three `view` keys are optional. Objects must be nonempty, plain and have only the
  documented keys. Unknown request keys or malformed views (including a `view` outside v2
  `loadProject`) return `error {code: 'bad_message', message}` with the valid request ID
  before applying any project or tray change. The ZIP signature, 20 MiB limit, origin,
  source and ID checks still apply. Never send markup, URLs, code, answers or grading rules.
- `initialTarget`: `{kind: 'stage'}` or `{kind: 'sprite', name: 'Mi'}`. Names are 1–100
  characters, not blank, with no controls or markup, URL or script delimiters
  (`< > : / \` and backtick, braces, parentheses, semicolon, equals). The VM selects
  once immediately after loading, even on draft reopen. Exact, case-sensitive names match
  original sprites only. No unique match means Scratch's default. Children can switch freely.
- `tray.stage` and `tray.sprite` (shared by all sprites) are independently optional; a missing
  tray shows everything. Each specifies `blocks`, `categories` or both (union, in Scratch order).
  `blocks` is 1–32 distinct static toolbox opcodes from `STATIC_BLOCKS` in
  [src/bridge.js](src/bridge.js), not shadows, arbitrary VM opcodes or extension blocks.
  `categories` is 1–9 distinct IDs: `motion`, `looks`, `sound`, `events`, `control`, `sensing`,
  `operators`, `variables`, `myBlocks`. The last two are dynamic and available only in full.
- `showAllToggle`: `never` (default), `always`, or Learn's `afterFirstRun`. The last reveals
  **Hiện tất cả khối / Thu gọn** on the first VM `PROJECT_START` (including parent `start`),
  not on individual script clicks. It stays available on configured targets until the next
  `loadProject`, which starts collapsed again. The setting is not saved in the `.sb3`.

This is a visual aid, not an execution or grading restriction. Existing scripts, hidden
opcodes, undo and the exported project are not filtered. Opening the extension library
restores the full toolbox before Scratch selects a category, including an already loaded one.
The allowlist in [src/policy.js](src/policy.js) still applies.

[src/tray.js](src/tray.js) intercepts `scratch-gui/toolbox/UPDATE_TOOLBOX` before render.
Scratch 15.4.0 supplies fresh `toolboxXML` for target/locale changes, `EXTENSION_ADDED` and
`BLOCKSINFO_UPDATE`. Only GUI-generated XML is parsed. The last result is cached by XML,
target kind and tray. Errors or an empty result use the original. Toggling replays the latest
original through Redux without `refreshWorkspace()`. Recheck this internal action and the
real flyout tests in [e2e/editor.spec.js](e2e/editor.spec.js) on GUI upgrades.

### Editor snapshot

`blocksSnapshot` ([src/snapshot.js](src/snapshot.js)) is Learn's one canonical shape (the zod
`blocksSnapshotSchema` in `packages/contracts/src/blocks-bridge.ts`; `isValidSnapshot` in
[src/bridge.js](src/bridge.js) is a plain-JS copy of it, used by the tests and host-test):

- `targets`: original targets with their scalar variable names (no lists; the Stage holds global ones).
- `blocks`: one entry per non-shadow block, scripts in depth-first order (block, the blocks in its other
  inputs, `SUBSTACK` mouths, then `next`). `inputs` maps an input name to the non-shadow block plugged into
  it (`SUBSTACK`/`SUBSTACK2` included) or `null` when only a shadow is there; `substack`/`substack2` repeat
  the two C-block mouths. `fields` holds the block's own fields plus the fields of the shadows in its
  inputs (menus such as `TOUCHINGOBJECTMENU`, literals such as `NUM`), as `scriptsFromBlocks` in Learn does.
- `ranGreenFlag`: false after every `loadProject`, true once the VM emitted `PROJECT_START` (green flag). A
  snapshot is sent when it flips, because running a project does not always raise `projectChanged`.
- **Size** (Learn drops snapshots above 64 KB): if the JSON is over 63 KB, the literal values go first
  (fields folded from literal shadows such as `math_number`/`text`, and `null` inputs), keeping block
  references and menu fields. If it is still over, whole scripts that do not fit are dropped, in order.
  Text is cut at 200 characters, at most 20 inputs and 20 fields per block, 100 targets, 10,000 blocks.
- The walk is iterative and visits each block once, so cycles or very deep nesting cannot hang the frame.

For a manual check, open `http://localhost:5173/host-test.html?mode=editor` after `build:dev`
and `serve`. Dev builds also expose `window.__mlbEditor = {vm, store}` inside the frame for e2e.

## Network and sandboxing

- **No external requests.** The storage has no web stores: assets come only from the .sb3.
  Cloud variables, the sprite/sound library (ADR-21), the backpack and Scratch Link are off.
  `src/guard.js` runs before the GUI bundle and rejects `fetch`/XHR/beacon/worker calls to other
  origins, plus every WebSocket and EventSource. It also reports CSP violations as bridge `error`
  events.
- **Extensions:** only builtin extensions load. The VM would load any other extension ID from a URL
  into a worker, so those projects fail with `loaded {ok:false}`. Face Sensing is refused too (its
  13 MB model is not shipped). Text to Speech and Translate load, but their server calls are blocked.
- **Content-Security-Policy** (`dist/_headers`, built from [scripts/lib/config.mjs](scripts/lib/config.mjs)):
  `default-src 'self'`, `frame-ancestors` = the allowed origins, `object-src 'none'`, `base-uri 'none'`.
  Exceptions:
  - `script-src 'unsafe-eval'` is **required by scratch-vm**. `vm.loadProject()` validates
    project.json with scratch-parser, which calls ajv 6 `compile()`, and ajv builds validators with
    `new Function`. Without it every load fails. No remote script source is allowed.
  - `style-src 'unsafe-inline'`: the bundle injects CSS with `<style>` tags, and React sets `style=` attributes.
  - `data:`/`blob:` for images, fonts and media: costumes render from data/blob URLs, and stage fonts are data URIs.
- `Cross-Origin-Resource-Policy: same-origin`, except `/static/assets/*` (`cross-origin`).
  scratch-svg-renderer loads `measure-svg.*.js` there from an opaque-origin `srcdoc` sandbox iframe.
  `X-Content-Type-Options: nosniff`, `Referrer-Policy: no-referrer`, and `Permissions-Policy` denies
  camera, microphone, USB, serial, Bluetooth and HID.
- **Caching:** the main bundle is renamed to `scratch-gui-standalone.<sha256-12>.js`. It, `chunks/*`
  and `static/assets/*` (hashed by upstream) are `immutable` for one year. HTML and the small player
  files use the Pages default (revalidate).

## Build locally

```bash
export PATH=$HOME/.local/node/bin:$PATH        # Node >= 22.12
npm ci --cache ./.npm-cache
npm run fetch-gui      # npm pack 15.4.0 -> vendor/, verify sha512, extract dist/ without .map, drop tutorial images
npm test               # Vitest: bridge v1/v2, target and tray, snapshots, origin checks, headers, limits, zip
npm run build          # production dist/ (+ size report)
npm run build:dev      # dist/ + host-test.html + fixtures/test.sb3, allows http://localhost:5173
npx playwright install chromium && npm run test:e2e
npm run serve          # serves dist/ with _headers on http://127.0.0.1:4173
```

For a manual check, run `node scripts/serve.mjs --frame 4173 --host 5173` after `build:dev`, then
open `http://localhost:5173/host-test.html`.

**Size budget** ([scripts/lib/limits.mjs](scripts/lib/limits.mjs), C8): the build fails unless
every file is under 25 MiB and there are fewer than 20,000 files (Pages limits), and if the total
is over 32 MiB. Today (player + editor): 228 files, 21.68 MiB.
The bundle is 16.5 MiB. Tutorial images (61 MiB), source maps, the library catalogs, the
non-standalone build and the Face Sensing model are left out.

## Why the spike's `ready` never arrived

`marklabs-spikes/scratch-editor/www/editor.html` had two independent bugs. Each one alone keeps
`ready` from ever being sent:

1. It waited for `loadingState === G.LoadingStates.SHOWING_WITHOUT_ID`. The standalone build exports
   `LoadingStates`, which is an **array** of state names (`Object.keys(LoadingState)`), and does not
   export the `LoadingState` enum. So the right-hand side was `undefined`, and the check could never
   be true.
2. It rendered the GUI without a `projectId` prop and without `HashParserHOC`. Nothing ever
   dispatched `setProjectId`, so the GUI stayed in `NOT_LOADED` and never reached
   `SHOWING_WITHOUT_ID`.

The `GET /test.sb3` seen in the preview came from clicking the manual "Load test.sb3" button, not
from `ready`. That handler then failed because `vm` was still `null`, so nothing was POSTed. The
player fixes both bugs. It passes `projectId: '0'`, and the builtin store holds our own blank
project (stage only, so no cat). It also compares against the string `'SHOWING_WITHOUT_ID'`.
