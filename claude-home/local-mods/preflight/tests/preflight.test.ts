import { expect, mock, test } from 'claude-code/testing'

import { gateAction, isApproval, isNewTask } from '../hooks/register'

test('only the four approval words (alone) approve', async () => {
  for (const t of ['go', 'Go', ' proceed ', '"run"', 'adjusted', 'GO!', '`go`']) expect(isApproval(t)).toBe(true)
  for (const t of ['run the tests on foo', 'go ahead and delete it', 'proceed with caution please', 'good', '']) expect(isApproval(t)).toBe(false)
})

test('a long message is a new task, a short reply is not', async () => {
  expect(isNewTask('make the pre-flight check also compulsory for every prompt')).toBe(true)
  expect(isNewTask('Update copy')).toBe(false)
  expect(isNewTask('yes do it')).toBe(false)
})

test('slash commands and approvals open the gate, new tasks close it, short replies leave it', async () => {
  expect(gateAction('/graphify .', true)).toBe('open')
  expect(gateAction('go', false)).toBe('open')
  expect(gateAction('fix the login bug that logs people out after a minute', false)).toBe('close')
  expect(gateAction('Update copy', false)).toBe('keep')
  expect(gateAction('run the tests on foo', false)).toBe('keep')
})

test('tools are refused until approval, then run; subagents and display tools always pass', async ($, on) => {
  let stored: unknown
  let version = 0
  on('state.get', () => ({ value: { value: stored, version } }))
  on('state.set', (_, e) => {
    stored = (e as { value?: unknown }).value
    version++
    return { value: { version } } as never
  })
  on('ui.status', () => ({ value: undefined }) as never)
  on('prompt.submit', (_, e) => ({ text: e.text, context: e.context }) as never)
  const call = (tool: string, extra: Record<string, unknown> = {}) => $.tool.call({ tool, ...extra } as never)
  on('tool.call', () => ({ result: 'ran', text: 'ran' }) as never)
  const origin = { kind: 'composer' } as const
  await $.prompt.submit({ text: 'please add a settings page with dark mode and a save button', origin, wait: false } as never)
  expect(JSON.stringify(await call('Bash', { command: 'ls' }))).toContain('Pre-Flight not approved')
  expect(JSON.stringify(await call('mcp__visualize__show_widget'))).not.toContain('Pre-Flight not approved')
  expect(JSON.stringify(await call('Bash', { command: 'ls', agentId: 'a1' }))).not.toContain('Pre-Flight not approved')
  await $.prompt.submit({ text: 'go', origin, wait: false } as never)
  expect(JSON.stringify(await call('Bash', { command: 'ls' }))).not.toContain('Pre-Flight not approved')
})
