# Glossary

> This table is the single source of truth for terminology across every document, commit message and UI string in this repository. Code identifiers — keys, paths, APIs, provider names — stay verbatim inside backticks and are never translated.

## 1. Product & proper nouns

| Chinese (UI) | English | Notes |
| --- | --- | --- |
| DeepSeek Harness（首次出现）／DSH | DeepSeek Harness (first mention) / DSH | Product name. First occurrence writes full name, then DSH; CLI tool written as `dsh` (lowercase, backticks) |
| 帮手调度台 | Agent Dispatch (helper dispatch) | Plugin name and document title; the package is `dsh-agent-dispatch` and the settings section is written as "帮手调度" |
| 免费车道 | free lane | Zero-cost lane. Do not write "免费通道" |
| Our-Free-model 插件 | Our-Free-model plugin | Product name, never translated. The plugin that provides the free lane: package `dsh-our-free-model`, repository `Ebony-Vinyl/dsh-our-free-model`, provider name `our-free-model` (verbatim in backticks) |
| 付费车道 | paid lane | Lane where the main agent runs |
| 宿主 | host | DSH runtime. Do not write "系统" |
| 宿主半身 / 浏览器半身 | host half / browser half | The two halves of the plugin. Do not write host body / browser body |
| 兄弟插件 | sibling plugin | Other plugins under `$DSH_HOME` |
| 团队 | team | Channel name `teams`; "Agent Teams" is a product name, do not translate |
| 专家 | expert | Channel name `experts`; "Agency" is the organization name, do not translate |
| 子代理 | subagent | Channel name `subagent`, do not translate, do not write as "子 agent" |
| workflow 扇出 | workflow fan-out | Channel name `workflow`, do not translate |
| 首字延迟 | TTFT (time to first token) | First occurrence gives full name, then write TTFT |
| 系统提示段 | `systemPrompt` section | Code identifier verbatim, do not translate as "系统提示词" |
| 插件清单／profile 清单 | profile manifest | `profiles/<name>/package.json` |
| 打包项 | bundle | One item in `dsh.profile.bundles` |

## 2. Plugin domain

| Chinese (UI) | English | Notes |
| --- | --- | --- |
| 帮手 | helper | Free-lane agent that receives dispatched work |
| 主 agent | main agent | Stays in the paid lane, handles the hardest parts. **Do not write** "队长 / captain / 主任" |
| 名册／帮手名册 | roster / helper roster | Helper list shown in the panel |
| 通道 | channel | Four dispatch pathways; panel order = `CHANNEL_IDS` order |
| 派活 | dispatch | Verb. **Do not write** "外派 / 分发 / 调度" (except panel name "帮手调度") |
| 四态模式 | four-mode selector | `关闭 / 先问我 / 主动派 / 直接派` ↔ `Off / Ask me / Proactive / Auto` |
| 默认姿态 | default stance | The opening line of the injected policy: scan for a splittable job on your own every round instead of waiting to be told. Belongs to every active mode, not to one of them |
| 主动派 | Proactive | The factory default mode and the middle setting: low-risk mechanical blocks are dispatched on the agent's own initiative with a one-line notice, while every high-cost action asks the user first |
| 高成本动作 | high-cost action | What still costs one question in 主动派: building an Agent Teams team, summoning an Agency expert, leaving the free lane, writing/deleting/committing/publishing, or opening more helpers at once than the threshold. **Do not write** "危险操作" — risk is not the criterion, cost is |
| 并发上限 | concurrency limit | Maximum simultaneous helpers, clamped to 1–8 |
| 步数门槛 | step threshold | Minimum steps before dispatching is worthwhile, clamped to 1–20 |
| 附加要求 | extra notes | Written verbatim into the injected text |
| 首次引导 | first-run guide | Four-step guide at top of panel, shown once |
| 宿主适配自检 | host adaptation check | Explains why each capability is present or absent |
| 出厂默认 | factory default | Built-in default configuration |
| 实测可用 | verified available | Lane verified present and invokable |
| 地区受限 | region-blocked | Lane blocked by egress region |
| 暂不可用 | unavailable | Upstream temporarily unavailable |
| 降级 | graceful degradation | Missing service only removes that capability; plugin remains usable |
| 落盘 | persist | Atomic config file write. Do not write "写硬盘" |
| 收敛 | convergence | Invalid config clamped to safe values |
| 注入 | inject | Write policy into `systemPrompt` section |
| 预览 | preview | Panel-expanded **actual** injected text |
| 动工前预估 | pre-flight estimate | Config block `plan`. One-sentence estimate before every run: can this be split into blocks that do not depend on each other? |
| 顺手就该派的信号 | dispatch signals | The signs that answer the estimate on their own: a large goal with several sub-parts under it, 「分别 / 各 / 逐一 / 批量 / 对比 N 个」, several files or sources to read, repeated formatting / translation / transcription, one block that can be cut into self-contained pieces. Signals point toward dispatching; they never replace the three questions |
| 互不依赖 | independent of each other | The property that makes a split worth doing. Do not write "并行" as the criterion — parallelism is the consequence, independence is the test |
| 值得建队 | worth building a team | Estimate passed **and** at least `plan.minBlocks` independent blocks fell out |
| 卡住改派 | stall failover | Config block `failover`. Reassign a helper's block after `failover.waitSteps` steps without output |
| 兜底 | fallback | `failover.fallback`: `'main'` (the main agent finishes it) or a named `provider:model` key |
| 主 agent 接手 | the main agent takes over | The `'main'` fallback. **Do not write** "兜底模型自己来干" for a specific model — the free lane decides which model answers |
| 一次没成直接走兜底 | one missed attempt goes straight to the fallback | `failover.maxRetry: 0`, meaning never retry |
| 已派出去的活绝不重复派 | an already-dispatched block is never dispatched twice | Guard against re-dispatching during a handover |
| 换人先换模型 | switch the model before the member | Failover order: another model / another upstream first. Swapping members while keeping the same model repairs nothing, because the observed stall roots were upstream overload and a deprecated model |
| 探活快照 | probe snapshot | The checked-helper list is one probe's snapshot: 「可用」 means the model answered then, not that it is not deprecated or throttled — a real call that fails means switching models |
| 会话级开关 | per-session switch | Agent Teams in current DSH is turned on per conversation in the chat window under 「模型与推理等级 → 智能体团队协作」; `team_task_*` tools appear only while it is on. The plugin only injects policy and cannot flip it. **Do not write** "全局开关" |
| Agent Teams 协作 | Agent Teams collaboration | Current DSH team model: a crew of standard `subagent`s (named by `name`, created in one batch) plus the shared task board `team_task_create` / `team_task_list` / `team_task_get` / `team_task_update`. The old `agent_teams_*` tools no longer exist in the policy text |
| 共享任务板 | shared task board | The `team_task_*` tools. New tasks are unowned by default; readiness does not wake anyone, so after creating, reassigning or changing dependencies the lead must `send_message` the owner |
| 主动性协议 | initiative protocol | Config block `drive`. Extra thrust on top of the dispatch rules for both sides: the lead dispatches before deep reading and has a parallel floor for the first wave; helpers get an initiative charter. With `drive.enabled` off the block is removed; with no channel checked the whole policy states that no dispatch is allowed this round and the block is replaced by an explicit "not applicable this round" line. **Do not write** "主动性提示词" |
| 主动分工 | Initiative protocol (panel section) | The panel's `drive` section: Chinese UI title 「主动分工」, English UI title "Initiative protocol". The concept is 主动性协议; the section title follows the UI language |
| 先派后读 | dispatch before deep reading | The lead's first batch of actions dispatches the most obvious independent block through the enabled channels while its own locating reads start in the same batch. In `ask` mode the block uses the ask-first equivalent: propose a concrete split, wait for consent, then dispatch first and start locating reads in the same batch |
| 首轮并行下限 | parallel floor for the first wave | `drive.minParallel` (default 2, clamped 1–8). When N independent qualifying blocks exist, the first dispatch message sends at least `min(N, floor, maxHelpers, mode boundary)` blocks at once |
| 子智能体主动性 | helper initiative | The charter carried by every helper prompt: finish the job, fill in context, self-verify and report evidence, optionally delegate further, claim shared tasks, and report a concrete blocker instead of stalling |
| 主动性授权 | initiative authorization | The section of a dispatch prompt that authorizes a helper to act on its own; written into the prompt when the initiative protocol is on |
| 自主再派活 | delegate further | `drive.selfRecruit` (default on). A helper may open its own next-level `subagent` / `subagent_fork` when tools and permissions allow, naming it with the parent path such as `lead/reviewer/checker` |
| 主动认领共享任务 | claim shared tasks | `drive.claimTasks` (default on, only while `channels.teams` is on; it also gates the "队友主动性" line in the Agent Teams charter). A helper runs `team_task_list({ unowned: true, ready: true })`, claims with `team_task_update` `action: 'claim'` on the latest revision, then `action: 'complete'` when done |

