# Changelog

All notable changes to this project will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

### Added

- **主动性协议 (`drive`, config v4).** A new policy block injected ahead of the notes whenever `drive.enabled` is true (factory default). For the lead: dispatch before deep reading (`先派后读`), a default bias toward dispatching with an explicit list of what does not count as a reason, a first-wave parallel floor of `min(N, drive.minParallel, maxHelpers, mode boundary)` (default 2, clamped 1–8), no idling after dispatching, and a wrap-up self-check. For helpers: a dispatch prompt template carrying an initiative authorization, plus a helper charter — own the job to the end, fill in context, self-verify with evidence, optionally delegate further (`drive.selfRecruit`), claim ready unowned tasks on the shared board and complete them (`drive.claimTasks`, only while `channels.teams` is on), and report a concrete blocker instead of stalling. With the master switch off the whole block disappears; with `drive.enabled` on but no channel checked the whole policy states that no dispatch is allowed this round and the block becomes one explicit "not applicable this round" line; `selfRecruit` off swaps only that clause for an explicit "do not delegate".
- **Current DSH Agent Teams adaptation.** Newer DSH and model releases make Agent Teams a per-session switch in the conversation window (「模型与推理等级 → 智能体团队协作」); the legacy `agent_teams_*` tools are gone. The `teams` channel wording and policy now describe the real model: a crew of standard `subagent({ name, description, prompt })` teammates created in one batch, collaboration through `team_task_create` / `team_task_list` / `team_task_get` / `team_task_update`, tasks claimed with `claim` or assigned with `reassign` after reading the latest revision, and a mandatory `send_message` after every board change because task changes do not wake idle members. The policy begins with a self-check that `team_task_*` appears in the tool list; without it the lead asks the user to enable the session switch once and continues through other checked channels. Stall failover observes via `team_task_list` / `list_agents`, interrupts the stalled member, picks a fresh route through `list_subagent_models`, reopens `subagent` as a new teammate, reassigns the task and notifies the new owner. The panel shows a session-level note on the teams card, and `drive.claimTasks` adds the helper self-claim clause only when teams are checked.
- **The Our-Free-model pairing is stated up front.** Both READMEs open with a one-line notice and carry a 「配合 Our-Free-model 插件使用」 / "Pairs with the Our-Free-model plugin" section: this panel ships no provider, its factory-default roster and `peer` are `our-free-model`, and the plugin that supplies that lane is `dsh-our-free-model` (measured at v3.1.0). Install order is written down (lane first, this plugin second, one `dsh` restart), and the section says outright that no provider is a hard dependency. `docs/GLOSSARY.md` gains the product name as a proper noun, and `package.json` keywords gain `our-free-model` so the pairing is discoverable from the package index too.

### Changed

- **`CONFIG_VERSION` 3 → 4.** Existing config files gain the `drive` block with factory defaults on load; the next save writes version 4. `sanitizeConfig` accepts only booleans for `drive.enabled` / `selfRecruit` / `claimTasks`, clamps `minParallel` to 1–8, drops unknown keys, falls back to defaults on `null`, and leaves `drive` untouched when a patch does not mention it. `POST /reset` restores `plan`, `failover` and `drive` together. Both READMEs gained 「主动性协议」 and 「新版 DSH 的 Agent Teams」 sections, the `drive` config rows, the version and teams rows, the no-channel policy note, the corrected panel overview (the host adaptation check sits at the bottom, extra notes live inside the dispatch-scale card, and Save / Reset is listed), and refreshed test counts (self-test 198, host smoke 52, client smoke 69). `docs/GLOSSARY.md` adds the new terms (主动性协议, 先派后读, 首轮并行下限, 子智能体主动性, 主动性授权, 自主再派活, 主动认领共享任务, 共享任务板, 会话级开关, Agent Teams 协作) and the panel section title 主动分工. The market-entry yml description and `package.json` description follow the same wording; the market-entry requirement table now records the repository age check as met.
- **Factory defaults follow the Our-Free-model v3.1.0 catalog.** The built-in reference roster (still 11 rows), `DEFAULT_CONFIG.primary` (`our-free-model:big-pickle`) and the eleven factory-default `helpers` entries now name the models v3.1.0 ships; both READMEs and the panel placeholder examples follow.

### Fixed

