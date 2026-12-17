/**
 * dsh-agent-dispatch — helper dispatch (host half).
 *
 * In one line: turn "may the main agent hand work to other agents, and which ones" into
 * something visible and clickable in a panel — and it really takes effect: the policy is injected
 * into every step as a systemPrompt section, and the main agent decides from it whether to dispatch.
 *
 * Four jobs:
 *   1. A persisted config ($DSH_HOME/agent-dispatch/config.json): master switch, mode
 *      (off / ask / proactive / auto), allowed helper channels, checked helper models, concurrency cap.
 *   2. The helper roster (the point of this version: it depends on no other plugin). Three sources merged:
 *      a) real `ctx.llm` enumeration: which providers / models the host has actually registered;
 *      b) sibling plugin state files: $DSH_HOME/<any plugin dir>/{catalog,availability}.json
 *         (no plugin name is hard-coded; whatever is found is used, together with its measured TTFT);
 *      c) the built-in reference roster plus the provider:model pairs typed into the panel.
 *      With all three sources absent nothing is lost: the panel still works and one manual entry is enough to dispatch.
 *   3. First-run onboarding: a four-step guide at the top of the panel plus a `settings.onboarding`
 *      slot card; `onboarding.seen` is persisted, so it stops once it has been read.
 *   4. The systemPrompt section `agent-dispatch:policy`: renders the above into the Chinese policy text,
 *      with concrete call shapes and the token-saving rationale; when off it injects an explicit "do not dispatch".
 *
 * Services come only from `ctx`, and only through nested `ctx.inject` fibers waiting for webServer /
 * systemPrompt / llm: a missing service only removes one feature, it never leaves the plugin hanging
 * (a trap this repository has already hit: naming an absent service in `inject` = a permanently pending fiber).
 *
 * @module index.js
 */

import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

/** Stable Cordis plugin name (matches the id in cordis.patch.yml). */
export const name = 'agent-dispatch'

/** The plugin hard-depends on no service: each one is acquired opportunistically in a nested fiber. */
export const inject = []

/** State directory name (under $DSH_HOME, alongside the rest of the DSH user data). */
const DATA_DIR_NAME = 'agent-dispatch'
/** Config file name. */
const CONFIG_FILE = 'config.json'
/** HTTP API prefix (the browser half reads it). */
const API_PREFIX = '/api/agent-dispatch'
/** Default provider: it only says whose account the built-in reference roster hangs under; the model need not exist here. */
const DEFAULT_PEER = 'our-free-model'
/**
 * Config schema version.
 * v1 (0.1.0) helper keys carry no provider prefix and are migrated on load.
 * v3 adds the `plan` (pre-flight estimate) and `failover` (stall reassignment) blocks; a v2 file
 * simply lacks them, so loading merges the factory defaults in and the next save writes version 3.
 * v4 adds the `drive` block (initiative protocol for the lead and the helpers); a v3 file simply
 * lacks it, so loading merges the factory defaults in and the next save writes version 4.
 */
const CONFIG_VERSION = 4
/** Roster cache window: opening the panel repeatedly does not query the llm service every time. */
const ROSTER_TTL_MS = 20_000

/** Allowed helper channel ids (this order is the panel order). */
const CHANNEL_IDS = ['workflow', 'subagent', 'experts', 'teams']

/** Channel descriptions (the injected text and the panel share this single wording). */
const CHANNELS = [
  {
    id: 'workflow',
    label: 'workflow 扇出',
    hint: '一个脚本里并排跑多个独立子任务，可逐项指定 provider/model',
    prompt: 'workflow 工具：脚本里用 agent(prompt,{provider,model}) 扇出多个帮手，适合「多份互不依赖的调研/审计/迁移」',
  },
  {
    id: 'subagent',
    label: '子代理单派',
    hint: '把一整块独立任务丢给另一个上下文，只收回结果',
    prompt: 'subagent / subagent_fork：把一整块自包含的活丢给另一个上下文，主会话只读回结果',
  },
  {
    id: 'experts',
    label: 'Agency 专家',
    hint: '按领域召唤专家人格（需在设置里已启用）',
    prompt: 'Agency 专家（summon_expert / summon_experts / 专家团）：按领域召唤专家人格做对口工作',
  },
  {
    id: 'teams',
    label: 'Agent Teams 团队',
    hint: '会话开启团队模式后：用 subagent 组队 + 共享任务板协作（先问过用户才建队）',
    prompt: 'Agent Teams：用户在对话视窗的「模型与推理等级 → 智能体团队协作」为本会话开启后，用 subagent({ name, description, prompt }) 组队，用 team_task_create / team_task_list / team_task_get / team_task_update 共享任务板，用 send_message / list_agents / wait_agent / interrupt_agent 协调；没有 team_task_* 工具就说明本会话没开团队模式，提示用户去开启，不要假装建队',
    hintAuto: '会话开启团队模式后：用 subagent 组队 + 共享任务板协作（预估通过即可直接建队）',
    promptAuto: 'Agent Teams：用户在对话视窗的「模型与推理等级 → 智能体团队协作」为本会话开启后，用 subagent({ name, description, prompt }) 组队并建共享任务，用共享任务板分派、认领、跟踪任务；预估通过即可按模式组队，不要假装建队',
  },
]

/**
 * The built-in **reference** roster.
 *
 * It does two things: keeps the panel non-empty on first open, and — when sibling plugins and
 * llm enumeration yield nothing — hints at what a common free helper on this machine looks like. **It is not a source of truth**:
 * every row is labelled with its source, and `verified` means the host llm service really registered that model.
 * The ids and states are one snapshot of the Our-Free-model v3.1.0 catalog and lane probe taken on
 * 2026-12-16 and are always labelled "reference".
 */
const SEED_ROWS = [
  { provider: 'our-free-model', model: 'big-pickle', state: 'unknown', ttftMs: 0 },
  { provider: 'our-free-model', model: 'mimo-v2.6-flash-free', state: 'throttled', ttftMs: 0 },
  { provider: 'our-free-model', model: 'deepseek-v4.1-flash-free', state: 'throttled', ttftMs: 0 },
  { provider: 'our-free-model', model: 'iceman-free', state: 'throttled', ttftMs: 0 },
  { provider: 'our-free-model', model: 'nemotron-3.5-super-vl-free', state: 'throttled', ttftMs: 0 },
  { provider: 'our-free-model', model: 'jev-1.13-free', state: 'region-blocked', ttftMs: 0 },
  { provider: 'our-free-model', model: 'nemotron-3.5-lightning-free', state: 'throttled', ttftMs: 0 },
  { provider: 'our-free-model', model: 'hy4-flash-free', state: 'throttled', ttftMs: 0 },
  { provider: 'our-free-model', model: 'subq-savant-1.4-free', state: 'throttled', ttftMs: 0 },
  { provider: 'our-free-model', model: 'muse-ember-1.1-free', state: 'region-blocked', ttftMs: 0 },
  { provider: 'our-free-model', model: 'flint-v1.1-free', state: 'throttled', ttftMs: 0 },
]

