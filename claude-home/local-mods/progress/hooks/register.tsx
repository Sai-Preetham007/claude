import { atom, read, update } from 'claude-code'
import type { EngineInterface, Register } from 'claude-code'

import type { AgentRow, Snapshot, TaskView, Tracked } from '../types'

// /progress: one pane for everything still running in this session.
// Sources, all read-only:
//   1. Workflow runs      ~/.claude/projects/<p>/<session>/subagents/workflows/<runId>/journal.jsonl
//   2. Background tasks   learned from their tool calls (Bash, Agent, Workflow), finished by task notifications
//   3. Progress logs      /tmp/claude-progress/*.log, written by ~/.claude/bin/progress.sh

const PANE = 'progress-live'
const TITLE = 'Tasks & progress'
const LOG_DIR = '/tmp/claude-progress'
const TICK_MS = 1000
const DISCOVER_MS = 60_000
const RECENT_MS = 6 * 60 * 60 * 1000 // sessions/runs touched within 6h are considered
const LOG_STALE_MS = 30 * 60 * 1000
const SHOW_FINISHED_MS = 3 * 60 * 1000 // finished tasks stay visible (dimmed) this long
const IDLE_MS = 15 * 60 * 1000 // a run with no writes for this long is treated as stopped
const SETTLE_MS = 20 * 1000 // all agents reported and quiet this long => run done

// shape tags bumped in v0.2: values stored by v0.1 (which never saw task completions) are dropped on load
export const snapshot = atom({ plugin: 'progress', key: 'snapshot' } as const, { tasks: [], at: 0 }, { shape: 'snap-2' })
const tracked = atom({ plugin: 'progress', key: 'tracked' } as const, [], { shape: 'tracked-2' })
const STALL_MS = 20 * 60 * 1000 // an agent whose transcript is silent this long is not running
const MIN_AGENT_MS = 30_000 // shorter "runs" are cache replays on resume; they say nothing about real durations
const SHELL_QUIET_MS = 45 * 60 * 1000 // a background command with no output for this long is shown as idle
const SHELL_HIDE_MS = 2 * 60 * 60 * 1000 // ...and hidden after this long
const MIN_TASK_MS = 10_000 // shorter background commands say nothing about how long the next one takes
const roots = atom({ plugin: 'progress', key: 'roots' } as const, [], { shape: 'roots-1' })

// ---------------------------------------------------------------------------
// Pure helpers (exported for tests)

export const fmtDur = (ms: number | null): string => {
  if (ms === null || !Number.isFinite(ms)) return '?'
  const s = Math.max(0, Math.round(ms / 1000))
  if (s < 60) return `${s}s`
  const m = Math.floor(s / 60)
  if (m < 60) return `${m}m ${String(s % 60).padStart(2, '0')}s`
  return `${Math.floor(m / 60)}h ${String(m % 60).padStart(2, '0')}m`
}

/** "3m 15s" | "1h 05m" | "45s" -> ms */
export const parseDur = (text: string): number | null => {
  const re = /(\d+)\s*(h|m|s)\b/g
  let total = 0
  let hit = false
  for (const m of text.matchAll(re)) {
    hit = true
    total += Number(m[1]) * (m[2] === 'h' ? 3_600_000 : m[2] === 'm' ? 60_000 : 1000)
  }
  return hit ? total : null
}

/** A stable key for "the same kind of task" across runs: digits and long ids are folded away. */
export const taskKey = (kind: string, title: string): string =>
  `${kind}:${title.toLowerCase().replace(/[0-9a-f]{8,}|\d+/g, '#').replace(/\s+/g, ' ').trim().slice(0, 60)}`

export type TaskEstimate = { leftMs: number | null; overrunMs: number | null; source: TaskView['leftSource']; pct: number | null }

/**
 * Time left for a task, best basis first: what the task reports, then its own % done (linear, as progress.sh does),
 * then how long the same kind of task took before. None of them: no estimate (first run), never a made-up one.
 */
export const estimateTask = (i: { elapsedMs: number; pct: number | null; reportedLeftMs: number | null; expectedMs: number | null }): TaskEstimate => {
  if (i.reportedLeftMs !== null && i.reportedLeftMs > 0) return { leftMs: i.reportedLeftMs, overrunMs: null, source: 'log', pct: i.pct }
  if (i.pct !== null && i.pct > 0 && i.pct < 100 && i.elapsedMs > 0) {
    return { leftMs: Math.round((i.elapsedMs * (100 - i.pct)) / i.pct), overrunMs: null, source: 'percent', pct: i.pct }
  }
  if (i.expectedMs !== null && i.expectedMs > 0) {
    const remaining = i.expectedMs - i.elapsedMs
    if (remaining > 0) {
      return { leftMs: remaining, overrunMs: null, source: 'history', pct: i.pct ?? Math.min(99, Math.round((i.elapsedMs / i.expectedMs) * 100)) }
    }
    return { leftMs: null, overrunMs: -remaining, source: null, pct: i.pct ?? 99 }
  }
  return { leftMs: null, overrunMs: null, source: null, pct: i.pct }
}