- **When no helper channel is checked, the whole injected policy stays consistent.** The roster and call shapes are no longer listed, and the pre-flight estimate and stall failover sections each state that they do not apply this round instead of naming helpers, `list_agents` or reassignment steps; the initiative protocol line already said so. Self-tests cover the neutral wording and the absence of roster, plan and failover instructions.
- **The profile installer keeps non-ASCII and spaced paths intact on Windows.** `scripts/install-into-profile.mjs` derived its own location from `new URL(...).pathname` and stripped leading slashes by hand, which leaves percent-encoded characters in paths containing spaces or non-ASCII text. It now uses `fileURLToPath`, so dry-run output and `--apply` / `--revert` target the real profile path.
- **Sibling scan reads Our-Free-model v3.x catalogs.** `catalog.json` now stores entries as objects carrying `id`; the scan used to accept only bare strings, so it found zero models. It accepts both shapes, and falls back to the keys in `availability.json` when no catalog is present or it lists nothing.
- **Panel numeric inputs never send NaN or out-of-range values.** Clearing or typing non-numeric text into a number field now keeps the previous integer instead of putting `0` / `NaN` into the draft (which `JSON.stringify` would turn into `null`); values are rounded and clamped to each field's range (`drive.minParallel` 1–8, `maxHelpers` 1–8, `minSteps` 1–20, `plan.minBlocks` 2–8, `failover.waitSteps` 1–50, `failover.maxRetry` 0–3). Nested `plan` / `failover` / `drive` patches fill missing keys from their defaults, so a save never sends a partial block.
- **Reset reports a failed persist.** `POST /reset` now shows the same warning as Save when the host returns `writeError`, instead of claiming the config was saved. Disabled toggles also render with reduced opacity, and the English dictionary no longer embeds Chinese UI labels in the Agent Teams session note; the initiative copy now matches the host text (ask-mode wording, channel checklist, `subagent_fork`, and the teams-only claiming clause).
- **Browser smoke covers the v4 panel contract.** `scripts/smoke-client.mjs` grew from 44 to 69 checks: it drives the real control handlers and the real host `/config` and `/reset` routes, covering initiative switch linkage, master/mode-off locking, numeric clamping and NaN guards, the full save payload (including `drive` and preserved sibling fields), disk persistence, reset defaults, reset write-failure warning, preview equality with the host's `renderPolicy` output, and a Chinese-character leak check on the English dictionary.

## [0.4.0] - 2026-10-15

### Added

- **主动派 (`proactive`) — a fourth dispatch mode, and the new factory default.** The injected policy now opens with a stance instead of a rule list: `默认姿态：主动分工，不等用户点名——用户不主动安排才是常态`, followed by the instruction to scan the turn's work for independent blocks before anything else. Every mode that is not `off` carries that line; the four modes differ only in who nods. `off` dispatches nothing; `ask` makes the agent state its own concrete split (哪几块、几个帮手、各做什么) and wait for one nod; `proactive` sends low-risk mechanical blocks out immediately with a one-line notice while every high-cost action asks first; `auto` never asks. Panel labels 关闭 / 先问我 / 主动派 / 直接派 ↔ `Off / Ask me / Proactive / Auto`.
- **Initiative signals inside the estimate block** — `顺手就该派的信号`: the user handed over one large goal with several sub-parts under it; wording like 「分别 / 各 / 逐一 / 批量 / 对比 N 个」; several files to read or sources to query; repeated formatting / translation / copy-edit / list making; a single block over `minSteps` steps that can still be cut into self-contained pieces; or dispatch time the main agent can spend on something else. Signals only point — the three pre-flight questions still decide.
- **An anti-pattern rule**, so the numbered dispatch rules go 9 → 10: waiting for the user to speak first; handing 「要不要派帮手」 back as a question; splitting a job apart or faking parallelism just to look busy; dispatching the same block to two helpers; dispatching the judgement itself. It renders in every active mode.

### Changed

