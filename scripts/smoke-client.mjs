/**
 * Browser half smoke test — no browser, no React installed, yet still runs the Panel's render body for real.
 *
 * Why this layer is needed: `node --check` only proves syntax passes, and `selftest`/`smoke-host`
 * don't execute a single byte of the browser half. What users see is exactly this half —
 * if it crashes on start, the panel is blank. Here, stub React (a mini hooks runtime) + the **real**
 * /summary data produced by the host half's apply() are used to render through loading → data →
 * guide seen → tuned/locked states, then drive the v4 controls and save/reset flows against the real
 * host route handlers, asserting the rendering tree and the persisted config are what they should be.
 *
 * Safety: DSH_HOME points at a temporary directory, never touching the real config; every write lands
 * in that temporary directory and is removed at the end.
 *
 * Run: node scripts/smoke-client.mjs
 */
import { EventEmitter } from 'node:events'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

const API_PREFIX = '/api/agent-dispatch'
const home = fs.mkdtempSync(path.join(os.tmpdir(), 'agent-dispatch-client-smoke-'))
process.env.DSH_HOME = home

const results = []
function check(name, ok, detail = '') {
  results.push({ name, ok: ok === true })
  console.log(`${ok === true ? 'ok  ' : 'FAIL'} - ${name}${ok === true || detail === '' ? '' : ` — ${detail}`}`)
}

// ── Fake host half (same shape as smoke-host.mjs): gets the **real** /summary data ───
const routes = []
const disposers = []
const webServer = { register(route) { routes.push(route); return () => {} } }
const systemPrompt = { section() { return () => {} } }
const llm = {
  listProviders() { return [{ id: 'our-free-model', name: 'Our free model' }, { id: 'deepseek', name: 'DeepSeek' }] },
  async listModels(provider) {
    if (provider === 'our-free-model') {
      return [
        { provider, id: 'big-pickle', name: 'Big Pickle' },
        { provider, id: 'deepseek-v4.1-flash-free', name: 'DeepSeek V4.1 Flash' },
      ]
    }
    return [{ provider, id: 'deepseek-v4-flash', name: 'DeepSeek V4 Flash' }]
  },
}
const withEffect = scoped => ({ ...scoped, effect(fn) { const d = fn(); if (typeof d === 'function') disposers.push(d); return d } })
const hostCtx = {
  logger: { info() {}, warn() {}, error() {}, debug() {} },
  effect: withEffect({}).effect,
  inject(deps, scoped) {
    const bag = {}
    if (deps.includes('webServer')) bag.webServer = webServer
    if (deps.includes('systemPrompt')) bag.systemPrompt = systemPrompt
    if (deps.includes('llm')) bag.llm = llm
    scoped(withEffect(bag))
  },
  get(name) { return name === 'webServer' ? webServer : name === 'systemPrompt' ? systemPrompt : name === 'llm' ? llm : undefined },
}

function call(method, route, options = {}) {
  const handler = routes[0]?.handler
  if (typeof handler !== 'function') throw new Error('宿主半身没有注册路由处理器')
  return new Promise((resolve, reject) => {
    const req = new EventEmitter()
    req.method = method
    req.url = `${API_PREFIX}${route}`
    req.headers = { host: '127.0.0.1:3080' }
    req.destroy = () => {}
    const res = {
      status: 0, headers: undefined, body: '',
      writeHead(status, headers) { this.status = status; this.headers = headers },
      end(chunk) { this.body = String(chunk ?? ''); resolve({ status: this.status, headers: this.headers, body: this.body }) },
    }
    Promise.resolve(handler(req, res)).catch(reject)
    process.nextTick(() => { if (options.body !== undefined) req.emit('data', Buffer.from(JSON.stringify(options.body), 'utf8')); req.emit('end') })
  })
}

const host = await import(new URL('../index.js', import.meta.url))
host.apply(hostCtx, {})
const summary = JSON.parse((await call('GET', '/summary')).body)
check('前置：宿主半身产出真实 /summary（v4 配置 + 名册）', summary?.config?.version === 4 && Array.isArray(summary?.roster?.rows) && typeof summary?.preview === 'string', `rows=${summary?.roster?.rows?.length}`)

// ── Stub DOM ───────────────────────────────────────────────────────────────────
const styles = []
globalThis.document = {
  createElement(tag) {
    return {
      tag, attrs: {}, textContent: '', removed: false,
      setAttribute(key, value) { this.attrs[key] = value },
      remove() { this.removed = true },
    }
  },
  head: { appendChild(element) { styles.push(element) } },
}

// ── Stub React: mini hooks runtime (enough for Panel: state, effects, memo, refs) ───
let hooks = []
let hookIndex = 0
let pendingEffects = []
const flatten = (into, value) => {
  if (Array.isArray(value)) { for (const item of value) flatten(into, item); return into }
  if (value === null || value === undefined || value === false || value === true) return into
  into.push(value)
  return into
}
const React = {
  Fragment: Symbol('Fragment'),
  createElement(type, props, ...children) {
    const kids = []
    for (const child of children) flatten(kids, child)
    return { type, props: props ?? {}, children: kids }
  },
  useState(initial) {
    const index = hookIndex++
    if (!(index in hooks)) hooks[index] = typeof initial === 'function' ? initial() : initial
    return [hooks[index], value => { hooks[index] = typeof value === 'function' ? value(hooks[index]) : value }]
  },
  useEffect(fn) { pendingEffects.push(fn) },
  useMemo(fn) { hookIndex++; return typeof fn === 'function' ? fn() : fn },
  useCallback(fn) { hookIndex++; return fn },
  useRef(initial) { const index = hookIndex++; if (!(index in hooks)) hooks[index] = { current: initial }; return hooks[index] },
}