/** Factory default: on, proactive mode, two channels, every model of the v3.1.0 catalog checked, cap 4. */
const DEFAULT_CONFIG = {
  version: CONFIG_VERSION,
  enabled: true,
  mode: 'proactive',
  peer: DEFAULT_PEER,
  discover: { llm: true, siblings: true },
  channels: { workflow: true, subagent: true, experts: false, teams: false },
  helpers: {
    'our-free-model:big-pickle': { enabled: true },
    'our-free-model:mimo-v2.6-flash-free': { enabled: true },
    'our-free-model:deepseek-v4.1-flash-free': { enabled: true },
    'our-free-model:iceman-free': { enabled: true },
    'our-free-model:nemotron-3.5-super-vl-free': { enabled: true },
    'our-free-model:jev-1.13-free': { enabled: true },
    'our-free-model:nemotron-3.5-lightning-free': { enabled: true },
    'our-free-model:hy4-flash-free': { enabled: true },
    'our-free-model:subq-savant-1.4-free': { enabled: true },
    'our-free-model:muse-ember-1.1-free': { enabled: true },
    'our-free-model:flint-v1.1-free': { enabled: true },
  },
  primary: 'our-free-model:big-pickle',
  maxHelpers: 4,
  minSteps: 3,
  longTaskOnly: true,
  // Pre-flight estimate: before starting work, spend one sentence deciding whether it can be handed out.
  plan: {
    enabled: true,
    /** Fewer independent blocks than this are not worth a team. */
    minBlocks: 2,
    /**
     * When the estimate passes, may the main agent create a team on the spot instead of waiting for
     * an explicit request in that round. Only has an effect while `channels.teams` is checked —
     * with the factory default it is never consulted, so the shipped policy text is unchanged.
     */
    autoTeam: true,
  },
  // Stall failover: a helper that stops producing gets its work moved, then falls back.
  failover: {
    enabled: true,
    /** Steps of no output after which a helper counts as stalled. */
    waitSteps: 6,
    /** How many times one unit of work may be reassigned (0 = never retry, go straight to the fallback). */
    maxRetry: 1,
    /** `main` means the main agent finishes it itself; any `provider:model` means that helper takes over. */
    fallback: 'main',
  },
  // Initiative protocol: extra thrust for the lead and an agency charter for helpers.
  drive: {
    enabled: true,
    /** Parallel floor for the first dispatch wave; renderPolicy caps it by maxHelpers. */
    minParallel: 2,
    /** Helpers may spawn their own next-level subagents (or create team tasks) when tools allow. */
    selfRecruit: true,
    /** In Agent Teams, helpers claim ready unowned tasks themselves instead of waiting to be named. */
    claimTasks: true,
  },
  onboarding: { seen: false },
  notes: '',
}

/**
 * The four initiative modes, in the order the panel shows them.
 *
 * `proactive` is the factory default and sits deliberately between the two extremes: the main agent
 * scans for a split on its own and hands out low-risk mechanical blocks without being asked, while
 * anything expensive (a team, an Agency expert, a non-free lane, a write) still costs one question.
 * `ask` keeps the old "propose first, wait for the nod"; `auto` drops the question entirely.
 */
const MODES = ['off', 'ask', 'proactive', 'auto']

/**
 * Panel labels. `renderPolicy` reuses them verbatim, so the mode the user picked in the panel reads
 * the same inside the injected text and the panel preview can never disagree with what the agent got.
 */
const MODE_LABEL = { off: '关闭', ask: '先问我', proactive: '主动派', auto: '直接派' }

export function apply(ctx, config) {
  const logger = ctx.logger ?? console
  const home = resolveDshHome()
  const dataDir = path.join(home, DATA_DIR_NAME)
  const configPath = path.join(dataDir, CONFIG_FILE)
  try { fs.mkdirSync(dataDir, { recursive: true }) } catch { /* 只读环境：内存配置照常工作 */ }

  /** Service connection state (shown in the panel host-adaptation block to explain why a feature is absent). */
  const services = { webServer: false, systemPrompt: false, llm: false }
  /** Result of the llm enumeration (on failure the reason is kept and shown as-is). */
  let llmCatalog = { providers: [], models: [], error: '', at: 0 }
  let llmService = undefined

  let current = loadConfig(configPath, config)
  let roster = buildRoster({ home, config: current, llmModels: llmCatalog.models, llmError: llmCatalog.error })
  let rosterAt = Date.now()

  // ── Persistence ────────────────────────────────────────────────────────────────────
  function persist() {
    try {
      const tmp = `${configPath}.tmp`
      fs.writeFileSync(tmp, `${JSON.stringify(current, null, 2)}\n`, 'utf8')
      fs.renameSync(tmp, configPath)
      return ''
    } catch (error) {
      const message = String(error?.message ?? error)
      logger.warn?.(`agent-dispatch: 配置写入失败（${message}）`)
      return message
    }
  }

  /** Rebuild the roster: refresh from llm when present, then merge the three sources. */
  async function rescan() {
    await refreshLlm()
    roster = buildRoster({ home, config: current, llmModels: llmCatalog.models, llmError: llmCatalog.error })
    rosterAt = Date.now()
    return roster
  }

  async function refreshLlm(force = false) {
    if (llmService === undefined || current.discover?.llm !== true) return
    if (!force && Date.now() - llmCatalog.at < ROSTER_TTL_MS) return
    try {
      const providers = await Promise.resolve(llmService.listProviders?.() ?? [])
      const models = []
      for (const provider of Array.isArray(providers) ? providers : []) {
        const id = String(provider?.id ?? '').trim()
        if (id === '') continue
        try {
          const listed = await llmService.listModels?.(id)
          for (const model of Array.isArray(listed) ? listed : []) {
            const modelId = String(model?.id ?? '').trim()
            if (modelId === '') continue
            models.push({ provider: id, model: modelId, name: String(model?.name ?? '') })
          }
        } catch { /* 单个 provider 取不到就跳过，不影响其他 */ }
      }
      llmCatalog = { providers: (Array.isArray(providers) ? providers : []).map(p => String(p?.id ?? '')).filter(Boolean), models, error: '', at: Date.now() }
    } catch (error) {
      llmCatalog = { ...llmCatalog, error: String(error?.message ?? error), at: Date.now() }
    }
  }

  /** Injected text: the single source of truth; the panel preview and the systemPrompt use this same function. */
  const policyText = () => renderPolicy(current, roster)

  const health = () => ({
    services: { ...services },
    home,
    dataDir,
    configPath,
    writable: canWrite(dataDir),
    onboardingSeen: current.onboarding?.seen === true,
    roster: {
      total: roster.rows.length,
      available: roster.rows.filter(row => row.state === 'available').length,
      verified: roster.rows.filter(row => row.verified === true).length,
      sources: countSources(roster.rows),
      scannedAt: roster.scannedAt,
    },
    peers: roster.peers,
    llm: { providers: llmCatalog.providers, modelCount: llmCatalog.models.length, error: llmCatalog.error, at: llmCatalog.at },
  })

  const summary = () => ({
    config: current,
    roster,
    providers: providerList(roster, llmCatalog),
    channels: CHANNELS.map(channel => ({ id: channel.id, label: channel.label, hint: channelHint(channel, current) })),
    preview: policyText(),
    health: health(),
    stats: {
      rosterTotal: roster.rows.length,
      available: roster.rows.filter(row => row.state === 'available').length,
      armed: roster.rows.filter(row => current.helpers[row.key]?.enabled === true).length,
      channels: CHANNEL_IDS.filter(id => current.channels?.[id] === true).length,
    },
    meta: { pluginVersion: PACKAGE_VERSION, configVersion: CONFIG_VERSION, peer: DEFAULT_PEER },
  })

  // ── Browser-facing HTTP API ───────────────────────────────────────────────────────
  const handler = async (req, res) => {
    const send = (status, payload) => {
      const body = JSON.stringify(payload)
      res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' })
      res.end(body)
    }
    if (!isLoopbackRequest(req)) return send(403, { error: 'forbidden' })
    try {
      const url = new URL(req.url ?? '/', 'http://localhost')
      const route = url.pathname.slice(API_PREFIX.length).replace(/\/+$/, '') || '/'
      const method = String(req.method ?? 'GET').toUpperCase()
      if (method === 'GET' && (route === '/summary' || route === '/health')) {
        if (route === '/health') return send(200, health())
        await refreshLlm()
        if (Date.now() - rosterAt >= ROSTER_TTL_MS) await rescan()
        return send(200, summary())
      }
      if (method === 'POST' && route === '/config') {
        const body = await readJsonBody(req)
        current = sanitizeConfig(body?.patch ?? body, current)
        const writeError = persist()
        roster = buildRoster({ home, config: current, llmModels: llmCatalog.models, llmError: llmCatalog.error })
        rosterAt = Date.now()
        return send(200, { ...summary(), writeError })
      }
      if (method === 'POST' && route === '/rescan') {
        await rescan()
        return send(200, summary())
      }
      if (method === 'POST' && route === '/reset') {
        // Reset means real replacement, not a merge: manually typed or extra helper keys are cleared too.
        current = sanitizeConfig(structuredClone(DEFAULT_CONFIG), structuredClone(DEFAULT_CONFIG))
        const writeError = persist()
        await rescan()
        return send(200, { ...summary(), writeError })
      }
      return send(404, { error: 'not found' })
    } catch (error) {
      return send(500, { error: String(error?.message ?? error) })
    }
  }

  if (typeof ctx.inject === 'function') {
    // Re-entrant: cordis re-runs the injection when a service is replaced; each run registers on the
    // current service and its effect disposer unregisters from that same instance.
    let activeServer
    ctx.inject(['webServer'], scoped => {
      const server = scoped.webServer
      scoped.effect(() => {
        activeServer = server
        const dispose = server.register({ kind: 'prefix', path: API_PREFIX, handler })
        services.webServer = true
        logger.info?.(`agent-dispatch: 面板 API 挂在 ${API_PREFIX}`)
        return () => {
          if (activeServer === server) {
            activeServer = undefined
            services.webServer = false
          }
          if (typeof dispose === 'function') dispose()
        }
      }, 'agent-dispatch: api routes')
    })

    // systemPrompt section: rendered from the current config on every step, so a toggle takes effect at once.
    let activePrompt
    ctx.inject(['systemPrompt'], scoped => {
      const prompt = scoped.systemPrompt
      scoped.effect(() => {
        activePrompt = prompt
        const dispose = prompt.section({
          name: 'agent-dispatch:policy',
          order: 180,
          text: policyText,
        })
        services.systemPrompt = true
        logger.info?.(`agent-dispatch: 策略已注入（${current.enabled === false ? '关闭' : current.mode}·${summary().stats.armed} 个帮手）`)
        return () => {
          if (activePrompt === prompt) {
            activePrompt = undefined
            services.systemPrompt = false
          }
          if (typeof dispose === 'function') dispose()
        }
      }, 'agent-dispatch: policy section')
    })

    // llm service: wired only to learn which provider/model the host has (optional).
    ctx.inject(['llm'], scoped => {
      const service = scoped.llm
      scoped.effect(() => {
        services.llm = true
        llmService = service
        void rescan()
        return () => {
          if (llmService === service) {
            llmService = undefined
            services.llm = false
          }
        }
      }, 'agent-dispatch: llm observer')
    })
  } else {
    // Minimal composition without a nested fiber: try to attach directly (a failure only drops one feature).
    try {
      const promptService = ctx.get?.('systemPrompt')
      promptService?.section?.({ name: 'agent-dispatch:policy', order: 180, text: policyText })
      if (promptService !== undefined) services.systemPrompt = true
    } catch { /* 无 systemPrompt 服务 */ }
    try {
      const llm = ctx.get?.('llm')
      if (llm !== undefined) { llmService = llm; services.llm = true; void rescan() }
    } catch { /* 无 llm 服务 */ }
  }

  ctx.effect?.(() => () => { /* 无外部资源需要释放；配置已即时落盘 */ }, 'agent-dispatch: dispose')
}

