import { expect, mock, test } from 'claude-code/testing'

import { estimateRun, estimateTask, leftText, taskKey, fmtDur, foldJournal, journalLaunches, parseDur, parseLogLine, parseNotices, scriptMeta, summarize } from '../hooks/register'
import type { AgentRow, TaskView } from '../types'

const PANE = {
  plugin: 'progress',
  component: 'Pane',
  requestId: 'progress-live',
  props: { title: 'Tasks & progress', isFocused: false, bodyColumns: 60, placement: 'dock', scroll: { offset: 0, bodyRows: 30 }, view: {} },
} as const

const view = (over: Partial<TaskView>): TaskView => ({
  id: 'wf:wf_1', kind: 'workflow', title: 'kiln-wave-2', status: 'running', pct: 40,
  detail: 'Phase Build (1/2) · 2/5 agents done', elapsedMs: 600_000, leftMs: 900_000, leftSource: 'estimate',
  agents: [], lastLine: null, updatedAt: 0, ...over,
})

test('durations format and parse', async () => {
  expect(fmtDur(45_000)).toBe('45s')
  expect(fmtDur(195_000)).toBe('3m 15s')
  expect(fmtDur(3_900_000)).toBe('1h 05m')
  expect(parseDur('~3m 15s left')).toBe(195_000)
  expect(parseDur('took 1h 05m')).toBe(3_900_000)
  expect(parseDur('no time here')).toBe(null)
})

test('progress.sh lines parse', async () => {
  const p = parseLogLine('⏳ [▓▓▓▓░░░░░░] 40% · step 2/5 · pull qwen3:8b · 2m 10s elapsed · ~3m 15s left')
  expect(p?.status).toBe('running')
  expect(p?.pct).toBe(40)
  expect(p?.step).toBe('2/5')
  expect(p?.label).toBe('pull qwen3:8b')
  expect(p?.leftMs).toBe(195_000)
  expect(parseLogLine('✅ benchmark done')?.status).toBe('done')
  expect(parseLogLine('❌ EXIT pull failed')?.status).toBe('failed')
  expect(parseLogLine('plain output')).toBe(null)
})

test('journal folds resumes into one entry per key', async () => {
  const j = [
    '{"type":"launched"}',
    '{"type":"started","key":"k1","agentId":"a1","label":"fix:web","phase":"Fix"}',
    '{"type":"started","key":"k1","agentId":"a2","label":"fix:web","phase":"Fix"}',
    '{"type":"started","key":"k2","agentId":"b1","label":"fix:cli","phase":"Fix"}',
    '{"type":"result","key":"k2","agentId":"b1","result":{}}',
  ].join('\n')
  const keys = foldJournal(j)
  expect(keys.length).toBe(2)
  expect(keys.find(k => k.key === 'k1')?.startedAgentId).toBe('a2')
  expect(keys.find(k => k.key === 'k2')?.resultAgentId).toBe('b1')
})

test('script meta gives name and phases', async () => {
  const src = "export const meta = {\n name: 'kiln-wave-2',\n description: 'x',\n phases: [\n { title: 'Build', detail: 'a' },\n { title: 'Review' },\n ],\n}\nconst X = 1"
  expect(scriptMeta(src)).toEqual({ name: 'kiln-wave-2', phases: ['Build', 'Review'] })
})

test('estimate uses finished agents and counts unstarted phases', async () => {
  const now = 100 * 60_000
  const agents: AgentRow[] = [
    { label: 'build:a', phase: 'Build', status: 'done', startedAt: 0, endedAt: 20 * 60_000, lastActivity: null },
    { label: 'build:b', phase: 'Build', status: 'running', startedAt: now - 15 * 60_000, endedAt: null, lastActivity: now },
  ]
  const est = estimateRun(agents, ['Build', 'Review'], { Review: 10 * 60_000 }, now)
  // build:b ≈ 20m typical - 15m elapsed = 5m, then Review ≈ 10m from history
  expect(est.leftMs).toBe(15 * 60_000)
  expect(est.unstartedPhases).toBe(1)
  expect(est.pct).toBe(25) // 1 done of 2 known + 2 expected review agents
  const unknown = estimateRun([{ ...agents[1] as AgentRow }], ['Build'], {}, now)
  expect(unknown.leftMs).toBe(null)
})