/** Actually "instantiate" functional components — the stub runtime also needs to recursively expand components like React does. */
function instantiate(node) {
  if (Array.isArray(node)) return node.map(instantiate)
  if (!node || typeof node !== 'object') return node
  const { type, props, children } = node
  if (typeof type === 'function') return instantiate(type({ ...props, children }))
  return { ...node, children: (children ?? []).map(instantiate) }
}

/** Render once: reset cursor → instantiate component tree → run the effects registered for this pass. */
function renderOnce(render, props) {
  hookIndex = 0
  pendingEffects = []
  const tree = instantiate(render(props))
  const cleanup = []
  for (const fn of pendingEffects) {
    const disposer = fn()
    if (typeof disposer === 'function') cleanup.push(disposer)
  }
  return { tree, cleanup }
}
const tick = () => new Promise(resolve => setTimeout(resolve, 25))

function collectText(node, out = []) {
  if (typeof node === 'string' || typeof node === 'number') { out.push(String(node)); return out }
  if (Array.isArray(node)) { for (const child of node) collectText(child, out); return out }
  if (!node || typeof node !== 'object') return out
  for (const value of Object.values(node.props ?? {})) {
    if (typeof value === 'string' || typeof value === 'number') out.push(String(value))
  }
  for (const child of node.children ?? []) collectText(child, out)
  return out
}
function collectClasses(node, out = []) {
  if (Array.isArray(node)) { for (const child of node) collectClasses(child, out); return out }
  if (!node || typeof node !== 'object') return out
  const className = node.props?.className
  if (typeof className === 'string') out.push(...className.split(/\s+/).filter(Boolean))
  for (const child of node.children ?? []) collectClasses(child, out)
  return out
}
function collectTypes(node, out = []) {
  if (Array.isArray(node)) { for (const child of node) collectTypes(child, out); return out }
  if (!node || typeof node !== 'object') return out
  out.push(node.type)
  for (const child of node.children ?? []) collectTypes(child, out)
  return out
}
function findAll(node, predicate, out = []) {
  if (Array.isArray(node)) { for (const child of node) findAll(child, predicate, out); return out }
  if (!node || typeof node !== 'object') return out
  if (predicate(node)) out.push(node)
  for (const child of node.children ?? []) findAll(child, predicate, out)
  return out
}

// ── Load the browser half ───────────────────────────────────────────────────
let spec
globalThis.window = { __ModuleLoader__: { load(candidate) { spec = candidate } } }
const fetched = []
let forcedResetResponse = null
const fakeResponse = (status, text) => ({ ok: status >= 200 && status < 300, status, async text() { return text } })
globalThis.fetch = async (url, options = {}) => {
  const method = options.method ?? 'GET'
  let body
  try { body = typeof options.body === 'string' && options.body !== '' ? JSON.parse(options.body) : undefined } catch { body = undefined }
  fetched.push({ url, method, body })
  if (url === `${API_PREFIX}/summary`) return fakeResponse(200, JSON.stringify(summary))
  const route = url.startsWith(API_PREFIX) ? url.slice(API_PREFIX.length) : ''
  if (route === '/reset' && method === 'POST' && forcedResetResponse) {
    const text = JSON.stringify(forcedResetResponse)
    forcedResetResponse = null
    return fakeResponse(200, text)
  }
  if (['/config', '/reset', '/rescan'].includes(route) && method === 'POST') {
    // Same real host route handlers the browser would hit, so the panel adopts the host's sanitized
    // response and the payload/persistence checks below are not assertions against a mock shape.
    const origin = await call(method, route, { body: body ?? {} })
    return fakeResponse(origin.status, origin.body)
  }
  return fakeResponse(404, JSON.stringify({ error: 'not found' }))
}

await import(new URL('../client.js', import.meta.url))

check('client.js 通过 ModuleLoader 注册，id 与包名一致', spec?.id === 'dsh-agent-dispatch' && typeof spec?.factory === 'function', `id=${spec?.id}`)

const dicts = {}
const registered = []
const NS = 'settings.agentDispatch'
const clientCtx = {
  effect(fn) { const d = fn(); if (typeof d === 'function') disposers.push(d); return d },
  locale: {
    bind: () => key => (dicts[NS]?.zh ?? {})[key] ?? key,
    register: (ns, dictionary) => { dicts[ns] = dictionary; return () => {} },
  },
  slots: {
    inject: (name, contribute) => { contribute(); return () => {} },
    register: (definition, render) => { registered.push({ definition, render }); return () => {} },
  },
}

const client = spec.factory(name => {
  if (name === 'react') return React
  throw new Error(`浏览器半身 require 了未预期的模块：${name}`)
})

check('client.js 导出 name / inject / apply', client.name === 'agent-dispatch' && Array.isArray(client.inject) && client.inject.join(',') === 'slots,locale' && typeof client.apply === 'function', `name=${client.name} inject=${client.inject}`)

client.apply(clientCtx)

const section = registered.find(item => item.definition.name === 'settings.section')
const onboarding = registered.find(item => item.definition.name === 'settings.onboarding')
check('贡献 settings.section（id agent-dispatch，order 40）', section?.definition?.id === 'agent-dispatch' && section?.definition?.order === 40 && typeof section?.render === 'function')
check('贡献 settings.onboarding（order -40），缺席也不致命', onboarding?.definition?.id === 'agent-dispatch' && onboarding?.definition?.order === -40 && typeof onboarding?.render === 'function')

