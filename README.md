# Nexus RP

A self-hosted web app for AI character roleplay, in the spirit of [SillyTavern](https://github.com/SillyTavern/SillyTavern).
It imports SillyTavern character cards and lorebooks, talks to language models through [OpenRouter](https://openrouter.ai),
and puts most of its effort into one thing: making each character **sound like themselves**.

> [!IMPORTANT]
> **Made with Claude.** Nexus RP was built using [Claude](https://www.anthropic.com/claude), Anthropic's AI model. The code,
> the design notes and this README were written by Claude, working through AI coding agents (Claude Code among them), under
> the direction of and tested by [D0GU](https://github.com/D0GU).
>
> **A hobby project, not a product.** This is a personal project to try and create something similar to SillyTavern, made for
> fun and for my own use. It is **not for commercial gain**: it isn't sold, there is no paid version, and it isn't affiliated
> with or endorsed by SillyTavern, OpenRouter or Anthropic.

![A one-on-one chat with the character's pictures open beside it](docs/screenshots/chat.png)
<sub>*A one-on-one chat: narration in \*asterisks\*, a dice roll the character can read, a narrator note, and the character's
gallery open beside the chat. All screenshots use demo characters and sample text, not real chats or real model output.*</sub>

## What it does

**Characters**
- Import SillyTavern character cards (PNG or JSON, V1/V2/V3), including their embedded lorebooks; export back to PNG.
- Create characters from scratch, from a one-line idea ("forge"), or with a "Help me write" assistant.
- Per-character picture galleries that open in floating windows beside the chat; optional portrait generation through a
  [ComfyUI](https://github.com/comfyanonymous/ComfyUI) server.
- Worlds: group characters under a shared setting and theme.

**Voice control** (the core of the app)
- A voice profile per character: sliders (formality, wordiness, warmth, bluntness, humour, openness, vocabulary,
  profanity) that turn into concrete rules the model can follow, contractions, fillers, and signature phrases on a cooldown
  so they never become tics.
- "Never says" words are token-banned on models that support it; if one still slips through, only that line is rewritten.
- Dialect spelling rules applied to speech after the model writes, so an accent stays consistent.
- A line bank of example lines picked by mood and topic, a test bench, and a voice meter that measures recent replies
  against the profile. An echo guard stops characters parroting what you just said.
- **Voice advisor:** ask for a change ("make her drier, she swears when cornered") or a diagnosis ("why does he sound flat
  lately?"). It reads the card, the voice and how the character actually sounded in recent chats, proposes a new voice,
  previews a before/after line, and applies it with undo.

**Chats**
- One-on-one chats, group chats (the app picks who speaks, or you do), and story chats where a narrator runs the whole scene.
- Swipes, regenerate with a direction or a different model, continue, impersonate, describe the scene, fork, hide messages.
- Scene note and mood, tone presets, an automatic summary plus memory notes, and a story codex that collects people,
  places and events as you play.
- **Slash commands:** type `/` for the list. `/roll 2d6+1`, `/sys` narrator notes, `/as <name>`, `/scene`, `/remember`,
  `/lore`, `/pic`, `/voice`, `/model` and more; `/help` lists them all.
- A request inspector shows exactly what the model was sent; the prompt stack is editable.
- An adult content setting (explicit / fade to black / let the model decide).

**Lorebooks**
- SillyTavern-compatible World Info: keywords (regex too), secondary-key logic, constant entries, trigger chance, insertion
  position and depth, scan depth; global, character or chat scope.
- Timed entries (sticky, cooldown, delay), recursion (entries triggering entries, with per-entry opt-outs) and inclusion
  groups, all imported from and exported to SillyTavern's format. `/lore` shows what the next reply gets and why.

**Running it**
- Several users on one install, each with their own data; the admin can set a monthly spending limit per user.
- One OpenRouter key for everyone (admin only); every call's cost is tracked.
- Nightly backups: readable chat transcripts as Markdown, plus a copy of the data.

## Screenshots

| | |
|---|---|
| ![Characters grouped by world](docs/screenshots/characters.png) | ![The slash command list](docs/screenshots/slash-commands.png) |
| Characters, grouped by world | Slash commands: type `/` in the message box |
| ![The voice advisor proposing a change](docs/screenshots/voice-advisor.png) | ![Lorebook entry with timing and chaining](docs/screenshots/lorebook-timing.png) |
| The voice advisor: a proposed change with a before/after preview | A lorebook entry with sticky, cooldown, recursion and group settings |
| ![The /lore status dialog](docs/screenshots/lore-status.png) | |
| `/lore`: which entries the next reply gets, and why | |

## Setup

**You need**
- [Node.js](https://nodejs.org) 22 or newer (Nexus uses Node's built-in SQLite; there are no native modules to compile).
- An [OpenRouter](https://openrouter.ai) API key.
- Optional: a ComfyUI server for portraits.

**Install and run**

```bash
git clone https://github.com/D0GU/Nexus-RP.git
cd Nexus-RP
npm install
NEXUS_BUILD_OUT=dist npm run build          # build the web app into web/dist
node scripts/add-user.js yourname --admin   # creates the first account (asks for a password)
npm start                                   # http://127.0.0.1:38308
```

Open http://127.0.0.1:38308, log in, then go to **Settings → Models & cost** and paste your OpenRouter key. Import
SillyTavern cards from the home page (**Import cards**) or make a character, and start a chat.

**Settings (environment variables)**

| Variable | Default | What it does |
|---|---|---|
| `NEXUS_PORT` | `38308` | Port to listen on |
| `NEXUS_HOST` | `127.0.0.1` | Address to listen on (use `0.0.0.0` for your LAN) |
| `NEXUS_DATA` | `~/.local/share/nexus` | Accounts, one database per user, pictures |
| `NEXUS_CONFIG` | `~/.config/nexus` | The OpenRouter key (`secrets.json`) |
| `NEXUS_BACKUPS` | `/mnt/data/nexus-backups` | Where nightly backups go: **set this** on your machine |
| `NEXUS_NO_NIGHTLY` | unset | Set to `1` to turn nightly backups off |
| `NEXUS_COMFY` | a LAN address | Your ComfyUI server, e.g. `http://127.0.0.1:8188` |
| `NEXUS_INSECURE_COOKIES` | unset | Set to `1` to log in over plain `http://` from another device |
| `TZ` | `America/Belize` | Time zone for backups and dates |

Login cookies are marked secure, which browsers allow on `http://127.0.0.1` but not on a plain-http LAN address. To use
Nexus from other devices, either put it behind an HTTPS reverse proxy (recommended) or set `NEXUS_INSECURE_COOKIES=1` on
a network you trust. A minimal [Caddy](https://caddyserver.com) site:

```
nexus.example.com {
    reverse_proxy 127.0.0.1:38308
}
```

**Run it as a service** (systemd user unit, `~/.config/systemd/user/nexus.service`):

```ini
[Unit]
Description=Nexus RP
After=network-online.target

[Service]
WorkingDirectory=%h/Nexus-RP
Environment=NEXUS_BACKUPS=%h/nexus-backups
ExecStart=/usr/bin/node server/index.js
Restart=always

[Install]
WantedBy=default.target
```

```bash
systemctl --user daemon-reload && systemctl --user enable --now nexus
loginctl enable-linger "$USER"     # keep it running after you log out
```

**Users:** `node scripts/add-user.js <name> [--admin]` adds an account, `node scripts/set-password.js <name>` changes a
password; admins can also manage users in **Settings → Users**.

**Updating:** `git pull && npm install && npm run deploy`. The deploy script runs the tests, builds, restarts the
service only if server code changed and only when nobody is in the middle of a reply, then switches the web files over
in one step so open tabs keep working. It expects the systemd user unit above, named `nexus`.

## Development

```bash
npm test          # server and parser tests
npm run dev       # Vite dev server on :38318, proxying /api to :38308
npm run build     # builds into web/dist-stage only (never the live site)
npm run stage     # a private copy on 127.0.0.1:38397 with copied data and no API key
npm run deploy    # tests, build, careful restart, switch the live web files
```

Nexus has no framework and almost no dependencies: the server is plain Node (`node:http`, `node:sqlite`), the front end
is vanilla JavaScript built with [Vite](https://vitejs.dev). `DESIGN.md` is the running spec of what was decided and why.
House rule: every new feature ships with its slash command.

## Your data

Everything stays on your machine except the requests sent to OpenRouter to write replies. Accounts and chats are SQLite
files under `NEXUS_DATA` (one file per user), pictures sit next to them, and the OpenRouter key is stored in
`NEXUS_CONFIG/secrets.json` (readable only by you).

## Credits

- [SillyTavern](https://github.com/SillyTavern/SillyTavern) for the character card and World Info formats Nexus reads,
  and for most of the ideas it borrows.
- [OpenRouter](https://openrouter.ai) for model access, [Vite](https://vitejs.dev) for the build, and
  [Fontsource](https://fontsource.org) for the bundled fonts (Atkinson Hyperlegible Next, Crimson Pro, EB Garamond,
  Literata, Newsreader, Courier Prime).
- Written by [Claude](https://www.anthropic.com/claude) (Anthropic), directed by D0GU.

## License

No license has been chosen yet. Nexus RP is shared as a non-commercial hobby project; please don't use it for commercial
purposes.
