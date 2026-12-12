# Controlling a character's SPEECH PATTERN in an LLM RP app — research report
2026-12-12 · for the standalone SillyTavern-like app (Node 22 + node:sqlite, Vite vanilla JS, Ink UI)

## 1. Existing assets (read-only inventory)

### RP Toolkit — `/mnt/data/Claude Projects/RP Toolkit` (ST extension, ES modules, `{"type":"module"}`)
`node --test test/*.mjs` → 19/19 pass on Node v22.22.1 (proof that the pure modules run outside ST).

| File | What it does | Reuse verdict |
|---|---|---|
| `slop.js` (634 l.) | **Pure, zero imports.** `analyze(text,{italics,rules,custom,monologueChars})` → hits `{rule,start,end,text,ban}` across 13 families: phrase (≈35 stock-AI regexes), quip, fakerule, clerk ("filed/logged/noted" people), command (≥2 bare imperatives in one quote), caps (stressed CAPS word inside dialogue), notxbuty, aphorism (noun-echo proverb + "each X is a Y" chains), verdict ("That's the deal"), aside ("which is not poetry"), subtext ("I'm not asking, I'm telling you", recap of user's moves), monologue (italic span > N chars), custom (user list, `/regex/` or phrase). `dialogueSpans()` = `"…"`/`“…”` spans; many rules are dialogue-only. `repeatHits(text, prevSameSpeaker≤4)`: same 3-word opener as last 2 replies, contentful 4-grams echoed, recurring pet names (hardcoded set), props/gestures (hardcoded list), stale duration recitals ("nine years"). `scoreOf` (weights 1–2, repeats capped +2), `levelOf` (clean/mild/heavy/awful), `closers()`/`questionEndings()`, `plainFromRaw()` (strips `<think>`, `<Tag>…</Tag>`, `<details>`, HTML, code fences; turns `*x*` into italic spans), `isExplicitScene`/`mentionsAnatomy`, `techniqueFor` (scene-tone picker — low precision, off by default), `wordCount`, `compileCustom`. | **Copy verbatim** → `server/voice/slop.js`, runs in browser too. Limits: English-only; it measures *generic slop*, not *match to a specific voice*; pet-name/prop lists hardcoded; assumes `"` dialogue + `*italics*` thoughts convention. |
| `guard.js` (173) | Voice guard. Before each real reply builds a system note (ST `setExtensionPrompt`, in-chat depth 0) from THIS speaker's last 4 replies: a standing "never" line covering every banned device family; "X has been leaning on these lately — don't use them or close variants" (≤10 quoted items from repeatHits + analyze on last 2); "Recent replies opened with … open differently"; repeated closers → "close differently, no sign-off hook"; ≥2 of last 3 end in a question → "end on its own"; stale facts → "think it or show it". Never bans a repeat that names anatomy (banning pushed Kimi K3 into euphemism). Explicit-scene plain-words line appended to the END of the last prompt message (A/B Kimi K3: 0 euphemisms in 6/7 vs ~2/reply; same line at depth 0 helped much less). | **Port the logic** (~60 lines of `buildGuard`) as a pure `buildVoiceNote({speaker, recent, userName, settings})`; drop ST events/getContext. |
| `clean.js` (193) | Auto-clean: if score ≥ threshold (default 3): protect `<Tag>` blocks as `⟦KEEPn⟧`, deterministic `fixCaps`, send flagged **whole sentences** + per-rule FIX reason to a "line editor" (system: smallest change, never add/remove events, copy unflagged sentences exactly); accept only if markers survive, not degenerate, length ratio 0.6–1.3, and re-score strictly lower; original kept for one-click restore. | **Port as server post-pass** (simpler than in ST: the server owns the message, no Megumin race). FIX map + editor prompts reusable as-is. |
| `llm.js` (135) | ST-bound `callModel` (generateRaw / helper model via ST backend). Pure bits: `looksDegenerate`, `cleanText`, `parseJson` (tolerant), `CALM` sampler set, `HOUSE_VOICE` speech-rules block. | Copy pure helpers + HOUSE_VOICE; replace transport with Ink's `ai.js` streams. |
| `forgetext.js` (79) / `forge.js` (461) | forgetext is pure: `<<section>>` card format, `parseSections`, `draftToSections`, `mergeRevision` (tests in `test/forge.test.mjs`). forge.js = ST popup card generator; option tables BRAINS/MONOLOGUE/MODES/HEAT are reusable. | forgetext: copy. forge: reuse prompts/option tables, rewrite UI. |
| `scenario.js` (263), `index.js` (462) | Scenario picker (card-derived moods); UI badges + **CSS Custom Highlight API** ranges for hits (never mutates message DOM). | Reuse prompts and the highlight technique; rewrite UI. |

### Skill references (voice doctrine already learned with this user)
- `~/.hermes/skills/creative/sillytavern-prompt-setup/references/natural-dialogue.md`: why LLM speech sounds fake (narration in quote marks, traits performed, explained subtext, recaps, therapy-speak, *more* articulate under stress, sitcom register, job-jargon leakage, preset dialogue quotas). What works: a short positive DIALOGUE block (~230 tok, text in file) beats long ban lists (they hyperfixate/swap tics); define characters by wants/fears not tics; examples are copied literally; secrets marked "(known to {{char}}; never volunteered)"; low reasoning effort helps. Model notes: Sonnet 5.5 clearly best (~60× DeepSeek cost); MiMo v2.6 Flash = user's cheap default (keeps strong personalities); DeepSeek V4.1 Flash flattens strong cards into hedging; Kimi K3 = "therapist"; test models on a FRESH chat of a STRONG card.
- `…/sillytavern-character-cards/references/rp-toolkit.md` design rules: (1) per-reply feedback quoting the character's OWN tics and (2) a post-reply edit are what change output — more prompt rules did not; editor must see the whole sentence and be told bits are removed, not reworded; validate edits with the same rules; calm samplers for helper calls; never mutate live settings.
- `SKILL.md` "Voice rules": plain imperfect speech, no stand-up bits/grading, no CAPS, no fake rules, no command stacks, people-not-databases, "dumb" chars get no inner monologue, **no hardcoded tics** (no mandated pet name/prop/clipped style; vary props across examples), sandbox that moves (no re-asking, no lingering). Score greetings/examples with slop.js before shipping.

### Ink — `/mnt/data/Claude Projects/Ink` (spec: `DESIGN.md`)
- `web/src/themes.js` — 16 palettes (`bg,page,ink,muted,accent,line,grain`, `eink` flag), FONTS map, appearance model (localStorage + server default).
- `web/src/fonts.css` — self-hosted @fontsource variable fonts (Literata, Newsreader, EB Garamond, Crimson Pro, Atkinson Hyperlegible Next, Courier Prime) + iA Writer.
- `web/src/styles.css` (466) — CSS-variable driven: shell, buttons/fields, login, sidebar, page, prose, margin notes, floating bits, modal, settings, right panel, codex sheet, shelf, narrow screens (Palma), e-ink mode.
- `web/src/dom.js` — `h()` hyperscript, `$/$$`, `icon`, `toast`, `modal`, `ask`, `confirmBox`, `timeAgo`, `countWords`. `api.js` — fetch wrapper + `stream(url, body, handlers, signal)` SSE client. `state.js` — store `S`, `on/emit` pub-sub, `localGet/localSet`.
- `web/src/views/`: `sidebar.js` (tree → chat list), `panel.js` (right panel, `md()` renderer, streamed coach chat → chat view base), `settings.js` (tabs + `slider`/`swatch` helpers → voice-card sliders), `codex.js` (entry sheet with aliases → character/lorebook editor), `shelf.js` (grid → character gallery), `writer.js` (TipTap; optional).
- **No `server/llm.js`** — streaming lives in `server/ai.js`: `claudeStream()` spawns `claude -p --model <m> --output-format stream-json --verbose --include-partial-messages --no-session-persistence --tools '' --strict-mcp-config --setting-sources '' --system-prompt …`, deletes `ANTHROPIC_API_KEY` (forces subscription), prompt via stdin, yields `text_delta`; `openrouterStream()` parses OpenRouter SSE. `coachReply()` holds output **paragraph by paragraph** through a guard before emitting SSE `meta/para/done` (`server/index.js` ~l.377: SSE headers + 15 s ping) — the exact hook for a streaming voice filter.
- `server/guard.js` — paragraph guard pattern (check, then release). `server/auth.js` — single-user scrypt hash in `~/.config/ink/auth.json`, opaque cookie (SHA-256 stored), 90-day remember, per-IP + global rate limit. `server/db.js` — `node:sqlite` `DatabaseSync`, `q/one/run/tx`, `getSetting/setSetting`. `backup.js`, `config.js`, `scripts/set-password.js`.

## 2. Techniques ranked by effectiveness (with evidence)

1. **Show, don't describe: first message, example dialogue, card written in the character's voice (Ali:Chat).**
   ST docs: the first message is what the model picks style and length up from most; example blocks are pushed out of context block by block as the chat grows unless forced to stay. Ali:Chat (interview-style examples) carries traits *and* speech in one pattern. Reddit 1qvkkha: "three to five lines of example dialogue does more than a paragraph of traits"; 1y1gw1l / 1npepy7: writing the whole card in first person/interview turns the always-sent card into a speech sample.
   Failure modes: examples get copied literally, and a prop shown in every example ends up in every reply (user's own cards; 1y1gw1l "the exact example line repeated"; model treats example events as real). **Dialect only reaches the exact words shown**: 1npepy7 got ~40% dialect / 60% standard ("goin'" yes, "runnin'" no). Takeaway: 2–4 short, varied examples from different situations, rotated or retrieved per turn instead of fixed.
2. **Behaviour-specific feedback every turn (the voice guard).** Leins et al. 2026 (1,200 28-turn convos, 4 LLMs): re-inserting the persona cut drift 35–38%, reflective reminders 22–27%, and **a monitor writing behaviour-specific instructions cut it 87%**. Adaptive timing did no better than a fixed schedule: deciding *what* to say matters more than *when*. This matches the user's experience ("you did exactly this, twice" works where general rules fail). Strongest evidence in the set.
3. **Write the voice as measurable rates, not adjectives.** Back in Style (Dialpad, 2026): personas written as ordinal bands (none/low/med/high) over 8 features (question rate, message length, hedging, politeness, filler, all-caps, CMC acronyms, affect) vs an adjective/archetype baseline. Rate specs improved adherence (Kendall τb) and persona distinguishability (char-n-gram TF-IDF cosine AUC) for most models. Claude gained most (Opus 5 ΔAUC +0.105, Sonnet 5 +0.095; hedging τ for one Claude model 0.08 → 0.77); Gemini barely changed. Caveat from the paper: hitting the spec ≠ sounding natural.
4. **Post-generation rewrite / style transfer.** TTM (Zhan et al. 2025): (a) a styleless reply from personality, (b) memory check, (c) a style rewrite using a style profile plus *retrieved similar utterances*, done sentence by sentence. Beat prompt-only baselines on human-rated style fidelity, but meaning drifts when there are too few reference utterances. The user's clean.js applies the same idea with safety gates. Cost: an extra call and extra latency. Run it on a cheap helper model.
5. **Re-injecting the voice spec / placing it late.** Li et al. 2024: measurable persona drift within 8 rounds, blamed on attention decay over long contexts; repeating the system prompt is a partial fix. ST equivalents: depth-N Author's Note, post-history instructions, lorebook entries at depth. In the user's A/B, the end-of-prompt position beat depth 0.
6. **Inference-time phrase banning with backtracking (local only).** Antislop paper (ICLR 2026): the backtracking sampler handles 8,000+ patterns incl. regex ("It's not X, it's Y") without hurting quality, while plain token banning becomes unusable around 2,000 entries. It costs 69–96% throughput when backtracking is frequent, and it soft-bans (a pattern still gets through if it is overwhelmingly likely). KoboldCpp 1.76 `banned_strings`: streaming lags by the length of the longest phrase, 48-phrase cap at release. Sukino's Banned Tokens list is the community default.
7. **`logit_bias` token bans.** OpenRouter documents it (−100…100 on token IDs), and 125 OR models list it (DeepSeek V4.x, Kimi K3/K3.1, GLM 5.x, MiMo v2.6, MiniMax M3, Qwen 3.x/4) — **no Claude models**. It works on tokens, not words: banning a multi-token word also bans its prefix ("cat|atonic"), and you need each model's tokenizer. ST issue #4017: banned strings still appear. Only safe for single-token whole words.
8. **"Never say X" lists in the prompt.** Weakest: the pink-elephant effect (Antislop paper, Thoughtworks), plus the user's own finding that long ban lists make the model swap in new tics. Keep a short, positive description and enforce the rest after generation.
9. Fine-tuning (Character-LLM, RoleLLM, FTPO): this is where the research benchmarks come from (RoleLLM's speaking-style imitation metrics), but it's out of scope for an app using subscription and API models.

## 3. Measurable voice features (what to score automatically)
Score **dialogue spans only** (`dialogueSpans()` from slop.js), per reply, and also over a rolling window of the last 3–5 replies by that character. Single short replies are noisy, so only hard rules should trigger action on one reply.

| Feature | Computation (plain JS) | Use |
|---|---|---|
| Utterance length | words of dialogue per reply; dialogue:narration ratio | verbosity band |
| Sentence length | mean + SD of words/sentence; fragment share (<4 words) | clipped vs winding |
| Contraction rate | contractions ÷ (contractions + expandable forms: "do not", "I am", "cannot", …) | formality ("cannot" vs "can't") |
| Questions / exclamations | `?` and `!` per sentence; question-ending replies (`questionEndings`) | interrogator vs teller |
| Disfluency | `…`, `—` cut-offs, repeats ("I— I") per 100 words | trailing off, interruptions |
| Filler / discourse markers | micro-lexicon (well, like, um, uh, I mean, you know, look, listen, right?, kinda) per 100 words | per-character filler set |
| Hedges vs boosters | hedges (maybe, I guess, sort of, probably, I think) vs boosters (definitely, totally, absolutely) per 100 words | epistemic stance |
| Politeness | please/thanks/sorry/sir/ma'am per 100 words | register |
| Profanity | lexicon rate | register |
| Vocabulary level | mean word length; % words ≥3 syllables; Latinate suffix share (-tion, -ity, -ous, -ence); share of words outside a top-5k frequency list | plain vs educated |
| Lexical diversity | MATTR (window 50) over the rolling window | flat vs rich |
| Pronoun stance | I/me/my vs you/your rate (LIWC style) | self- vs other-focused |
| Address terms | pet names / user's name per reply (repeatHits already counts recurrence) | frequency cap |
| Signature phrases | count + replies since last use | catchphrase cooldown |
| Banned-for-this-character words | custom regex hits | per-character slop |
| Imperatives, CAPS | `commandHits`, `capsHits` already exist | — |
| Dialect coverage | for each rule (regex from→to, e.g. `\b(\w{2,})ing\b`→`$1in'`): applied ÷ opportunities | deterministic fix |
| Style fingerprint | char 3–5-gram TF-IDF cosine vs the character's reference corpus (examples + approved replies); in groups, cosine between characters | drift + "characters converging" alarm (Back in Style AUC method) |
| Burrows' Delta (function words) | z-scored function-word frequencies vs corpus | only over ≥1–2k words → rolling window, not per reply |

Scoring: each voice-card slider maps to a band, either set by hand (none/low/med/high → numeric ranges) or learned from the reference corpus (mean ± SD). Voice score = weighted share of features inside their band; list the out-of-band features with the observed value, because those become the guard's behaviour-specific lines. Use bands, not exact targets (fidelity ≠ naturalness).

## 4. Backend constraints per technique

| | Claude via `claude -p` (subscription) | Claude via OpenRouter | OpenRouter open models | Local text-completion (KoboldCpp / llama.cpp) |
|---|---|---|---|---|
| Input shape | one prompt string on stdin + `--system-prompt`/`--append-system-prompt` (history serialised as text, as Ink does) | message array | message array | raw string, full template control |
| Prefill | no | **no** — Claude 4.6+ incl. Sonnet 5/5.5 and Opus 5.x return 400 | yes on most providers (trailing assistant msg) | native |
| Temperature/top_p | no | no for Sonnet 5.5 / Opus 4.7+ (missing from `supported_parameters`) | yes | yes + min-p, DRY, XTC |
| logit_bias | no | no | ~125 models | yes |
| Phrase ban with backtracking | no | no | no | yes (`banned_strings`) |
| Stop sequences / structured output | `--json-schema` (verified in local `claude --help`); no stop | `stop`, `response_format` | `stop`, usually `response_format` | grammar / stop |
| Extra call cost | a process spawn per call, uses subscription quota | per-token | cheap (MiMo/DeepSeek Flash) | free, slow |
| Other flags | `--effort`, `--fallback-model`, `--model` | `reasoning_effort` | `reasoning` | — |

Which techniques work where: examples, rate-spec voice cards, the per-turn guard note and post-rewrite work **everywhere** (with the CLI the note simply goes at the very end of the prompt text, which is the strongest position anyway). Phrase banning is local only; logit_bias is OR open models and local only. On Claude, without samplers or bans, the substitute is **detect → fix**: a deterministic fix, then the line-editor rewrite on a cheap OR model, and optionally one regenerate with a note quoting the offending line. Prefill tricks (open with the character's name or a dialect token) only work on open/local models.

## 5. Feature ideas for the app's speech-control system
1. **Voice Card per character** (separate from description):
   - register sliders → bands: verbosity, sentence length, contractions, vocabulary level, formality/politeness, hedging, fillers (+ which ones), questions, profanity, directness, disfluency;
   - compiled into ~60 tokens of concrete rate prose ("most lines under 8 words; always contracts; about one 'look' or 'I mean' every few lines; rarely asks questions") and used as scorer targets (technique #3);
   - **signature phrases with cooldown** (max 1 per N replies, enforced by the scorer, the guard and post-edit) instead of mandated tics, honouring the user's "no hardcoded tics" rule;
   - per-character never-words ("Marcus never says 'beautiful'") plus custom slop regexes.
2. **Dialect engine**: per character, an ordered list of `from → to` regex rules applied **deterministically to dialogue spans** after generation, with an intensity % (apply ~70% of opportunities so it doesn't read as caricature) and optional triggers (code-switch when flustered or drunk; a scene flag). This fixes the "only the example words" problem without an LLM.
3. **Example bank, not a fixed `mes_example`**: tagged utterances (mood/situation). Retrieve 2–4 per turn by BM25 over the user's last message and the scene (TTM's retrieval idea, no embeddings needed), skip any used in the last K turns, never ship examples with recurring props. Thumbs-up on a reply adds it to the bank and the stylometric baseline.
4. **Voice guard v2** (port of guard.js): the slop "leaning on these" list plus voice deviations quoted with numbers ("your last 3 replies averaged 22 words per sentence; Marcus talks in under 8; no contractions in 2 replies"), placed at the end of the prompt. Fire stylometric lines only when the rolling window is out of band.
5. **Post-pass pipeline** (server, per reply): stream paragraphs through Ink's hold-and-release guard with deterministic fixes (caps, dialect, cooldown violations) → on completion compute slop + voice score → if over threshold, run the line editor (cheap OR model, calm samplers) with flagged whole sentences, the voice card and 3 retrieved examples → accept only if clean.js's gates pass AND the voice score didn't get worse → keep the original as a swipe or restore.
6. **Voice Meter UI**: per-message badge (slop + voice), hit highlighting via the CSS Custom Highlight API (from index.js), per-character sparkline of the rolling voice score, a "why" popover listing out-of-band features. In group chats, warn when two characters' fingerprints converge.
7. **"Voice from samples" wizard**: paste lines (book, transcript, an old chat) → extract feature bands + signature words + dialect rules (stylometry first, then an LLM writes the prose summary) → prefilled Voice Card. This is TTM's extraction stage.
8. **Backend adapters**: one generation interface; capabilities flags (`prefill`, `samplers`, `logitBias`, `bannedStrings`) decide which levers are active. Local: send global + per-character banned strings. OR open: optional logit_bias for single-token words only (needs a tokenizer per model family, low priority). Claude: guard note + post-pass only. Default to low reasoning effort for RP.
9. **A/B harness**: the same scene, N samples per prompt or voice-card variant, scored by the meter (generalise `~/.hermes/cache/scratch/modeltest`). Every voice-control change gets measured before it ships.

## 6. Sources
- Leins et al. 2026, Prompting Against Persona Drift (behaviour-specific instruction −87%): https://arxiv.org/abs/2609.24532
- Konnelly et al. 2026, Back in Style — sociolinguistic rate-based personas + stylometric fidelity: https://arxiv.org/html/2610.10988v1
- Li et al. 2024, Measuring and Controlling Persona Drift: https://arxiv.org/abs/2402.10962
- Zhan et al. 2025, Test-Time-Matching (decouple personality/memory/linguistic style; style rewrite): https://arxiv.org/html/2507.16799
- Paech et al., Antislop (ICLR 2026): https://arxiv.org/abs/2510.15061 · sampler: https://github.com/sam-paech/antislop-sampler · Thoughtworks write-up: https://research.thoughtworks.com/library/teaching-model-stop-writing-like-model
- Anchor / "Best Friends, Not Forever" long-horizon persona collapse: https://arxiv.org/html/2607.28818v1
- Character-LLM: https://arxiv.org/abs/2310.10158 · RoleLLM: https://arxiv.org/abs/2310.00746
- KoboldCpp 1.76 phrase banning: https://github.com/LostRuins/koboldcpp/releases/tag/v1.76 · 48-phrase limit: https://github.com/LostRuins/koboldcpp/discussions/1166
- Sukino banned tokens + guide: https://huggingface.co/Sukino/SillyTavern-Settings-and-Presets · https://rentry.org/Sukino-Guides · r/SillyTavernAI 1ixce7z
- ST banned-strings bug: https://github.com/SillyTavern/SillyTavern/issues/4017
- OpenRouter parameters (logit_bias): https://openrouter.ai/docs/api_reference/parameters · model list: https://openrouter.ai/api/v1/models?supported_parameters=logit_bias
- Anthropic prefill removal (Claude 4.6+): https://platform.claude.com/docs/en/api/errors#prefill-not-supported
- ST character design (first message, example blocks pushed out): https://docs.sillytavern.app/usage/core-concepts/characterdesign/
- Ali:Chat / PLists guide (trappu): https://wikia.schneedc.com/bot-creation/trappu/introduction
- Reddit r/SillyTavernAI (via Arctic Shift): 1y1gw1l "What actually gives a card its voice?", 1qvkkha "Why all your AI characters sound the same", 1npepy7 eye dialect (only exact example words), 184cew1 accent via description + 4–5 examples, 1txvb53 examples reduce liveliness, 1whqbxy sitcom register, 1vuqk92 / 1rf7te3 (in natural-dialogue.md)
- Local: RP Toolkit source + tests; skill refs natural-dialogue.md, rp-toolkit.md, character-cards SKILL.md; Ink `DESIGN.md`, `server/ai.js`, `server/guard.js`, `web/src/*`