check('注入样式表到 document.head，带 data-plugin 标记', styles.length === 1 && styles[0].attrs['data-plugin'] === 'dsh-agent-dispatch' && styles[0].textContent.length > 500, `styles=${styles.length} len=${styles[0]?.textContent?.length}`)
check('样式 disposer 可安全执行（热卸载不留残渣）', typeof section?.definition && disposers.length >= 1 && (() => { try { for (const d of disposers) d(); return true } catch { return false } })())
check('样式 disposer 真的会移除元素', styles[0].removed === true)

const dictionaries = dicts[NS]
const zhKeys = Object.keys(dictionaries?.zh ?? {})
const enKeys = Object.keys(dictionaries?.en ?? {})
check('注册 zh/en 字典且键完全相同', zhKeys.length > 60 && zhKeys.length === enKeys.length && zhKeys.every(key => key in (dictionaries?.en ?? {})), `zh=${zhKeys.length} en=${enKeys.length}`)
const cjk = /[\u3400-\u9fff]/
const englishLeaks = enKeys.filter(key => cjk.test(String(dictionaries.en[key])))
check('英文词典不含中文 UI 标签泄漏', englishLeaks.length === 0, englishLeaks.join(', '))
check('设置面板与引导槽各只注册一次（不重复贡献、不重复渲染根节点）', registered.filter(item => item.definition.name === 'settings.section').length === 1 && registered.filter(item => item.definition.name === 'settings.onboarding').length === 1, `registered=${registered.map(item => item.definition.name).join(',')}`)

// ── Render three passes ─────────────────────────────────────────────────────────
const props = { t: key => (dictionaries?.zh ?? {})[key] ?? key }

let first
try { first = renderOnce(section.render, props) } catch (error) { check('第一遍渲染（加载态）不抛异常', false, String(error?.stack ?? error)) }
if (first) check('第一遍渲染（加载态）不抛异常', true)
await tick()

let second
try { second = renderOnce(section.render, props) } catch (error) { check('第二遍渲染（有数据态）不抛异常', false, String(error?.stack ?? error)) }
if (second) check('第二遍渲染（有数据态）不抛异常', true)

const text = collectText(second?.tree).join(' ')
const classes = collectClasses(second?.tree)
const types = collectTypes(second?.tree)

check('数据来自插件自己的同源路由 /api/agent-dispatch/summary', fetched.some(item => item.url === `${API_PREFIX}/summary`), JSON.stringify(fetched))
check('根节点是 ad_root', second?.tree?.props?.className === 'ad_root', String(second?.tree?.props?.className))
check('没有 undefined 元素类型（h(undefined) 一崩就是空白面板）', types.every(type => type !== undefined && type !== null), JSON.stringify(types.filter(type => type === undefined).length))
check('渲染树里出现名册里的 provider:model 键', /our-free-model:[a-z0-9.-]+free/.test(text), text.slice(0, 120))
check('渲染树里出现真实注入策略的原文（面板预览 = 真发给 agent 的那段）', text.includes(summary.preview.slice(0, 20)), `preview[:20]=${summary.preview.slice(0, 20)}`)
check('渲染树里出现面板标题与四个通道区块', text.includes(dictionaries.zh.title) && classes.includes('ad_card'), `cards=${classes.filter(c => c === 'ad_card').length}`)
check('首次引导卡在 onboardingSeen=false 时出现', classes.includes('ad_guide'))
check('没有渲染出未定义文案（t() 返回 key 本身说明漏键）', !text.includes('undefined') && !text.includes('NaN'), text.includes('undefined') ? '文本里出现 undefined' : '')

// ── v4 controls: pre-flight estimate + stall failover + initiative protocol must render, disabled states included ──
check('面板渲染出「动工前预估」与「卡住改派」两个新区块', text.includes(dictionaries.zh.plan) && text.includes(dictionaries.zh.planHint) && text.includes(dictionaries.zh.failTitle) && text.includes(dictionaries.zh.failHint))
const numberInputs = findAll(second.tree, node => node.type === 'input' && node.props?.type === 'number')
check('数值输入覆盖首轮并行 / 建队门槛 / 等待步数 / 改派次数（加原有的并发与步数）', numberInputs.length >= 5, `numberInputs=${numberInputs.length}`)
const selects = findAll(second.tree, node => node.type === 'select')
check('兜底对象渲染成 select，默认项是「主 agent 自己接手」', selects.length === 1 && String(selects[0].props?.value) === 'main' && String(selects[0].children?.[0]?.children?.[0] ?? '') === dictionaries.zh.failFallbackMain, JSON.stringify(selects[0]?.children?.length))
check('teams 未勾选时建队开关禁用并给出锁定说明', text.includes(dictionaries.zh.planAutoTeamLocked) && findAll(second.tree, node => node.props?.disabled === true).length >= 2)