- **The empty question is gone.** `ask` mode used to inject 「派活前先用一句话问用户『要不要派帮手、派几个』」 — the exact sentence that read as passivity. It now requires a concrete split proposal (which blocks, how many helpers, what each one does) before the single nod, and says outright that retreating to the empty question is banned.
- **Deliberately not maximal initiative.** Under `proactive` the high-cost boundary still costs one question: building an Agent Teams team, summoning an Agency expert, leaving the free lane, writing / deleting / committing / publishing, and opening more helpers at once than `clamp(maxHelpers, 1, 3)` (3 with the factory cap of 4). The team line is now mode-aware too: in `先问我` and `主动派` a passing estimate still asks once before the team is built, and only `直接派` builds it without asking.
- **Factory default `mode` is `'proactive'`** and `sanitizeConfig` accepts the value (`off` / `ask` / `proactive` / `auto`). An existing config file keeps whatever it holds, so an upgrade never changes behaviour until the panel or the file is edited; `POST /reset` now restores `proactive`. `CONFIG_VERSION` stays 3: a new enum value needs no migration, since every older file is still valid as written.
- Both READMEs gained a 「主动分工与四态模式」 section, and the `mode` config row, the panel-section table, the `ask`-mode team sentence, the onboarding step and the self-test counts follow. `docs/GLOSSARY.md` now says 四态模式 and carries four new terms: 默认姿态, 主动派, 高成本动作, 顺手就该派的信号. The market-entry yml description and the `package.json` description follow the same wording.
- Qualifying blocks dispatch before deep reading; one independent block is enough. Team confirmation no longer blocks lightweight dispatch, and `minSteps` is a pre-start estimate rather than a count of work already done.
- Self-test counts in both READMEs refreshed to the measured values after the new assertions landed (self-test 148, host smoke 44, client smoke 37).

### Fixed

- The i18n check resolves `client.js` relative to its own module instead of a hard-coded Windows checkout. CI also runs it outside the checkout directory to cover Linux runners and working-directory independence.

## [0.3.1] - 2026-10-06

### Changed

- **Stall failover switches the model before the member.** The injected policy now says it outright: a stalled helper's block goes to another model or another upstream first, and swapping members while keeping the same model is pointless — the observed roots of stalled free-lane work were upstream overload (`[503] Upstream error`, three times) and a model the host had deprecated, neither of which a different member repairs. Both READMEs, the 「卡住改派」 panel hint and `docs/GLOSSARY.md` follow the same wording.
- **The checked-helper list is labelled as a probe snapshot, not an admission check.** The injected list and the panel's roster hint now state that 「可用」 only means the model answered when the lane was probed: a probe cannot see a deprecated or throttled model, so a real call that fails means switching models, not re-dispatching to the same one.
- **Factory default `helpers` enables `mimo-v2.6-flash-free`** in place of the deprecated `mimo-v2.5-free`, so the shipped configuration no longer points dispatched work at a model the host refuses; the built-in reference row for `mimo-v2.5-free` now carries state `unavailable` with the deprecation note.

### Fixed

- `.gitignore` ignores `.agent-teams/`, so Agent Teams state files no longer appear as untracked workspace noise.
- `scripts/check-i18n.mjs` and `scripts/check-links.mjs` print `[ok]` / `[fail]` instead of the emoji-presentation marks they printed before (U+2705 / U+274C), keeping every file free of emoji as `AGENTS.md` requires.
- Self-test counts in both READMEs refreshed to the measured values after the new assertions landed (self-test 131, host smoke 39, client smoke 34).

## [0.3.0] - 2026-09-29

### Added

- **Pre-flight estimate** (`plan`, config v3): before starting, the main agent answers one line — can this work be split into blocks that do not depend on each other, can each block be written as a self-contained prompt, and would a mistake be obvious at a glance? All three yes → worth dispatching; otherwise it does the work itself, and never splits a task apart just to be parallel. When the estimate passes and at least `plan.minBlocks` independent blocks fall out, the plugin permits building an Agent Teams team on the spot and turning each block into a task — gated on `channels.teams` **and** `plan.autoTeam`, and in `ask` mode still asking the user once before building.
- **Stall failover** (`failover`, config v3): a helper that produces nothing for `failover.waitSteps` steps counts as stalled. The agent first asks it one question (long research may simply be quiet), then reassigns that block to another checked helper — preferring lower measured TTFT — up to `failover.maxRetry` times, then hands it to `failover.fallback` (`'main'` = the main agent finishes it, or a named `provider:model`). Handover carries the confirmed constraints and whatever was already produced; an already-dispatched block is never dispatched twice; waiting is never an excuse to idle. With Agent Teams checked the check-and-reassign steps use `agent_teams_status` / `agent_teams_reassign_task`; otherwise `list_agents`, and `interrupt_agent` + `subagent` when the subagent channel is on.
- **Two new panel sections**: 「动工前预估」 (on/off, minimum independent blocks, may a passing estimate build the team on the spot — the last control locks while `channels.teams` is unchecked) and 「卡住改派」 (on/off, steps without output, reassignments per unit of work, who finishes afterwards — `main` or a named checked helper).
- **`sanitizeConfig` convergence for both blocks**: `plan.minBlocks` clamped to 2–8, `failover.waitSteps` to 1–50, `failover.maxRetry` to 0–3 (`0` is kept, meaning never retry), `failover.fallback` normalised to `'main'` unless it is a valid checked-style `provider:model` key; unknown sub-keys are dropped and a non-object block falls back to the factory default.