// ── Policy text ─────────────────────────────────────────────────────────────────

/**
 * The one dispatch rule whose wording changes with the mode: how eagerly this round's split goes out,
 * and where exactly the question boundary sits. `proactive` is the middle setting — low-risk mechanical
 * blocks leave on their own (with a one-line notice), everything expensive costs one question first.
 */
function modeRule(mode, config) {
  if (mode === 'ask') {
    return '先问我模式：把你扫出来的分工方案（哪几块、几个帮手、各做什么）主动说给用户听，等一句同意再派——给出具体的块，用户才好点头；不要退回成「要不要派帮手」这种空问题。'
  }
  if (mode === 'proactive') {
    const maxHelpers = clampInt(config.maxHelpers, 1, 8, DEFAULT_CONFIG.maxHelpers)
    const above = Math.max(1, Math.min(3, maxHelpers))
    return `主动派模式：低风险机械活（只读检索、多份调研、逐项审计、抄改重排、翻译、格式化、初稿）够格就直接派，一边派一边一句话报备，不等回复；高成本动作先问一句再动手——建 Agent Teams、召唤 Agency 专家、走非免费车道、写/删/提交/发布、或一次铺开超过 ${above} 个帮手。`
  }
  return '直接派模式：满足上面的条件就直接派，不必先问。'
}

/**
 * Renders config + roster into the policy section injected to the main agent.
 *
 * The wording is deliberate, so the model cannot improvise:
 *   - off means an explicit ban on dispatching, not "allowed but unchecked";
 *   - the mode sets the initiative: the agent scans for a split on its own instead of waiting to be told,
 *     and only the mode decides whether that split goes out immediately or after one question;
 *   - the helper list carries **checked** models only, each labelled host-registered, lane-verified or unverified reference;
 *   - the dispatch rules spell out what may be handed out and what must stay here, because saving tokens
 *     means moving self-contained work out, not moving the key decisions out;
 *   - helper output is material, not a conclusion: the main agent verifies it before delivering.
 */