const findSwitch = (tree, label) => findAll(tree, node => node.type === 'button' && node.props?.role === 'switch' && collectText(node).join(' ').includes(label))[0]
const findNumberField = (tree, label) => {
  const field = findAll(tree, node => node.type === 'label' && collectText(node).join(' ').includes(label))
    .find(node => findAll(node, child => child.type === 'input' && child.props?.type === 'number').length > 0)
  return field ? findAll(field, child => child.type === 'input' && child.props?.type === 'number')[0] : undefined
}
const defaultDriveInput = findNumberField(second.tree, dictionaries.zh.driveMinParallel)
const defaultDriveSelfRecruit = findSwitch(second.tree, dictionaries.zh.driveSelfRecruit)
const defaultDriveClaimTasks = findSwitch(second.tree, dictionaries.zh.driveClaimTasks)
check('面板渲染出「主动分工」区块与全部文案', [dictionaries.zh.drive, dictionaries.zh.driveHint, dictionaries.zh.driveOn, dictionaries.zh.driveMinParallel, dictionaries.zh.driveSelfRecruit, dictionaries.zh.driveClaimTasks].every(copy => text.includes(copy)))
check('teams 未勾选时不显示会话级提醒；主动分工默认启用，首轮并行下限 2 且可编辑', !text.includes(dictionaries.zh.teamsSessionNote) && Number(defaultDriveInput?.props?.value) === 2 && defaultDriveInput?.props?.disabled === false, JSON.stringify({ note: text.includes(dictionaries.zh.teamsSessionNote), input: defaultDriveInput?.props }))
check('默认状态下两个子开关均为开且可编辑', defaultDriveSelfRecruit?.props?.['aria-checked'] === 'true' && defaultDriveSelfRecruit?.props?.disabled === false && defaultDriveClaimTasks?.props?.['aria-checked'] === 'true' && defaultDriveClaimTasks?.props?.disabled === false, JSON.stringify({ self: defaultDriveSelfRecruit?.props?.['aria-checked'], selfDisabled: defaultDriveSelfRecruit?.props?.disabled, claim: defaultDriveClaimTasks?.props?.['aria-checked'], claimDisabled: defaultDriveClaimTasks?.props?.disabled }))

// ── v4: initiative modes — four buttons, exactly one pressed, the hint matching the mode ──
const MODE_ORDER = ['off', 'ask', 'proactive', 'auto']
const segRow = findAll(second.tree, node => node.props?.className === 'ad_seg')
const modeButtons = segRow[0]?.children ?? []
const modeLabels = modeButtons.map(node => (Array.isArray(node.children) ? node.children.join('') : String(node.children ?? '')))
check('派活模式渲染成四态选择器（关闭 / 先问我 / 主动派 / 直接派）', modeButtons.length === 4 && modeLabels.every((label, index) => label === dictionaries.zh[`mode.${MODE_ORDER[index]}`]), modeLabels.join(' / '))
check('四态选择器只高亮当前模式，并按模式给出节奏说明', modeButtons.filter(node => node.props?.['aria-pressed'] === 'true').length === 1 && modeButtons[MODE_ORDER.indexOf(summary.config.mode)]?.props?.['aria-pressed'] === 'true' && text.includes(dictionaries.zh[`modeHint.${summary.config.mode}`]), `mode=${summary.config.mode} pressed=${modeButtons.map(node => node.props?.['aria-pressed']).join(',')}`)
check('面板的模式标签与注入文本里的模式标签逐字一致（预览 = 真发出去的那段）', summary.preview.includes(`模式：${dictionaries.zh[`mode.${summary.config.mode}`]}`) && summary.preview.includes('默认姿态：主动分工'))

// Third pass: after the guide has been seen, the guide card should disappear
summary.health.onboardingSeen = true
renderOnce(section.render, props)
await tick()
const third = renderOnce(section.render, props)
check('onboardingSeen=true 后引导卡消失（只看一次）', !collectClasses(third.tree).includes('ad_guide'))

// ── v4 unlocked path: arm Agent Teams and tune the estimate / failover / initiative protocol, then re-render ──
// The panel adopts whatever /summary reports (the effect re-runs on every renderOnce here), so the
// snapshot is edited in place. `preview` is left exactly as the host rendered it — the panel only
// prints that string, it never recomputes it.
summary.config.channels = { ...summary.config.channels, teams: true }
summary.config.plan = { enabled: true, minBlocks: 4, autoTeam: true }
summary.config.failover = { enabled: true, waitSteps: 12, maxRetry: 2, fallback: 'our-free-model:big-pickle' }
summary.config.drive = { enabled: true, minParallel: 3, selfRecruit: false, claimTasks: true }
renderOnce(section.render, props)
await tick()
const fourth = renderOnce(section.render, props)
const tunedText = collectText(fourth.tree).join(' ')
const tunedSelects = findAll(fourth.tree, node => node.type === 'select')
check('勾上 Agent Teams 后建队开关解锁（锁定说明换成解锁说明）', !tunedText.includes(dictionaries.zh.planAutoTeamLocked) && tunedText.includes(dictionaries.zh.planAutoTeamHint))
check('勾上 Agent Teams 后显示会话级开关提醒', tunedText.includes(dictionaries.zh.teamsSessionNote))
check('面板回显调过的建队门槛 / 等待步数 / 改派次数', (() => {
  const values = findAll(fourth.tree, node => node.type === 'input' && node.props?.type === 'number').map(node => Number(node.props.value))
  return values.includes(4) && values.includes(12) && values.includes(2)
})(), JSON.stringify(findAll(fourth.tree, node => node.type === 'input' && node.props?.type === 'number').map(node => node.props.value)))
check('面板回显调过的首轮并行下限 3', findAll(fourth.tree, node => node.type === 'input' && node.props?.type === 'number').map(node => Number(node.props.value)).includes(3), JSON.stringify(findAll(fourth.tree, node => node.type === 'input' && node.props?.type === 'number').map(node => node.props.value)))
const tunedDriveSelfRecruit = findSwitch(fourth.tree, dictionaries.zh.driveSelfRecruit)
const tunedDriveClaimTasks = findSwitch(fourth.tree, dictionaries.zh.driveClaimTasks)
check('主动分工子开关按配置回显（再派活关 / 认领开）', tunedDriveSelfRecruit?.props?.['aria-checked'] === 'false' && tunedDriveClaimTasks?.props?.['aria-checked'] === 'true', JSON.stringify({ self: tunedDriveSelfRecruit?.props?.['aria-checked'], claim: tunedDriveClaimTasks?.props?.['aria-checked'] }))
check('兜底下拉的选项来自名册里已勾选的帮手键，并回显当前值', tunedSelects.length === 1 && String(tunedSelects[0].props.value) === 'our-free-model:big-pickle' && tunedSelects[0].children.some(option => String(option.props?.value ?? '') === 'our-free-model:big-pickle'), JSON.stringify(tunedSelects[0]?.children?.map(option => option.props?.value)))

