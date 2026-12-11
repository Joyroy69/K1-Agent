<div align="center">

<img src="www/img/logo.png" width="132" alt="K1">

# K1

**A private AI assistant and coding partner that lives on your Android phone.**

Open a folder, describe what you want, review every change as a diff, then commit and push with the built-in Git.

![Version](https://img.shields.io/badge/version-1.55.0-CC1122)
![Platform](https://img.shields.io/badge/platform-Android%208%2B-3ddc84)
![License](https://img.shields.io/badge/license-source--available-CC1122)
![Built with](https://img.shields.io/badge/built%20with-Capacitor%208-2f6fed)

Developer: **Joyanto Roy Chowdhury**

</div>

---

Bring your own API key. No server, no account, no analytics. Your keys, chats and files stay on your phone.

## Contents

- [Installing](#installing)
- [First run](#first-run)
- [The screen, piece by piece](#the-screen-piece-by-piece)
- [Settings, section by section](#settings-section-by-section)
- [What the assistant can do](#what-the-assistant-can-do)
- [Git in the app](#git-in-the-app)
- [Safety model](#safety-model)
- [Privacy](#privacy)
- [Build from source](#build-from-source)
- [Troubleshooting](#troubleshooting)
- [Contributing](#contributing)
- [License](#license)

---

## Installing

1. Open the **Releases** page of this repository on your phone and download `K1-release.apk` (or `K1-debug.apk` from a workflow run).
2. Open the file and allow installs from your browser or file manager. This is normal for apps that are not distributed through Google Play.
3. New versions install straight over the old one. Chats and settings are kept.

## First run

1. **Pick a model.** Tap **Add provider**, choose the service, paste the API key and select one or more models.
2. **Open a folder** (optional but recommended). Tap **Add folder** and choose a project folder. Android does not allow an app to take the whole storage, so pick a subfolder such as `Documents/projects/my-site`.
3. **Ask for something.** Describe the change, attach a screenshot or a file if it helps, then review the diff and tap **Apply**.

The app reopens in the last chat you used.

---

## The screen, piece by piece

### The menu (left drawer)

| Item | What it does |
| --- | --- |
| **K1 logo and name** | The app identity. The skull mark is the launcher icon too. |
| **New chat** | Starts a chat with no folder. Good for questions, writing, explaining and small scripts. |
| **Projects** | Opens the project screen: add a folder, connect a server over SSH, or use the Scratch desk. |
| **Search chats** | Filters the conversation list by title or message text. |
| **Chat list** | Every conversation, newest first, with an inline rename, pin and delete control. |
| **Settings** | Opens the full settings sheet described below. |

### The top bar

- **Menu** opens the drawer.
- **Model selector** switches the model for this chat only. Earlier replies can come from another model; the assistant continues from the history rather than starting over.
- **Folder button** opens the project screen.

### The context chips (under the top bar)

These chips describe where the assistant is working and let you change it in one tap.

| Chip | Meaning |
| --- | --- |
| **Add folder / folder name** | The folder this chat may read and change. Switch or remove it at any time; the conversation is kept. |
| **Scratch** | A temporary working area with no real folder, useful for throwaway files. |
| **Files** | Opens the file list: create, rename, copy a path, delete, preview images and open files in the editor. |
| **Git** | Opens the Git screen: status, diff, commit, push, pull, branches, history and remote. Shows the current branch when a repository exists. |
| **Auto** | Switches between **Ask first** and **Auto** approvals for this chat. Auto still asks before risky actions. |
| **Terminal** | Turns Termux command execution on or off and shows its state. |
| **Changes** | Every applied edit with its backup. One tap undoes a change. The number is how many changes are available. |

### The conversation

- **User messages** appear as bubbles on the right; attached images show as thumbnails and attached files as save buttons.
- **Reasoning (thinking).** While the model is thinking, its reasoning streams **open** in a card above the answer so you can follow along. As soon as the answer is ready the card **folds itself away** into a single line ("Thought for 4s"), and the final answer sits below it. Tap the line to open it again; your choice is remembered for that message.
- **Answer.** Markdown is rendered with headings, lists, tables, inline code and syntax-highlighted code blocks with a copy button.
- **Actions.** Copy, regenerate and report sit under a finished answer. **Continue** appears when the model stopped at its reply limit.
- **Tool cards.** Every tool the assistant uses (read, edit, search, git, command, plan) appears as a compact card with its result. Failures show the real error.
- **Plan.** For multi-step work the assistant posts a checklist and ticks items off as it goes.
- **Token line.** After a reply you can see tokens in and out for that message.

### The composer

- **Message box** grows as you type. Press send or use the keyboard action.
- **Attach** adds images, text and code files, Word, Excel, PowerPoint and text-based PDFs, and ZIP archives.
- **Thinking button** sets the thinking level for this chat: Off, Low, Medium or High.
- **Plan button** turns on read-only plan mode: the assistant investigates and proposes, but changes nothing.
- **Stop** cancels the running turn; **Send** submits.
- Anything you type while a turn is running is queued and delivered to the assistant at the next step.

---

## Settings, section by section

Open **Settings** from the drawer.

### Providers

Each connected service with its base URL. Tap the button to paste a new API key. **Add provider** supports Anthropic, OpenAI, Gemini, DeepSeek, xAI, Groq, Mistral, OpenRouter, Together and any OpenAI-compatible endpoint you configure yourself. Keys are stored with the Android Keystore, never in plain text.

### Models

Every model you added, with its provider. Use the trash icon to remove one, or **Add model to ...** to add another from a provider. The default model is chosen under Chat.

### Chat

| Setting | What it does |
| --- | --- |
| **Default model** | The model used for new chats. |
| **Token saving** | **Off** never shortens the conversation. **Economy** keeps the least context, **Balanced** is the default and **Full** keeps the most. With every mode except Off, older messages are summarised automatically so long chats stay affordable. |
| **Default thinking** | Thinking level for new chats: Off, Low, Medium or High. Higher levels give the model more room to reason before answering. |
| **Max steps per message** | How many tool steps one message may take before the app stops (default 100, up to 150). Raise it for big refactors, reviews or builds; **Continue** resumes after the limit. |
| **Max reply length** | The longest single reply in tokens (default and maximum 64,000). You only pay for what the model actually writes. |
| **Custom instructions** | Free text added for this app: tone, language, rules. |

### System prompt

- **Custom system prompt** — your own text for the model's system message: a persona, extra rules or permanent knowledge.
- **Append / Override** — **Append** keeps K1's file-editing, diff and tool instructions and adds your text after them. **Override** replaces the built-in prompt entirely and removes K1's instructions; use it deliberately.
- **Reset to default** — clears the text and returns to Append.

### Images

Choose an **image provider** and an **image model** to let the assistant create pictures. Every generated image asks for approval first. Leave the provider empty to keep image generation off.

### Files

| Setting | What it does |
| --- | --- |
| **Approvals in new chats** | **Ask first** or **Auto**. Auto runs everyday actions without asking; risky ones still need approval. |
| **Commands outside the start folder** | Whether commands may touch paths outside the chosen folder: **Servers**, **Always** or **Off**. |
| **Protect secret files** | Hides `.env`, keys and credentials from the assistant and masks them in output. |

### Appearance

**System**, **Light** or **Dark** theme, plus **Notifications**: **Quiet** shows only errors, warnings and results of long tasks; **All** shows everything.

### Memory

**Learn about me** lets the app keep short notes (name, city, work, goals) and share them with the model so it knows you. **Saved notes** opens the list where you can read, add or delete notes. Turn learning off at any time.

### Data

**Token usage**, **Export this chat as text**, **Delete all conversations**, **Back up all data to a folder** and **Restore from a backup**. Backups never include API keys.

### Terminal (Termux)

Turns command execution on. Each command is approved individually. Setup steps are shown in the app; you need the Termux app from F-Droid or GitHub, `allow-external-apps=true` in `~/.termux/termux.properties`, and a one-time permission grant.

### Fast file access

Optional **All files access**, which makes file and Git work much faster. Android asks once.

### Git

**Identity and access tokens** opens the Git identity screen: your commit name and email, and the access token used for pushes (classic token with the `repo` scope, or a fine-grained token with **Contents: Read and write**).

### Cleanup

How much space the app uses and how much can be cleared. Old backups and cached files can be removed safely.

### Help

**Diagnostics log** — a private, on-device log of errors and warnings, handy when something goes wrong.

### About

Version, storage location, **Developer: Joyanto Roy Chowdhury**, the **Source code** link to this repository, update status with **Check for updates**, and **Licenses**.

---

## What the assistant can do

The assistant is a real tool-using agent, not just a chat window. Depending on the folder and the settings you enable, it can:

**Files and folders** — `list_dir`, `read_file`, `write_file`, `edit_file`, `make_file`, `make_folder`, `copy_file`, `move_file`, `delete_file`, `find_files`, `search`, `find_symbol`, `project_map` (a one-call map of folders, functions, classes and routes), `view_image`.

**Projects and release** — `project_checks`, `pre_push_check`, `review_changes`, `report_findings`, `bump_version`, `release`, `release_info`.

**Git** — `git_status`, `git_diff`, `git_log`, `git_commit`, `git_push`, `git_pull`, `git_fetch`, `git_branch`, `git_merge`, `git_discard`, `git_undo_commit`, `git_remote`, plus GitHub helpers: `github_issues`, `github_runs`, `github_run_log`.

**Commands and jobs** — `run_command` through Termux, plus `start_job`, `list_jobs`, `check_job`, `stop_job` for long builds so the app can keep working in the background.

**Archives and documents** — `zip`, `unzip`, and reading Office and text-based PDF files.

**The web** — `web_fetch` reads a public page when you ask for something fresh or give a link. Each site is approved once.

**Thinking and planning** — `update_plan` for a visible checklist, `ask_user` for one clear question when a wrong guess would be costly, `remember` and `save_notes` for memory.

**Everyday** — `calculate`, `convert_units`, `set_alarm`, `set_timer`, `clipboard_read`, `clipboard_write`, `request_env_var`.

**Images** — `generate_image` when an image provider is configured.

---

## Git in the app

- Clone, create a repository, or use a folder that already has Git.
- Stage-free commits with a message, push and pull over https for GitHub, GitLab and any https remote.
- Branches, history, diff and discard, and **Undo** for the last commit.
- **Start fresh history** replaces old commits with a single commit before you make a repository public.
- A likely secret in a commit is flagged before you push.
- Limits: https only, one branch at a time, no Git LFS, no submodules.

---

## Safety model

- Every file change is shown as a diff you **Apply** or **Reject**. A backup is saved first and **Undo** is always available.
- Risky actions always ask: deleting, `sudo`, every `git push`, discarding changes and publishing.
- Secret files are hidden from the model and masked in output.
- Commands outside your chosen folder follow the **Commands outside the start folder** setting.
- Plan mode makes the assistant read-only until you turn it off.

## Privacy

No server, no account, no analytics. Chats, files and keys never leave the phone except to the model provider you chose. See [PRIVACY.md](PRIVACY.md).

## Build from source

Preview the interface in a browser (native features need a phone):

```bash
cd www && python3 -m http.server 8080
```

Build an APK: push to GitHub and run **Actions > Build Android APK > Run workflow** with `debug`, then download the APK from the run artifacts. Release builds need the signing secrets described in [CONTRIBUTING.md](CONTRIBUTING.md).

## Troubleshooting

- **Android will not let me pick the folder I want.** Android 11+ blocks the storage root and Download folder. Choose a subfolder.
- **The terminal says Termux is not reachable.** Install Termux from F-Droid or GitHub, set `allow-external-apps=true`, reopen Termux, then grant permission in the app.
- **A push is refused.** You need a Git name, email and a token with write access (Contents: Read and write).
- **A tool call fails.** Read the error in the tool card; it is the real message from the system.

## Contributing

Bug reports, ideas and pull requests are welcome. Start with [CONTRIBUTING.md](CONTRIBUTING.md).

## License

K1 is **source-available**, not OSI open source. You may read the code, use the app, change it for yourself and send improvements back. You may not redistribute or sell it. See [LICENSE](LICENSE).

---

<div align="center">

Made by **Joyanto Roy Chowdhury**

</div>