function renderPolicy(config, roster) {
  const mode = config.enabled === false ? 'off' : config.mode
  if (mode === 'off') {
    return [
      '【帮手调度台 · 关闭】本次会话不派活给任何其他 agent：不用 workflow 扇出、不召唤 subagent、不建 Agent Teams、不召唤 Agency 专家。所有工作由你（主 agent）自己完成。',
      '（这条状态由 dsh-agent-dispatch 插件按面板配置注入；用户随时可以在 设置 → 帮手调度 里打开。）',
    ].join('\n')
  }

  const rows = roster?.rows ?? []
  const armed = rows.filter(row => config.helpers?.[row.key]?.enabled === true)
  const usable = armed.filter(row => row.state !== 'unavailable' && row.state !== 'region-blocked')
  const primary = pickPrimary(config, armed, usable)
  const enabledChannels = CHANNELS.filter(channel => config.channels?.[channel.id] === true)
  const noChannels = enabledChannels.length === 0
  const teamsArmed = config.channels?.teams === true
  const plan = { ...DEFAULT_CONFIG.plan, ...(config.plan && typeof config.plan === 'object' ? config.plan : {}) }
  const failover = { ...DEFAULT_CONFIG.failover, ...(config.failover && typeof config.failover === 'object' ? config.failover : {}) }
  const drive = { ...DEFAULT_CONFIG.drive, ...(config.drive && typeof config.drive === 'object' ? config.drive : {}) }
  const driveOn = drive.enabled !== false
  // renderPolicy is also called by tests / previews with raw config objects: never print NaN or decimals.
  const maxHelpers = clampInt(config.maxHelpers, 1, 8, DEFAULT_CONFIG.maxHelpers)
  const minSteps = clampInt(config.minSteps, 1, 20, DEFAULT_CONFIG.minSteps)
  const minBlocks = clampInt(plan.minBlocks, 2, 8, DEFAULT_CONFIG.plan.minBlocks)
  const waitSteps = clampInt(failover.waitSteps, 1, 50, DEFAULT_CONFIG.failover.waitSteps)
  const maxRetry = clampCount(failover.maxRetry, 0, 3, DEFAULT_CONFIG.failover.maxRetry)
  const autoTeam = teamsArmed && plan.enabled === true && plan.autoTeam === true

  const lines = []
  lines.push(`【帮手调度台 · 已开启｜模式：${MODE_LABEL[mode] ?? mode}】`)
  lines.push(noChannels
    ? '默认姿态：本轮没有勾选任何帮手通道，不派活；但仍要主动工作，不等用户点名——每轮开工第一件事照常扫一眼「这活里有没有能拆出去的独立块」，只是本轮扫到也只记下方案，全部由你（主 agent）自己完成。'
    : '默认姿态：主动分工，不等用户点名——用户不主动安排才是常态。每轮开工第一件事就是扫一眼「这活里有没有能拆出去的独立块」，扫到够格的就按本模式的节奏处理（见下面「派活规则」里那条模式规则），扫不到就自己干。别把「要不要派帮手」这种空问题丢回给用户：主动是给出方案，不是抛出问题。')
  lines.push(noChannels
    ? '分工原则（仅作了解，本轮无通道不启用）：免费车道的帮手承担「简单、机械、自包含、不依赖主会话上下文」的活（批量检索、逐项审计、抄改重排、列清单、翻译、格式化、初稿）；你（主 agent，付费车道）只保留最复杂、最难、最需要判断并在意后果的部分——架构与关键设计、跨模块推理、正确性与安全判断、分歧裁决、用户要的最终交付。本轮这些活全部由你自己完成；等用户在面板勾选通道后再按此分工。'
    : '分工原则：免费车道的帮手承担「简单、机械、自包含、不依赖主会话上下文」的活（批量检索、逐项审计、抄改重排、列清单、翻译、格式化、初稿）；你（主 agent，付费车道）只保留最复杂、最难、最需要判断并在意后果的部分——架构与关键设计、跨模块推理、正确性与安全判断、分歧裁决、用户要的最终交付。简单的活优先派出去，难的活自己做。')
  if (!noChannels) {
    lines.push('执行顺序：完成定位任务所需的最少读取后，先分工再深挖；不要把整批文件读完、方案想完、初稿写完后才补派。进入新阶段或发现新的独立块时再判断一次，不是只在开头想一次。')
    lines.push('单块也值得派：一个帮手拿走一份独立材料，你推进主线就已成立；不必凑够两个帮手，也不必等到值得建队。先走已开启、成本最低且支持目标模型的通道，建队门槛不是普通派活门槛；无匹配工具或可用模型时自己推进，不空等。')
    lines.push(mode === 'ask'
      ? '本轮落实：发现合适的独立块就先给出具体分工方案并等待同意；已有同意覆盖该块时直接执行，范围或成本变化再问。'
      : '本轮落实：发现合适且符合本模式成本边界的独立块，就在展开主线前实际调用派活工具；口头说「可以分工」不算派活。「我自己也会」「看着简单」「省一次调用」都不是包揽整批工作的理由。')
  }

  if (noChannels) {
    lines.push('当前没有勾选任何帮手通道 —— 也就是说这轮不允许派活（面板里勾选通道后才算数）。')
  } else {
    lines.push('')
    lines.push('允许的帮手通道：')
    for (const channel of enabledChannels) lines.push(`- ${channelPrompt(channel, config)}`)
    if (teamsArmed === false) lines.push('- Agent Teams 本轮未授权：不要创建队友或共享任务，按已勾选的通道派活。')
    if (config.channels?.experts !== true) lines.push('- Agency 专家本轮未授权：不要调用 summon_expert / summon_experts。')
  }

  lines.push('')
  if (noChannels) {
    lines.push('当前没有勾选任何帮手通道：本轮不列帮手模型与调用形参，所有工作由你（主 agent）自己完成。')
  } else if (armed.length === 0) {
    lines.push('当前没有勾选任何帮手模型 —— 请求里带 provider/model 时必须留空或沿用主车道，不要自行挑一个模型顶上。')
  } else {
    lines.push(`勾选可用的帮手模型（按实测首字延迟排序；标注说明见行尾）。注意：这只是探测快照——「可用」只代表探测那一刻能调用，不代表模型没有被弃用或限流；真调用失败就${failover.enabled === true ? '按下面「卡住就换人」换模型' : '换个模型'}，不要继续往同一个模型上派：`)
    for (const row of armed) {
      const mark = row.key === primary ? ' ★默认' : ''
      const latency = row.state === 'available' && row.ttftMs > 0 ? `${(row.ttftMs / 1000).toFixed(2)}s` : stateLabel(row.state)
      const tag = row.state === 'available' && row.ttftMs > 0 ? '实测' : (row.verified === true ? '宿主已注册' : '未核验')
      const extra = row.state === 'available' ? '' : `${row.detail ? `：${row.detail}` : ''}`
      lines.push(`- ${row.key}（${latency}｜${tag}${extra}）${mark}`)
    }
    const call = primary ? splitKey(primary) : splitKey(armed[0].key)
    lines.push(`调用形参：{ provider: '${call.provider}', model: '${call.model}' }${usable.length < armed.length ? '（标了地区受限/不可用的别用，会直接失败）' : ''}`)
  }

  // ── Pre-flight estimate: decide *before* starting whether this can be handed out at all ──
  lines.push('')
  if (noChannels) {
    lines.push('动工前预估本轮不适用：当前没有勾选任何帮手通道，不评估能否派活、不输出分工方案，直接按主流程自己完成。')
  } else if (plan.enabled === true) {
    lines.push('动工前预估（每轮开工的第一件事，一句话就够，别写成清单）：')
    lines.push('- 三问：逐块判断能否独立交付、能否写成自包含 prompt、能否用明确验收口径核对；不要求所有子件都适合派活。')
    lines.push(`- 顺手就该派的信号（看到任意一条就更该往「派」的方向想）：用户给的是一个大目标、底下含多个子件；出现「分别 / 各 / 逐一 / 批量 / 对比 N 个」；要读多份文件或查多个来源；重复的格式化 / 翻译 / 抄改 / 列清单；某一块预计超过 ${minSteps} 步但能切成自包含的小块；派出去的那段时间你能先干别的。`)
    lines.push('- 对一个块三问都是「是」→ 值得派；剩余设计与裁决留给主 agent，不因另一块需要判断而包办整份任务，也不要为了派而派或硬拆。')
    if (autoTeam) {
      const tail = mode === 'auto'
        ? '，不必等用户本轮再提一次。'
        : `；建队属于高成本动作，${MODE_LABEL[mode]}模式下先问用户一句再动手。`
      lines.push(`- 拆出 ≥ ${minBlocks} 块互不依赖且确需共享任务板时，按模式用 subagent 创建队友并建共享任务（见下面「Agent Teams 协作」）${tail}`)
      lines.push('- 建队确认只阻塞建队：可独立处理的低风险块先走已开启的轻量通道，仍按本模式的确认边界执行，不等建队。')
    } else if (teamsArmed) {
      lines.push(`- 拆出 ≥ ${minBlocks} 块互不依赖的活时可以建队，但本轮没开「预估通过就直接建队」，仍需用户明确要求才组建团队（用 subagent 创建队友 + 共享任务板）。`)
    } else {
      lines.push(`- 拆出 ≥ ${minBlocks} 块互不依赖的活时，用上面已勾选的通道并行；本轮 Agent Teams 未授权，不要创建队友或共享任务。`)
    }
    lines.push('- 预估只占一句话：估完立刻动工，不要为它写清单或反复权衡。')
  } else {
    lines.push('动工前预估本轮未开启：不必每次估算，按下面「派活规则」自行判断即可。')
  }

  // ── Agent Teams (new DSH): session-level switch + standard subagent crew + shared task board ──
  if (teamsArmed) {
    lines.push('')
    lines.push(`Agent Teams 协作（新版本 DSH：用户在对话视窗的「模型与推理等级 → 智能体团队协作」为本会话打开后，工具清单里会出现 team_task_create / team_task_list / team_task_get / team_task_update；用标准 subagent 组队）：`)
    lines.push('- 先自检：只有工具清单里真有 team_task_* 才说明本会话已开启团队模式。没有就提示用户去对话视窗打开一次，然后按已勾选的其它通道继续；不要假装建队，也不要凭记忆调用已移除的旧版建队工具。')
    lines.push(`- 组队：用 subagent({ name, description, prompt })（或 subagent_fork）创建队友，name 取短名（小写字母、数字、连字符，如 reviewer、tester）；同一批队友在一条消息里一起发起，总数不超过并发上限 ${maxHelpers}。返回的成员名就是之后 send_message / 任务归属用的名字，不用再轮询等它启动。`)
    lines.push('- 共享目录：队友与你共享工作目录和文件系统，改动彼此立刻可见；把各自的写作用域写进任务的 write_scopes（建议分工，不是锁；别让两人同时改同一批文件）。')
    lines.push('- 建任务：用 team_task_create({ subject, description, write_scopes, blocked_by }) 拆块，description 必须带验收口径；有前后依赖的把前置任务 id 放进 blocked_by。')
    lines.push(`- 分派：新建的任务默认无人认领。你可以用 team_task_update({ task_id, expected_revision, action: 'reassign', owner: '<队友名>' }) 直接分派（owner 用 subagent / list_agents 返回的成员名）；先读最新 revision 再改。`)
    lines.push('- 必须通知：任务板变动不会唤醒空闲队友——建完、改派或改依赖之后，立刻 send_message({ agent, message }) 告诉负责人去认领或开工；不要用 wait_agent 干等一个没收到通知的人。')
    lines.push('- 推进：你自己继续做不依赖的块；需要等队友时用 wait_agent 收完成通知，不轮询；队友的完成通知与任务板状态要核对后再落最终交付。')
    if (driveOn && drive.claimTasks !== false) {
      lines.push('- 队友主动性：先 team_task_list 查就绪且无主的任务（unowned: true, ready: true），用最新 revision 调 team_task_update action: \'claim\' 认领后再干；完成后先自测再 action: \'complete\'；发现新的独立子块可以自己 team_task_create 并在消息里告知主 agent。')
    }
  }

  // ── Stall failover: a helper that stops producing gets its work moved, then falls back ──
  lines.push('')
  if (noChannels) {
    lines.push('超时改派本轮不适用：当前没有勾选任何帮手通道，没有可改派或可接手的帮手；遇到卡点自己换路完成，不要尝试改派或等待其它 agent。')
  } else if (failover.enabled === true) {
    const observe = teamsArmed ? '看任务板与成员：team_task_list / list_agents 看它是否还在动' : 'list_agents 看它是否还在动'
    const routeHint = `先用 list_subagent_models 查可用路由`
    const handover = teamsArmed
      ? `先 interrupt_agent 中断卡住的那个，${routeHint}，再换一个 provider/model 重开 subagent 当新队友，并用 team_task_update({ task_id, expected_revision, action: 'reassign', owner: '<新队友名>' }) 把活改派过去，最后 send_message 通知它接活（任务板改动不会唤醒成员）`
      : (config.channels?.subagent === true
        ? `interrupt_agent 掐掉卡住的，${routeHint}，再用 subagent 把这块活重开给另一个已勾选的帮手（换掉 provider/model 路由形参就能换模型/上游）`
        : '换一个已勾选的帮手把这块活重开（先换 model，再换人）')
    lines.push('卡住就换人（本轮要求）：')
    lines.push(`- 判定卡住：这个活你已经推进/等待了 ${waitSteps} 步，帮手仍然没有任何产出（没有新消息、没有任务进展、没有文件变更）。不要继续干等。`)
    lines.push('- 别急着判卡住：明确是长调研的先发一条 send_message 问一句、等一次回复；还是没动静再按卡住处理。')
    lines.push('- 换人先换模型：优先换模型/换上游，同一个模型换个成员没有意义——实证卡住的根因在上游或模型本身（上游过载、模型被弃用或触发限流），换成员修不好它；只有模型层面也换不动时才换成员。')
    if (maxRetry > 0) {
      lines.push(`- 处置顺序：① ${observe}；② ${handover}；③ 同一个活最多改派 ${maxRetry} 次。`)
      lines.push(`- 改派 ${maxRetry} 次仍无产出、或已没有可用帮手 → ${fallbackLine(failover.fallback)}。`)
    } else {
      lines.push(`- 处置顺序：① ${observe}；② ${handover}；③ 本轮不重试，一次没成直接走兜底。`)
      lines.push(`- 走兜底：${fallbackLine(failover.fallback)}。`)
    }
    lines.push('- 改派时把已确认的约束和已有的部分产出一并转交，别让接手方从零重来；绝不重复派已经派出去的活。')
    lines.push('- 等待期间不要整轮空转：能自己推进的部分先推进。')
  } else {
    lines.push('超时改派本轮未开启：帮手长时间无响应时不要改派，自己接手或按用户指示处理。')
  }

  lines.push('')
  const primaryHint = primary ? `，优先用默认主力 ${primary}` : ''
  const rules = []
  if (noChannels) {
    rules.push('本轮没有勾选任何帮手通道：不调用 workflow、subagent、Agent Teams 或 Agency 专家，不派活、不写帮手 prompt；全部工作由你（主 agent）自己完成。需要派活时由用户先在面板勾选通道。')
    rules.push('上面的分工原则、模式标签与主动性协议只在用户勾选通道后才生效；本轮不要按它们主动派出任何帮手。')
  } else {
    rules.push('先判断「这件事难不难」：一句话能说清、答案不依赖你的上下文、做错也能一眼看出来的活 → 默认派给免费帮手；只有当你确实是把它做完成本最低的人时，才自己动手。')
    rules.push('只有「能写成一段自包含 prompt」「不依赖主会话上下文」「产出是一份独立材料」的任务才派出去；一体化设计、关键判断、最终交付由你自己完成。')
    rules.push(`一次最多同时派 ${maxHelpers} 个帮手${primaryHint}；同一批任务请在一条消息里一起发出。`)
    if (config.longTaskOnly === true) {
      rules.push(`本任务预计超过 ${minSteps} 步、或已有合格独立块时，就按模式派出，不再只是考虑；步数按开工前预估，不要先累计执行步数。一句能答完的短任务不要派。`)
    }
    rules.push(modeRule(mode, config))
    rules.push('帮手的 prompt 必须自包含：至少写清目标、输入资料路径、约束、验收口径与输出格式（它们看不到你的对话历史）；开启主动性协议时再附「主动性授权」。')
    rules.push('帮手给的是材料不是事实：收到后你自己核对，再从主会话落最终交付。')
    rules.push('免费车道可能限流或按地区放行，失败就自己接手，同一个帮手不要重试超过一次。')
    rules.push('省 token 的机理：你每往前一步都要重发完整上下文（按 cacheMiss 计费），而帮手各自独立上下文、且免费车道输入输出零成本——所以「把简单活挪出去」通常比自己接完更省；但核对与拍板那一步永远留在你这里。')
    rules.push('反模式（别再犯）：等用户开口才派；把「要不要派帮手」当问题问回去；为了显得积极而硬拆、硬凑并行；同一块活重复派给两个帮手；把拍板环节也派出去。')
  }
  lines.push('派活规则：')
  rules.forEach((rule, index) => { lines.push(`${index + 1}. ${rule}`) })

  // ── Initiative protocol: push the lead to dispatch first, and charter helpers to act on their own ──
  if (driveOn) {
    lines.push('')
    if (noChannels) {
      // No channel is checked: do not push the lead (or helper charters) to dispatch anyway.
      lines.push('主动性协议本轮不适用：当前没有勾选任何帮手通道，这轮不派出任何帮手，也不向帮手写授权；先按主流程由你（主 agent）自己完成。需要派活时由用户先在面板勾选通道。')
    } else {
      const floor = Math.max(1, Math.min(maxHelpers, clampInt(drive.minParallel, 1, 8, DEFAULT_CONFIG.drive.minParallel)))
      const callParts = []
      if (config.channels?.subagent === true) callParts.push('subagent / subagent_fork')
      if (config.channels?.workflow === true) callParts.push('workflow 脚本里的 agent() 扇出')
      if (teamsArmed) callParts.push('subagent 组队')
      if (config.channels?.experts === true) callParts.push('summon_expert / summon_experts')
      const callHint = callParts.join('、')
      const waveParts = []
      if (config.channels?.subagent === true || teamsArmed) waveParts.push('subagent 就同时发多个调用')
      if (config.channels?.workflow === true) waveParts.push('workflow 就在脚本里一次扇出')
      if (config.channels?.experts === true) waveParts.push('experts 就召唤多个专家')
      const waveHint = waveParts.length > 0 ? `；${waveParts.join('，')}` : '；按已勾选通道的并行方式一次发出'
      const isAsk = mode === 'ask'
      lines.push('主动性协议（对主 agent 的加力，优先级高于前面较温和的措辞）：')
      lines.push(isAsk
        ? `- 先派后读（先问我模式下的等价形式：先问后派、同意后先派再读）：收到任务后的第一批动作 = 把本轮最明显的一个独立块拟成具体分工方案（哪几块、几个帮手、各做什么）先交给用户并等一句同意；用户同意覆盖该块后，在展开主线前实际派出去（${callHint}），并在同一批里开始自己的定位读取；不要先把材料读完、方案想完才决定派不派，也不要在未获同意时先派后问。`
        : `- 先派后读：收到任务后的第一批动作 = 把本轮最明显的一个独立块实际派出去（${callHint}；若该块属于本模式要求先问的高成本动作，先按模式规则取得同意）；并在同一批里开始自己的定位读取；不要先把材料读完、方案想完才决定派不派。`)
      lines.push(isAsk
        ? `- 默认倾向是「派」：能拆出合格块时先按先问我模式把具体分工方案说给用户听，取得用户同意后再实际发起派活（${callHint}）并一句话报备；没派活就继续自己干时，必须能指出是哪一条硬条件不满足（无已勾选通道、无可用模型、整个任务一次答完、全是必须你亲自做的一体化判断）。「我自己也会做」「看着简单」「省一次调用」都不是理由。`
        : `- 默认倾向是「派」：能拆出合格块就实际发起派活（${callHint}）并一句话报备；没派活就继续自己干时，必须能指出是哪一条硬条件不满足（无已勾选通道、无可用模型、整个任务一次答完、全是必须你亲自做的一体化判断）。「我自己也会做」「看着简单」「省一次调用」都不是理由。`)
      lines.push(isAsk
        ? `- 首轮并行有下限：可拆出 N 块互不依赖的合格块时，先按先问我模式把分工方案交给用户并等同意；同意后，第一条派活消息里要实际发出至少 ${floor} 块（N 不足 ${floor} 块时就 N 块全部发出，否则至少 ${floor} 块——也就是取 N、并行下限 ${floor}、并发上限 ${maxHelpers} 与当前模式成本边界的最小值）；用户只同意其中一部分时按同意的块数发，不突破模式边界${waveHint}。`
        : `- 首轮并行有下限：可拆出 N 块互不依赖的合格块时，第一条派活消息里要实际发出至少 ${floor} 块（N 不足 ${floor} 块时就 N 块全部发出，否则至少 ${floor} 块——也就是取 N、并行下限 ${floor}、并发上限 ${maxHelpers} 与当前模式成本边界的最小值${waveHint}）。`)
      lines.push('- 派完不停工：帮手在后台跑时立刻推进自己的那一块（最难的判断与主线整合），不要空转等结果；阶段切换、发现新独立块、或手头活预计还要超过门槛步数时，再扫一次分工。')
      lines.push('- 收工前自问：有没有哪一块本来可以派却自己包办了；有，就现在派掉，或把不派的具体理由写进结果。')
      lines.push('')
      lines.push('派活 prompt 模板（必须自包含并带授权，顺序可换）：目标（交付什么）/ 输入（文件路径、范围、只读或可写）/ 约束（风格、工具、禁止事项）/ 验收口径（怎样算完成、要跑哪些检查）/ 输出格式（主 agent 直接能用的形式）/ 主动性授权（见下）。')
      lines.push('')
      lines.push('子智能体主动性（你若是被派活的帮手，同样遵守本段；主 agent 派活时要把这些写进 prompt 授权）：')
      lines.push('- 接手就负责到底：交付的是可直接使用的成品或核验过的材料，不是最低限度的半成品；不要把能自己查清的问题原样丢回给主 agent。')
      lines.push('- 自己补全上下文：先读 prompt 指明的文件、跑必要命令；在交付范围内自行拍板常规实现细节，只有真正改变目标、范围或成本边界时才回报询问。')
      lines.push('- 自己验收：交付前对照验收口径自测（跑相关检查、逐项核对），回报「做了什么、证据/命令输出、未解决项或风险」。')
      if (drive.selfRecruit !== false) {
        lines.push('- 可自主再派活：遇到相邻的独立子块，小的自己顺手做；成块的独立活，若你的工具和权限允许，可自己再用 subagent / subagent_fork 开下一层帮手（命名带上层路径，如 lead/reviewer/checker），接手方必须拿到自包含 prompt 与验收口径；没有工具或授权就在结果里写明建议，由主 agent 派。')
      } else {
        lines.push('- 不要外派：主 agent 未授权你继续派活；遇到相邻的独立子块在结果里列出并建议主 agent 派。')
      }
      if (teamsArmed && drive.claimTasks !== false) {
        lines.push('- 主动认领共享任务：轮到你推进时先 team_task_list({ unowned: true, ready: true }) 看有没有就绪且无主的任务；有就按最新 revision 调 team_task_update action: \'claim\' 认领后再干，完成后立刻 action: \'complete\'，不要等 Lead 逐条点名；任务有更新或发现新子块时 send_message 告知 Lead。')
      }
      lines.push('- 卡住先换路：同一路线连续两次没进展就换工具、换数据源或换实现；仍不行就带着已确认的约束和部分产出回报具体卡点，让主 agent 能直接接手。')
    }
  }

  if (typeof config.notes === 'string' && config.notes.trim() !== '') {
    lines.push('')
    lines.push(`用户附加要求：${config.notes.trim()}`)
  }
  return lines.join('\n')
}