summary.config.drive = { enabled: false, minParallel: 3, selfRecruit: false, claimTasks: true }
renderOnce(section.render, props)
await tick()
const fifth = renderOnce(section.render, props)
const lockedDriveInput = findNumberField(fifth.tree, dictionaries.zh.driveMinParallel)
const lockedDriveSelfRecruit = findSwitch(fifth.tree, dictionaries.zh.driveSelfRecruit)
const lockedDriveClaimTasks = findSwitch(fifth.tree, dictionaries.zh.driveClaimTasks)
check('关闭主动性协议后首轮并行输入与两个子开关全部禁用', lockedDriveInput?.props?.disabled === true && lockedDriveSelfRecruit?.props?.disabled === true && lockedDriveClaimTasks?.props?.disabled === true, JSON.stringify({ input: lockedDriveInput?.props?.disabled, self: lockedDriveSelfRecruit?.props?.disabled, claim: lockedDriveClaimTasks?.props?.disabled }))
summary.config.drive = { enabled: true, minParallel: 3, selfRecruit: false, claimTasks: true }

// ── Interaction regressions: real host routes, draft linkage, numeric clamping, save payload, reset ──
// The mini hooks runtime runs the mount effect after every renderOnce, so everything inside this
// block stays synchronous until a request must settle: each handler call is followed by a synchronous
// re-render, and only save/reset await tick() for the real host response to come back.
const findButton = (tree, label) => findAll(tree, node => node.type === 'button' && collectText(node).join(' ').includes(label))[0]
const findStatusNode = tree => findAll(tree, node => typeof node.props?.className === 'string' && node.props.className.split(/\s+/).includes('ad_status'))[0]
const previewText = tree => findAll(tree, node => node.type === 'pre' && node.props?.className === 'ad_pre')[0]?.children?.join('') ?? ''
const configPath = path.join(home, 'agent-dispatch', 'config.json')

hooks = []
let panelRenders = 0
const renderPanel = () => { panelRenders += 1; return renderOnce(section.render, props) }
renderPanel()
await tick()
let cur = renderPanel()
check('重新挂载后读到宿主上已调过的 v4 配置（drive / plan / failover / teams）',
  findSwitch(cur.tree, dictionaries.zh.driveOn)?.props?.['aria-checked'] === 'true' &&
  Number(findNumberField(cur.tree, dictionaries.zh.driveMinParallel)?.props?.value) === 3 &&
  findSwitch(cur.tree, dictionaries.zh.driveSelfRecruit)?.props?.['aria-checked'] === 'false' &&
  findSwitch(cur.tree, dictionaries.zh.driveClaimTasks)?.props?.['aria-checked'] === 'true' &&
  collectText(cur.tree).join(' ').includes(dictionaries.zh.teamsSessionNote))

findSwitch(cur.tree, dictionaries.zh.driveOn).props.onClick()
cur = renderPanel()
check('交互：关闭主动性协议总开关，首轮并行输入与两个子开关立即禁用且出现未保存提示',
  findSwitch(cur.tree, dictionaries.zh.driveOn)?.props?.['aria-checked'] === 'false' &&
  findNumberField(cur.tree, dictionaries.zh.driveMinParallel)?.props?.disabled === true &&
  findSwitch(cur.tree, dictionaries.zh.driveSelfRecruit)?.props?.disabled === true &&
  findSwitch(cur.tree, dictionaries.zh.driveClaimTasks)?.props?.disabled === true &&
  collectText(cur.tree).join(' ').includes(dictionaries.zh.dirty) &&
  findSwitch(cur.tree, dictionaries.zh.master)?.props?.['aria-checked'] === 'true')
check('交互：关掉主动性协议不影响建队门槛 / 等待步数输入的可编辑性',
  findNumberField(cur.tree, dictionaries.zh.planMinBlocks)?.props?.disabled === false &&
  findNumberField(cur.tree, dictionaries.zh.failWait)?.props?.disabled === false)

findSwitch(cur.tree, dictionaries.zh.driveOn).props.onClick()
cur = renderPanel()
check('交互：重新打开主动性协议，输入与两个子开关恢复可编辑且不丢原值',
  findSwitch(cur.tree, dictionaries.zh.driveOn)?.props?.['aria-checked'] === 'true' &&
  findNumberField(cur.tree, dictionaries.zh.driveMinParallel)?.props?.disabled === false &&
  findNumberField(cur.tree, dictionaries.zh.driveMinParallel)?.props?.value === 3 &&
  findSwitch(cur.tree, dictionaries.zh.driveSelfRecruit)?.props?.disabled === false &&
  findSwitch(cur.tree, dictionaries.zh.driveClaimTasks)?.props?.disabled === false &&
  findSwitch(cur.tree, dictionaries.zh.driveSelfRecruit)?.props?.['aria-checked'] === 'false')

