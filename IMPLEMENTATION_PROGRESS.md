# K1 2.0.0 - implementation progress

Branch of record: `release/k1-v2.0.0-rc1` (head `c987489e`). `main` is untouched. No `v2.0.0` release exists.

## Status

| Area | State | Evidence |
|---|---|---|
| V1 -> V2 in-place data migration | Verified | `upgrade_v2_check.py` 15/15 on emulator, `adb install -r` |
| V1 custom system prompt (`override` / `append`) | Verified | marker survives byte-for-byte, mode preserved |
| V1 reasoning-setting migration | Verified | `tests/v2-reasoning.py` 37 |
| Reasoning serialization / rejection per protocol | Verified | `tests/v2-reasoning.py` |
| Native bridge (the CRITICAL device bug) | Fixed + verified | `device_bridge.py` 12/12; logcat registers K1Native/K1Git/K1Remote |
| Read Aloud / TTS incl. Bengali | Verified on emulator | 16 voices, `bn-IN` + `bn-BD` present, `Speech.speak` resolves |
| Streaming / pacing / scroll anchoring | Verified | `tests/v2-stream.py` 14 |
| Chat, Markdown, errors | Verified | `tests/v2-chat.py` 55, `tests/v2-errors.py` 19 |
| System prompt suites | Verified | `tests/v2-sysprompt.py`, `v2-sysprompt-upgrade.py` 30 |
| MartLLM + ExperientialLabs presets / honesty | Verified | `tests/v2-providers.py` 18 |
| Beta identity + bridge diagnostics | Verified | `v2-android.py`, `v2-beta.py`, `v2-bridge.py`, `v2-smoke.py` all PASS |

## Full suite, production tree

`v2-chat` 55 | `v2-tts` 43 | `v2-reasoning` 37 | `v2-sysprompt` PASS | `v2-sysprompt-upgrade` 30 |
`v2-errors` 19 | `v2-providers` 18 | `v2-stream` 14 | `v2-android` PASS | `v2-beta` PASS |
`v2-bridge` PASS | `v2-smoke` PASS. Zero failures.

## The CRITICAL device bug

Cause: the beta stamp renamed the Android **application id**, which moved the launcher activity into a
package where `K1Native` was never registered. Every native call failed with
`"K1Native" plugin is not implemented on android` - model lists, folders, terminal, git, Read Aloud.

Fix: a test build may change only the application id and the launcher label. The Java
package/namespace and `capacitor.config.json` stay `com.joyanto.k1agent`; the manifest writes
fully-qualified component names; `scripts/prepare-android.mjs` deletes any stale `MainActivity.java`
outside the namespace; `tests/v2-android.py` fails the build if a mismatch reappears.

Proven in the shipped artifact: package `com.joyanto.k1agent.beta`, launcher activity
`com.joyanto.k1agent.MainActivity` - the class that actually calls `registerPlugin`.

## Signing compatibility - explicitly NOT verified

The emulator upgrade used a **locally rebuilt V1**, not the distributed artifact:

- V1 source tree `v1main/Joyroy69-K1-Agent-e5c16cf`, built locally to
  `android/app/build/outputs/apk/debug/app-debug.apk`.
- Signed with this machine's debug key: `CN=Android Debug`,
  SHA-256 `80e40f9795a19a8f473fafc037ce80943ed92882616cd7e342143b52fdb4b4b3`.
- The V2 test APK carries the **same** certificate, which is why `adb install -r` succeeded.

That proves **data/schema migration only**. It says nothing about the certificate of the V1 installed
on a real phone; a locally built debug APK would be rejected there with
`INSTALL_FAILED_UPDATE_INCOMPATIBLE` (observed for real on the beta package during this session).
`KEYSTORE_BASE64` / `KEYSTORE_PASSWORD` / `KEY_ALIAS` / `KEY_PASSWORD` are not readable here
(`GET /actions/secrets` -> 403), which is also why CI emitted `K1-debug.apk`.

## Published

`v2.0.0-beta.4` pre-release, asset `K1-2.0.0-beta.4.apk`, 13,012,812 B,
sha256 `8263d94a7f63c10bfc91833ecb764200c2a43be4d43616010573cd634eac03ad`, commit `c987489e`.
Application id `com.joyanto.k1agent.beta`, label **K1 Beta**, installs beside the production app.
Asset was re-downloaded and hashed: byte-identical, valid zip. **This is not `v2.0.0`.**

## Remaining

1. Production `v2.0.0`: **BLOCKED** on the four signing secrets. Smallest next action: run
   `android.yml` via `workflow_dispatch` with those secrets present.
2. Real-phone confirmation of the bridge fix: install beta.4, open Settings > About > Diagnostics.
3. Bengali Read Aloud on a physical phone depends on the installed voice data.
