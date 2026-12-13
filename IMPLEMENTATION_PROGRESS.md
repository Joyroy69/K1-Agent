# K1 V2 — Implementation Progress

Last updated: 2026-12-13 (session continuation after iteration limit)

Target: K1 `2.0.0` (versionCode `2000000`), app id `com.joyanto.k1agent`, repo `Joyroy69/K1-Agent`.
Branch of record: `release/k1-v2.0.0-rc1` (local tree is ahead of it; see "Checkpoint" below).

---

## 1. Status summary

| Area | State |
|---|---|
| V1 → V2 in-place data migration (chats, messages, settings, custom prompt) | **Implemented + verified** |
| V1 custom system prompt (`override` / `append`) preservation | **Implemented + verified** |
| V1 reasoning-setting migration (`think: 'off'/'low'/...` → keyed reasoning choice) | **Implemented + verified** |
| Multi-provider reasoning capability matrix (incl. MartLLM, ExperientialLabs) | **Implemented**, matrix **not unit-tested** (gap) |
| Reasoning effort request serialization + rejection handling | **Implemented + verified** |
| CRITICAL physical-device bug (beta package / native plugin mismatch) | **Fixed + verified on emulator**; real-phone confirmation **not possible here** |
| Native Android plugin runtime (K1Native, K1Git, K1Remote, TTS) | **Implemented + verified on emulator** |
| Read Aloud / TTS | **Implemented + verified** (fake engine suite + real Android engine) |
| Streaming / pacing / scroll anchoring | **Implemented + verified** |
| Chat UI polish + Markdown (tables, code, copy) | **Implemented + verified** |
| Production-signed `K1-release.apk` + `v2.0.0` release | **BLOCKED** — signing secrets not accessible |
| Installable beta APK with latest code | **Pending rebuild** (see §6) |

---

## 2. Signing verification — explicit answer

The user asked to distinguish emulator migration compatibility from **signing** compatibility
with the actually-installed V1. Explicit answer:

- The emulator upgrade test used a **locally rebuilt V1 debug APK**, built from the V1 source tree
  at `v1main/Joyroy69-K1-Agent-e5c16cf` (`android/app/build/outputs/apk/debug/app-debug.apk`).
- That APK is signed with the **local debug keystore**:
  `CN=Android Debug`, cert SHA-256 `80e40f9795a19a8f473fafc037ce80943ed92882616cd7e342143b52fdb4b4b3`.
- The V2 test APK is signed with the **same local debug keystore** (identical digest above).
- The **real distributed V1** was signed in CI with a **production keystore** injected from the
  repository secrets `KEYSTORE_BASE64` / `KEYSTORE_PASSWORD` / `KEY_ALIAS` / `KEY_PASSWORD`
  (see `.github/workflows/android.yml`, "Prepare signing (release only)").
- Those secrets are **not readable with the available token**
  (`GET /repos/.../actions/secrets` → `403 Resource not accessible by personal access token`),
  and no V1 release asset exists any more (`/releases` returns only `v2.0.0-beta.2`).

**Conclusion:** the emulator run proves **data/schema migration compatibility only**. It does **not**
prove that a locally built APK can replace the user's installed V1. Signing compatibility with the
real V1 is **UNVERIFIED** and cannot be verified from this environment. The correct path is the
existing CI workflow with the production secrets, which produces the signature the device expects.

---

## 3. Completed and verified work

### 3.1 Migration (T1) — 15/15 checks
`upgrade_v2_check.py` against an emulator upgraded in place (`adb install -r`):
version 2.0.0; custom prompt marker `K1-UPGRADE-MARKER-9f3a` survives byte-for-byte; prompt mode
preserved; memory/chat/messages/title survive; V1 chat still addressable; `theme`, `showThinking`,
`tokenSaving` preserved; no V1 key dropped; no unexpected V2 keys.

### 3.2 V1 reasoning migration
`agent.js: migrateThink(chat, provider, apiModel, settings)` converts a bare V1 level into a keyed
choice; `main.js: migrateChatReasoning()` runs it on chat open. Covered by `tests/v2-reasoning.py`
(37 passed) including "a V1 high level migrates to High", "V1 off → Auto", "V1 level on a
non-reasoning model → Auto", and "V1 chats migrate on open".