### Changed

- **`CONFIG_VERSION` 2 → 3**: existing v2 files gain both blocks with default values on load, so an upgrade never changes behaviour until the user opens the panel.
- Switching either behaviour off does not remove the injected text but replaces it with an explicit 「本轮不做」 instruction, so the agent never improvises its own estimate or failover. In `off` mode both blocks disappear together with the rest of the policy.
- The `teams` channel description no longer claims that an explicit request is the only path: a passing estimate with `plan.autoTeam` on is the second one, and the same hint is rendered in the injected text.
- Self-test counts in both READMEs corrected to the measured values (self-test 124, host smoke 37, client smoke 34); the previously documented 「71 / 26 / 20」 had drifted.

## [0.2.3] - 2026-09-28

### Fixed

- **The onboarding step no longer renders the settings panel.** The host mounts `settings.onboarding` inside the sidebar's settings column (~250px wide), where the panel — laid out as flex rows for the wide settings modal — collapsed: the 「派活模式」 label overlapped its segmented control, and the hint text was squeezed to one character per line and overflowed the card. That slot now contributes a compact card of its own (`.ad_ob`) with two exits — 「打开设置去配」 (`openSection('agent-dispatch')`) and 「暂时不用」 (persists `onboarding.seen`) — renders nothing while its fact is still loading, and honours `explicit` for an explicitly requested run.

### Changed

- Panel rows wrap rather than overlap in a narrow container: `.ad_row` and `.ad_sechead` wrap, and a hint sharing its row with a fixed-width control (`.ad_sub.ad_grow`) gets a 200px wrap basis, so it moves onto its own line instead of collapsing to one character per line.

## [0.2.2] - 2026-09-28

### Added

- **Community scaffolding that matches the wider DSH plugin ecosystem**: `AGENTS.md` (working notes for AI coding agents), `SECURITY.md`, `CODE_OF_CONDUCT.md`, `INSTALL.md`, `.gitattributes` (LF normalisation) and a GitHub Actions workflow that runs `npm run verify` on Node 22 and 24.

### Changed

- **English is now the primary language of the repository**: `README.md` became the English primary and `README.zh-CN.md` the Chinese mirror (replacing `README.en.md`), the language bar and every relative link were repointed, and `docs/GLOSSARY.md`, `docs/market-entry.md`, `docs/publish.md`, `CONTRIBUTING.md` plus the prose comments in `index.js`, `client.js` and `scripts/*.mjs` were translated. User-facing UI strings in `DICT` and the injected policy text keep their Chinese form, because the panel is bilingual by design.
- Both READMEs now list every repository document, and `package.json` carries the published description, the `files` allowlist and the repository metadata.

### Fixed

- `.github/workflows/verify.yml` no longer asks `actions/setup-node` to cache npm dependencies: this repository has no lockfile, so the cache step failed before any check ran.

## [0.2.1] - 2026-09-28

### Added

- **Bilingual README language switcher**: a pair of buttons at the top of each README (four hand-drawn SVGs under `docs/assets/lang/` — active language in deep ink, alternate language in light outline) that switches language on click; no dependency on external image hosts like shields.io, works offline.
- **`docs/GLOSSARY.md` terminology reference**: Chinese–English side-by-side + UI source labels + writing conventions, serving as the single source of truth for repository-wide terminology.
- **`CONTRIBUTING.md` contribution guide**: commit message conventions (`type(scope): subject`, ten types, no account name / ID / email in commit messages), branching workflow, documentation and i18n conventions.
- **`scripts/check-links.mjs`**: scans all Markdown files for relative links and image targets that actually exist, integrated into `npm run verify` (now six checks).

### Changed

- Repository-wide terminology aligned to the glossary: unified 「main agent / helper / roster / dispatch / lane / host half」, removed banned synonyms (export, manifest, system prompt, `lane-probe` mixed usage).
- `client.js` UI copy: `lane-probed` / `lane-probe` unified to `lane probe`; `notesPlaceholder` example changed to 「不要派给帮手」.
- `index.js` comment changes: 「名单」replaced with 「名册」.
- Marketplace entry and `docs/market-entry.md` description unified to inject `systemPrompt` section; hard requirement table updated to actual status (pushed, topic added, repository age still pending 24 hours).

