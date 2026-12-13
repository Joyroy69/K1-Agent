# K1 workspace notes

Capacitor Android app; the UI is plain ES modules in `www/` with no bundler.
`scripts/prepare-android.mjs` patches the generated Android project (package
`com.joyanto.k1agent`, `K1*` Java classes, splash, versionCode).

## Working in this environment

- `git` is **not** installed here. Publish by driving the GitHub Git Data API
  (`git/blobs` -> `git/trees` -> `git/commits` -> PATCH `git/refs/heads/main`).
  Compare against the remote tree with `git/trees?recursive=1` and blob SHA-1
  (`sha1("blob <len>\0" + bytes)`) to send only real changes.
- A token without the `workflow` scope cannot create blobs/trees that touch
  `.github/workflows/**` (403 "Resource not accessible by personal access
  token"). Push the workflow file in a separate commit with a workflow-scoped
  token.
- Artifact download: `GET /actions/artifacts/<id>/zip` answers 302 to a signed
  URL that rejects the `Authorization` header, so follow the redirect without it.

## Tests

`tests/*.py` are Playwright scripts; each starts its own static server on
port 4011 (mock model servers on 4010/4012 live in `tests/v15220-mock.py` and
`tests/v1541-mock.py`). Run them with the local venv:

```
.venv\Scripts\python.exe tests\v100-rebrand.py
```

Around 50 suites fail on the untouched upstream baseline in this environment
(they expect `/tmp`-style paths or seeded fixtures), so compare any failure
against a pristine checkout before blaming a change. Reliable green suites:
`v100-rebrand.py`, `v138-about.py`, `v1502-update.py`, `v1541-sysprompt.py`,
`v15220-stop.py`, `theme.py`, `v1540-final.py`, `v2-android.py`, `v2-beta.py`,
`v2-bridge.py`.

`v2-android.py` generates Android projects from `capacitor.config.json` (production
and beta) and asserts the packaged launcher activity is the class that registers
the plugin; it needs Node and a writable temp dir but no SDK. `v2-bridge.py` swaps
`vendor/capacitor.js` for a stub and checks that Settings > About and the
Diagnostics sheet report the bridge truthfully, both when the plugin answers and
when it throws Capacitor's "not implemented" error.

To exercise a real build, the emulator probe used for the 2.0.0-beta.2 fix:
create an AVD from `system-images;android-33;google_apis;x86_64`, boot it headless,
`adb install -r` the APK, start the launcher activity, `adb forward tcp:9222
localabstract:webview_devtools_remote_<pid>`, then talk CDP
(`Runtime.evaluate` with `awaitPromise`) to `window.Capacitor.Plugins.K1Native.ping()`.
Playwright's `connect_over_cdp` does not work against an Android WebView.

Two failure shapes are almost always a stale test, not a regression, and both
reproduce on the untouched 1.55.0 tree:

- A tag or version baked into the assertion. `v1502-update.py` used to mock
  `v1.99.x` as "newer", which stopped being true at 2.0.0; mock a tag far above
  any real version (`v99.0.1`) instead.
- A selector from older markup. `v138-about.py` looked for `a.link` and clicked
  `#updGo` unconditionally, but the repo link is `#srcBtn` and the panel checks
  by itself when it opens, so `#updGo` is only there when nothing newer exists.

## V2 surfaces (2.0.0)

- Reasoning lives on the chat as `chat.reasoning = { key: '<provider>|<apiModel>', id }`;
  `reasoningByModel` in settings remembers the last choice per model. `migrateThink()`
  in `www/js/agent.js` converts V1 chats (`chat.think`) on open: `high` stays `high`,
  `off` becomes Auto, unsupported levels fall back to Auto. Never send
  `reasoning_effort` for Auto - the field must be absent, not empty.
- Provider capability data (`caps.options`) decides what the thinking sheet offers;
  unknown endpoints get Auto only and o1-style models get no choices.
- Read aloud is `ttsOn` (default off) plus `ttsAuto`; nothing is spoken or drawn
  while it is off. Speech text is built from the answer only, never from thinking
  or tool output.
- Streaming pace is `streamMode` (instant/smooth/readable). `followBottom` in
  `main.js` keeps the view following only while the reader is at the bottom;
  scrolling up sets it false and shows `#jumpBtn`.

Suites for these: `v2-chat.py`, `v2-tts.py`, `v2-reasoning.py`, `v2-sysprompt.py`,
`v2-sysprompt-upgrade.py`, `v2-stream.py` (all green here), plus `v2-smoke.py` as a
diagnostic. `v2-sysprompt-upgrade.py` seeds the settings object exactly as 1.55.0
wrote it, so it fails loudly if a V2 key ever starts to interfere with the V1
custom prompt.

## Invariants

- `www/js/db.js` database name and the `kdex-*` localStorage keys are kept on
  purpose: renaming them would orphan every existing chat and setting.
- The launcher activity must stay in the package that declares `K1NativePlugin` and
  call `registerPlugin`: Capacitor resolves `<activity android:name=".MainActivity">`
  against the Gradle **namespace**, and a plugin is only reachable from the bridge of
  the activity that registered it. Renaming the namespace to stamp a test build puts
  the launcher in a package with no plugin, so every native call fails on the device
  with `"K1Native" plugin is not implemented on android`. `scripts/verify-apk.py`
  fails a build whose launcher has no plugin beside it.
- Backups accept both `k1-agent` and `kdex-agent` app tags.
- `APP_VERSION` in `www/js/config.js` and `version` in `package.json` must match
  the release tag; `versionCode` is derived as `major*1e6 + minor*1e3 + patch`.
- A CI debug APK is signed with a key generated on that runner, so its certificate
  changes from run to run and it can never upgrade a production install. Only a
  release APK built with `KEYSTORE_BASE64` can. Compare certificates with
  `apksigner` or by reading the APK Signing Block, not by assuming.

## Test builds

The beta identity lives in the branch, not in the workflow: `k1-beta.json`
(`com.joyanto.k1agent.beta`, "K1 Beta"), `package.json` (`2.0.0-beta.2`) and
`UPDATE_CHANNEL = 'beta'` in `www/js/config.js`. `release/k1-v2.0.0-beta` is the
stamped branch; building it with the normal workflow (`workflow_dispatch`,
`build_type=debug`) gives an APK that installs next to the real app: its own id,
storage, provider authority and receiver permission, and no production update check.

- `capacitor.config.json` is deliberately **not** stamped. It decides the Gradle
  namespace when `npx cap add android` creates the project, and `2.0.0-beta` stamped it
  to the beta id, which moved the launcher into `com.joyanto.k1agent.beta` where the
  plugin is not registered. The beta identity is applied by `k1-beta.json` instead.
- `scripts/prepare-beta.mjs` applies the same stamp to a checkout, for local builds.
- `scripts/prepare-android.mjs` takes the application id from `k1-beta.json` when it
  exists (override with `K1_APP_ID`) and the label from `K1_APP_NAME`, writes
  fully-qualified component names so the manifest never depends on the namespace, and
  keeps the production namespace. Leave both unset for the real app.
- `scripts/verify-apk.py` checks id, version, provider authorities, bundled web assets,
  plugin classes, the launcher activity and the v2 signature block with the standard
  library only.
- `tests/v2-beta.py` covers the stamping and the beta About panel; `tests/v2-android.py`
  covers the generated projects; `tests/v2-smoke.py` needs
  `python -m http.server 4011 --directory www` running.

`.github/workflows/android-beta.yml` is the dedicated beta workflow. It is now on
GitHub (the workflow-scoped token landed it); the branch build above is what
produces the artifact.

## Release gates learned the hard way

- **Label must be derived from the app id, not only set when a beta name is
  passed.** The old `appName = K1_APP_NAME || beta.appName || ''` left a stale
  `K1 Beta` in `strings.xml` when a production build ran over a tree a beta run
  had already stamped, so the production package `com.joyanto.k1agent` shipped
  labelled "K1 Beta". A test that only builds a *fresh* production tree cannot
  see this: it has to prepare beta, then prepare production, then read
  `strings.xml`. That `restamp` case is now in `tests/v2-beta.py`.
- **`paintThink` must keep the `live` class.** Reusing one reasoning card instead
  of rebuilding it meant the incremental painter created `details` with
  `className='think'` and never added `live`, so a streaming thinking answer
  looked finished. `thinkState` returns `live`, and the painter applies
  `'think' + (live ? ' live' : '')` both on create and on reuse.
  `tests/v100-rebrand.py` ("reasoning card marked live") catches it.
- **A bare exit 0 with no PASS/RESULT lines means the static server on :4011 is
  missing**, not that the suite passed. Count PASS/FAIL.
- **The local tree is not a superset of the remote.** `.github/workflows/*` and
  `package-lock.json` exist on GitHub but not here, so replacing the tree
  wholesale deletes them and breaks CI. Push an explicit path list with
  `base_tree` and confirm the commit reports the expected file count.

## Signing

`scripts/prepare-android.mjs` patches `signingConfigs` only when `K1_KEYSTORE`
is set, reading the other three values from `K1_KEYSTORE_PASSWORD`,
`K1_KEY_ALIAS`, `K1_KEY_PASSWORD` — nothing secret lives in the repo.
`assembleRelease` with a throwaway PKCS12 key produces an APK signed by that key
instead of `CN=Android Debug`, which is the proof the wiring is correct.
`CONTRIBUTING.md` documents the four CI secrets (`KEYSTORE_BASE64`,
`KEYSTORE_PASSWORD`, `KEY_ALIAS`, `KEY_PASSWORD`). Keep any real keystore out of
the repo and backed up: an update only installs over the previous app when it is
signed with the same key, and V1 users must keep upgrading losslessly.
