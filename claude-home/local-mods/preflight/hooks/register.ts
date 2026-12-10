import { atom, read, update } from 'claude-code'
import type { Register } from 'claude-code'

import type { Gate } from '../types'

// Compulsory Pre-Flight (CLAUDE.md, Section 2 Phase 1), enforced rather than asked for.
//   - A new task closes the gate. While it is closed, every tool call is refused (the model is told to print the
//     Pre-Flight Recommendation and stop), so nothing is inspected, run or changed before approval.
//   - Replying go / proceed / run / adjusted opens it. Slash commands (/graphify, ...) open it, as the rule skips
//     Phase 1 for them. Short replies (clarifications, button answers) leave it as it is.
//   - Subagents and non-user prompts (task notifications, schedules) never move the gate.

const MIN_TASK_WORDS = 7 // a message this long that is not an approval is a new task
const USER_ORIGINS = new Set(['composer', 'bridge', 'unclassified'])
// display-only and planning tools that the Pre-Flight itself needs
const ALLOWED_TOOLS = /^(mcp__visualize__|mcp__ccd_turn__)|^(ToolSearch|AskUserQuestion|advisor)$/

const gate = atom({ plugin: 'preflight', key: 'gate' } as const, { approved: false }, { shape: 'gate-1' })

export const isApproval = (text: string): boolean => /^\s*["'`“”]*(go|proceed|run|adjusted)["'`“”]*[\s.!]*$/i.test(text)

export const isNewTask = (text: string): boolean => text.trim().split(/\s+/).filter(Boolean).length >= MIN_TASK_WORDS

/** What a prompt does to the gate: open it, close it, or leave it alone. */
export const gateAction = (text: string, isCommand: boolean): 'open' | 'close' | 'keep' =>
  isCommand || isApproval(text) ? 'open' : isNewTask(text) ? 'close' : 'keep'

export const DIRECTIVE =
  'PRE-FLIGHT IS COMPULSORY (enforced by the preflight plugin). This message starts a new task. Reply with ONLY the ' +
  '"## Pre-Flight Recommendation" block from ~/.claude/CLAUDE.md (Section 2, Phase 1), plus the usage card (CLAUDE.md Section 5c: ' +
  'a widget if the widget tool is available, otherwise the text card in a code block; never skip it), whose phase rows add up to the 5-hour session figure. Do not call any other tool and do not start the work. Stop and wait for the user to reply ' +
  '"go", "proceed", "run" or "adjusted".'

export const DENY =
  'Pre-Flight not approved yet, so tools are blocked. Print the "## Pre-Flight Recommendation" block (CLAUDE.md, Section 2 ' +
  'Phase 1) and stop. Continue only after the user replies "go", "proceed", "run" or "adjusted".'

const PENDING = 'Pre-Flight: waiting for "go"'

export const register: Register = on => {
  on('session.start', async ($, e, next) => {
    // every session starts closed, so the first task is gated too
    await update($, gate, () => ({ approved: false }))
    $.ui.status(PENDING)
    return next(e)
  })

  on('prompt.submit', async ($, e, next) => {
    if (e.isMeta || !USER_ORIGINS.has(e.origin.kind)) return next(e)
    const action = gateAction(e.text, e.command !== undefined)
    if (action === 'keep') return next(e)
    if (action === 'open') {
      await update($, gate, () => ({ approved: true }))
      $.ui.status(undefined)
      return next(e)
    }
    await update($, gate, () => ({ approved: false }))
    $.ui.status(PENDING)
    return next({ ...e, context: [...(e.context ?? []), DIRECTIVE] })
  }).catch(($, e, next) => next(e))

  on('tool.call', async ($, e, next) => {
    if (e.agentId || ALLOWED_TOOLS.test(e.tool)) return next(e)
    const { approved } = await read($, gate)
    return approved ? next(e) : { deny: DENY }
  }).catch(($, e, next) => next(e))
}
