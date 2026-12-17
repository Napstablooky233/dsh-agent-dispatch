/**
 * dsh-agent-dispatch unit self-test (host half).
 * No test framework: writes its own assert, outputs TAP-like ok/not ok, with a summary at the end.
 * Run: node scripts/selftest.mjs
 */

import { __test } from '../index.js'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

const { renderPolicy, buildRoster, sanitizeConfig, splitKey, normalizeHelperKey, providerList, DEFAULT_CONFIG, CONFIG_VERSION, CHANNELS, SEED_ROWS } = __test

let pass = 0
let fail = 0
const results = []

function assert(name, condition, detail = '') {
  if (condition) {
    pass++
    results.push(`ok ${pass} - ${name}`)
  } else {
    fail++
    results.push(`not ok ${pass + fail} - ${name}${detail ? `  # ${detail}` : ''}`)
  }
}

function eq(name, actual, expected, detail = '') {
  const same = JSON.stringify(actual) === JSON.stringify(expected)
  if (same) {
    pass++
    results.push(`ok ${pass} - ${name}`)
  } else {
    fail++
    results.push(`not ok ${pass + fail} - ${name}  # got ${JSON.stringify(actual)}, expected ${JSON.stringify(expected)}`)
  }
}

// ===== splitKey / normalizeHelperKey =====
{
  const { provider, model } = splitKey('our-free-model:big-pickle')
  eq('splitKey full key', { provider, model }, { provider: 'our-free-model', model: 'big-pickle' })
}
{
  const { provider, model } = splitKey('bare-model')
  eq('splitKey bare model (v1 compat)', { provider, model }, { provider: 'our-free-model', model: 'bare-model' })
}
{
  const { provider, model } = splitKey('provider:model:with:colons')
  eq('splitKey model with colon', { provider, model }, { provider: 'provider', model: 'model:with:colons' })
}
{
  const { provider, model } = splitKey('')
  eq('splitKey empty', { provider, model }, { provider: 'our-free-model', model: '' })
}
{
  const { provider, model } = splitKey('provider:')
  eq('splitKey empty model', { provider, model }, { provider: 'provider', model: '' })
}

// normalizeHelperKey
{
  const k = normalizeHelperKey('our-free-model:model', 'our-free-model', true)
  eq('normalizeHelperKey already valid', k, 'our-free-model:model')
}
{
  const k = normalizeHelperKey('bare-model', 'our-free-model', true)
  eq('normalizeHelperKey migrate bare', k, 'our-free-model:bare-model')
}
{
  const k = normalizeHelperKey('bad key', 'our-free-model', true)
  eq('normalizeHelperKey invalid drops', k, '')
}
{
  const k = normalizeHelperKey('provider:model:extra', 'our-free-model', true)
  eq('normalizeHelperKey too many colons invalid', k, '')
}
{
  const k = normalizeHelperKey('model-with:colon', 'our-free-model', false)
  eq('normalizeHelperKey keeps valid provider:model untouched when not migrating', k, 'model-with:colon')
}
{
  const k = normalizeHelperKey('bare-model', 'our-free-model', false)
  eq('normalizeHelperKey drops bare model when not migrating', k, '')
}

// ===== sanitizeConfig =====
{
  const cfg = sanitizeConfig({ unknownField: 123 }, DEFAULT_CONFIG)
  assert('sanitizeConfig drops unknown top-level field', !('unknownField' in cfg))
}
{
  const cfg = sanitizeConfig({ maxHelpers: 0 }, DEFAULT_CONFIG)
  eq('sanitizeConfig maxHelpers<1 clamps to fallback', cfg.maxHelpers, DEFAULT_CONFIG.maxHelpers)
}
{
  const cfg = sanitizeConfig({ maxHelpers: 9 }, DEFAULT_CONFIG)
  eq('sanitizeConfig maxHelpers>8 clamps to 8', cfg.maxHelpers, 8)
}
{
  const cfg = sanitizeConfig({ maxHelpers: 4 }, DEFAULT_CONFIG)
  eq('sanitizeConfig maxHelpers valid', cfg.maxHelpers, 4)
}
{
  const cfg = sanitizeConfig({ minSteps: 0 }, DEFAULT_CONFIG)
  eq('sanitizeConfig minSteps<1 clamps', cfg.minSteps, DEFAULT_CONFIG.minSteps)
}
{
  const cfg = sanitizeConfig({ minSteps: 25 }, DEFAULT_CONFIG)
  eq('sanitizeConfig minSteps>20 clamps', cfg.minSteps, 20)
}
{
  const cfg = sanitizeConfig({ minSteps: 7 }, DEFAULT_CONFIG)
  eq('sanitizeConfig minSteps valid', cfg.minSteps, 7)
}
{
  const cfg = sanitizeConfig({ mode: 'off' }, DEFAULT_CONFIG)
  eq('sanitizeConfig mode=off', cfg.mode, 'off')
}
{
  const cfg = sanitizeConfig({ mode: 'ask' }, DEFAULT_CONFIG)
  eq('sanitizeConfig mode=ask', cfg.mode, 'ask')
}
{
  const cfg = sanitizeConfig({ mode: 'proactive' }, DEFAULT_CONFIG)
  eq('sanitizeConfig mode=proactive', cfg.mode, 'proactive')
}
{
  const cfg = sanitizeConfig({ mode: 'auto' }, DEFAULT_CONFIG)
  eq('sanitizeConfig mode=auto', cfg.mode, 'auto')
}
{
  const cfg = sanitizeConfig({ mode: 'eager' }, DEFAULT_CONFIG)
  eq('sanitizeConfig unknown mode kept as previous', cfg.mode, DEFAULT_CONFIG.mode)
}
{
  const cfg = sanitizeConfig({ mode: 'invalid' }, DEFAULT_CONFIG)
  eq('sanitizeConfig mode invalid kept as previous', cfg.mode, DEFAULT_CONFIG.mode)
}
{
  const cfg = sanitizeConfig({ helpers: { 'our-free-model:model1': null } }, { ...DEFAULT_CONFIG, helpers: { 'our-free-model:model1': { enabled: true } } })
  assert('sanitizeConfig helpers value null removes', !('our-free-model:model1' in cfg.helpers))
}
{
  const longNotes = 'x'.repeat(3000)
  const cfg = sanitizeConfig({ notes: longNotes }, DEFAULT_CONFIG)
  assert('sanitizeConfig notes truncated to 2000', cfg.notes.length === 2000)
}
{
  const tail = '\uD83D\uDE00'
  const cfg = sanitizeConfig({ notes: 'x'.repeat(1999) + tail + 'y' }, DEFAULT_CONFIG)
  assert('sanitizeConfig notes never leaves a lone high surrogate', cfg.notes.length === 1999 && !/[\uD800-\uDBFF]$/.test(cfg.notes))
}
{
  const cfg = sanitizeConfig({ enabled: false }, DEFAULT_CONFIG)
  eq('sanitizeConfig enabled boolean', cfg.enabled, false)
}
{
  const cfg = sanitizeConfig({ onboarding: { seen: true } }, DEFAULT_CONFIG)
  eq('sanitizeConfig onboarding.seen', cfg.onboarding.seen, true)
}
{
  const cfg = sanitizeConfig({ onboarding: { seen: 'yes' } }, DEFAULT_CONFIG)
  eq('sanitizeConfig onboarding non-boolean', cfg.onboarding.seen, false)
}
{
  const previous = { ...DEFAULT_CONFIG, discover: { llm: true, siblings: false }, onboarding: { seen: true } }
  const cfg = sanitizeConfig({ discover: { llm: false }, onboarding: {} }, previous)
  eq('sanitizeConfig partial discover and onboarding patches preserve untouched fields', { discover: cfg.discover, onboarding: cfg.onboarding }, { discover: { llm: false, siblings: false }, onboarding: { seen: true } })
}
{
  const legacy = { ...DEFAULT_CONFIG, version: 1, helpers: {}, primary: 'old-model' }
  const cfg = sanitizeConfig({ helpers: { 'old-model': { enabled: true } }, primary: 'old-model' }, legacy)
  assert('sanitizeConfig v1 bare helper and primary keys migrate', cfg.helpers['our-free-model:old-model']?.enabled === true && cfg.primary === 'our-free-model:old-model' && cfg.version === CONFIG_VERSION)
}
{
  const cfg = sanitizeConfig({ helpers: { 'bare-v2': { enabled: true } } }, DEFAULT_CONFIG)
  assert('sanitizeConfig non-migrating save drops bare helper keys', cfg.helpers['bare-v2'] === undefined && cfg.helpers['our-free-model:bare-v2'] === undefined)
}

// ===== config v3 shape =====
{
  eq('CONFIG_VERSION is 4', CONFIG_VERSION, 4)
  eq('DEFAULT_CONFIG.mode is proactive', DEFAULT_CONFIG.mode, 'proactive')
  eq('DEFAULT_CONFIG.plan defaults', DEFAULT_CONFIG.plan, { enabled: true, minBlocks: 2, autoTeam: true })
  eq('DEFAULT_CONFIG.failover defaults', DEFAULT_CONFIG.failover, { enabled: true, waitSteps: 6, maxRetry: 1, fallback: 'main' })
  eq('DEFAULT_CONFIG.drive defaults', DEFAULT_CONFIG.drive, { enabled: true, minParallel: 2, selfRecruit: true, claimTasks: true })
  eq('DEFAULT_CONFIG.primary is a v3.1.0 catalog model', DEFAULT_CONFIG.primary, 'our-free-model:big-pickle')
  const v310 = ['big-pickle', 'mimo-v2.6-flash-free', 'deepseek-v4.1-flash-free', 'iceman-free', 'nemotron-3.5-super-vl-free', 'jev-1.13-free', 'nemotron-3.5-lightning-free', 'hy4-flash-free', 'subq-savant-1.4-free', 'muse-ember-1.1-free', 'flint-v1.1-free']
  assert('default helpers drop models retired from the v3.1.0 catalog', ['nemotron-3-ultra-free', 'space-bunny-free', 'ling-3.0-flash-fin-free', 'mimo-v2.5-free'].every(model => DEFAULT_CONFIG.helpers[`our-free-model:${model}`] === undefined))
  assert('default helpers enable every v3.1.0 catalog model', v310.every(model => DEFAULT_CONFIG.helpers[`our-free-model:${model}`]?.enabled === true) && Object.keys(DEFAULT_CONFIG.helpers).length === v310.length)
  assert('SEED_ROWS mirrors the v3.1.0 catalog', SEED_ROWS.length === v310.length && SEED_ROWS.every(row => row.provider === 'our-free-model' && v310.includes(row.model)) && v310.every(model => SEED_ROWS.filter(row => row.model === model).length === 1))
}

// ===== sanitizeConfig: plan / failover (v3) =====
{
  const cfg = sanitizeConfig({ plan: { enabled: false, minBlocks: 3, autoTeam: false } }, DEFAULT_CONFIG)
  eq('sanitizeConfig plan fields', cfg.plan, { enabled: false, minBlocks: 3, autoTeam: false })
}
{
  const cfg = sanitizeConfig({ plan: { minBlocks: 99 } }, DEFAULT_CONFIG)
  eq('sanitizeConfig plan.minBlocks clamps to 8', cfg.plan.minBlocks, 8)
}
{
  const cfg = sanitizeConfig({ plan: { minBlocks: 1 } }, DEFAULT_CONFIG)
  eq('sanitizeConfig plan.minBlocks clamps to 2', cfg.plan.minBlocks, 2)
}
{
  const cfg = sanitizeConfig({ plan: { enabled: 'yes', autoTeam: 1 } }, DEFAULT_CONFIG)
  eq('sanitizeConfig plan non-boolean booleans kept', { enabled: cfg.plan.enabled, autoTeam: cfg.plan.autoTeam }, { enabled: true, autoTeam: true })
}
{
  const cfg = sanitizeConfig({ plan: { unknown: 1 } }, DEFAULT_CONFIG)
  assert('sanitizeConfig plan drops unknown key', !('unknown' in cfg.plan))
}
{
  const cfg = sanitizeConfig({ plan: null }, DEFAULT_CONFIG)
  eq('sanitizeConfig plan null falls back to default', cfg.plan, DEFAULT_CONFIG.plan)
}
{
  const cfg = sanitizeConfig({}, { ...DEFAULT_CONFIG, plan: { enabled: false, minBlocks: 5, autoTeam: false } })
  eq('sanitizeConfig plan untouched when not patched', cfg.plan, { enabled: false, minBlocks: 5, autoTeam: false })
}
{
  const cfg = sanitizeConfig({ failover: { enabled: false, waitSteps: 20, maxRetry: 3, fallback: 'p1:m1' } }, DEFAULT_CONFIG)
  eq('sanitizeConfig failover fields', cfg.failover, { enabled: false, waitSteps: 20, maxRetry: 3, fallback: 'p1:m1' })
}
{
  const cfg = sanitizeConfig({ failover: { waitSteps: 999 } }, DEFAULT_CONFIG)
  eq('sanitizeConfig failover.waitSteps clamps to 50', cfg.failover.waitSteps, 50)
}
{
  const cfg = sanitizeConfig({ failover: { waitSteps: 0 } }, DEFAULT_CONFIG)
  eq('sanitizeConfig failover.waitSteps 0 falls back (no hot loop)', cfg.failover.waitSteps, DEFAULT_CONFIG.failover.waitSteps)
}
{
  const cfg = sanitizeConfig({ failover: { maxRetry: 0 } }, DEFAULT_CONFIG)
  eq('sanitizeConfig failover.maxRetry 0 is meaningful', cfg.failover.maxRetry, 0)
}
{
  const cfg = sanitizeConfig({ failover: { maxRetry: 9 } }, DEFAULT_CONFIG)
  eq('sanitizeConfig failover.maxRetry clamps to 3', cfg.failover.maxRetry, 3)
}
{
  const cfg = sanitizeConfig({ failover: { fallback: 'not a key' } }, DEFAULT_CONFIG)
  eq('sanitizeConfig failover.fallback invalid to main', cfg.failover.fallback, 'main')
}
{
  const cfg = sanitizeConfig({ failover: { fallback: '' } }, DEFAULT_CONFIG)
  eq('sanitizeConfig failover.fallback empty to main', cfg.failover.fallback, 'main')
}
{
  const cfg = sanitizeConfig({ failover: null }, DEFAULT_CONFIG)
  eq('sanitizeConfig failover null falls back to default', cfg.failover, DEFAULT_CONFIG.failover)
}
{
  const cfg = sanitizeConfig({}, { ...DEFAULT_CONFIG, failover: { enabled: false, waitSteps: 30, maxRetry: 2, fallback: 'x:y' } })
  eq('sanitizeConfig failover untouched when not patched', cfg.failover, { enabled: false, waitSteps: 30, maxRetry: 2, fallback: 'x:y' })
}
{
  const cfg = sanitizeConfig({ drive: { enabled: false, minParallel: 3, selfRecruit: false, claimTasks: false } }, DEFAULT_CONFIG)
  eq('sanitizeConfig drive fields', cfg.drive, { enabled: false, minParallel: 3, selfRecruit: false, claimTasks: false })
}
{
  const cfg = sanitizeConfig({ drive: { minParallel: 99 } }, DEFAULT_CONFIG)
  eq('sanitizeConfig drive.minParallel clamps to 8', cfg.drive.minParallel, 8)
}
{
  const cfg = sanitizeConfig({ drive: { minParallel: 0 } }, DEFAULT_CONFIG)
  eq('sanitizeConfig drive.minParallel 0 falls back', cfg.drive.minParallel, DEFAULT_CONFIG.drive.minParallel)
}
{
  const cfg = sanitizeConfig({ drive: { enabled: 'yes', selfRecruit: 1, claimTasks: 'no', unknown: 1 } }, DEFAULT_CONFIG)
  eq('sanitizeConfig drive keeps booleans only and drops unknown keys', { enabled: cfg.drive.enabled, selfRecruit: cfg.drive.selfRecruit, claimTasks: cfg.drive.claimTasks, unknown: 'unknown' in cfg.drive }, { enabled: true, selfRecruit: true, claimTasks: true, unknown: false })
}
{
  const cfg = sanitizeConfig({ drive: null }, DEFAULT_CONFIG)
  eq('sanitizeConfig drive null falls back to default', cfg.drive, DEFAULT_CONFIG.drive)
}
{
  const custom = { enabled: false, minParallel: 5, selfRecruit: false, claimTasks: false }
  const cfg = sanitizeConfig({}, { ...DEFAULT_CONFIG, drive: custom })
  eq('sanitizeConfig drive untouched when not patched', cfg.drive, custom)
}

// ===== buildRoster =====
{
  // Create a temporary directory
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-roster-test-'))
  
  try {
    // Write fake sibling plugin state files
    const peerDir = path.join(tmp, 'fake-lane')
    fs.mkdirSync(peerDir, { recursive: true })
    
    // Our-Free-model v3.x writes entries as objects carrying `id`.
    fs.writeFileSync(path.join(peerDir, 'catalog.json'), JSON.stringify({
      entries: [
        { id: 'model-a', context_length: 128000 },
        { id: 'model-b', context_length: 128000 },
        { id: 'model-c', context_length: 128000 }
      ]
    }), 'utf8')
    
    fs.writeFileSync(path.join(peerDir, 'availability.json'), JSON.stringify({
      at: Date.now(),
      results: {
        'model-a': { state: 'available', ttftMs: 1200, detail: 'fast lane' },
        'model-b': { state: 'region-blocked', ttftMs: 0, detail: 'geo' },
        'model-c': { state: 'unknown', ttftMs: 0, detail: '' }
      }
    }), 'utf8')
    
    fs.writeFileSync(path.join(peerDir, 'settings.json'), JSON.stringify({ enabled: true }), 'utf8')
    
    // Fake llmModels
    const fakeLlmModels = [
      { provider: 'llm-provider', id: 'llm-model-1', name: 'LLM Model 1' },
      { provider: 'llm-provider', id: 'llm-model-2', name: 'LLM Model 2' },
      { provider: 'our-free-model', id: 'big-pickle', name: 'Big Pickle' }
    ]
    
    const fakeConfig = {
      ...DEFAULT_CONFIG,
      peer: 'our-free-model',
      discover: { llm: true, siblings: true },
      helpers: {
        'our-free-model:big-pickle': { enabled: true },
        'our-free-model:deepseek-v4.1-flash-free': { enabled: true },
        'fake-lane:model-a': { enabled: true },
        'manual-provider:manual-model': { enabled: true }
      }
    }
    
    const roster = buildRoster({
      home: tmp,
      config: fakeConfig,
      llmModels: fakeLlmModels,
      llmError: ''
    })
    
    // Assert: three sources merged, the same provider:model is marked verified by the llm source
    const bigPickleRow = roster.rows.find(r => r.key === 'our-free-model:big-pickle')
    assert('buildRoster llm verified marks big-pickle', bigPickleRow?.verified === true)
    
    // Assert: availability source carries state and ttftMs
    const modelA = roster.rows.find(r => r.key === 'fake-lane:model-a')
    assert('buildRoster peer model-a has state available', modelA?.state === 'available')
    assert('buildRoster peer model-a has ttftMs', modelA?.ttftMs === 1200)
    assert('buildRoster peer model-a has detail', modelA?.detail === 'fast lane')
    
    const modelB = roster.rows.find(r => r.key === 'fake-lane:model-b')
    assert('buildRoster peer model-b region-blocked', modelB?.state === 'region-blocked')
    
    const modelC = roster.rows.find(r => r.key === 'fake-lane:model-c')
    assert('buildRoster peer model-c unknown', modelC?.state === 'unknown')
    assert('buildRoster peer probe is not host-verified', modelA?.verified === false && modelB?.verified === false && modelC?.verified === false)
    assert('buildRoster only llm enumeration marks rows verified', roster.rows.some(r => r.verified === true) && roster.rows.filter(r => r.verified === true).every(r => r.found.includes('llm')))
    
    // Assert: sources counts are correct
    assert('buildRoster sources.llm > 0', roster.sources.llm > 0)
    assert('buildRoster sources.peer > 0', roster.sources.peer > 0)
    assert('buildRoster sources.seed > 0', roster.sources.seed > 0)
    assert('buildRoster sources.manual > 0', roster.sources.manual > 0)
    
    // Assert: returned rows are stably sorted (available and fast ones first)
    const availableRows = roster.rows.filter(r => r.state === 'available')
    let sorted = true
    for (let i = 1; i < availableRows.length; i++) {
      if (availableRows[i - 1].ttftMs > availableRows[i].ttftMs) {
        sorted = false
        break
      }
    }
    assert('buildRoster available rows sorted by ttftMs asc', sorted)
    
    // Assert: peers summary is correct
    assert('buildRoster peers array length', roster.peers.length === 1)
    assert('buildRoster peer name', roster.peers[0]?.name === 'fake-lane')
    assert('buildRoster peer models count', roster.peers[0]?.models === 3)
    assert('buildRoster peer enabled', roster.peers[0]?.enabled === true)
    
    // Assert: llmError is exposed
    assert('buildRoster llmError field exists', 'llmError' in roster)
    eq('buildRoster llmError empty', roster.llmError, '')
    
  } finally {
    // Clean up the temporary directory
    fs.rmSync(tmp, { recursive: true, force: true })
  }
}

// Test buildRoster with older catalog shapes and a probe-only peer
{
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-roster-test-'))
  try {
    const stringPeer = path.join(tmp, 'string-lane')
    fs.mkdirSync(stringPeer, { recursive: true })
    fs.writeFileSync(path.join(stringPeer, 'catalog.json'), JSON.stringify({ entries: ['legacy-model'] }), 'utf8')
    fs.writeFileSync(path.join(stringPeer, 'availability.json'), JSON.stringify({
      at: Date.now(),
      results: { 'legacy-model': { state: 'available', ttftMs: 900 } }
    }), 'utf8')

    const probeOnly = path.join(tmp, 'probe-only')
    fs.mkdirSync(probeOnly, { recursive: true })
    fs.writeFileSync(path.join(probeOnly, 'availability.json'), JSON.stringify({
      at: Date.now(),
      results: { 'probe-model': { state: 'throttled', latencyMs: 300 } }
    }), 'utf8')

    const roster = buildRoster({
      home: tmp,
      config: { ...DEFAULT_CONFIG, discover: { llm: false, siblings: true }, helpers: {} },
      llmModels: []
    })

    const legacy = roster.rows.find(r => r.key === 'string-lane:legacy-model')
    assert('buildRoster accepts a string-entry catalog', legacy?.state === 'available' && legacy?.ttftMs === 900)
    assert('buildRoster counts string catalog models', roster.peers.find(p => p.name === 'string-lane')?.models === 1)

    const probed = roster.rows.find(r => r.key === 'probe-only:probe-model')
    assert('buildRoster falls back to probe keys when the catalog is absent', probed?.state === 'throttled')
    assert('buildRoster keeps latencyMs out of ttftMs', probed?.ttftMs === 0)
    assert('buildRoster counts probe-only models', roster.peers.find(p => p.name === 'probe-only')?.models === 1)

    const hidden = buildRoster({
      home: tmp,
      config: { ...DEFAULT_CONFIG, discover: { llm: false, siblings: true }, helpers: {} },
      llmModels: [{ provider: 'llm-provider', id: 'hidden-model', name: 'Hidden' }]
    })
    assert('buildRoster discover.llm=false skips cached llm enumeration', !hidden.rows.some(r => r.key === 'llm-provider:hidden-model') && hidden.sources.llm === 0 && hidden.live === false)

    const shown = buildRoster({
      home: tmp,
      config: { ...DEFAULT_CONFIG, discover: { llm: true, siblings: false }, helpers: {} },
      llmModels: [{ provider: 'llm-provider', id: 'hidden-model', name: 'Hidden' }]
    })
    assert('buildRoster discover.llm=true still enumerates and verifies', shown.rows.find(r => r.key === 'llm-provider:hidden-model')?.verified === true && shown.sources.llm === 1 && shown.live === true)
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true })
  }
}