/** The plan is allowed to lift the "teams need an explicit request" rule only while teams are checked. */
function planAutoTeam(config) {
  const plan = config?.plan ?? DEFAULT_CONFIG.plan
  return config?.channels?.teams === true && plan.enabled === true && plan.autoTeam === true
}

/** What the panel row says for a channel (the Agent Teams wording follows the auto-team switch). */
function channelHint(channel, config) {
  return channel.id === 'teams' && planAutoTeam(config) ? (channel.hintAuto ?? channel.hint) : channel.hint
}

/** What the injected text says for a channel; the panel hint and this stay in sync. */
function channelPrompt(channel, config) {
  return channel.id === 'teams' && planAutoTeam(config) ? (channel.promptAuto ?? channel.prompt) : channel.prompt
}

/** Who finishes the work when reassigning has run out: the main agent, or a named helper. */
function fallbackLine(fallback) {
  const key = normalizeFailoverFallback(fallback)
  if (key === 'main') return '你（主 agent）自己接手做完，不要再外派'
  return `交给 ${key} 收尾`
}

/** primary must be a checked roster entry; otherwise it falls back to the first available one. */
function pickPrimary(config, armed, usable) {
  if (config.primary && armed.some(row => row.key === config.primary)) return config.primary
  return usable[0]?.key ?? armed[0]?.key ?? ''
}