### 2.1 Source tags as rendered in the UI

| Chinese (UI) | English | Meaning | Code constant |
| --- | --- | --- | --- |
| 车道实测 | lane probe | From sibling plugin's verified status file | `srcPeer` |
| 宿主已注册 | host-registered | From host LLM service enumeration; only proof it can be invoked now | `srcLlm` |
| 手填 | manual | Added by user in the panel | `srcManual` |
| 内置参考 | built-in | Factory snapshot, **not a source of truth** | `srcSeed` |

## 3. Engineering & docs

| Chinese (UI) | English | Notes |
| --- | --- | --- |
| 提交信息 | commit message | Format per [CONTRIBUTING.md](../CONTRIBUTING.md) |
| 贡献指南 | contributing guide | `CONTRIBUTING.md` at repo root |
| 术语表 | glossary | This file |
| 语言切换条 | language switcher | Dual-button bar at top of both READMEs |
| 自检 | self-test | `scripts/selftest.mjs` |
| 冒烟测试 | smoke test | `scripts/smoke-host.mjs`, `scripts/smoke-client.mjs` |
| 语法检查 | syntax check | `node --check` |
| 派生／扇出 | fan-out | One script running multiple independent sub-tasks side by side |

## 4. Writing rules

1. **Mixed Chinese/English**: One half-width space between Chinese and English/numbers; Chinese uses full-width punctuation (，。、：；「」), English uses half-width punctuation. No space between number and unit (exception: `4 个帮手` adds space before measure word).
2. **Code identifiers**: `provider:model`, `systemPrompt`, `$DSH_HOME`, `README.md`, `our-free-model` always verbatim inside backticks — never translate, never change case, never add spaces.
3. **Product name casing**: `DSH` (product) / `dsh` (CLI) / `dsh-agent-dispatch` (package name) / `agent-dispatch` (panel id).
4. **Channel names** always lowercase code style: `workflow`, `subagent`, `experts`, `teams`.
5. **English docs**: Headings use sentence case; list items end without period (except full sentences); no exclamation marks.
6. **Banned synonyms**: main agent not "队长"; host half not host body; dispatch not "外派"; roster not "名单".

(End of file - total 117 lines)
