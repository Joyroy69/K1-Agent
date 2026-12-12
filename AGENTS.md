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
`v15220-stop.py`, `theme.py`, `v1540-final.py`.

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
- Backups accept both `k1-agent` and `kdex-agent` app tags.
- `APP_VERSION` in `www/js/config.js` and `version` in `package.json` must match
  the release tag; `versionCode` is derived as `major*1e6 + minor*1e3 + patch`.
- A CI debug APK is signed with a key generated on that runner, so its certificate
  changes from run to run and it can never upgrade a production install. Only a
  release APK built with `KEYSTORE_BASE64` can. Compare certificates with
  `apksigner` or by reading the APK Signing Block, not by assuming.

## Test builds

The beta identity lives in the branch, not in the workflow: `capacitor.config.json`
(`com.joyanto.k1agent.beta`, "K1 Beta"), `package.json` (`2.0.0-beta`) and
`UPDATE_CHANNEL = 'beta'` in `www/js/config.js`. `release/k1-v2.0.0-beta` is the
stamped branch; building it with the normal workflow (`workflow_dispatch`,
`build_type=debug`) gives an APK that installs next to the real app: its own id,
storage, provider authority and receiver permission, and no production update check.

- `scripts/prepare-beta.mjs` applies that stamp to a checkout, for local builds.
- `scripts/prepare-android.mjs` takes the application id from `capacitor.config.json`
  (override with `K1_APP_ID`) and the label from `K1_APP_NAME`, so one workflow builds
  both identities. Leave both unset for the real app.
- `scripts/verify-apk.py` checks id, version, provider authorities, bundled web assets,
  plugin classes and the v2 signature block with the standard library only.
- `tests/v2-beta.py` covers the stamping and the beta About panel; `tests/v2-smoke.py`
  needs `python -m http.server 4011 --directory www` running.

`.github/workflows/android-beta.yml` is the dedicated beta workflow, but the token
used in this workspace cannot write `.github/workflows/` (403 on tree creation), so
it is not on GitHub yet; the branch build above is what produces the artifact.
