export type Gate = { approved: boolean }

declare module 'claude-code' {
  interface PluginState {
    preflight: { gate: Shaped<Gate> }
  }
}
