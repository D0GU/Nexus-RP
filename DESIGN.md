# Nexus — agreed spec (confirmed 2026-12-12)

SillyTavern-style roleplay app at **nexus.kdash.site** with an emphasis on control over each character's
speech pattern. UI modelled on Ink (/mnt/data/Claude Projects/Ink). Agreed in a grilling session 2026-12-12.
This file is the source of truth: later decisions replace the matching line. Research: `docs/research.md`.

## House rules (for every agent working on Nexus)
- **Stage, then deploy.** `npm run build` only builds `web/dist-stage`; the live site serves `web/dist`, which
  only `npm run deploy` (scripts/deploy.sh) replaces: tests, build, a server restart only if server code changed
  and only once no reply is being written (it polls `/api/health` busy/drafting), then an atomic switch of the web
  files (`web/dist` -> `web/releases/<time>`, old hashed assets kept 14 days for open tabs). Never restart the
  service or write into `web/dist` by hand. Try changes first on the stage copy: `npm run stage` (`--fresh`
  recopies live data) serves `web/dist-stage` on 127.0.0.1:38397 with its own data in ~/.local/share/nexus-stage
  and no OpenRouter key; tests point `NEXUS_OPENROUTER_API` at a local stand-in instead of spending.
- **Every feature ships with its slash command(s)** in `web/src/views/slash.js` (with a /help line), in the
  same change (user rule, 2026-12-13).

## Hosting & access
- Public at nexus.kdash.site, own login like Ink (scrypt, 90-day remember-device, rate-limited).
- User systemd service on kali, Node 22, port 38308 on 127.0.0.1, behind Caddy (publish script).
- Layouts: desktop, Ally X, phone width. No e-ink mode.

## Models & cost
- OpenRouter only; key reused from CT 107.
- Per-chat default model (new chats: deepseek/deepseek-v4.1-flash), optional per-character override.
- Cost per reply + monthly total; soft-cap warning at $25 (never blocks).

## Characters, personas, import
- Separate app from SillyTavern; imports ST character PNGs (V2/V3) and lorebooks.
- Character forge: short idea -> full card + voice profile + starter line bank.
- Portraits: upload, or generate on ComfyUI (CT 109) and pick from a few candidates.
- Multiple user personas, each with an optional voice profile (used by Impersonate).

## Speech control (the core)
- Voice profile per character: diction, sentence rhythm, contractions, dialect, signature phrases.
- Drafted automatically from the card, unless a reference is given (pasted text or uploaded file), from
  which the model extracts the named character's voice.
- Sliders: formality, wordiness, warmth, bluntness, humour, emotional openness, vocabulary level,
  profanity. Baseline per character + per-scene mood nudges from the chat header.
- Line bank: example lines by mood/situation. One-tap "save to line bank" on edited reply lines.
- Voice test bench in the voice editor, side-by-side compare before saving.
- Re-voice a single line of a reply; the result can be saved to the line bank.
- Never-says/always-says lists: prompt + logit_bias where the provider supports it; if a banned phrase
  still appears, auto-regenerate only that line.
- Dialect: deterministic rules applied after generation (word swaps, spellings) with a strength
  slider, plus a short prompt note.
- Voice meter: read-only gauge per character showing drift of recent replies from its voice targets.
- No post-reply voice checker that edits replies (apart from the banned-phrase and dialect passes).

## Chats
- 1-on-1 and group chats from day one; each character's voice kept separate.
- Group turn order: auto (addressed / fits the scene) with manual pick override.
- Default narration: SillyTavern style, *actions* in asterisks; per-chat override.
- Long chats: auto summary + editable memory notes per chat.
- Fork a new chat from any message.

## Prompt control
- Tuned default prompt assembly + Advanced stack editor (reorder/edit/toggle blocks) + request
  inspector showing the exact request sent.

## Calls made without asking
- Stack: Node 22 built-ins (node:http, node:sqlite WAL in ~/.local/share/nexus), Vite vanilla JS;
  Ink's auth, themes, fonts, app shell and OpenRouter SSE streaming ported.