test('summary names the longest wait', async () => {
  const s = summarize([view({}), view({ id: 'log:x', kind: 'log', title: 'pull', leftMs: 60_000, leftSource: 'log' })])
  expect(s.startsWith('2 running · longest wait ≈ 15m 00s')).toBe(true)
  expect(summarize([])).toBe('Nothing is running right now.')
})

test('the pane draws tasks with time left, on every surface', async ($, on) => {
  const agents = [{ label: 'build:web', phase: 'Build', status: 'running' as const, startedAt: 0, endedAt: null, lastActivity: 0 }]
  const stored = { shape: 'snap-2', value: { tasks: [view({ agents })], at: 60_000 } }
  on('state.get', (_, e) => ((e as { key?: string }).key === 'snapshot' ? { value: { value: stored, version: 1 } } : { value: { value: undefined, version: 0 } }))
  for (const surface of ['terminal', 'desktop', 'vscode', 'mobile'] as const) {
    const ui = await $.ui.mount({ ...PANE, surface })
    expect((await ui.find({ type: 'Text', text: /1 running/ }))?.text).toContain('longest wait ≈ 15m 00s')
    expect((await ui.find({ type: 'Text', text: /kiln-wave-2/ }))?.text).toContain('kiln-wave-2')
    expect((await ui.find({ type: 'Text', text: /left/ }))?.text).toContain('≈15m 00s left')
    expect(await ui.find({ type: 'Text', text: /build:web/ })).toBeTruthy()
    await ui.unmount()
  }
})

test('an empty pane says nothing is running', async ($) => {
  const ui = await $.ui.mount({ ...PANE, surface: 'desktop' })
  expect((await ui.find({ type: 'Text', text: /Nothing is running/ }))?.text).toBe('Nothing is running')
  await ui.unmount()
})

test('/progress opens the pane and answers with a summary even when it cannot be placed', async ($, on) => {
  mock.clock(on, { now: 1_000_000 })
  mock.store(on)
  mock.env(on, { HOME: '/Users/test' })
  on('command.register', () => ({ value: { command: 'progress' } }))
  on('ui.open', () => ({ value: { isPlaced: false, reason: 'no surface attached' } }))
  on('session.start', (_, e) => ({ cwd: e.cwd }))
  await $.session.start({ cwd: '/Users/test', surface: null, isInteractive: false })
  const r = await $.command.run({ command: 'progress', args: '' })
  expect(JSON.stringify(r)).toContain("Couldn't place the pane here (no surface attached)")
  expect(JSON.stringify(r)).toContain('Nothing is running right now.')
})

test('journal marks failures and remembers which launch started each agent', async () => {
  const j = [
    '{"type":"launched"}',
    '{"type":"started","key":"a","agentId":"a1","label":"finish:web","phase":"Finish"}',
    '{"type":"started","key":"b","agentId":"b1","label":"finish:server","phase":"Finish"}',
    '{"type":"failed","key":"a","agentId":"a1"}',
    '{"type":"started","key":"c","agentId":"c1","label":"judge","phase":"Judge"}',
    '{"type":"launched"}',
    '{"type":"started","key":"a","agentId":"a2","label":"finish:web","phase":"Finish"}',
  ].join('\n')
  expect(journalLaunches(j)).toBe(2)
  const keys = foldJournal(j)
  const a = keys.find(k => k.key === 'a')
  expect(a?.failed).toBe(false) // restarted after the failure
  expect(a?.launch).toBe(2)
  expect(a?.startedAgentId).toBe('a2')
  expect(keys.find(k => k.key === 'c')?.launch).toBe(1) // never re-run by the resume
  const failedOnce = foldJournal(j.split('\n').slice(0, 4).join('\n'))
  expect(failedOnce.find(k => k.key === 'a')?.failed).toBe(true)
})

test('notices are found in any delivered text, several per delivery, each with its own status', async () => {
  const two =
    'go\n<task-notification><task-id>b1</task-id><status>completed</status></task-notification>' +
    '<task-notification>\n<task-id>w2</task-id>\n<status>killed</status>\n</task-notification>'
  expect(parseNotices([two])).toEqual([
    { id: 'b1', status: 'done' },
    { id: 'w2', status: 'stopped' },
  ])
  expect(parseNotices(['continue', '<task-id>x9</task-id><status>failed</status>'])).toEqual([{ id: 'x9', status: 'failed' }])
  expect(parseNotices(['plain prompt', ''])).toEqual([])
})