### 3.3 CRITICAL device bug
Root cause: the beta stamp renamed the Android **application id**, which moved the launcher activity
into a package where `K1Native` was never registered, so every native call failed with
`"K1Native" plugin is not implemented on android`.
Fix: a test build may change only the application id + launcher label; the Java package/namespace and
`capacitor.config.json` stay `com.joyanto.k1agent`; the manifest writes fully-qualified component
names; a second `MainActivity` fails the build (`tests/v2-android.py`: "package mismatch fails the build").

Verified on emulator-5554 with `device_bridge.py` — **12/12 pass**:
- running as a native app; `K1Native.ping` answers; package `com.joyanto.k1agent`; version `2.0.0`;
- `git` and `remote` helpers reachable; no "not implemented" error;
- native HTTP through the plugin returns the mock model list (200, `mock-1`);
- TTS plugin answers (engine `com.google.android.tts`); Termux plugin answers.
Logcat confirms `Registering plugin instance: K1Native`, `K1Git`, `K1Remote`.

### 3.4 Read Aloud / TTS
`tests/v2-tts.py` — 43 passed (off = silent, auto-read exactly once, manual replay, pause/resume/stop,
rapid switches, long Unicode, missing engine, failure recovery, non-answer channels excluded).
Real Android engine on emulator: 9 offline en-US voices enumerated, `ttsSpeak` resolves.
**Note:** the emulator image has **no Bengali voice installed** (`bn` count = 0). Bengali playback
therefore needs a voice installed on the device; the app exposes Android's TTS settings for that.

### 3.5 Streaming, UI, Markdown
- `tests/v2-stream.py` — 14 passed (paced display, jump-to-latest, show-full-response, final fidelity,
  no duplicate text, reader not yanked at end, no page errors).
- `tests/v2-chat.py` — 55 passed; `tests/v2-errors.py` — 19 passed.
- `tests/v2-sysprompt.py` — 34 checks passed; `tests/v2-sysprompt-upgrade.py` — 30 passed.
- `tests/v2-bridge.py`, `tests/v2-beta.py`, `tests/v2-smoke.py`, `tests/v2-android.py` — PASS.

### 3.6 MartLLM / ExperientialLabs
Both are first-class presets in `www/js/providers.js: PRESETS`
(`martllm` → `https://api.martllm.com/v1`; `experientiallabs` → `https://api.experientiallabs.ai/v1`),
and `capabilities.js` documents MartLLM's `supports_reasoning` / `supported_parameters` discovery.
`tests/v2-providers.py` (**18 passed**) now asserts both presets, that neither route is given a
fabricated effort value (`control == 'unknown'`, Auto sends no field), that ExperientialLabs carries a
five-level user profile (low/medium/high/xhigh/max, default medium), that a configured profile
serializes to `reasoning_effort`, and that an Anthropic route never receives that field.

### 3.7 Automatic / manual / provider-managed configuration
`main.js: openReasoningSettings()` exposes three modes — **Automatic** (verified docs + the provider's
own model record), **Provider managed** (send nothing), **Manual** (the user's own values) — with a
capability source, a last-refresh age, a local request preview and a reset. `suggestedProfileFor()`
supplies the documented defaults. The model-record refresh path is `refreshReasoningMeta()`.

---

## 4. Remaining tasks

1. **Add targeted capability tests** for MartLLM + ExperientialLabs (matrix record, payload fields,
   rejection path). — next up
2. **Rebuild the beta APK** from the current tree and publish it as a beta pre-release (not `v2.0.0`).
3. **Production release** `v2.0.0` — **BLOCKED** on signing secrets (§2). Not attempted per instruction
   ("do not publish a production release").
4. **Real-phone confirmation** of the bridge fix — requires the user's device.

---

## 5. Blockers

| Blocker | Why | Smallest next action |
|---|---|---|
| Production signing | secrets unreadable with available token | run the existing `android.yml` workflow with production secrets, or provide `KEYSTORE_BASE64` etc. |
| Real-phone bug confirmation | no physical device attached (`adb devices` = emulator only) | user installs the beta APK on the phone and opens Settings > About > Diagnostics |
| Bengali TTS | no `bn` voice on the emulator image | install Bengali voice data on the device (Settings > Voice > open Android TTS settings) |

---

## 6. Checkpoint

No `git` binary exists in this environment, so checkpoints are made by snapshotting the tree and
committing through the GitHub Git Data API (`ci_push.py` / `ci_diff.py`) to a non-`main` branch.
The local tree is ahead of `release/k1-v2.0.0-rc1` by 20 files (see checkpoint commit).

Excluded from checkpoints: `.venv/`, `node_modules/`, `android/` (generated), `__pycache__/`,
`*.apk`, keystores, `shots/`.