findSwitch(cur.tree, dictionaries.zh.master).props.onClick()
cur = renderPanel()
check('交互：总开关关闭时主动性协议总开关与子控件一起锁定',
  findSwitch(cur.tree, dictionaries.zh.master)?.props?.['aria-checked'] === 'false' &&
  findSwitch(cur.tree, dictionaries.zh.driveOn)?.props?.disabled === true &&
  findNumberField(cur.tree, dictionaries.zh.driveMinParallel)?.props?.disabled === true &&
  findSwitch(cur.tree, dictionaries.zh.driveSelfRecruit)?.props?.disabled === true &&
  findSwitch(cur.tree, dictionaries.zh.driveClaimTasks)?.props?.disabled === true)

findSwitch(cur.tree, dictionaries.zh.master).props.onClick()
cur = renderPanel()
check('交互：总开关重新打开后主动性协议恢复可编辑',
  findSwitch(cur.tree, dictionaries.zh.driveOn)?.props?.disabled === false &&
  findNumberField(cur.tree, dictionaries.zh.driveMinParallel)?.props?.disabled === false &&
  findSwitch(cur.tree, dictionaries.zh.driveSelfRecruit)?.props?.disabled === false)

const modeButton = (tree, key) => findAll(tree, node => node.props?.className === 'ad_seg')[0].children.find(node => (node.children ?? []).join('') === dictionaries.zh[`mode.${key}`])
modeButton(cur.tree, 'off').props.onClick()
cur = renderPanel()
check('交互：模式切到关闭后主动性协议也锁定（总开关仍勾选）',
  modeButton(cur.tree, 'off')?.props?.['aria-pressed'] === 'true' &&
  findSwitch(cur.tree, dictionaries.zh.master)?.props?.['aria-checked'] === 'true' &&
  findSwitch(cur.tree, dictionaries.zh.driveOn)?.props?.disabled === true &&
  findNumberField(cur.tree, dictionaries.zh.driveMinParallel)?.props?.disabled === true &&
  findSwitch(cur.tree, dictionaries.zh.driveSelfRecruit)?.props?.disabled === true &&
  findSwitch(cur.tree, dictionaries.zh.driveClaimTasks)?.props?.disabled === true)

modeButton(cur.tree, 'proactive').props.onClick()
cur = renderPanel()
check('交互：切回主动派模式后主动性协议恢复可编辑',
  modeButton(cur.tree, 'proactive')?.props?.['aria-pressed'] === 'true' &&
  findSwitch(cur.tree, dictionaries.zh.driveOn)?.props?.disabled === false &&
  findNumberField(cur.tree, dictionaries.zh.driveMinParallel)?.props?.disabled === false)

const setNumber = (label, value) => {
  findNumberField(cur.tree, label).props.onChange({ target: { value } })
  cur = renderPanel()
  return Number(findNumberField(cur.tree, label)?.props?.value)
}
const driveValues = ['99', '0', '', 'abc', '4.6', '5'].map(value => [value, setNumber(dictionaries.zh.driveMinParallel, value)])
check('交互：首轮并行下限输入夹取到 1–8，空值 / 非数字保留旧值且四舍五入为整数',
  JSON.stringify(driveValues) === JSON.stringify([['99', 8], ['0', 1], ['', 1], ['abc', 1], ['4.6', 5], ['5', 5]]), JSON.stringify(driveValues))
const concurrencyValues = ['99', 'abc', '4'].map(value => [value, setNumber(dictionaries.zh.concurrency, value)])
check('交互：并发上限同样夹取到 1–8，非数字不清空也不产生 NaN',
  JSON.stringify(concurrencyValues) === JSON.stringify([['99', 8], ['abc', 8], ['4', 4]]), JSON.stringify(concurrencyValues))

findSwitch(cur.tree, dictionaries.zh.driveSelfRecruit).props.onClick()
cur = renderPanel()
findSwitch(cur.tree, dictionaries.zh.driveClaimTasks).props.onClick()
cur = renderPanel()
check('交互：子开关可独立切换（再派活开 / 认领关）',
  findSwitch(cur.tree, dictionaries.zh.driveSelfRecruit)?.props?.['aria-checked'] === 'true' &&
  findSwitch(cur.tree, dictionaries.zh.driveClaimTasks)?.props?.['aria-checked'] === 'false')
const noNaNText = collectText(cur.tree).join(' ')
check('交互：夹取后的面板不出现 NaN / null / undefined 文案', !/\bNaN\b/.test(noNaNText) && !noNaNText.includes('undefined'), noNaNText.slice(0, 80))

const saveButton = findButton(cur.tree, dictionaries.zh.save)
const beforeSaveConfig = structuredClone(summary.config)
saveButton.props.onClick()
await tick()
const savedTree = renderPanel()
const saveRequest = [...fetched].reverse().find(item => item.url === `${API_PREFIX}/config` && item.method === 'POST')
const savedPatch = saveRequest?.body?.patch
check('保存 payload：POST /config 带完整 patch，drive 包含 enabled / minParallel(5) / selfRecruit(true) / claimTasks(false)',
  savedPatch?.drive?.enabled === true && savedPatch?.drive?.minParallel === 5 && savedPatch?.drive?.selfRecruit === true && savedPatch?.drive?.claimTasks === false,
  JSON.stringify(savedPatch?.drive))
