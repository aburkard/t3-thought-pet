# T3 Thought Pet

A floating desktop pet that reacts to [T3 Code](https://t3.codes/) while you work in another window. It follows tools, approvals, failures and completed turns. When a model shares a colorful reasoning summary, your pet can quote it in a comic bubble.

<img src="https://raw.githubusercontent.com/aburkard/t3-thought-pet/main/assets/highlight.png" width="320" alt="Goldie reacting to a test that passed for the wrong reason">

## Run it

**Apple silicon Mac** · [Download the app](https://github.com/aburkard/t3-thought-pet/releases/latest/download/t3-thought-pet-0.1.0-macos-arm64.zip), unzip it and open T3 Thought Pet. The Mac build is ad hoc signed and isn't notarized. If macOS blocks the download, use the Node package or build from source.

**Node.js 22.13+** · Run the packaged CLI straight from [GitHub Releases](https://github.com/aburkard/t3-thought-pet/releases). Electron downloads its runtime on first launch.

```sh
npx https://github.com/aburkard/t3-thought-pet/releases/download/v0.1.0/t3-thought-pet-0.1.0.tgz
```

Add `--demo` to see a scripted run without opening T3 data. Drag the pet, click to poke, click a bubble to dismiss it, or right-click for controls. Choose **Pause** before screen sharing. **Quit Thought Pet** closes the app.

## Pick a curator

By default, the pet matches expressive phrases on your machine. You can use it without OpenCode or a model key. For model-selected quotes and original roasts, start your local **OpenCode 2** service and sign in there.

1. Right-click the pet and open **Curator Model**.
2. Choose **ChatGPT login** or **Claude Agent login** if available, then choose a model. Try Luna or Haiku for short excerpts. Use **Refresh models** after changing your sign-in.
3. Confirm the provider and model. Choose **Phrase matching only** to switch back.

The menu groups models by OpenCode connection type. Check your plan, usage limits and overage settings in your provider account. An OAuth or external login doesn't guarantee included usage. API keys and ambiguous connections appear under **Other providers · may incur charges**.

When enabled, the pet sends excerpts of eligible new reasoning summaries through the local OpenCode service to your selected model. This can share private project information with that provider. OpenCode handles provider credentials. The pet rechecks the connection type before requesting a quote. If the model disappears, its route changes or a request fails, the pet uses local matching. It never chooses a different provider on its own.

With a saved model, the pet tries to start a stopped OpenCode service on launch or when you choose **Refresh models**. It looks in the standard OpenCode, Homebrew and local bin directories. The service stays running when you quit the pet. If your CLI lives elsewhere, run `opencode service start`, then choose **Refresh models**.

## What appears on screen

- The pet watches the newest active local turn, including background threads. It can return to an older running turn when the newest one finishes. Use `--thread ID` to follow one thread.
- T3 decides which summaries are available. Some providers rarely show any. Try **Speech Mode → Character Roasts** for reactions without quotes or **Off (Face Only)** for expressions.
- All seven characters are included. To reuse a trusted custom pet, place its folder under `~/.config/opencode/thought-pet/pets/` and choose **Character → Reload Custom Pets**.

The app checks the local T3 Code SQLite database for changes twice a second, read-only. It reads activity status and new reasoning items. It skips old summaries, prompts, assistant replies, commands and tool outputs. The app stores preferences separately and doesn't log conversation text. Remote-only threads aren't supported.

## Troubleshooting

Append these flags to the CLI command. Quit any running copy before changing launch options.

| Flag | Purpose |
| --- | --- |
| `--check` | Verify database access and exit |
| `--db FILE` | Override `$T3CODE_HOME/userdata/statev2.sqlite` (default home is `~/.t3`) |
| `--models` | List enabled OpenCode text models and connection types without generating text |
| `--thread ID` | Restrict activity to one local thread |

Tested on macOS with T3 Code Nightly 0.1.17-nightly.20261214.6235 and OpenCode 2.5.1. T3's internal schema and OpenCode's experimental text generation endpoint can change. Some providers may list models that reject stateless generation.

## Build from source

```sh
git clone https://github.com/aburkard/t3-thought-pet.git
cd t3-thought-pet
npm ci
npm run check
npm start -- --demo
npm start
```

`npm run smoke` exercises a hidden Electron window with a temporary database and simulated model service. `npm run pack:mac` builds a Mac app and ZIP for the current architecture. `npm pack` produces the CLI archive.

Based on [OpenCode Thought Pet](https://github.com/aburkard/opencode-thought-pet). Independent of T3 Code and OpenCode. MIT licensed.
