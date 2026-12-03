# marklabs-blocks

A sandboxed player for Scratch 3 compatible (`.sb3`) projects, used by
[MarkLabs Learn](https://github.com/MarkLabs-Software/marklabs-learn) so teachers can play submitted
projects. It runs the unmodified upstream Scratch GUI in player-only mode (stage, green flag, stop,
full screen). There is no editor UI, no menu bar, no links to scratch.mit.edu and no Scratch logo
or cat. It is served from its own origin (Cloudflare Pages project `learn-blocks`) and talks to the
parent page only through `postMessage`.

MarkLabs is not affiliated with or endorsed by the Scratch Foundation. See [NOTICE](NOTICE).

## License and Corresponding Source (AGPL-3.0)

This repository is licensed under the [GNU AGPL v3](LICENSE). Every deployment ships `LICENSE.txt`,
`NOTICE.txt` and `source.json` (this repo, commit, upstream version and integrity) at its root.
The Corresponding Source of a deployment consists of:

- this repository at the commit in `/source.json` (player code, build scripts, headers);
- the upstream GUI, used unmodified: `@scratch/scratch-gui-standalone@15.4.0`, pinned in
  [gui.lock.json](gui.lock.json) with integrity
  `sha512-FKdUAwIbw3LQBAEhxAwXyOfWZLSiSQ6bSvvkko+CtM4GEVgNGDzwL5QkCsT/q7O/kBAGUv6fvk5sVDc6LTeyBA==`.
  Its source is the [scratch-editor monorepo at tag v15.4.0](https://github.com/scratchfoundation/scratch-editor/tree/v15.4.0).
  The MarkLabs spike found that building that tag gives a bundle byte-identical to the npm file
  (same md5).

`scripts/fetch-gui.mjs` refuses any tarball whose sha512 does not match the lock file.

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
npm test               # Vitest: bridge validation, origin checks, headers, build config
npm run build          # production dist/ (+ size report)
npm run build:dev      # dist/ + host-test.html + fixtures/test.sb3, allows http://localhost:5173
npx playwright install chromium && npm run test:e2e
npm run serve          # serves dist/ with _headers on http://127.0.0.1:4173
```

For a manual check, run `node scripts/serve.mjs --frame 4173 --host 5173` after `build:dev`, then
open `http://localhost:5173/host-test.html`.

**Size budget** (`scripts/build.mjs`): the build fails if any file is over 25 MiB (Pages limit),
if the total is over 32 MiB, or if there are more than 20,000 files. Today: 225 files, 21.6 MiB.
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