check('保存 payload：不丢其它字段，channels / helpers / plan / failover / notes 等原样保留',
  savedPatch && Object.keys(beforeSaveConfig).every(key => key in savedPatch) &&
  ['version', 'enabled', 'mode', 'peer', 'discover', 'channels', 'helpers', 'primary', 'maxHelpers', 'minSteps', 'longTaskOnly', 'plan', 'failover'].every(key => JSON.stringify(savedPatch[key]) === JSON.stringify(beforeSaveConfig[key])) &&
  JSON.stringify(savedPatch.plan) === JSON.stringify({ enabled: true, minBlocks: 4, autoTeam: true }) &&
  JSON.stringify(savedPatch.failover) === JSON.stringify({ enabled: true, waitSteps: 12, maxRetry: 2, fallback: 'our-free-model:big-pickle' }),
  JSON.stringify({ keys: Object.keys(savedPatch ?? {}), plan: savedPatch?.plan, failover: savedPatch?.failover }))

const liveAfterSave = JSON.parse((await call('GET', '/summary')).body)
const diskAfterSave = JSON.parse(fs.readFileSync(configPath, 'utf8'))
check('保存落盘：宿主配置与临时 config.json 都写入 drive 的新值，其它字段未被覆盖',
  liveAfterSave.config.drive.enabled === true && liveAfterSave.config.drive.minParallel === 5 &&
  liveAfterSave.config.drive.selfRecruit === true && liveAfterSave.config.drive.claimTasks === false &&
  JSON.stringify(diskAfterSave.drive) === JSON.stringify({ enabled: true, minParallel: 5, selfRecruit: true, claimTasks: false }) &&
  JSON.stringify(diskAfterSave.plan) === JSON.stringify({ enabled: true, minBlocks: 4, autoTeam: true }) &&
  JSON.stringify(diskAfterSave.failover) === JSON.stringify({ enabled: true, waitSteps: 12, maxRetry: 2, fallback: 'our-free-model:big-pickle' }) &&
  diskAfterSave.channels.teams === true && diskAfterSave.maxHelpers === 4,
  JSON.stringify(diskAfterSave.drive))
check('保存后状态同步：采纳宿主返回的配置（无未保存提示），状态显示已保存',
  findNumberField(savedTree.tree, dictionaries.zh.driveMinParallel)?.props?.value === 5 &&
  findSwitch(savedTree.tree, dictionaries.zh.driveSelfRecruit)?.props?.['aria-checked'] === 'true' &&
  findSwitch(savedTree.tree, dictionaries.zh.driveClaimTasks)?.props?.['aria-checked'] === 'false' &&
  !collectText(savedTree.tree).join(' ').includes(dictionaries.zh.dirty) &&
  findStatusNode(savedTree.tree)?.children?.join('') === dictionaries.zh['save.ok'] &&
  findStatusNode(savedTree.tree)?.props?.className?.includes('ok'),
  JSON.stringify({ status: collectText(findStatusNode(savedTree.tree) ?? {}).join(''), dirty: collectText(savedTree.tree).join(' ').includes(dictionaries.zh.dirty) }))
check('保存后预览 = 宿主 renderPolicy 新文本（由宿主返回，不是前端自行拼接）',
  previewText(savedTree.tree) === liveAfterSave.preview &&
  liveAfterSave.preview.includes('并行下限 4') &&
  liveAfterSave.preview.includes('并发上限 4') &&
  liveAfterSave.preview.includes('可自主再派活') &&
  !liveAfterSave.preview.includes('主动认领共享任务') &&
  previewText(savedTree.tree) !== summary.preview,
  JSON.stringify({ same: previewText(savedTree.tree) === liveAfterSave.preview, floorCapped: liveAfterSave.preview.includes('并行下限 4'), selfRecruit: liveAfterSave.preview.includes('可自主再派活'), claimAbsent: !liveAfterSave.preview.includes('主动认领共享任务'), differsOld: previewText(savedTree.tree) !== summary.preview }))

// ── Reset: restore factory defaults (drive back to on / 2 / on / on) and surface write failures ──
Object.assign(summary, structuredClone(liveAfterSave))
renderPanel() // start a fresh /summary read that carries the updated snapshot; the earlier pending read still carries the old one
await tick()
cur = renderPanel()
const resetButton = findButton(cur.tree, dictionaries.zh.reset)
check('重置前：面板仍显示已保存的 drive 值（5 / 再派活开 / 认领关）',
  findNumberField(cur.tree, dictionaries.zh.driveMinParallel)?.props?.value === 5 &&
  findSwitch(cur.tree, dictionaries.zh.driveClaimTasks)?.props?.['aria-checked'] === 'false',
  JSON.stringify({ min: findNumberField(cur.tree, dictionaries.zh.driveMinParallel)?.props?.value, self: findSwitch(cur.tree, dictionaries.zh.driveSelfRecruit)?.props?.['aria-checked'], claim: findSwitch(cur.tree, dictionaries.zh.driveClaimTasks)?.props?.['aria-checked'], summaryDrive: summary.config.drive }))
resetButton.props.onClick()
await tick()
const resetTree = renderPanel()
const liveAfterReset = JSON.parse((await call('GET', '/summary')).body)
const resetRequest = [...fetched].reverse().find(item => item.url === `${API_PREFIX}/reset` && item.method === 'POST')
const diskAfterReset = JSON.parse(fs.readFileSync(configPath, 'utf8'))
check('重置：POST /reset 后 drive 回到默认（enabled true / minParallel 2 / 两个子开关开），teams 与建队联动恢复默认',
  resetRequest !== undefined &&
  findSwitch(resetTree.tree, dictionaries.zh.driveOn)?.props?.['aria-checked'] === 'true' &&
  findNumberField(resetTree.tree, dictionaries.zh.driveMinParallel)?.props?.value === 2 &&
  findNumberField(resetTree.tree, dictionaries.zh.driveMinParallel)?.props?.disabled === false &&
  findSwitch(resetTree.tree, dictionaries.zh.driveSelfRecruit)?.props?.['aria-checked'] === 'true' &&
  findSwitch(resetTree.tree, dictionaries.zh.driveClaimTasks)?.props?.['aria-checked'] === 'true' &&
  !collectText(resetTree.tree).join(' ').includes(dictionaries.zh.teamsSessionNote) &&
  collectText(resetTree.tree).join(' ').includes(dictionaries.zh.planAutoTeamLocked) &&
  findNumberField(resetTree.tree, dictionaries.zh.planMinBlocks)?.props?.value === 2,
  JSON.stringify(diskAfterReset.drive))