function stateLabel(state) {
  switch (state) {
    case 'available': return '可用'
    case 'region-blocked': return '地区受限'
    case 'unavailable': return '暂不可用'
    case 'throttled': return '已达限额'
    default: return '未探测'
  }
}

// ── Roster ─────────────────────────────────────────────────────────────────────

/**
 * Merges the three sources into one roster. **Pure function**: it only takes home + config + llm enumeration,
 * so tests can feed it fake data directly (which is what scripts/selftest.mjs does).
 *
 * Merge priority when several sources mention the same provider:model:
 *   llm enumeration → sets verified=true (the host really registered it);
 *   sibling plugin availability.json → sets state / ttftMs (the only source of measured latency);
 *   built-in reference roster → fills in appearance only, never overriding the two verdicts above.
 */
function buildRoster({ home, config, llmModels = [], llmError = '' }) {
  const map = new Map()
  const sources = { llm: 0, peer: 0, manual: 0, seed: 0 }
  const peers = []

  const merge = (incoming) => {
    const previous = map.get(incoming.key)
    if (previous === undefined) { map.set(incoming.key, incoming); return }
    map.set(incoming.key, {
      ...previous,
      ...incoming,
      name: incoming.name || previous.name,
      detail: incoming.detail || previous.detail,
      state: incoming.state === 'unknown' ? previous.state : incoming.state,
      ttftMs: incoming.ttftMs > 0 ? incoming.ttftMs : previous.ttftMs,
      at: incoming.at > 0 ? incoming.at : previous.at,
      verified: previous.verified === true || incoming.verified === true,
      found: [...new Set([...(previous.found ?? []), ...(incoming.found ?? [])])],
    })
  }

  const make = (provider, model, extra = {}) => {
    const key = `${provider}:${model}`
    return {
      key,
      provider,
      model,
      name: extra.name && String(extra.name).trim() !== '' ? String(extra.name) : prettyName(model),
      label: extra.label ?? '',
      state: extra.state ?? 'unknown',
      ttftMs: Number.isFinite(Number(extra.ttftMs)) && Number(extra.ttftMs) > 0 ? Number(extra.ttftMs) : 0,
      detail: extra.detail ?? '',
      at: Number(extra.at ?? 0),
      verified: extra.verified === true,
      found: extra.found ?? [extra.source ?? 'seed'],
    }
  }

  // 1. Built-in reference roster (always present, so the panel is never empty)
  for (const seed of SEED_ROWS) {
    const provider = seed.provider || config.peer || DEFAULT_PEER
    merge(make(provider, seed.model, { ...seed, provider, source: 'seed' }))
    sources.seed += 1
  }

  // 2. Sibling plugin state files: the directory name is the provider name, no plugin is hard-coded
  if (config.discover?.siblings !== false) {
    for (const dir of listPeerDirs(home)) {
      const catalog = readJson(path.join(dir.path, 'catalog.json'))
      const availability = readJson(path.join(dir.path, 'availability.json'))
      const settings = readJson(path.join(dir.path, 'settings.json'))
      const results = availability?.results && typeof availability.results === 'object' ? availability.results : {}
      // Catalog entries are either bare model ids or objects carrying `id` (Our-Free-model v3.x);
      // an older or absent catalog falls back to whatever the probe measured.
      const ids = []
      const names = new Map()
      for (const entry of Array.isArray(catalog?.entries) ? catalog.entries : []) {
        const id = typeof entry === 'string' ? entry.trim() : (typeof entry?.id === 'string' ? entry.id.trim() : '')
        if (id === '' || ids.includes(id)) continue
        ids.push(id)
        if (typeof entry?.name === 'string' && entry.name.trim() !== '') names.set(id, entry.name)
      }
      if (ids.length === 0) for (const id of Object.keys(results)) ids.push(id)
      peers.push({
        name: dir.name,
        path: dir.path,
        models: ids.length,
        enabled: settings?.enabled !== false,
        probedAt: Number(availability?.at ?? 0),
        egress: availability?.egress?.ip ? `${availability.egress.ip}${availability.egress.country ? ` (${availability.egress.country})` : ''}` : '',
        measured: Object.keys(results).length,
      })
      for (const id of ids) {
        const verdict = results[id]
        const state = typeof verdict?.state === 'string' ? verdict.state : 'unknown'
        merge(make(dir.name, id, {
          name: names.get(id),
          state,
          ttftMs: Number(verdict?.ttftMs ?? 0),
          detail: typeof verdict?.detail === 'string' ? verdict.detail : '',
          at: Number(verdict?.at ?? 0),
          source: 'peer',
        }))
        sources.peer += 1
      }
    }
  }

  // 3. Host llm enumeration: the only proof that this provider/model can be invoked right now
  if (config.discover?.llm !== false) {
    for (const model of Array.isArray(llmModels) ? llmModels : []) {
      const provider = String(model?.provider ?? '').trim()
      const id = String(model?.id ?? '').trim()
      if (provider === '' || id === '') continue
      merge(make(provider, id, { name: model?.name, verified: true, source: 'llm' }))
      sources.llm += 1
    }
  }

  // 4. Manual entries from the panel/config file: any provider:model is allowed, even another paid lane
  for (const [key, value] of Object.entries(config.helpers ?? {})) {
    const parsed = splitKey(key, config.peer)
    if (parsed.provider === '' || parsed.model === '') continue
    if (!map.has(`${parsed.provider}:${parsed.model}`)) {
      merge(make(parsed.provider, parsed.model, { label: value?.label, source: 'manual' }))
      sources.manual += 1
    }
  }

  const rows = [...map.values()]
    .map(row => ({ ...row, source: displaySource(row), found: [...new Set(row.found)].sort() }))
    .sort((a, b) => speedRank(a) - speedRank(b) || rankOf(a.state) - rankOf(b.state) || a.key.localeCompare(b.key))

  const defaultProvider = config.peer || DEFAULT_PEER
  return {
    rows,
    peers,
    sources,
    home,
    scannedAt: Date.now(),
    llmError: String(llmError ?? ''),
    defaultProvider,
    measured: rows.some(row => row.ttftMs > 0),
    live: rows.some(row => row.verified === true),
  }
}

