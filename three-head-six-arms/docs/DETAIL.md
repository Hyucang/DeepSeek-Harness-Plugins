# Three Heads Six Arms

**One plugin, two entries, the same switches.**

| Entry | Scope | What it looks like |
|---|---|---|
| Sidebar → More → Three Heads Six Arms | every session | a full page with MCP / Skills / Tools tabs |
| The "Three Heads Six Arms" button in the composer | the current session only | the same tabs in a popup, plus a compaction threshold |

Both share one promise: **what you switch off leaves that layer's session context but stays callable by name.** The model will not reach for it on its own; when you name it, it still works.

## Global: the sidebar

- **MCP servers**: one card per server. The switch takes its tools out of sessions (connection untouched); stop/start really unloads and reloads it.
- **Skills**: built-in and third-party blocks, each with a master switch. A disabled skill is not offered in any session; `/name` still injects it by hand.
- **Tools**: built-in tools flat, MCP tools grouped per server. A disabled tool leaves the context and stays callable by name.

## Session: the composer

The composer button opens the same panel, but writes the **current session's** policy:

- **Compaction threshold** (only here): a slider in K, absolute. After every turn, once the session goes idle, the context size is measured and compacted at that amount. The cap is 80% of the window, the same notch as the built-in compaction: whichever fires first compacts once.
- **MCP / Skills / Tools**: same switches, scoped to this session. Rows that are already off globally are tagged "off globally" and cannot be toggled here.
- Taking an MCP server out of a session only hides its tools from that session; stopping the server is still a sidebar action.

## Three boundaries

- **State stays where it was**: skills in `~/.dsh/skill-manager/state.json`, tools in `~/.dsh/tool-manager/state.json`, the MCP hidden list in `~/.dsh/three-head-six-arms/mcp-hidden.json`, session policies in `~/.dsh/three-head-six-arms/sessions.json`.
- **The old context guard migrates**: on first start the session switches move over from `~/.dsh/context-guard/state.json`; its percentage threshold is converted to an absolute amount the first time the window is known.
- **Nothing else is touched**: skill files and other config keys stay as they are; MCP enablement is written only through the Host's plugin manager.

## Self-test

`node test.mjs` (temporary HOME, never touches your real config). Covers session catalogs, threshold clamping, per-session tool/MCP/skill shadows, global re-enable not dropping session shadows, compaction only at the threshold, and the legacy migration.