check('重置：宿主配置与 config.json 回到默认，且不残留未保存提示',
  JSON.stringify(liveAfterReset.config.drive) === JSON.stringify({ enabled: true, minParallel: 2, selfRecruit: true, claimTasks: true }) &&
  JSON.stringify(diskAfterReset.drive) === JSON.stringify({ enabled: true, minParallel: 2, selfRecruit: true, claimTasks: true }) &&
  diskAfterReset.channels.teams === false &&
  !collectText(resetTree.tree).join(' ').includes(dictionaries.zh.dirty) &&
  findStatusNode(resetTree.tree)?.children?.join('') === dictionaries.zh['save.ok'])
check('重置后预览 = 宿主默认策略文本（含主动性协议）', previewText(resetTree.tree) === liveAfterReset.preview && liveAfterReset.preview.includes('主动性协议') && liveAfterReset.preview.includes('并行下限 2'))

Object.assign(summary, structuredClone(liveAfterReset))
renderPanel()
await tick()
cur = renderPanel()
forcedResetResponse = { ...structuredClone(liveAfterReset), writeError: 'simulated disk error' }
findButton(cur.tree, dictionaries.zh.reset).props.onClick()
await tick()
const resetWarnTree = renderPanel()
check('重置遇到写盘失败：显示警告而不是假装已落盘',
  findStatusNode(resetWarnTree.tree)?.children?.join('') === dictionaries.zh['save.warn'] &&
  findStatusNode(resetWarnTree.tree)?.props?.className?.includes('warn') &&
  !findStatusNode(resetWarnTree.tree)?.props?.className?.includes('ok'),
  JSON.stringify({ text: collectText(findStatusNode(resetWarnTree.tree) ?? {}).join(''), cls: findStatusNode(resetWarnTree.tree)?.props?.className }))
check('交互回归渲染次数有界（固定动作数下每次动作最多一次同步重渲染）', panelRenders > 0 && panelRenders <= 40, `panelRenders=${panelRenders}`)
await tick()

// ── Onboarding entry (settings.onboarding): the host mounts it in the narrow sidebar column ──
// This is the regression this suite exists to catch: that slot must carry a card of its own, never the panel.
summary.health.onboardingSeen = false
hooks = [] // a different component tree gets its own hook slots
let openedSection = ''
let completed = 0
const stepProps = { ...props, stepId: 'agent-dispatch', openSection: id => { openedSection = id }, complete: () => { completed += 1 } }

const stepLoading = renderOnce(onboarding.render, stepProps)
check('onboarding 步骤在事实未就绪时渲染 null（不占位、不挡路）', stepLoading.tree === null, JSON.stringify(stepLoading.tree))
await tick()
const stepCard = renderOnce(onboarding.render, stepProps)
const stepText = collectText(stepCard.tree).join(' ')
check('onboarding 渲染的是自成一体的卡片而非设置面板（ad_ob，不是 ad_root）',
  stepCard.tree?.props?.className === 'ad_ob' && !collectClasses(stepCard.tree).includes('ad_root'), String(stepCard.tree?.props?.className))
check('onboarding 卡片带标题与四步要点（复用字典，不另写一份文案）',
  stepText.includes(dictionaries.zh.obTitle) && ['guideS1', 'guideS2', 'guideS3', 'guideS4'].every(key => stepText.includes(dictionaries.zh[key])))
const stepButtons = findAll(stepCard.tree, node => node.type === 'button' && typeof node.props?.onClick === 'function')
check('onboarding 卡片给出「打开设置」与「暂时不用」两个出口', stepButtons.length === 2, `buttons=${stepButtons.length}`)
stepButtons[0]?.props?.onClick()
await tick()
check('「打开设置」把引导权交回宿主并跳到设置分区', openedSection === 'agent-dispatch' && completed === 1, `openSection=${openedSection} completed=${completed}`)
stepButtons[1]?.props?.onClick()
await tick()
check('「暂时不用」调 POST /config 记下「已看过」（重载后也不再冒出来）',
  fetched.some(item => item.url === `${API_PREFIX}/config` && item.method === 'POST'), JSON.stringify(fetched.slice(-2)))

hooks = []
summary.health.onboardingSeen = true // the "read" flag now comes back from the host fact
renderOnce(onboarding.render, stepProps)
await tick()
const stepSeen = renderOnce(onboarding.render, stepProps)
check('onboardingSeen=true 后侧栏卡片不再渲染', stepSeen.tree === null, JSON.stringify(stepSeen.tree))

// ── Summary ─────────────────────────────────────────────────────────────────────
fs.rmSync(home, { recursive: true, force: true })
const failed = results.filter(item => item.ok !== true)
console.log(`\n${results.length - failed.length} passed, ${failed.length} failed（浏览器半身冒烟）`)
if (failed.length > 0) {
  for (const item of failed) console.log(` - ${item.name}`)
  process.exit(1)
}