/** What the pane and /progress print for a running task's remaining time. */
export const leftText = (t: Pick<TaskView, 'leftMs' | 'leftSource' | 'overrunMs'>): string =>
  t.leftMs !== null
    ? `${t.leftSource === 'log' ? '~' : '≈'}${fmtDur(t.leftMs)} left`
    : t.overrunMs !== null && t.overrunMs !== undefined
      ? `over typical time by ${fmtDur(t.overrunMs)}`
      : 'no estimate yet (first run)'

const stripAnsi = (s: string) => s.replace(/\x1b\[[0-9;?]*[A-Za-z]/g, '')

/** Parse a progress.sh line: "⏳ [▓▓░░] 40% · step 2/5 · label · 2m 10s elapsed · ~3m 15s left" */
export const parseLogLine = (line: string) => {
  const t = stripAnsi(line).trim()
  if (!/^(⏳|✅|❌)/.test(t)) return null
  if (t.startsWith('❌')) {
    return { status: 'failed' as const, pct: null, label: t.replace(/^❌\s*(FAILED:?|EXIT)?\s*/, ''), step: null, elapsedMs: null, leftMs: null }
  }
  const parts = t.split(' · ')
  const pct = /(\d+)%/.exec(parts[0] ?? '')
  const isStep = (p: string) => /^step \d+\/\d+$/.test(p)
  const isTiming = (p: string) => /(elapsed|left)$|^took /.test(p)
  const elapsed = parts.find(p => p.endsWith('elapsed') || p.startsWith('took '))
  const left = parts.find(p => p.endsWith('left'))
  const status = t.startsWith('✅') ? ('done' as const) : ('running' as const)
  return {
    status,
    pct: pct ? Number(pct[1]) : status === 'done' ? 100 : null,
    step: parts.slice(1).find(isStep)?.replace('step ', '') ?? null,
    label: parts.slice(1).filter(p => !isStep(p) && !isTiming(p)).join(' · ') || t.replace(/^✅\s*/, ''),
    elapsedMs: elapsed ? parseDur(elapsed) : null,
    leftMs: left ? parseDur(left) : null,
  }
}

export type JournalKey = {
  key: string
  label: string
  phase: string
  startedAgentId: string | null
  resultAgentId: string | null
  /** the journal recorded a failure for the latest start */
  failed: boolean
  /** which launch (1 = first run, 2 = first resume, ...) the latest start belongs to */
  launch: number
}

/** Number of times the run was launched (the first run plus each resume). */
export const journalLaunches = (text: string): number => (text.match(/"type"\s*:\s*"launched"/g) ?? []).length

/** Fold journal lines into one entry per agent key (a resume re-starts the same key). */
export const foldJournal = (text: string): JournalKey[] => {
  const byKey = new Map<string, JournalKey>()
  let launch = 0
  for (const raw of text.split('\n')) {
    if (!raw.trim()) continue
    let j: Record<string, unknown>
    try {
      j = JSON.parse(raw) as Record<string, unknown>
    } catch {
      continue
    }
    if (j.type === 'launched') {
      launch++
      continue
    }
    const key = typeof j.key === 'string' ? j.key : null
    if (!key) continue
    const cur = byKey.get(key) ?? { key, label: '', phase: '', startedAgentId: null, resultAgentId: null, failed: false, launch: Math.max(1, launch) }
    if (j.type === 'started') {
      cur.startedAgentId = typeof j.agentId === 'string' ? j.agentId : cur.startedAgentId
      cur.resultAgentId = null
      cur.failed = false
      cur.launch = Math.max(1, launch)
      if (typeof j.label === 'string') cur.label = j.label
      if (typeof j.phase === 'string') cur.phase = j.phase
    } else if (j.type === 'result') {
      cur.resultAgentId = typeof j.agentId === 'string' ? j.agentId : 'done'
      cur.failed = false
    } else if (j.type === 'failed') {
      cur.failed = true
    }
    byKey.set(key, cur)
  }
  return [...byKey.values()]
}

/** Phase titles from a workflow script's `meta` block. */
export const scriptMeta = (src: string): { name: string | null; phases: string[] } => {
  const metaStart = src.indexOf('export const meta')
  const head = metaStart >= 0 ? src.slice(metaStart, metaStart + 4000) : ''
  const name = /name:\s*['"`]([^'"`]+)['"`]/.exec(head)?.[1] ?? null
  const phasesBlock = /phases:\s*\[([\s\S]*?)\]\s*,?\s*\}/.exec(head)?.[1] ?? ''
  const phases = [...phasesBlock.matchAll(/title:\s*['"`]([^'"`]+)['"`]/g)].map(m => m[1] as string)
  return { name, phases }
}

/**
 * Estimate time left for a workflow run.
 * - running agents: typical duration (finished agents of the same phase, else of the run, else history) minus elapsed
 * - phases not started yet: one typical phase duration each (agents in a phase run in parallel)
 */
export const estimateRun = (
  agents: AgentRow[],
  allPhases: string[],
  history: Record<string, number>,
  now: number,
): { leftMs: number | null; pct: number | null; unstartedPhases: number; overdueMs: number | null } => {
  const durations = (phase?: string) =>
    agents
      .filter(a => a.status === 'done' && a.startedAt !== null && a.endedAt !== null && (!phase || a.phase === phase))
      .map(a => (a.endedAt as number) - (a.startedAt as number))
      .filter(d => d >= MIN_AGENT_MS)
  const mean = (xs: number[]) => (xs.length ? xs.reduce((s, x) => s + x, 0) / xs.length : null)
  const typical = (phase: string) => mean(durations(phase)) ?? history[phase] ?? mean(durations()) ?? null

  const seenPhases = new Set(agents.map(a => a.phase))
  const unstarted = allPhases.filter(p => !seenPhases.has(p))
  const running = agents.filter(a => a.status === 'running')

  let left = 0
  let known = true
  let overdue = 0
  for (const a of running) {
    const t = typical(a.phase)
    const remaining = t === null || a.startedAt === null ? null : t - (now - a.startedAt)
    // overdue (running past the typical time): no honest estimate, rather than "≈0s left"
    if (remaining === null || remaining <= 0) {
      known = false
      if (remaining !== null) overdue = Math.max(overdue, -remaining)
      continue
    }
    left = Math.max(left, remaining)
  }
  for (const p of unstarted) {
    const t = typical(p)
    if (t === null) known = false
    else left += t
  }
  if (running.length === 0 && unstarted.length === 0) left = 0

  // completion: done agents over all agents we know or expect
  const lanes = Math.max(1, ...[...seenPhases].map(p => agents.filter(a => a.phase === p).length))
  const expected = agents.length + unstarted.length * lanes
  const done = agents.filter(a => a.status === 'done').length
  return {
    leftMs: known ? Math.max(0, left) : null,
    pct: expected > 0 ? Math.round((done / expected) * 100) : null,
    unstartedPhases: unstarted.length,
    overdueMs: overdue > 0 ? overdue : null,
  }
}

// ---------------------------------------------------------------------------
// Data gathering

const statMs = async ($: EngineInterface, path: string): Promise<number | null> => {
  try {
    const s = await $.fs.stat(path)
    return (s as { mtimeMs?: number }).mtimeMs ?? null
  } catch {
    return null
  }
}

const readText = async ($: EngineInterface, path: string): Promise<string> =>
  String(await $.fs.read(path).catch(() => ''))

let home: string | null = null
let lastDiscover = 0
const finishedAgentDur = new Map<string, { start: number | null; end: number | null }>()
const recordedForHistory = new Set<string>()

/** Find workflow roots of recently active sessions (cheap: keyed off session transcript mtimes). */
async function discover($: EngineInterface, now: number) {
  if (!home) return
  const projectsDir = `${home}/.claude/projects`
  const found = new Set(await read($, roots))
  const projects = await $.fs.list(projectsDir).catch(() => [])
  for (const p of projects) {
    if (p.kind !== 'dir') continue
    const entries = await $.fs.list(`${projectsDir}/${p.name}`).catch(() => [])
    for (const f of entries) {
      if (f.kind !== 'file' || !f.name.endsWith('.jsonl') || now - f.mtimeMs > RECENT_MS) continue
      const root = `${projectsDir}/${p.name}/${f.name.replace(/\.jsonl$/, '')}/subagents/workflows`
      if (await $.fs.exists(root).catch(() => false)) found.add(root)
    }
  }
  const list = [...found]
  const prev = await read($, roots)
  if (JSON.stringify(prev) !== JSON.stringify(list)) await update($, roots, () => list)
}

async function workflowViews($: EngineInterface, now: number, trackedList: Tracked[]): Promise<TaskView[]> {
  const views: TaskView[] = []
  const history = ((await $.store.get('phaseAvgMs')) as Record<string, number> | undefined) ?? {}
  let historyChanged = false

  for (const root of await read($, roots)) {
    const runs = await $.fs.list(root).catch(() => [])
    for (const run of runs) {
      if (run.kind !== 'dir' || !run.name.startsWith('wf_')) continue
      const runDir = `${root}/${run.name}`
      const journalPath = `${runDir}/journal.jsonl`
      const journalMs = await statMs($, journalPath)
      if (journalMs === null || now - journalMs > RECENT_MS) continue

      const journalText = await readText($, journalPath)
      const keys = foldJournal(journalText)
      const launches = Math.max(1, journalLaunches(journalText))
      const agents: AgentRow[] = []
      const stale = new Set<AgentRow>() // started in an earlier launch, never restarted or finished
      let lastWrite = journalMs
      for (const k of keys) {
        const doneId = k.resultAgentId
        const runId = k.startedAgentId
        const cacheKey = `${run.name}:${k.key}`
        let start: number | null = null
        let end: number | null = null
        if (doneId && finishedAgentDur.has(cacheKey)) {
          const c = finishedAgentDur.get(cacheKey) as { start: number | null; end: number | null }
          start = c.start
          end = c.end
        } else {
          start = runId ? await statMs($, `${runDir}/agent-${runId}.meta.json`) : null
          const activity = runId ? await statMs($, `${runDir}/agent-${runId}.jsonl`) : null
          if (doneId) {
            end = (doneId !== 'done' ? await statMs($, `${runDir}/agent-${doneId}.jsonl`) : null) ?? activity
            finishedAgentDur.set(cacheKey, { start, end })
          } else if (activity !== null) {
            lastWrite = Math.max(lastWrite, activity)
          }
        }
        const activity = !doneId && runId ? await statMs($, `${runDir}/agent-${runId}.jsonl`) : end
        const row: AgentRow = {
          label: k.label || '(agent)',
          phase: k.phase || 'Run',
          status: doneId ? 'done' : k.failed ? 'failed' : runId ? 'running' : 'waiting',
          startedAt: start,
          endedAt: doneId ? end : k.failed ? activity : end,
          lastActivity: activity,
        }
        // A resume does not always write a new "launched" line, so also treat an agent whose transcript has
        // been silent for STALL_MS as left over from an interrupted attempt rather than running.
        const silent = activity !== null && now - activity > STALL_MS
        if (row.status === 'running' && (k.launch < launches || silent)) {
          row.status = 'waiting' // a resume has not re-run it yet; becomes 'failed' if the run ends without it
          stale.add(row)
        }
        agents.push(row)
        // remember typical phase durations across runs (cache replays on resume are too short to count)
        if (doneId && start !== null && end !== null && end - start >= MIN_AGENT_MS && !recordedForHistory.has(cacheKey)) {
          recordedForHistory.add(cacheKey)
          const phase = k.phase || 'Run'
          const prev = history[phase]
          const d = end - start
          history[phase] = prev === undefined ? d : Math.round(prev * 0.7 + d * 0.3)
          historyChanged = true
        }
      }

      // script meta: name + phases (scripts live in <session>/workflows/scripts/*-<runId>.js)
      const sessionDir = root.replace(/\/subagents\/workflows$/, '')
      const scripts = await $.fs.list(`${sessionDir}/workflows/scripts`).catch(() => [])
      const script = scripts.find(s => s.name.endsWith(`-${run.name}.js`))
      const meta = script ? scriptMeta(await readText($, `${sessionDir}/workflows/scripts/${script.name}`)) : { name: null, phases: [] }

      // the newest launch of this run (a resume tracks a second entry with the same runId)
      const t = trackedList.filter(x => x.runId === run.name).sort((a, b) => b.startedAt - a.startedAt)[0]
      const running = agents.filter(a => a.status === 'running').length
      let status: TaskView['status']
      if (t && t.status !== 'running') status = t.status
      else if (running > 0 && now - lastWrite > IDLE_MS) status = 'idle'
      else if (running > 0) status = 'running'
      else if (now - lastWrite < SETTLE_MS) status = 'running'
      else status = 'done'
      if (status !== 'running') {
        // the run is over: anything still marked running or left from an earlier launch did not finish
        for (const a of agents) if (a.status === 'running' || stale.has(a)) a.status = 'failed'
      }
      const doneCount = agents.filter(a => a.status === 'done').length
      const failedCount = agents.filter(a => a.status === 'failed').length

      const finishedAt = t?.endedAt ?? lastWrite
      if (status !== 'running' && now - finishedAt > SHOW_FINISHED_MS) continue

      const est = estimateRun(agents, meta.phases, history, now)
      const phaseNow = agents.filter(a => a.status === 'running').map(a => a.phase)[0] ?? agents[agents.length - 1]?.phase ?? '—'
      const startedAts = agents.map(a => a.startedAt).filter((x): x is number => x !== null)
      // without a tracked launch, time the current attempt from its live agents, not from a day-old first try
      const liveStarts = agents.filter(a => a.status === 'running' && a.startedAt !== null).map(a => a.startedAt as number)
      const runStart = t?.startedAt ?? (liveStarts.length ? Math.min(...liveStarts) : startedAts.length ? Math.min(...startedAts) : null)
      const phaseIdx = meta.phases.indexOf(phaseNow)
      const wfElapsed = runStart !== null ? (status === 'running' ? now : finishedAt) - runStart : null
      let wfLeft = status === 'running' ? est.leftMs : null
      let wfSource: TaskView['leftSource'] = wfLeft !== null ? 'estimate' : null
      if (status === 'running' && wfLeft === null && est.overdueMs === null && wfElapsed !== null) {
        // no finished agents or history yet: fall back to the run's own % done
        const f = estimateTask({ elapsedMs: wfElapsed, pct: est.pct, reportedLeftMs: null, expectedMs: null })
        wfLeft = f.leftMs
        wfSource = f.leftMs !== null ? 'percent' : null
      }
      views.push({
        id: `wf:${run.name}`,
        kind: 'workflow',
        title: meta.name ?? run.name,
        status,
        pct: status === 'done' ? 100 : est.pct,
        detail: [
          phaseIdx >= 0 ? `Phase ${phaseNow} (${phaseIdx + 1}/${meta.phases.length})` : `Phase ${phaseNow}`,
          `${doneCount}/${agents.length} agents done`,
          running ? `${running} running` : null,
          failedCount ? `${failedCount} failed` : null,
          est.unstartedPhases ? `${est.unstartedPhases} phase(s) to go` : null,
        ]
          .filter(Boolean)
          .join(' · '),
        elapsedMs: wfElapsed,
        leftMs: wfLeft,
        leftSource: wfSource,
        overrunMs: status === 'running' && wfLeft === null ? est.overdueMs : null,
        agents,
        lastLine: null,
        updatedAt: lastWrite,
      })
    }
  }
  if (historyChanged) await $.store.set('phaseAvgMs', history)
  return views
}

async function logViews($: EngineInterface, now: number): Promise<TaskView[]> {
  const entries = await $.fs.list(LOG_DIR).catch(() => [])
  const views: TaskView[] = []
  for (const f of entries) {
    if (f.kind !== 'file' || !f.name.endsWith('.log') || now - f.mtimeMs > LOG_STALE_MS) continue
    const lines = (await readText($, `${LOG_DIR}/${f.name}`)).split(/\r|\n/)
    const last = lines.map(l => parseLogLine(l)).filter(Boolean).pop()
    if (!last) continue
    if (last.status !== 'running' && now - f.mtimeMs > SHOW_FINISHED_MS) continue
    // the log only changes when the task prints a line; keep the clock moving between lines
    const gap = last.status === 'running' ? Math.max(0, now - f.mtimeMs) : 0
    const loggedLeft = last.leftMs !== null ? last.leftMs - gap : null
    views.push({
      id: `log:${f.name}`,
      kind: 'log',
      title: last.label || f.name.replace(/\.log$/, ''),
      status: last.status,
      pct: last.pct,
      detail: [last.step ? `step ${last.step}` : null, f.name].filter(Boolean).join(' · '),
      elapsedMs: last.elapsedMs !== null ? last.elapsedMs + gap : null,
      leftMs: last.status === 'running' && loggedLeft !== null && loggedLeft > 0 ? loggedLeft : null,
      leftSource: last.status === 'running' && loggedLeft !== null && loggedLeft > 0 ? 'log' : null,
      overrunMs: last.status === 'running' && loggedLeft !== null && loggedLeft <= 0 ? -loggedLeft : null,
      agents: [],
      lastLine: null,
      updatedAt: f.mtimeMs,
    })
  }
  return views
}

async function trackedViews($: EngineInterface, now: number, list: Tracked[]): Promise<TaskView[]> {
  const views: TaskView[] = []
  const hist = ((await $.store.get('taskAvgMs')) as Record<string, number> | undefined) ?? {}
  let histChanged = false
  for (const t of list) {
    if (t.kind === 'workflow') continue // drawn from its journal
    // remember how long this kind of task takes, so the next run has an estimate
    if (t.status === 'done' && t.endedAt !== null && !t.recorded) {
      const d = t.endedAt - t.startedAt
      if (d >= MIN_TASK_MS) {
        const key = taskKey(t.kind, t.title)
        const prev = hist[key]
        hist[key] = prev === undefined ? d : Math.round(prev * 0.7 + d * 0.3)
        histChanged = true
      }
      await update($, tracked, l => l.map(x => (x.id === t.id ? { ...x, recorded: true } : x)))
    }
    if (t.status !== 'running' && now - (t.endedAt ?? now) > SHOW_FINISHED_MS) continue
    let status: TaskView['status'] = t.status
    if (t.status === 'running') {
      // fallback when no notification ever arrives: judge by the output file going quiet
      const quietSince = t.outputPath ? ((await statMs($, t.outputPath)) ?? t.startedAt) : t.startedAt
      const quietMs = now - quietSince
      if (quietMs > (t.outputPath ? SHELL_HIDE_MS : RECENT_MS)) continue
      if (t.outputPath && quietMs > SHELL_QUIET_MS) status = 'idle'
    }
    let lastLine: string | null = null
    let pct: number | null = null
    let reportedLeft: number | null = null
    if (t.outputPath) {
      const size = await $.fs.stat(t.outputPath).then(s => (s as { size?: number }).size ?? 0).catch(() => 0)
      if (size > 0 && size < 4_000_000) {
        const tail = (await readText($, t.outputPath)).split(/\r|\n/).map(stripAnsi).filter(l => l.trim())
        lastLine = tail[tail.length - 1]?.slice(0, 200) ?? null
        const parsed = [...tail].reverse().map(parseLogLine).find(Boolean)
        if (parsed) {
          pct = parsed.pct
          // the task's own estimate was true when it printed that line; count down from there
          reportedLeft = parsed.leftMs !== null ? parsed.leftMs - Math.max(0, now - (await statMs($, t.outputPath) ?? now)) : null
        }
      }
    }
    const elapsedMs = (t.endedAt ?? now) - t.startedAt
    const est =
      status === 'running'
        ? estimateTask({ elapsedMs, pct, reportedLeftMs: reportedLeft, expectedMs: hist[taskKey(t.kind, t.title)] ?? null })
        : { leftMs: null, overrunMs: null, source: null, pct }
    views.push({
      id: `${t.kind}:${t.id}`,
      kind: t.kind,
      title: t.title,
      status,
      pct: status === 'done' ? 100 : est.pct,
      detail: t.kind === 'shell' ? `background command · ${t.id}` : `background agent · ${t.id}`,
      elapsedMs,
      leftMs: est.leftMs,
      leftSource: est.source,
      overrunMs: est.overrunMs,
      agents: [],
      lastLine,
      updatedAt: now,
    })
  }
  if (histChanged) await $.store.set('taskAvgMs', hist)
  return views
}

let ticking = false
async function tick($: EngineInterface) {
  if (ticking) return
  ticking = true
  try {
    const now = await $.clock.now()
    if (now - lastDiscover > DISCOVER_MS) {
      lastDiscover = now
      await discover($, now)
    }
    const list = await read($, tracked)
    const tasks = [
      ...(await workflowViews($, now, list)),
      ...(await trackedViews($, now, list)),
      ...(await logViews($, now)),
    ].sort((a, b) => Number(b.status === 'running') - Number(a.status === 'running') || (b.leftMs ?? 0) - (a.leftMs ?? 0))
    const prev = await read($, snapshot)
    // write only when something visible changed (every write redraws the pane)
    const strip = (s: Snapshot['tasks']) => JSON.stringify(s.map(t => ({ ...t, updatedAt: 0 })))
    const live = tasks.some(t => t.status === 'running')
    const due = live ? now - prev.at >= 900 : Math.floor(now / 5000) !== Math.floor(prev.at / 5000)
    if (strip(prev.tasks) !== strip(tasks) || due) await update($, snapshot, () => ({ tasks, at: now }))
  } finally {
    ticking = false
  }
}

// ---------------------------------------------------------------------------
// Pane

async function openPane($: EngineInterface): Promise<{ ok: true } | { ok: false; reason: string }> {
  try {
    const r = await $.ui.open({ id: PANE, title: TITLE })
    return r.isPlaced ? { ok: true } : { ok: false, reason: r.reason }
  } catch (err) {
    return { ok: false, reason: String(err instanceof Error ? err.message : err) }
  }
}

export const summarize = (tasks: TaskView[]): string => {
  const running = tasks.filter(t => t.status === 'running')
  if (tasks.length === 0) return 'Nothing is running right now.'
  const lines = tasks.map(t => {
    const icon = t.status === 'running' ? '◷' : t.status === 'done' ? '✓' : t.status === 'idle' ? '…' : '✕'
    const bits = [
      t.pct !== null ? `${t.pct}%` : null,
      t.elapsedMs !== null ? `${fmtDur(t.elapsedMs)} elapsed` : null,
      t.status === 'running'
        ? leftText(t)
        : t.status,
    ].filter(Boolean)
    return `${icon} ${t.title} — ${bits.join(' · ')}\n   ${t.detail}`
  })
  const waits = running.map(t => t.leftMs).filter((x): x is number => x !== null)
  const head = running.length
    ? `${running.length} running${waits.length ? ` · longest wait ≈ ${fmtDur(Math.max(...waits))}` : ''}`
    : 'Nothing running; recently finished:'
  return [head, ...lines].join('\n')
}

// ---------------------------------------------------------------------------
// Hooks

const taskIdFrom = (text: string): string | null =>
  /Task ID:\s*([A-Za-z0-9_-]+)/.exec(text)?.[1] ?? /with ID:\s*([A-Za-z0-9_-]+)/.exec(text)?.[1] ?? null

async function track($: EngineInterface, t: Tracked) {
  await update($, tracked, list => [...list.filter(x => x.id !== t.id), t].slice(-50))
  lastDiscover = 0 // pick up new workflow roots on the next tick
  void openPane($)
  void tick($)
}

async function learn($: EngineInterface, e: { tool: string; agentId?: string }, ran: { result?: unknown }) {
  // A subagent's (or workflow agent's) own background work reports its end to that agent, never to this
  // session, so tracking it here would leave a row "running" forever.
  if (e.agentId) return
  const input = e as unknown as Record<string, unknown>
  const out = JSON.stringify(ran.result ?? '')
  const now = await $.clock.now()
  if (e.tool === 'Bash' && input.run_in_background === true) {
    const id = (ran.result as { backgroundTaskId?: string } | undefined)?.backgroundTaskId ?? taskIdFrom(out)
    if (id) {
      const path = /written to:\s*([^\s"\\]+\.output)/.exec(out)?.[1] ?? null
      const title = String(input.description ?? input.command ?? 'Background command').slice(0, 80)
      await track($, { id, kind: 'shell', title, startedAt: now, status: 'running', endedAt: null, outputPath: path, runId: null })
    }
  } else if (e.tool === 'Workflow') {
    const id = taskIdFrom(out)
    const runId = /Run ID:\s*(wf_[A-Za-z0-9_-]+)/.exec(out)?.[1] ?? null
    const dir = /Transcript dir:\s*([^\s"\\]+)/.exec(out)?.[1] ?? null
    if (dir) {
      const root = dir.replace(/\/wf_[^/]+\/?$/, '')
      await update($, roots, list => (list.includes(root) ? list : [...list, root]))
    }
    if (id) {
      const summary = /Summary:\s*([^\\"]+)/.exec(out)?.[1]?.trim() ?? 'Workflow'
      await track($, { id, kind: 'workflow', title: summary.slice(0, 80), startedAt: now, status: 'running', endedAt: null, outputPath: null, runId })
    }
  } else if (e.tool === 'Agent' && input.run_in_background === true) {
    const id = /"agentId"\s*:\s*"([^"]+)"/.exec(out)?.[1] ?? taskIdFrom(out)
    if (id) {
      const title = String(input.description ?? 'Background agent').slice(0, 80)
      await track($, { id, kind: 'agent', title, startedAt: now, status: 'running', endedAt: null, outputPath: null, runId: null })
    }
  }
}

export type Notice = { id: string; status: Tracked['status']; runId?: string }

/**
 * Every task notification in some delivered texts. Notices arrive as their own delivery, but also
 * attached to a prompt the user typed (in its text or its context), and one delivery can carry several,
 * so look in every text and pair each task id with the status inside the same block.
 */
export const parseNotices = (texts: readonly string[]): Notice[] => {
  const out: Notice[] = []
  for (const text of texts) {
    if (!text || !text.includes('<task-id>')) continue
    const blocks = [...text.matchAll(/<task-notification>([\s\S]*?)<\/task-notification>/g)].map(m => m[1] as string)
    for (const b of blocks.length ? blocks : [text]) {
      const id = /<task-id>([^<]+)<\/task-id>/.exec(b)?.[1]?.trim()
      if (!id) continue
      const st = (/<status>([^<]+)<\/status>/.exec(b)?.[1]?.trim() ?? 'completed').toLowerCase()
      const status: Tracked['status'] = /complete|success/.test(st) ? 'done' : /kill|stop|cancel/.test(st) ? 'stopped' : 'failed'
      const runId = /\(run (wf_[A-Za-z0-9_-]+)\)/.exec(b)?.[1]
      out.push(runId ? { id, status, runId } : { id, status })
    }
  }
  return out
}

async function onNotice($: EngineInterface, texts: readonly string[]) {
  const notices = parseNotices(texts)
  if (!notices.length) return
  const now = await $.clock.now()
  const byId = new Map(notices.map(n => [n.id, n.status]))
  await update($, tracked, list => {
    const next = list.map(t => (byId.has(t.id) && t.status === 'running' ? { ...t, status: byId.get(t.id) as Tracked['status'], endedAt: now } : t))
    // A workflow we never saw start (earlier session, or tracking reset by a reload): record its end
    // by run id so its journal row stops showing "running".
    for (const n of notices) {
      if (n.runId && !next.some(t => t.id === n.id)) {
        next.push({ id: n.id, kind: 'workflow', title: n.runId, startedAt: now, status: n.status, endedAt: now, outputPath: null, runId: n.runId })
      }
    }
    return next.slice(-50)
  })
  void tick($)
}

export const register: Register = on => {
  on('session.start', async ($, e, next) => {
    home = (await $.env.get('HOME').catch(() => undefined)) ?? (/^(\/Users\/[^/]+)/.exec(e.cwd)?.[1] ?? null)
    await $.command.register({
      name: 'progress',
      description: 'Open the live Tasks & progress pane: everything running, % done and time left',
      immediate: true,
    })
    $.clock.every(TICK_MS, () => void tick($))
    return next(e)
  })

  on('command.run', { command: 'progress' }, async $ => {
    lastDiscover = 0
    await tick($)
    const opened = await openPane($)
    const { tasks } = await read($, snapshot)
    const summary = summarize(tasks)
    return {
      text: opened.ok
        ? `Tasks & progress pane is open on the right (updates every ${TICK_MS / 1000}s).\n\n${summary}`
        : `Couldn't place the pane here (${opened.reason}), so here is the progress inline:\n\n${summary}`,
    }
  })

  // Learn background tasks as they start.
  on('tool.call', async ($, e, next) => {
    const ran = await next(e)
    if (ran.deny !== undefined || ran.isError) return ran
    try {
      await learn($, e, ran)
    } catch {
      // tracking is best-effort; never affect the tool call
    }
    return ran
  }).catch(($, e, next) => next(e))

  // Task notifications say when background work ends. Local ones come in through prompt.submit (as their
  // own delivery or attached to what the user typed); bridge deliveries through session.receive.
  // Both hooks only read: the prompt always passes through unchanged.
  on('prompt.submit', async ($, e, next) => {
    try {
      await onNotice($, [e.text, ...(e.context ?? [])])
    } catch {
      // best-effort
    }
    return next(e)
  }).catch(($, e, next) => next(e))

  on('session.receive', async ($, e, next) => {
    try {
      if (!e.agentId) await onNotice($, [e.text])
    } catch {
      // best-effort
    }
    return next(e)
  }).catch(($, e, next) => next(e))

  on('agent.report', async ($, e, next) => {
    try {
      const now = await $.clock.now()
      const status: Tracked['status'] = e.status === 'completed' ? 'done' : e.status === 'stopped' ? 'stopped' : 'failed'
      await update($, tracked, list => list.map(t => (t.kind === 'agent' && t.id === e.agentId ? { ...t, status, endedAt: now } : t)))
    } catch {
      // best-effort
    }
    return next(e)
  }).catch(($, e, next) => next(e))

  on('ui.render', { component: 'Pane', requestId: PANE }, async ($, e) => {
    const { Box, Text, Progress } = $.ui.resolve(e)
    const { tasks, at } = await read($, snapshot)
    const running = tasks.filter(t => t.status === 'running')
    const waits = running.map(t => t.leftMs).filter((x): x is number => x !== null)
    const width = Math.max(30, (e.props as { bodyColumns?: number }).bodyColumns ?? 60)

    if (tasks.length === 0) {
      return (
        <Box flexDirection="column" gap={1}>
          <Text weight="semibold">Nothing is running</Text>
          <Text dimColor>Workflows, background commands and agents, and progress logs appear here as soon as they start.</Text>
        </Box>
      )
    }

    return (
      <Box flexDirection="column" gap={1}>
        <Text weight="semibold">
          {running.length ? `${running.length} running` : 'All finished'}
          {waits.length ? <Text dimColor>{`  ·  longest wait ≈ ${fmtDur(Math.max(...waits))}`}</Text> : null}
        </Text>
        {tasks.map(t => {
          const color = t.status === 'failed' ? '#ef4444' : t.status === 'done' ? '#22c55e' : t.status === 'idle' ? '#a3a3a3' : '#ff7a59'
          const icon = t.status === 'running' ? '◷' : t.status === 'done' ? '✓' : t.status === 'idle' ? '…' : '✕'
          const timing = [
            t.elapsedMs !== null ? `${fmtDur(t.elapsedMs)} elapsed` : null,
            t.status === 'running'
              ? leftText(t)
              : t.status === 'idle'
                ? t.kind === 'workflow'
                  ? 'no activity for 15m+'
                  : 'no output for 45m+'
                : t.status,
          ]
            .filter(Boolean)
            .join('  ·  ')
          return (
            <Box flexDirection="column" borderStyle="round" borderColor={t.status === 'running' ? color : undefined} padding={1} gap={1}>
              <Text weight="semibold" color={t.status === 'running' ? undefined : color}>
                {icon} {t.title}
              </Text>
              {t.pct !== null ? (
                <Progress label={t.detail} value={Math.max(0, Math.min(100, t.pct))} max={100} valueText={`${t.pct}%`} color={color} />
              ) : (
                <Text dimColor>{t.detail}</Text>
              )}
              <Text dimColor>{timing}</Text>
              {t.lastLine ? <Text dimColor>{`› ${t.lastLine.slice(0, width)}`}</Text> : null}
              {t.agents.length > 0
                ? t.agents.slice(-12).map(a => {
                    const dur = a.startedAt !== null ? fmtDur((a.endedAt ?? at) - a.startedAt) : ''
                    const mark = a.status === 'done' ? '✓' : a.status === 'running' ? '◷' : a.status === 'failed' ? '✕' : '·'
                    const quiet = a.status === 'running' && a.lastActivity !== null ? ` · active ${fmtDur(at - a.lastActivity)} ago` : ''
                    return <Text dimColor={a.status === 'done'}>{`  ${mark} ${a.label}  ${dur}${quiet}`}</Text>
                  })
                : null}
            </Box>
          )
        })}
        <Text dimColor>{'≈ = estimated (finished agents, past runs or % done) · ~ = reported by the task · refreshes every second'}</Text>
      </Box>
    )
  })
}
