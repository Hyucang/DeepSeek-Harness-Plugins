# Three Heads Six Arms

**One plugin, two entries, the same switches.**

| Entry | Scope | What it looks like |
|---|---|---|
| Sidebar → More → Three Heads Six Arms | every session | a full page with MCP / Skills / Tools tabs |
| The "Three Heads Six Arms" button in the composer | the current session only | the same tabs in a popup |

Both share one promise: **what you switch off leaves that layer's session context but stays callable by name.** The model will not reach for it on its own; when you name it, it still works.

## Global: the sidebar

- **MCP servers**: one card per server. The switch takes its tools out of sessions (connection untouched); stop/start really unloads and reloads it.
- **Skills**: built-in and third-party blocks, each with a master switch. A disabled skill is not offered in any session; `/name` still injects it by hand.
- **Tools**: built-in tools flat, MCP tools grouped per server. A disabled tool leaves the context and stays callable by name. Each row shows its call count (zero-use rows are tagged "never used"); "Details" reveals the Chinese usage note and return note.

## Tool ledger

- **Usage includes history**: live calls count as they happen, and a background scan of the local session logs (current store plus the archive) merges past calls into the totals; unchanged logs are skipped.
- **Three scopes**: the session panel switches between "this session", "this workspace", and "all"; the sidebar has no session, so it shows "all".
- **Where the notes come from**: the Chinese note is looked up by tool name; tools without an entry fall back to their English description.
- **Double-click to write your own note**: expand "Details" and double-click the text to edit; notes save to `~/.dsh/tool-manager/notes.json` and win over the built-in text, and "Restore default" removes yours. Tools without a dictionary entry fall back to their English description instead of a blank.
- **Custom categories**: "Manage categories" creates, renames, and deletes groups (one level of subgroups), and drag ⠿ reorders them; "Batch" selects several tools and moves them to a target group at once. Duplicate names are rejected, and deleting a group sends its tools to "Unclassified".
- **Read-only**: the ledger view issues no writes and changes no schema.

## Session: the composer

The composer button opens the same panel, but writes the **current session's** policy:

- **MCP / Skills / Tools**: same switches, scoped to this session. Rows that are already off globally are tagged "off globally" and cannot be toggled here.
- Taking an MCP server out of a session only hides its tools from that session; stopping the server is still a sidebar action.

## Three boundaries

- **State stays where it was**: skills in `~/.dsh/skill-manager/state.json`, tools in `~/.dsh/tool-manager/state.json`, tool usage in `~/.dsh/tool-manager/tool-stats.json`, custom categories in `~/.dsh/tool-manager/categories.json`, your notes in `~/.dsh/tool-manager/notes.json`, the MCP hidden list in `~/.dsh/three-head-six-arms/mcp-hidden.json`, session policies in `~/.dsh/three-head-six-arms/sessions.json`.
- **The old context guard migrates**: on first start the session switches move over from `~/.dsh/context-guard/state.json`.
- **Nothing else is touched**: skill files and other config keys stay as they are; MCP enablement is written only through the Host's plugin manager.

## Self-test

`node test.mjs` (temporary HOME, never touches your real config). Covers session catalogs, per-session tool/MCP/skill shadows, global re-enable not dropping session shadows, the legacy migration, usage counting across three scopes, and the persisted cache.

