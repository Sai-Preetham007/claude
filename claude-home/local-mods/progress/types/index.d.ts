export type TaskKind = 'workflow' | 'shell' | 'agent' | 'log'
export type TaskStatus = 'running' | 'done' | 'failed' | 'stopped' | 'idle'

export type AgentRow = {
  label: string
  phase: string
  status: 'running' | 'done' | 'waiting' | 'failed'
  /** ms since epoch, or null when unknown */
  startedAt: number | null
  endedAt: number | null
  /** last write to the agent's transcript, ms since epoch */
  lastActivity: number | null
}

/** One row of the pane: everything the drawing needs, already computed. */
export type TaskView = {
  id: string
  kind: TaskKind
  title: string
  status: TaskStatus
  /** 0-100, or null when there is no measure of completion */
  pct: number | null
  /** One line under the title, e.g. "Phase Review · 4 of 6 agents done" */
  detail: string
  elapsedMs: number | null
  /** Estimated time left, or null when there is no basis for one yet */
  leftMs: number | null
  /** Where the estimate comes from: 'log' (the task reports it), 'estimate' (finished agents and past phases), 'percent' (linear from % done), 'history' (past runs of the same task) */
  leftSource: 'log' | 'estimate' | 'percent' | 'history' | null
  /** How far past its typical time a running task is, when that is all we know */
  overrunMs?: number | null
  agents: AgentRow[]
  /** Latest output line of a background command */
  lastLine: string | null
  updatedAt: number
}

export type Snapshot = { tasks: TaskView[]; at: number }

/** A background task this session started, learned from its tool call. */
export type Tracked = {
  id: string
  kind: 'shell' | 'agent' | 'workflow'
  title: string
  startedAt: number
  status: 'running' | 'done' | 'failed' | 'stopped'
  endedAt: number | null
  outputPath: string | null
  runId: string | null
  /** its duration has been added to the history of how long this kind of task takes */
  recorded?: boolean
}

declare module 'claude-code' {
  interface PluginState {
    progress: { snapshot: Shaped<Snapshot>; tracked: Shaped<Tracked[]>; roots: Shaped<string[]> }
  }
}