- Sliders compile into concrete rate bands ("about one question every three lines"), not adjectives,
  and the same numbers are the voice meter's targets (Back in Style 2026 finding).
- Signature phrases/tics use cooldowns (max once per N replies); the engine drops them from the prompt
  while on cooldown. Line-bank examples are retrieved by mood tag + similarity and rotated so the model
  does not copy them verbatim.
- Assembly: speaker's voice brief + 3-6 line-bank lines injected late in the prompt (near the end);
  only the speaking character's full card in groups, plus a constant "cast" block of observable traits.
- logit_bias only for single-token words, never anatomy words; capability flags per model from the
  OpenRouter models API.
- Background tasks (summaries, speaker pick, voice extraction, re-voice, forge) default to the chat
  model, with an optional cheaper helper model in settings.
- Standard chat tools: swipes, edit, continue, impersonate, delete, regenerate.
- Lorebooks: global, character and chat scopes, keyword-triggered, ST-compatible fields.
- RP Toolkit slop.js copied in as a library (slop score shown in the inspector).
- Themes and fonts as Ink; nightly backup to /mnt/data/nexus-backups (shown in Nextcloud); Server
  Knowledge entry; Uptime Kuma monitor; ~/scripts/nexus-set-password.sh.

## Things that need the user
- Run `sudo bash ~/scripts/publish-nexus.sh` (Caddy site + Nextcloud backup folder).
- OK to copy the OpenRouter key from CT 107 into ~/.config/nexus/secrets.json.