/** The source tag on each panel row: lane probe > host-registered > manual > built-in. */
function displaySource(row) {
  if (row.ttftMs > 0 || row.found.includes('peer')) return 'peer'
  if (row.verified === true || row.found.includes('llm')) return 'llm'
  if (row.found.includes('manual')) return 'manual'
  return 'seed'
}

function countSources(rows) {
  const out = { peer: 0, llm: 0, manual: 0, seed: 0 }
  for (const row of rows) out[row.source] = (out[row.source] ?? 0) + 1
  return out
}

/** Provider view: used by the panel dropdown of what the host has. */
function providerList(roster, llmCatalog) {
  const known = new Map()
  for (const id of llmCatalog?.providers ?? []) known.set(id, { id, registered: true, models: 0, measured: 0 })
  if (!known.has(roster.defaultProvider)) known.set(roster.defaultProvider, { id: roster.defaultProvider, registered: false, models: 0, measured: 0 })
  for (const row of roster.rows) {
    const entry = known.get(row.provider) ?? { id: row.provider, registered: false, models: 0, measured: 0 }
    entry.models += 1
    if (row.ttftMs > 0) entry.measured += 1
    known.set(row.provider, entry)
  }
  return [...known.values()].sort((a, b) => Number(b.registered) - Number(a.registered) || a.id.localeCompare(b.id))
}

/** Scans $DSH_HOME for sibling plugin directories that look like a model lane (a catalog or availability file). */
function listPeerDirs(home) {
  const out = []
  try {
    for (const entry of fs.readdirSync(home, { withFileTypes: true })) {
      if (!entry.isDirectory() || entry.name.startsWith('.')) continue
      const dir = path.join(home, entry.name)
      if (!fs.existsSync(path.join(dir, 'catalog.json')) && !fs.existsSync(path.join(dir, 'availability.json'))) continue
      out.push({ name: entry.name, path: dir })
    }
  } catch { /* 目录读不到：名册只剩内置参考 */ }
  return out
}

/** Available first: by state, then by measured TTFT within the same state. */
function speedRank(row) {
  return row.state === 'available' ? row.ttftMs || Number.MAX_SAFE_INTEGER : Number.MAX_SAFE_INTEGER
}

function rankOf(state) {
  return { available: 0, unknown: 1, throttled: 2, 'region-blocked': 3, unavailable: 4 }[state] ?? 5
}

/** Helper key → {provider, model}. Keys without a provider prefix are read as the default provider. */
function splitKey(key, fallbackProvider = DEFAULT_PEER) {
  const text = String(key ?? '')
  const at = text.indexOf(':')
  if (at < 0) return { provider: fallbackProvider, model: text }
  return { provider: text.slice(0, at), model: text.slice(at + 1) }
}

/** Model id → a display name for the panel (trim the suffix, capitalize; display only). */
function prettyName(id) {
  const trimmed = String(id).replace(/-(free|preview|contributor-free)$/i, '').replace(/-free$/i, '')
  return trimmed.split(/[-_/]/).map(part => (part.length <= 3 ? part.toUpperCase() : part.charAt(0).toUpperCase() + part.slice(1))).join(' ')
}

// ── Config ─────────────────────────────────────────────────────────────────────

function resolveDshHome() {
  const fromEnv = process.env.DSH_HOME
  if (typeof fromEnv === 'string' && fromEnv.trim() !== '') return fromEnv.trim()
  return path.join(os.homedir(), '.dsh')
}

/** Read config: file first, then the config passed by the bundle patch, then the factory default. */
function loadConfig(configPath, config) {
  const fromFile = readJson(configPath)
  const seed = fromFile ?? (config && typeof config === 'object' ? config : {})
  return sanitizeConfig(seed, structuredClone(DEFAULT_CONFIG), { migrating: true })
}

const HELPER_KEY_RE = /^[A-Za-z0-9._@-]{1,64}:[A-Za-z0-9._@/-]{1,120}$/
const PROVIDER_RE = /^[A-Za-z0-9._@-]{1,80}$/
const MODEL_RE = /^[A-Za-z0-9._:@/-]{1,120}$/

/**
 * Allowlist convergence: the panel, a hand-edited file or a future script can only land on fields known here.
 * Numbers are clamped to sane ranges (0 would mean a hot loop or an accidental "no helper allowed").
 * When `opts.migrating` is true, v1 bare model keys get a provider prefix (one-time migration).
 */