test('estimates ignore cache replays and never claim 0s for an overdue agent', async () => {
  const now = 100 * 60_000
  const replay: AgentRow = { label: 'finish:knowledge', phase: 'Finish', status: 'done', startedAt: now - 60_000, endedAt: now - 59_000, lastActivity: null }
  const running: AgentRow = { label: 'finish:web', phase: 'Finish', status: 'running', startedAt: now - 20 * 60_000, endedAt: null, lastActivity: now }
  expect(estimateRun([replay, running], ['Finish'], {}, now).leftMs).toBe(null)
  const real: AgentRow = { ...replay, startedAt: now - 40 * 60_000, endedAt: now - 30 * 60_000 } // 10m typical
  expect(estimateRun([real, running], ['Finish'], {}, now).leftMs).toBe(null) // 20m elapsed > 10m typical
  expect(estimateRun([real, { ...running, startedAt: now - 4 * 60_000 }], ['Finish'], {}, now).leftMs).toBe(6 * 60_000)
})


test('a stopped-workflow notice carries its run id', async () => {
  const n = '<task-notification><task-id>wb0</task-id><status>stopped</status><summary>Background workflow "x" (run wf_5fd50cfe-02c) didn\'t finish</summary></task-notification>'
  expect(parseNotices([n])).toEqual([{ id: 'wb0', status: 'stopped', runId: 'wf_5fd50cfe-02c' }])
})

test('time left: task report first, then % done, then past runs, else honestly none', async () => {
  const min = 60_000
  expect(estimateTask({ elapsedMs: 2 * min, pct: 40, reportedLeftMs: 3 * min, expectedMs: 9 * min })).toMatchObject({ leftMs: 3 * min, source: 'log' })
  // 40% in 2m => 3m more
  expect(estimateTask({ elapsedMs: 2 * min, pct: 40, reportedLeftMs: null, expectedMs: null })).toMatchObject({ leftMs: 3 * min, source: 'percent' })
  // no % at all, but the same task took 10m before: 4m in => 6m left, and a bar can be drawn
  expect(estimateTask({ elapsedMs: 4 * min, pct: null, reportedLeftMs: null, expectedMs: 10 * min })).toMatchObject({ leftMs: 6 * min, source: 'history', pct: 40 })
  // past its usual time: say so, never "0s left"
  expect(estimateTask({ elapsedMs: 12 * min, pct: null, reportedLeftMs: null, expectedMs: 10 * min })).toMatchObject({ leftMs: null, overrunMs: 2 * min })
  // first run, nothing to go on
  expect(estimateTask({ elapsedMs: 3 * min, pct: null, reportedLeftMs: null, expectedMs: null })).toMatchObject({ leftMs: null, overrunMs: null, source: null })
})

test('left text names its basis and never says "estimating"', async () => {
  expect(leftText({ leftMs: 125_000, leftSource: 'history', overrunMs: null })).toBe('≈2m 05s left')
  expect(leftText({ leftMs: 125_000, leftSource: 'log', overrunMs: null })).toBe('~2m 05s left')
  expect(leftText({ leftMs: null, leftSource: null, overrunMs: 120_000 })).toBe('over typical time by 2m 00s')
  expect(leftText({ leftMs: null, leftSource: null })).toBe('no estimate yet (first run)')
})

test('the same kind of task gets the same key across runs', async () => {
  expect(taskKey('shell', 'Encode video 12 (a1b2c3d4e5)')).toBe(taskKey('shell', 'encode  video 7 (ffeeddcc99)'))
  expect(taskKey('shell', 'build')).not.toBe(taskKey('agent', 'build'))
})

test('an overdue workflow agent reports how long it is over', async () => {
  const now = 100 * 60_000
  const done: AgentRow = { label: 'f:a', phase: 'Finish', status: 'done', startedAt: now - 40 * 60_000, endedAt: now - 30 * 60_000, lastActivity: null }
  const run: AgentRow = { label: 'f:b', phase: 'Finish', status: 'running', startedAt: now - 20 * 60_000, endedAt: null, lastActivity: now }
  expect(estimateRun([done, run], ['Finish'], {}, now).overdueMs).toBe(10 * 60_000)
})