## Story codex (added 2026-12-12)
- Every chat belongs to a **world** (a "Default world" is created automatically; the Story panel's world chip switches, creates, renames).
- After each reply the helper model reads the last exchange and records **people, places, objects, concepts, factions** (new entries + new facts on existing ones) and **events**. Main cast and the persona are never added as people. Settings → Models & cost → Story codex: every reply / every 3 replies / only on Scan. ~$0.0003 a pass on DeepSeek Flash.
- Entries start in their chat. People/places/objects/concepts/factions can be made **world-wide** (shared by every chat in that world); events always stay in their chat. Entries get a "suggest world" badge at 3+ mentions or when another chat in the world has the same name; promoting merges same-named copies from other chats.
- The prompt gets a "Story codex & recent events" block (prompt stack marker `codex`, ~12% of context): entries whose name/alias appears in the last 8 messages, pinned entries, and the chat's last 8 events.
- Each message shows a `+N` book chip for what it added; the chip menu can undo. Swiping a reply undoes its old codex changes first; rewind/delete undo the codex changes of removed messages; forks copy the chat's codex up to the fork point.
- Story panel: filters (All / Timeline / kinds), search, edit, pin, delete, "Go to" message, Scan / Scan whole chat, export story notes (.md).

## Regeneration & reading colours (added 2026-12-12)
- Per reply: regenerate (new swipe, → key on the last reply), regenerate with a one-off direction, with another model (one time only), as another group member, or drop later messages and regenerate.
- User messages: Reply / Regenerate from here (with or without direction); edit has "Save & regenerate".
- Speech in quotes and *actions* get theme colours (`say` / `act` per theme, ≥4.5:1 contrast on every theme; e-ink stays black). Toggle in Settings → Look.


## Worlds (added 2026-12-12)
- Worlds have a name, a **theme** (e.g. Grimdark fantasy, Cyberpunk) and a setting description. Characters belong to at most one world (`characters.world_id`).
- New chats take the world most of their characters share (or the one picked). The world block ("Setting: name (theme) + description") goes into every reply (prompt stack marker `world`).
- Forge accepts a world and writes the character to fit it; import can target a world (`?world=`). Worlds page (#/w): cards, detail with characters / chats / shared codex, import/forge into a world.

## Two kinds of chat (added 2026-12-12)
- **Character chat** (`chats.kind = 'character'`): unchanged 1:1 (or turn-taking group) chat.
- **Story** (`kind = 'story'`): a narrator writes the world like a book. One passage per turn: narration paragraphs + one paragraph per character beat starting with `Name:` (parsed by `server/storyformat.js`, shared with the browser). The cast = chosen world characters; the rest of the world is a roster the narrator can bring in (they join the cast automatically). Each present character's voice brief, example lines, dialect (applied to their beats only) and never-list (beat-level fix) still apply; logit bias only for words every present character avoids. Per-character meter measures their beats. Composer: Direct (one-off instruction, no user message) and Next. Rendered with portrait + name in a left gutter.

## Cost (added 2026-12-12)
Measured on DeepSeek V4.1 Flash, same story, 4-6 turns each:
- Before: system prompt changed every turn (codex/lore/drift at the top) → ~25% of prompt tokens cached; codex pass after every reply ≈ 45% of spend. ≈ $0.00053 per turn.
- After: dynamic blocks (lore, codex) moved after the history (`cacheFriendly`), history trimmed in 8-message steps (`fitHistory`) so the prefix stays stable, `session_id` per chat, provider pinned to the cheapest endpoint for a long-cached-prompt workload (`providerRouting: 'cheap'`, ranks `/models/:id/endpoints` by expected turn cost), codex batched every 4 replies. ≈ 70% cached by turn 3, ≈ $0.00022 per reply + ≈ $0.0001 codex share ≈ $0.00032 per turn.
- Spend table records `cached_tokens`; Settings shows the cache share.

- Story turns are chat-sized (40-180 words, one or two characters react, then hand back to the user); the user speaks as their persona, rendered as their own named beat.
- When the narrator gives a new named person a beat ("The Widow:", not "The guard:"), Nexus writes them a character card in the chat's world with the helper model, drafts their voice, adds them to the cast and drops any codex "person" entry of the same name (`storyCreates`, on by default; ≈ $0.0004 per character, once).
- Spend accounting: every row stores the OpenRouter generation id; stopped/failed streams (no usage in the stream) are looked up via /generation and recorded. Settings shows OpenRouter's own daily/monthly figure for the key next to Nexus's.

## Help me write (added 2026-12-12)
- A "Help me write" button (sparkle) on everything you create: New/Edit world, character Card tab (blank characters land here), personas, lorebook entries, codex entries (Story panel), the New story opening, and the Scene panel.
- It asks for a line or two, then the helper model fills the form's fields (`POST /api/assist`, `server/assist.js`, one JSON call, ~$0.0001-0.0002). Background comes from the server: the world's theme/description, others in the world, the lorebook and its other entries, recent chat for codex/scene/opening. Text already in the form is kept by default (only empty fields filled); an Undo link restores the previous values. Nothing is saved until the form's usual save.

## Describe the scene (added 2026-12-12)
- Composer button **Describe** (eye) + ▾ menu: the scene / the people here / the place / something specific. A narrator pass (`mode: 'describe'`, `server/describe.js`) paints the current moment in 120-250 words: present tense, sensory, consistent with world, cards, persona, summary, codex and recent chat; no dialogue, no events, nothing decided for the user.
- Saved as a scene message (role `system`, `meta.describe`) rendered as a card; later replies read it as a bracketed note, so they stay consistent with the details. Per card: describe again (keeps versions), edit, hide from the model (reading only), remove. Works in character chats and stories. ~$0.0002-0.0004 each.

## Users (added 2026-12-12)
- Username + password login. Accounts and sessions in `accounts.sqlite`; each user's content in its own `users/<id>.sqlite`, so no query can reach another user's data. Media is served only if the user's own data references it.
- Admins manage users in Settings → Users (add, password, admin, disable, delete keeps the data file renamed `.deleted-<date>`). Per-user monthly limit is a hard stop; the admin's own soft cap only warns.
- The OpenRouter key is shared and admin-only; spend is recorded per user.

## Galleries (added 2026-12-12)
- Per character, like SillyTavern's: upload, drag and drop, paste. ComfyUI portraits can be kept; replaced portraits stay in the gallery.
- Lightbox with captions, reorder, download, delete, use as portrait. "Show in chat" posts a picture card; the model reads only the caption.
- Clicking a character's avatar in a chat opens their gallery.

## Pictures beside the chat (added 2026-12-13)
- Like SillyTavern's gallery windows: clicking a character's avatar (or a picture posted in the chat) opens a floating, non-modal window with their gallery; the chat stays usable. Also the image button in the chat top bar (groups: pick whose pictures), and "Beside chat" in the lightbox.
- One window per character: drag by the title bar, resize from the corner, arrows / thumbnails / ←→, double-click or the expand button for the full lightbox, Esc or × closes. `web/src/views/viewer.js`.
- Opens beside the chat text (outside the column when it fits, else over its empty margin), above the message box. Position and size are remembered per character on the device; open windows come back after a reload.
- Shown only in chats with that character (or the chat it was opened from); hidden on other pages. Phone-width screens (≤860px) get the lightbox instead.

## Quick start guide (added 2026-12-12)
- Shown after login once per browser session until the user ticks "Don't show this when I log in" (stored per user in settings `ui.guideHidden`). Always available from "? Quick start" in the sidebar.
- Sidebar "New character" opens a menu: forge from an idea, import cards, blank character.

## Echo guard (added 2026-12-12)
- Echoing = a character repeating or rephrasing the user's last message instead of answering ("A dead courier?", "Patrol routes.", "By the old mill, you say.").
- Voice setting per character: Never / Very rarely (default: at most one kept echo per ~30 of that character's replies, 50% chance once due) / Don't filter. Gap counter in `chats.scene.echoGap`.
- Prompt: one line in the voice block (story chats: one line in the narrator prompt). After writing, `voice/echo.js` finds echoes: in speech, a run of the user's words (3 content words, or 4 with 2+ content); in narration, 7+ copied words; short questions or flat repeats built from the user's words. "Which mill?" is a real question and passes.
- Fix: only that line is rewritten in the character's voice (dialect reapplied, trimmed to the original sentence count); a short spoken parrot that can't be rewritten is dropped. Skipped for continue. ~$0.00005 per fix.

## Runaway guard (added 2026-12-12)
- Replies are cut where the model runs past its turn: leaked special tokens (`<｜begin▁of▁sentence｜>`, `<|im_start|>`), copied prompt tags (`<user name=…>`, `<voice>`), or the user's next line. Stop sequences include the DeepSeek BOS token and `<user name=`. Applies to replies, continue, stories and describe.
- An empty continue says the model treats the reply as finished instead of a raw error.

## Tone (added 2026-12-12)
- Per chat/story tone in `chats.scene.tone = { preset, custom, strength }`; worlds carry a default (`worlds.tone`) that new chats and stories take unless one is picked in the New chat dialog.
- Presets compile to concrete rules (server/tone.js): Comedic & light-hearted, Cozy & warm, Adventurous & upbeat, Romantic, Mysterious, Tense thriller, Dark & grim, Epic & heroic, Slice of life; plus the user's own words.
- Strength: Gentle = in the scene note only. Firm (default) = also a reminder at the very end of every prompt, and every third reply is rated 1-5 on the helper model; a drift note steers the next reply back. Strict = every reply rated; a reply at 2/5 or lower gets one automatic new version with a direction to fix it (client-driven swipe, `toneRetry`).
- Stories: rules sit right after the narrator prompt (stable, cache-friendly); reminder and drift note go with the passage notes. Tone checks ~$0.00002 each.
- "Narration:" / "Narrator:" labels are stripped from story paragraphs (not speakers).

## Adult content (added 2026-12-12)
- Per-user setting `gen.content`: Model decides (default, no instruction) / Explicit / Fade to black. Settings → Models & cost → Adult content.
- Explicit: a rule at the top of every prompt (stable for caching): sex is written explicitly and in full, body parts named plainly, no euphemisms, no fading or skipping ahead, no disclaimers; every character is an adult. While a sex scene is under way (`isExplicitScene` on the last 4 messages) a one-line reminder joins the reply notes. Applies to chats, stories, describe and impersonate; the line editor (banned/echo fixes) keeps explicit wording.
- Fade to black: the story cuts away from sex; romance and kissing stay.
- The forge dialog's "Adult content allowed" box starts ticked when the setting is Explicit.
- Explicit also covers bodies and lewd moments, not only sex (added 2026-12-12): adult women are described frankly and sexually whenever their appearance comes up (breasts, nipples through cloth, ass, hips, thighs, how clothing clings or reveals; men likewise where the scene calls for it), and any touching, groping, grinding or undressing is written in explicit terms. `BODY_RULE` also goes into forge, story newcomer cards and the "help me write" assist for characters, personas, openings and scenes; Describe (people / scene) gets an explicit cue. `isLewdScene` (touching/undressing words) triggers the in-scene reminder before sex starts.

## Lorebook timing & recursion (added 2026-12-13)
- SillyTavern World Info fields per entry: sticky, cooldown, delay (all counted in messages, as in ST), "other
  entries can trigger this" (ST excludeRecursion inverted), "its text can trigger others" (preventRecursion
  inverted), "only when another entry triggers it" (delayUntilRecursion), inclusion group + weight + "wins its
  group" (groupOverride). Per book: "Entries can be triggered by other entries' text" (recursion, default on, as
  the user's ST had it). Import/export map all of them (world files camelCase, V2 card books snake_case).
- Engine `server/lore.js`: sticky entries first, then keyword/constant hits per book scan window, then up to 5
  recursion passes over the activated entries' text, then one entry per inclusion group (sticky keeps its place,
  then "wins its group" by order, else a seeded weighted pick), then the token budget.
- Timers: `lore_log(chat_id, entry_id, turn)` records starts after a reply is saved (turn = visible messages
  before the reply); recording deletes rows from that turn on, so swipes and deleted messages rewind correctly.
  Previews never record. Continue/impersonate start nothing.
- `/lore` shows what the next reply gets and why (keyword / always on / via another entry / sticky N left),
  what matched but stayed out (cooldown, delay, group, budget) and all running timers; `/lore test <text>`.

## Slash commands (added 2026-12-13)
- Type / in the composer: popup with matching commands (prefix; help text from 3 letters), Tab completes, Enter
  runs a complete name or completes a partial one, Esc closes. `//text` sends text starting with a slash.
  Unknown commands and usage errors put the typed text back.
- Commands: /help /sys /as /go /continue /regen /impersonate /describe /direct /roll · /scene /mood /tone
  /remember /summarize · /pic /voice /persona /mute /unmute · /model /narration /title /fork /panel /inspect · /lore.
- /sys = narrator note (role system, meta.note), read as a bracketed note, no reply. /as = a line posted as a
  member (meta.manual), no generation. /roll = server-side crypto dice (`server/dice.js`: NdM, kh/kl, d%,
  modifiers, label), a roll card; the characters read "Dogu rolls 2d6+1 for lockpicking: 4 + 3 + 1 = 8."
- Parsing in `web/src/slashcore.js` (DOM-free, tested by the server suite); registry and UI in `views/slash.js`.

## Voice advisor (added 2026-12-13)
- On a character's Voice tab (and `/voice <name>: <request>`): ask for a change or a diagnosis. The helper model
  sees the card, the current draft (unsaved edits included), the line bank, the character's last 6 replies and the
  voice meter on them, and returns a reply, a change list, a revised profile (merged over the current one, so
  omitted fields keep their values), lines to add and lines to retire, and a test situation.
- Proposal card: change list, exact field diff, Preview a line (test bench on both voices), Apply (one transaction;
  voice_source 'advisor'), Discard; after Apply, Undo (the server returns the inverse). The conversation is kept
  per character while the app is open.