// Test buildRoster with llmError
{
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-roster-test-'))
  try {
    const fakeConfig = { ...DEFAULT_CONFIG, peer: 'test-peer', discover: { llm: true, siblings: false }, helpers: {} }
    const roster = buildRoster({
      home: tmp,
      config: fakeConfig,
      llmModels: [],
      llmError: 'connection refused'
    })
    eq('buildRoster llmError passed through', roster.llmError, 'connection refused')
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true })
  }
}

// ===== renderPolicy =====
{
  const fakeRoster = {
    rows: [
      { key: 'p1:m1', provider: 'p1', model: 'm1', state: 'available', ttftMs: 1000, verified: true, found: ['llm'], source: 'llm', detail: '' },
      { key: 'p2:m2', provider: 'p2', model: 'm2', state: 'region-blocked', ttftMs: 0, verified: false, found: ['peer'], source: 'peer', detail: 'geo' },
      { key: 'p3:m3', provider: 'p3', model: 'm3', state: 'unavailable', ttftMs: 0, verified: false, found: ['seed'], source: 'seed', detail: '' }
    ],
    peers: [],
    sources: { llm: 1, peer: 1, manual: 0, seed: 1 },
    scannedAt: Date.now(),
    llmError: '',
    defaultProvider: 'our-free-model',
    measured: true,
    live: true
  }
  
  // mode off
  const offConfig = { ...DEFAULT_CONFIG, enabled: false, mode: 'off' }
  const offText = renderPolicy(offConfig, fakeRoster)
  assert('renderPolicy mode=off contains explicit no-dispatch', offText.includes('不派活给任何其他 agent'))
  assert('renderPolicy mode=off mentions workflow', offText.includes('workflow'))
  assert('renderPolicy mode=off mentions subagent', offText.includes('subagent'))
  assert('renderPolicy mode=off mentions Agent Teams', offText.includes('Agent Teams'))
  assert('renderPolicy mode=off mentions Agency 专家', offText.includes('Agency 专家'))
  
  // mode ask
  const askConfig = { ...DEFAULT_CONFIG, enabled: true, mode: 'ask', helpers: { 'p1:m1': { enabled: true } }, channels: { workflow: true, subagent: true, experts: false, teams: false }, maxHelpers: 4, minSteps: 3, longTaskOnly: true, notes: 'test note', primary: 'p1:m1' }
  const askText = renderPolicy(askConfig, fakeRoster)
  assert('renderPolicy mode=ask shows 先问我', askText.includes('模式：先问我'))
  assert('renderPolicy every mode states the proactive stance', askText.includes('默认姿态：主动分工，不等用户点名'))
  assert('renderPolicy armed only lists checked', askText.includes('p1:m1'))
  assert('renderPolicy unarmed not listed', !askText.includes('p2:m2'))
  // Rows that are checked but in a bad state: get a warning + the "don't use" callout
  const blockedConfig = { ...askConfig, helpers: { 'p1:m1': { enabled: true }, 'p2:m2': { enabled: true }, 'p3:m3': { enabled: true } } }
  const blockedText = renderPolicy(blockedConfig, fakeRoster)
  assert('renderPolicy 勾了但地区受限的行会带警示', blockedText.includes('p2:m2') && blockedText.includes('地区受限'))
  assert('renderPolicy 勾了但不可用的行会带警示', blockedText.includes('p3:m3') && blockedText.includes('暂不可用') && blockedText.includes('标了地区受限/不可用的别用'))
  assert('renderPolicy maxHelpers appears', askText.includes('最多同时派 4'))
  assert('renderPolicy minSteps appears', askText.includes('超过 3 步'))
  assert('renderPolicy longTaskOnly appears', askText.includes('短任务不要派'))
  assert('renderPolicy notes appears', askText.includes('用户附加要求：test note'))
  assert('renderPolicy ask mode sentence', askText.includes('先问我模式：把你扫出来的分工方案') && askText.includes('不要退回成「要不要派帮手」这种空问题'))
  assert('renderPolicy division sentence', askText.includes('简单的活优先派出去，难的活自己做'))
  assert('renderPolicy unchecked channel forbidden', askText.includes('Agent Teams 本轮未授权'))
  assert('renderPolicy unchecked experts forbidden', askText.includes('Agency 专家本轮未授权'))
  
  // primary fallback when primary not in armed
  const fallbackConfig = { ...askConfig, primary: 'p999:notexist' }
  const fallbackText = renderPolicy(fallbackConfig, fakeRoster)
  assert('renderPolicy primary fallback', fallbackText.includes('p1:m1') && fallbackText.includes('★默认'))
  
  // mode auto
  const autoConfig = { ...askConfig, mode: 'auto' }
  const autoText = renderPolicy(autoConfig, fakeRoster)
  assert('renderPolicy mode=auto shows 直接派', autoText.includes('模式：直接派'))
  assert('renderPolicy auto mode sentence', autoText.includes('直接派模式：满足上面的条件就直接派'))

  // mode proactive: the factory default — scan on its own, dispatch the cheap blocks, ask before the rest
  const proactiveConfig = { ...askConfig, mode: 'proactive' }
  const proactiveText = renderPolicy(proactiveConfig, fakeRoster)
  assert('renderPolicy mode=proactive shows 主动派', proactiveText.includes('模式：主动派'))
  assert('renderPolicy proactive stance line', proactiveText.includes('默认姿态：主动分工，不等用户点名') && proactiveText.includes('每轮开工第一件事'))
  assert('renderPolicy proactive dispatches low-risk work with a notice', proactiveText.includes('低风险机械活') && proactiveText.includes('一边派一边一句话报备'))
  assert('renderPolicy proactive names the high-cost boundary', proactiveText.includes('高成本动作先问一句再动手') && proactiveText.includes('建 Agent Teams') && proactiveText.includes('非免费车道'))
  assert('renderPolicy proactive parallel threshold derives from maxHelpers', proactiveText.includes('一次铺开超过 3 个帮手'))
  assert('renderPolicy anti-pattern rule appears in every active mode', proactiveText.includes('反模式（别再犯）') && askText.includes('反模式（别再犯）') && autoText.includes('反模式（别再犯）'))
  assert('renderPolicy anti-pattern bans asking the empty question back', proactiveText.includes('把「要不要派帮手」当问题问回去'))
  assert('renderPolicy ask mode does not claim to dispatch on its own', !askText.includes('一边派一边一句话报备'))

  // ── v3: pre-flight estimate ──
  assert('renderPolicy plan block appears', askText.includes('动工前预估（每轮开工的第一件事'))
  assert('renderPolicy plan dispatches per qualifying block', askText.includes('对一个块三问都是「是」→ 值得派') && askText.includes('不要先累计执行步数'))
  assert('renderPolicy dispatches before deep reading', proactiveText.includes('先分工再深挖') && proactiveText.includes('单块也值得派'))
  assert('renderPolicy requires actual dispatch not just a proposal', proactiveText.includes('实际调用派活工具') && !askText.includes('实际调用派活工具'))
  assert('renderPolicy plan three questions', askText.includes('三问：逐块判断能否独立交付'))
  assert('renderPolicy plan dispatch signals', askText.includes('顺手就该派的信号') && askText.includes('要读多份文件或查多个来源'))
  assert('renderPolicy plan worth-dispatching line', askText.includes('对一个块三问都是「是」→ 值得派'))
  assert('renderPolicy plan one-sentence rule', askText.includes('预估只占一句话'))
  assert('renderPolicy plan teams not armed', askText.includes('本轮 Agent Teams 未授权') && askText.includes('不要创建队友或共享任务'))
  assert('renderPolicy teams block hidden when not armed', !askText.includes('Agent Teams 协作（新版本 DSH'))

  const teamsConfig = { ...askConfig, channels: { ...askConfig.channels, teams: true } }
  const teamsText = renderPolicy(teamsConfig, fakeRoster)
  assert('renderPolicy teams auto-team create line', teamsText.includes('按模式用 subagent 创建队友并建共享任务'))
  assert('renderPolicy teams auto-team keeps ask-first in ask mode', teamsText.includes('建队属于高成本动作，先问我模式下先问用户一句再动手'))
  assert('renderPolicy teams armed lifts the forbidden line', !teamsText.includes('Agent Teams 本轮未授权'))
  assert('renderPolicy teams block explains session switch and crew tools', teamsText.includes('Agent Teams 协作（新版本 DSH') && teamsText.includes('智能体团队协作') && teamsText.includes('team_task_create / team_task_list') && teamsText.includes('subagent({ name, description, prompt })'))
  assert('renderPolicy teams block warns board changes do not wake members', teamsText.includes('任务板变动不会唤醒空闲队友') && teamsText.includes('send_message({ agent, message })'))
  assert('renderPolicy teams observe uses task board', teamsText.includes('team_task_list / list_agents 看它是否还在动'))
  assert('renderPolicy teams handover uses interrupt + reassign', teamsText.includes('先 interrupt_agent 中断卡住的那个') && teamsText.includes("action: 'reassign', owner: '<新队友名>'") && teamsText.includes('把活改派过去') && teamsText.includes('最后 send_message 通知它接活'))
  assert('renderPolicy teams handover names new route tools', teamsText.includes('list_subagent_models') && teamsText.includes('provider/model 重开 subagent'))
  assert('renderPolicy teams armed turns on helper self-claim', teamsText.includes('主动认领共享任务') && teamsText.includes("action: 'claim'"))
  const teamsProactiveText = renderPolicy({ ...teamsConfig, mode: 'proactive' }, fakeRoster)
  assert('renderPolicy teams keeps ask-first in proactive mode', teamsProactiveText.includes('建队属于高成本动作，主动派模式下先问用户一句再动手'))
  const teamsAutoText = renderPolicy({ ...teamsConfig, mode: 'auto' }, fakeRoster)
  assert('renderPolicy teams auto mode drops ask-first caveat', !teamsAutoText.includes('先问用户一句再动手'))

  const lockedText = renderPolicy({ ...teamsConfig, plan: { ...DEFAULT_CONFIG.plan, autoTeam: false } }, fakeRoster)
  assert('renderPolicy autoTeam off keeps explicit-request rule', lockedText.includes('仍需用户明确要求才组建团队'))
  assert('renderPolicy autoTeam off drops create line', !lockedText.includes('按模式用 subagent 创建队友并建共享任务'))

  const planOffText = renderPolicy({ ...askConfig, plan: { ...DEFAULT_CONFIG.plan, enabled: false } }, fakeRoster)
  assert('renderPolicy plan off one-liner', planOffText.includes('动工前预估本轮未开启'))
  assert('renderPolicy plan off drops questions', !planOffText.includes('三问：这份活'))
  assert('renderPolicy plan off drops team line', !planOffText.includes('拆出 ≥'))

  // ── v3: stall failover ──
  assert('renderPolicy failover block appears', askText.includes('卡住就换人（本轮要求）'))
  assert('renderPolicy failover waitSteps value', askText.includes('你已经推进/等待了 6 步'))
  assert('renderPolicy failover observe without teams', askText.includes('list_agents 看它是否还在动'))
  assert('renderPolicy failover subagent handover', askText.includes('interrupt_agent 掐掉卡住的'))
  assert('renderPolicy failover handover without subagent', (() => {
    const text = renderPolicy({ ...askConfig, channels: { ...askConfig.channels, subagent: false } }, fakeRoster)
    return text.includes('换一个已勾选的帮手把这块活重开')
  })())
  assert('renderPolicy failover retry count', askText.includes('同一个活最多改派 1 次'))
  assert('renderPolicy failover switches the model before the member', askText.includes('换人先换模型') && askText.includes('同一个模型换个成员没有意义'))
  assert('renderPolicy helper list is a probe snapshot, not an admission gate', askText.includes('这只是探测快照') && askText.includes('不代表模型没有被弃用或限流'))
  assert('renderPolicy failover main fallback', askText.includes('你（主 agent）自己接手做完，不要再外派'))
  assert('renderPolicy failover carries constraints over', askText.includes('别让接手方从零重来'))
  assert('renderPolicy failover no idle waiting', askText.includes('等待期间不要整轮空转'))
  assert('renderPolicy failover named fallback', renderPolicy({ ...askConfig, failover: { ...DEFAULT_CONFIG.failover, fallback: 'p1:m1' } }, fakeRoster).includes('交给 p1:m1 收尾'))

  const noRetryText = renderPolicy({ ...askConfig, failover: { ...DEFAULT_CONFIG.failover, maxRetry: 0 } }, fakeRoster)
  assert('renderPolicy failover maxRetry 0 line', noRetryText.includes('本轮不重试，一次没成直接走兜底'))
  assert('renderPolicy failover maxRetry 0 drops count', !noRetryText.includes('同一个活最多改派'))
  assert('renderPolicy failover maxRetry 0 keeps fallback', noRetryText.includes('走兜底：你（主 agent）自己接手做完'))

  const noFailoverText = renderPolicy({ ...askConfig, failover: { ...DEFAULT_CONFIG.failover, enabled: false } }, fakeRoster)
  assert('renderPolicy failover off one-liner', noFailoverText.includes('超时改派本轮未开启'))
  assert('renderPolicy failover off drops block', !noFailoverText.includes('卡住就换人'))

  // off mode suppresses both new blocks, and still keeps the numbered dispatch rules
  assert('renderPolicy mode=off has no plan block', !offText.includes('动工前预估'))
  assert('renderPolicy mode=off has no failover block', !offText.includes('卡住就换人'))
  const askRuleNumbers = askText.split('派活规则：')[1].match(/^\d+\./gm) ?? []
  eq('renderPolicy dispatch rules stay numbered 1..10', askRuleNumbers.length, 10)

  // ── v4: initiative protocol ──
  assert('renderPolicy drive block appears by default', askText.includes('主动性协议（对主 agent 的加力') && askText.includes('派活 prompt 模板'))
  assert('renderPolicy drive pushes dispatch first', askText.includes('先派后读') && askText.includes('默认倾向是「派」'))
  assert('renderPolicy drive parallel floor derives from minParallel', askText.includes('至少 2 块') && askText.includes('并行下限 2') && askText.includes('并发上限 4'))
  assert('renderPolicy drive floor capped by maxHelpers', (() => {
    const text = renderPolicy({ ...askConfig, drive: { ...DEFAULT_CONFIG.drive, minParallel: 8 } }, fakeRoster)
    return text.includes('至少 4 块')
  })())
  assert('renderPolicy drive floor can be 1', renderPolicy({ ...askConfig, drive: { ...DEFAULT_CONFIG.drive, minParallel: 1 } }, fakeRoster).includes('至少 1 块'))
  assert('renderPolicy drive charter covers the helper', askText.includes('子智能体主动性') && askText.includes('接手就负责到底') && askText.includes('自己验收') && askText.includes('可自主再派活') && askText.includes('卡住先换路'))
  assert('renderPolicy drive does not grant self-claim outside teams', !askText.includes('主动认领共享任务：轮到你推进时'))
  assert('renderPolicy helper prompt includes initiative charter', askText.includes('主动性授权'))
  const noDriveText = renderPolicy({ ...askConfig, drive: { ...DEFAULT_CONFIG.drive, enabled: false } }, fakeRoster)
  assert('renderPolicy drive off drops both halves', !noDriveText.includes('主动性协议（对主 agent 的加力') && !noDriveText.includes('子智能体主动性') && noDriveText.includes('派活规则：'))
  const noRecruitText = renderPolicy({ ...askConfig, drive: { ...DEFAULT_CONFIG.drive, selfRecruit: false } }, fakeRoster)
  assert('renderPolicy selfRecruit off forbids nested dispatch', noRecruitText.includes('不要外派') && !noRecruitText.includes('可自主再派活'))
  const noClaimText = renderPolicy({ ...teamsConfig, drive: { ...DEFAULT_CONFIG.drive, claimTasks: false } }, fakeRoster)
  assert('renderPolicy claimTasks off drops every self-claim instruction', noClaimText.includes('Agent Teams 协作') && !noClaimText.includes('主动认领共享任务：轮到你推进时') && !noClaimText.includes("action: 'claim'") && !noClaimText.includes('队友主动性'))

  const noChannelConfig = { ...askConfig, channels: { workflow: false, subagent: false, experts: false, teams: false }, drive: { ...DEFAULT_CONFIG.drive, enabled: true } }
  const noChannelText = renderPolicy(noChannelConfig, fakeRoster)
  assert('renderPolicy no channels degrades drive instead of pushing dispatch', noChannelText.includes('当前没有勾选任何帮手通道') && noChannelText.includes('主动性协议本轮不适用') && !noChannelText.includes('先派后读') && !noChannelText.includes('默认倾向是「派」') && !noChannelText.includes('首轮并行有下限') && !noChannelText.includes('实际派出去') && !noChannelText.includes('子智能体主动性') && noChannelText.includes('派活规则：'))
  assert('renderPolicy no channels degrades base stance, mode rule and dispatch rules', noChannelText.includes('分工原则（仅作了解，本轮无通道不启用）') && noChannelText.includes('本轮没有勾选任何帮手通道：不调用 workflow、subagent、Agent Teams 或 Agency 专家') && !noChannelText.includes('低风险机械活') && !noChannelText.includes('先问我模式：把你扫出来的分工方案') && !noChannelText.includes('默认派给免费帮手') && !noChannelText.includes('省 token 的机理') && !noChannelText.includes('简单的活优先派出去'))
  assert('renderPolicy no channels hides roster, call shapes, plan and failover instructions', noChannelText.includes('不列帮手模型与调用形参') && noChannelText.includes('动工前预估本轮不适用') && noChannelText.includes('超时改派本轮不适用') && !noChannelText.includes('勾选可用的帮手模型') && !noChannelText.includes('调用形参：{') && !noChannelText.includes('动工前预估（') && !noChannelText.includes('顺手就该派的信号') && !noChannelText.includes('派出去的那段时间') && !noChannelText.includes('用上面已勾选的通道并行') && !noChannelText.includes('卡住就换人（本轮要求）') && !noChannelText.includes('改派时把已确认的约束') && !noChannelText.includes('等待期间不要整轮空转'))
  const noChannelPlanOffText = renderPolicy({ ...noChannelConfig, plan: { ...DEFAULT_CONFIG.plan, enabled: false }, failover: { ...DEFAULT_CONFIG.failover, enabled: false } }, fakeRoster)
  assert('renderPolicy no channels plan and failover stay neutral when toggles are off', noChannelPlanOffText.includes('动工前预估本轮不适用') && noChannelPlanOffText.includes('超时改派本轮不适用') && !noChannelPlanOffText.includes('自行判断即可') && !noChannelPlanOffText.includes('不要改派'))
  const noChannelAutoText = renderPolicy({ ...noChannelConfig, mode: 'auto' }, fakeRoster)
  assert('renderPolicy no channels drive degradation holds in every active mode', noChannelAutoText.includes('主动性协议本轮不适用') && !noChannelAutoText.includes('先派后读') && !noChannelAutoText.includes('默认倾向是「派」') && !noChannelAutoText.includes('直接派模式：满足上面的条件就直接派'))
  const noChannelProactiveText = renderPolicy({ ...noChannelConfig, mode: 'proactive' }, fakeRoster)
  assert('renderPolicy no channels proactive label never tells the lead to dispatch', noChannelProactiveText.includes('模式：主动派') && noChannelProactiveText.includes('主动性协议本轮不适用') && !noChannelProactiveText.includes('低风险机械活') && !noChannelProactiveText.includes('先派后读'))

  const teamsNoDriveText = renderPolicy({ ...teamsConfig, drive: { ...DEFAULT_CONFIG.drive, enabled: false } }, fakeRoster)
  assert('renderPolicy drive off suppresses teams self-claim and helper charter', teamsNoDriveText.includes('Agent Teams 协作') && !teamsNoDriveText.includes('主动认领共享任务') && !teamsNoDriveText.includes("action: 'claim'") && !teamsNoDriveText.includes('队友主动性') && !teamsNoDriveText.includes('子智能体主动性') && teamsNoDriveText.includes("action: 'reassign'"))

  assert('renderPolicy ask mode routes drive dispatch through user consent', askText.includes('先按先问我模式') && askText.includes('取得用户同意后再实际发起派活') && !askText.includes('能拆出合格块就实际发起派活'))
  assert('renderPolicy proactive mode keeps direct drive wording', proactiveText.includes('能拆出合格块就实际发起派活') && !proactiveText.includes('先按先问我模式'))

  const floorText = renderPolicy({ ...askConfig, mode: 'auto', drive: { ...DEFAULT_CONFIG.drive, minParallel: 2 } }, fakeRoster)
  assert('renderPolicy parallel floor explains the N below floor case', floorText.includes('至少 2 块（N 不足 2 块时就 N 块全部发出，否则至少 2 块——也就是取 N、并行下限 2、并发上限 4 与当前模式成本边界的最小值'))

  const expertsOnlyText = renderPolicy({ ...askConfig, channels: { workflow: false, subagent: false, experts: true, teams: false } }, fakeRoster)
  assert('renderPolicy drive hints follow enabled channels', expertsOnlyText.includes('实际派出去（summon_expert / summon_experts）') && !expertsOnlyText.includes('subagent / workflow 帮手调用') && expertsOnlyText.includes('experts 就召唤多个专家') && !expertsOnlyText.includes('workflow 就在脚本里一次扇出'))

  const dirtyConfig = { ...askConfig, maxHelpers: 'abc', minSteps: NaN, plan: { ...DEFAULT_CONFIG.plan, minBlocks: 2.9 }, failover: { ...DEFAULT_CONFIG.failover, waitSteps: NaN, maxRetry: 1.9 }, drive: { ...DEFAULT_CONFIG.drive, minParallel: NaN } }
  const dirtyText = renderPolicy(dirtyConfig, fakeRoster)
  assert('renderPolicy unsanitized numbers never render NaN or floats', !dirtyText.includes('NaN') && !dirtyText.includes('undefined') && dirtyText.includes('最多同时派 4 个帮手') && dirtyText.includes('超过 3 步') && dirtyText.includes('拆出 ≥ 2 块') && dirtyText.includes('你已经推进/等待了 6 步') && dirtyText.includes('同一个活最多改派 1 次') && dirtyText.includes('至少 2 块') && dirtyText.includes('并行下限 2') && dirtyText.includes('并发上限 4'))
  const dirtyProactiveText = renderPolicy({ ...askConfig, mode: 'proactive', maxHelpers: NaN }, fakeRoster)
  assert('renderPolicy proactive threshold survives invalid maxHelpers', dirtyProactiveText.includes('一次铺开超过 3 个帮手') && !dirtyProactiveText.includes('NaN'))
  const highText = renderPolicy({ ...askConfig, mode: 'auto', maxHelpers: 100, drive: { ...DEFAULT_CONFIG.drive, minParallel: 99 } }, fakeRoster)
  assert('renderPolicy clamps oversized maxHelpers and minParallel', highText.includes('最多同时派 8 个帮手') && highText.includes('至少 8 块') && highText.includes('并行下限 8') && highText.includes('并发上限 8'))
  assert('renderPolicy invalid failover fallback reads as main', renderPolicy({ ...askConfig, failover: { ...DEFAULT_CONFIG.failover, fallback: 'not a key' } }, fakeRoster).includes('你（主 agent）自己接手做完，不要再外派'))
}

// ===== providerList =====
{
  const fakeRoster = {
    rows: [
      { key: 'p1:m1', provider: 'p1', model: 'm1', ttftMs: 100, verified: true },
      { key: 'p1:m2', provider: 'p1', model: 'm2', ttftMs: 200, verified: false },
      { key: 'p2:m1', provider: 'p2', model: 'm1', ttftMs: 0, verified: false }
    ],
    defaultProvider: 'p1',
    measured: true,
    live: true
  }
  const llmCatalog = { providers: ['p1', 'p3'], models: [] }
  const list = providerList(fakeRoster, llmCatalog)
  assert('providerList includes registered providers', list.some(p => p.id === 'p1' && p.registered === true))
  assert('providerList includes default provider even if not registered', list.some(p => p.id === 'p1'))
  assert('providerList counts models', list.find(p => p.id === 'p1')?.models === 2)
  assert('providerList counts measured', list.find(p => p.id === 'p1')?.measured === 2)
  assert('providerList sorts registered first', list[0].registered === true)
}

// ===== Summary =====
results.push(`\n# ${pass} passed, ${fail} failed`)
if (fail > 0) {
  process.exitCode = 1
}
console.log(results.join('\n'))