## [0.2.0] - 2026-09-28

### Added

- **Onboarding card** (`settings.onboarding`, order -40): four steps explaining 「select channels → select helpers → set capacity → save to take effect」; hidden after `onboarding.seen` is persisted.
- **Host adaptation self-check**: panel displays real-time connection status of `webServer` / `systemPrompt` / `llm` services, whether config paths are writable, where `$DSH_HOME` is, which sibling lanes were discovered, and reasons for any `llm` enumeration failure.
- **Roster with three sources + `provider:model` keys**: host `llm` actual enumeration (source `llm`, label「宿主已注册」) / sibling plugin `catalog.json` + `availability.json` (source `peer`, label「车道实测」, with measured first-token latency) / manual panel entry (source `manual`) / built-in reference roster (source `seed`, 11-row snapshot, guarantees non-empty panel on first open). Each row shows source and status badge.
- **Manual helper entry**: provider input with `<datalist>` suggestions, model on a separate line, 「加入名册」with empty and duplicate validation; unsaved entries render immediately.
- **`GET /api/agent-dispatch/health`**: returns service connection status, config path, roster source counts.
- **`scripts/check-i18n.mjs`**: validates zh/en dictionaries have matching keys, no duplicate keys, and all `t()` references in code exist in the dictionaries.
- **`scripts/smoke-client.mjs` (browser-half smoke, 20 checks)**: uses a mini hooks runtime as a stub React and a mini DOM as the host page; feeds the panel the **real `/summary` output from the host half**; asserts the panel renders three times (loading → data loaded → onboarding seen) without throwing, root node is `ad_root`, the render tree contains roster `provider:model` keys, contains the **actual injected policy text** (proving preview matches what is sent to the agent), and the onboarding card disappears after being seen. `node --check` cannot catch 「opens to a blank screen」 crashes; this layer specifically catches them — on its first run it caught the stub runtime not expanding function components and Panel not being executed at all.
- **Config v2 + v1 migration**: `CONFIG_VERSION = 2`; v1 bare model keys automatically get `our-free-model:` prefix on load, `primary` migrated in sync.

### Changed

- **Division of labor written into the injected policy**: free lane handles 「simple, mechanical, self-contained, no dependency on main session context」 work (batch retrieval, per-item audit, copy-edit-rearrange, list-making, translation, formatting, drafting); main agent retains only the most complex, judgment-heavy, high-consequence parts (architecture and key design, cross-module reasoning, correctness and security judgment, dispute arbitration, final delivery).
- Dispatch rules now generated from an array with numbered items (9 total), no more hand-written numbering.
- **No dependency on any other plugin**: `inject = []` + nested fiber opportunistic acquisition of `webServer` / `systemPrompt` / `llm`; any missing service only disables the corresponding feature, plugin remains fully functional.
- Self-check expanded to **71 checks**, host smoke to **26 checks**, browser-half smoke to **20 checks** (the 19 / 12 checks from 0.1.0 are obsolete); `npm run verify` runs all six checks.

### Fixed

- Fixed strategy rule numbering skip when `longTaskOnly = false` (previously output 1,2,3,5,6,7).
- `POST /reset` changed from 「merge defaults with current config」 to **true replacement**: manually added helper keys are now also cleared.
- Panel added missing style classes `.ad_badge.unknown` and `.ad_status.idle`.
- `scripts/check-i18n.mjs` false positive where `document.createElement('style')` was misidentified as `t('style')` (regex now includes left boundary).

## [0.1.0] - 2026-08-25

### Added

- **Host half** (`index.js`): registers `systemPrompt` policy section (`agent-dispatch:policy`, order 180), injecting dispatch rules into every step.
- **Same-origin HTTP API** (`/api/agent-dispatch/*`): `GET /summary`, `POST /config`, `POST /reset`, `POST /rescan`; non-loopback requests get 403.
- **Browser-half panel** (`client.js`): loaded via hand-written `window.__ModuleLoader__`, settings section configurable for dispatch mode, channels, helper models, concurrency cap and extra requirements.
- **Atomic config persistence**: config written to `$DSH_HOME/agent-dispatch/config.json`, tmp + rename.
- **Pure-function self-check** (`scripts/selftest.mjs`) and **host smoke test** (`scripts/smoke-host.mjs`): runs real `apply()` under a fake cordis ctx, covering 403, persistence, immediate effect, disposer.
- **Install script** (`scripts/install-into-profile.mjs`): automatically modifies profile manifest (dry-run / apply / rollback).