function sanitizeConfig(patch, current, opts = {}) {
  const next = structuredClone(current ?? DEFAULT_CONFIG)
  const previousVersion = Number(next.version ?? 1)
  if (patch === null || typeof patch !== 'object') {
    next.version = CONFIG_VERSION
    return next
  }
  if (typeof patch.enabled === 'boolean') next.enabled = patch.enabled
  if (MODES.includes(patch.mode)) next.mode = patch.mode
  if (typeof patch.peer === 'string' && PROVIDER_RE.test(patch.peer.trim())) next.peer = patch.peer.trim()
  if (patch.discover && typeof patch.discover === 'object') {
    const discover = { ...(next.discover ?? DEFAULT_CONFIG.discover) }
    if (typeof patch.discover.llm === 'boolean') discover.llm = patch.discover.llm
    if (typeof patch.discover.siblings === 'boolean') discover.siblings = patch.discover.siblings
    next.discover = discover
  }
  if (patch.channels && typeof patch.channels === 'object') {
    const channels = { ...next.channels }
    for (const id of CHANNEL_IDS) if (typeof patch.channels[id] === 'boolean') channels[id] = patch.channels[id]
    next.channels = channels
  }
  if (patch.helpers && typeof patch.helpers === 'object') {
    const helpers = { ...next.helpers }
    for (const [rawKey, value] of Object.entries(patch.helpers)) {
      const key = normalizeHelperKey(rawKey, next.peer, previousVersion < CONFIG_VERSION || opts.migrating === true)
      if (key === '') continue
      if (value === null) { delete helpers[key]; continue }
      helpers[key] = { enabled: value?.enabled === true, ...(typeof value?.label === 'string' && value.label.trim() !== '' ? { label: value.label.trim().slice(0, 60) } : {}) }
    }
    next.helpers = helpers
  }
  if (patch.primary !== undefined) {
    const primary = String(patch.primary ?? '').trim()
    const normalized = normalizeHelperKey(primary, next.peer, previousVersion < CONFIG_VERSION || opts.migrating === true)
    if (primary === '') next.primary = ''
    else if (normalized !== '') next.primary = normalized
  }
  if (patch.maxHelpers !== undefined) next.maxHelpers = clampInt(patch.maxHelpers, 1, 8, next.maxHelpers)
  if (patch.minSteps !== undefined) next.minSteps = clampInt(patch.minSteps, 1, 20, next.minSteps)
  if (patch.longTaskOnly !== undefined) next.longTaskOnly = patch.longTaskOnly === true
  if (patch.plan && typeof patch.plan === 'object') {
    const plan = { ...(next.plan ?? DEFAULT_CONFIG.plan) }
    if (typeof patch.plan.enabled === 'boolean') plan.enabled = patch.plan.enabled
    if (patch.plan.minBlocks !== undefined) plan.minBlocks = clampInt(patch.plan.minBlocks, 2, 8, plan.minBlocks)
    if (typeof patch.plan.autoTeam === 'boolean') plan.autoTeam = patch.plan.autoTeam
    next.plan = plan
  }
  if (patch.failover && typeof patch.failover === 'object') {
    const failover = { ...(next.failover ?? DEFAULT_CONFIG.failover) }
    if (typeof patch.failover.enabled === 'boolean') failover.enabled = patch.failover.enabled
    if (patch.failover.waitSteps !== undefined) failover.waitSteps = clampInt(patch.failover.waitSteps, 1, 50, failover.waitSteps)
    if (patch.failover.maxRetry !== undefined) failover.maxRetry = clampCount(patch.failover.maxRetry, 0, 3, failover.maxRetry)
    if (patch.failover.fallback !== undefined) failover.fallback = normalizeFailoverFallback(patch.failover.fallback)
    next.failover = failover
  }
  if (patch.drive && typeof patch.drive === 'object') {
    const drive = { ...(next.drive ?? DEFAULT_CONFIG.drive) }
    if (typeof patch.drive.enabled === 'boolean') drive.enabled = patch.drive.enabled
    if (patch.drive.minParallel !== undefined) drive.minParallel = clampInt(patch.drive.minParallel, 1, 8, drive.minParallel)
    if (typeof patch.drive.selfRecruit === 'boolean') drive.selfRecruit = patch.drive.selfRecruit
    if (typeof patch.drive.claimTasks === 'boolean') drive.claimTasks = patch.drive.claimTasks
    next.drive = drive
  }
  if (patch.onboarding && typeof patch.onboarding === 'object') {
    const onboarding = { ...(next.onboarding ?? DEFAULT_CONFIG.onboarding) }
    if (typeof patch.onboarding.seen === 'boolean') onboarding.seen = patch.onboarding.seen
    next.onboarding = onboarding
  }
  if (typeof patch.notes === 'string') next.notes = truncateText(patch.notes, 2000)
  next.version = CONFIG_VERSION

  // Keep checks aligned with the roster: if primary points at an unchecked model, the injected text falls back to the first checked one.
  if (next.helpers[next.primary]?.enabled !== true && Object.values(next.helpers).some(item => item?.enabled === true)) {
    next.primary = Object.entries(next.helpers).find(([, item]) => item?.enabled === true)?.[0] ?? next.primary
  }
  return next
}

/** Helper key normalization: v1 bare model names get a provider prefix; illegal keys are dropped. */
function normalizeHelperKey(rawKey, provider, migrate) {
  const text = String(rawKey ?? '').trim()
  if (HELPER_KEY_RE.test(text)) return text
  if (migrate && MODEL_RE.test(text) && !text.includes(':')) return `${provider}:${text}`
  return ''
}

/** Truncate without leaving a lone high surrogate at the cut point. */
function truncateText(value, max) {
  const text = String(value ?? '')
  if (max <= 0) return ''
  if (text.length <= max) return text
  let cut = max
  const last = text.charCodeAt(cut - 1)
  if (last >= 0xD800 && last <= 0xDBFF) cut -= 1
  return text.slice(0, cut)
}

function clampInt(value, min, max, fallback) {
  const number = Number(value)
  if (!Number.isFinite(number) || number <= 0) return fallback
  return Math.min(max, Math.max(min, Math.trunc(number)))
}

/** Like clampInt, but 0 is a meaningful value (failover.maxRetry = 0 means「never retry」). */
function clampCount(value, min, max, fallback) {
  const number = Number(value)
  if (!Number.isFinite(number)) return fallback
  return Math.min(max, Math.max(min, Math.trunc(number)))
}

/** Failover target: 「main」 (the main agent finishes it) or a legal provider:model key; anything else reads as main. */
function normalizeFailoverFallback(value) {
  const text = String(value ?? '').trim()
  if (text === '' || text === 'main') return 'main'
  return HELPER_KEY_RE.test(text) ? text : 'main'
}

// ── Utilities ───────────────────────────────────────────────────────────────────

function readJson(file) {
  try { return JSON.parse(fs.readFileSync(file, 'utf8')) } catch { return undefined }
}

function canWrite(dir) {
  try { fs.accessSync(dir, fs.constants.W_OK); return true } catch { return false }
}

function readBody(req, limit = 1024 * 512) {
  return new Promise((resolve, reject) => {
    let size = 0
    const chunks = []
    req.on('data', chunk => {
      size += chunk.length
      if (size > limit) { reject(new Error('body too large')); req.destroy(); return }
      chunks.push(chunk)
    })
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')))
    req.on('error', reject)
  })
}

async function readJsonBody(req) {
  const text = await readBody(req)
  if (text.trim() === '') return {}
  return JSON.parse(text)
}

/**
 * Serves the local browser only.
 *
 * This API can change plugin behaviour and the process webServer may be bound to 0.0.0.0,
 * so any non-loopback Host gets 403 (the safe default); the panel can only come from loopback.
 */
function isLoopbackRequest(req) {
  const host = String(req.headers?.host ?? '')
  const name = host.startsWith('[') ? host.slice(1, host.indexOf(']')) : host.split(':')[0]
  return name === '127.0.0.1' || name === 'localhost' || name === '::1' || name === ''
}

/** Read the version from this package.json (shown in the panel footer). */
const PACKAGE_VERSION = (() => {
  try {
    const file = new URL('./package.json', import.meta.url)
    return String(JSON.parse(fs.readFileSync(file, 'utf8')).version ?? '')
  } catch { return '' }
})()

/** Reused by scripts/selftest.mjs (not part of runtime). */
export const __test = {
  renderPolicy,
  buildRoster,
  sanitizeConfig,
  splitKey,
  normalizeHelperKey,
  providerList,
  DEFAULT_CONFIG,
  CONFIG_VERSION,
  CHANNELS,
  SEED_ROWS,
}
