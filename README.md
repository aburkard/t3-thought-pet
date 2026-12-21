# T3 Thought Pet

A floating desktop pet that reacts to [T3 Code](https://t3.codes/) while you work in another window. It follows tools, approvals, failures and completed turns. When a model shares a colorful reasoning summary, your pet can quote it in a comic bubble.

<img src="https://raw.githubusercontent.com/aburkard/t3-thought-pet/main/assets/highlight.png" width="320" alt="Goldie reacting to a test that passed for the wrong reason">

## Run it

**Apple silicon Mac** · Open the [releases page](https://github.com/aburkard/t3-thought-pet/releases) and choose a macOS ARM64 ZIP from v0.2.0 or newer. If only older builds are available, [build from source](#build-from-source) for the standalone version. Unzip and open T3 Thought Pet. The app is ad hoc signed. If macOS blocks it, go to System Settings → Privacy & Security → Open Anyway.

**Node.js 22.13+** · Run the CLI from a downloaded v0.2.0 release archive.

```sh
npx ./t3-thought-pet-0.2.0.tgz
```

Add `--demo` to see a scripted run without opening T3 data. Drag the pet, click to poke, click a bubble to dismiss it, or right-click for controls. Choose **Pause** before screen sharing. **Quit Thought Pet** closes the app.

## Pick a curator

Phrase matching works locally without a model, API key or background service. To have a model choose quotes and write reactions, right-click the pet → **Curator Model**, pick a provider and model, then confirm. New reasoning excerpts may contain private project data. The selected provider receives those excerpts. Choose **Phrase matching only** to turn model calls off.

- **ChatGPT login** uses the Codex CLI with your ChatGPT sign-in and the models listed in its local cache. Sign in with `codex login` and run Codex once to load the list.
- **Claude Agent login** uses Claude Code with your Claude account. Run `claude auth login` to sign in. Model availability depends on your plan.
- **Azure API · metered** sends requests directly to the selected Azure OpenAI resource. Azure bills API usage separately.

The CLIs run in temporary directories with prompts on stdin and session persistence disabled. Subscription limits and enabled overages apply. Use **Refresh models** after changing sign-ins. If a model fails, the pet uses phrase matching. It never switches providers automatically.

### Azure setup

The pet can read deployment names from T3's enabled `codex-azure` provider and the Azure Responses endpoint from its Codex profile. To configure Azure independently, set `AZURE_OPENAI_ENDPOINT` and `AZURE_OPENAI_DEPLOYMENT` (one deployment name or a comma-separated list). Use a Microsoft Azure OpenAI HTTPS resource URL, optionally ending in `/openai/v1`.

Supply `AZURE_OPENAI_API_KEY` in the launch environment. Finder launches generally do not inherit shell variables. On macOS you can instead put a generic password in the login Keychain with service `com.aburkard.t3-thought-pet.azure` and account equal to the exact Azure hostname. The pet does not read T3's encrypted credentials or save keys in preferences. A resource change requires reselecting the model.

Upgrading from v0.1? Reselect your Azure deployment once and copy any custom pet folders to the directory below. Models available only through the previous gateway no longer appear.

## What appears on screen

- The pet watches the newest active local turn, including background threads. It can return to an older running turn when the newest one finishes. Use `--thread ID` to follow one thread.
- T3 decides which summaries are available. Some providers rarely show any. Try **Speech Mode → Character Roasts** for reactions without quotes or **Off (Face Only)** for expressions.
- All seven characters are included. To reuse a trusted custom pet, place its folder under `~/.config/t3-thought-pet/pets/` and choose **Character → Reload Custom Pets**.

The app checks the local T3 Code SQLite database for changes twice a second, read-only. It reads activity status and new reasoning items. It skips old summaries, prompts, assistant replies, commands and tool outputs. The app stores preferences separately and doesn't log conversation text. Remote-only threads aren't supported.

## Troubleshooting

Append these flags to the CLI command. Quit any running copy before changing launch options.

| Flag | Purpose |
| --- | --- |
| `--check` | Verify database access and exit |
| `--db FILE` | Override `$T3CODE_HOME/userdata/statev2.sqlite` (default home is `~/.t3`) |
| `--models` | List configured models and connection types without generating text |
| `--thread ID` | Restrict activity to one local thread |

Tested on macOS with T3 Code Nightly 0.1.17-nightly.20261214.6235. T3's internal SQLite schema and CLI options can change.

## Build from source

```sh
git clone https://github.com/aburkard/t3-thought-pet.git
cd t3-thought-pet
npm ci
npm run check
npm start -- --demo
npm start
```

`npm run smoke` exercises a hidden Electron window with a temporary database and simulated Azure response. `npm run pack:mac` builds a Mac app and ZIP for the current architecture. `npm pack` produces the CLI archive.

Based on [OpenCode Thought Pet](https://github.com/aburkard/opencode-thought-pet). Independent of T3 Code and OpenCode. MIT licensed.
