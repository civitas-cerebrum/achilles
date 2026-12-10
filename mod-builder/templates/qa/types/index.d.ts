/** The /__MOD__ loop in this session: on or off, and the claim handed to the agent, until the CLI settles it. */
export type QaLoop = {
  on: boolean
  /** The claim the agent is working: `<event id>:<stage>`. */
  claim?: string
  /** Ticket and stage of that claim, for the status line. */
  label?: string
}

declare module 'claude-code' {
  interface PluginState {
    '__MOD__': {
      loop: Shaped<QaLoop>
    }
  }
}
