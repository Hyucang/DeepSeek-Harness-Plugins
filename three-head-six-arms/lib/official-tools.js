/**
 * 官方内置工具名单（对应 DSH 0.2.2-rc.1 源码里 31 个 tool-* 包，
 * 加上配置驱动与 mcp-resources / plugin-manager / plugin-market 的 9 个）。
 *
 * 工具定义本身不记录来源（ToolDefinition 没有来源字段），所以只能靠这份名单判断；
 * DSH 升级后如果增删工具，这个文件需要同步更新——名单外的会落到「插件」分类。
 */
export const OFFICIAL_TOOL_NAMES = new Set([
  // 31 个 tool-* 包里静态可数的 54 个
  'apply_patch', 'edit', 'read', 'read_image', 'write',
  'glob', 'grep',
  'bash', 'pwsh',
  'cordis_inspect', 'cordis_inspect_list', 'cordis_inspect_query',
  'create_goal', 'get_goal', 'update_goal',
  'job_kill', 'job_list', 'job_output',
  'lsp', 'present',
  'ralph',
  'schedule_create', 'schedule_edit', 'schedule_list', 'schedule_view',
  'session_event_read', 'session_event_search', 'session_event_trace', 'session_search', 'session_trace',
  'skill', 'str_replace_editor',
  'todo_write',
  'web_fetch', 'web_search',
  'working_directory', 'load_workspace_dependencies',
  'create_worktree',
  'terminal_close', 'terminal_list', 'terminal_open', 'terminal_read', 'terminal_send', 'terminal_signal',
  'ask_user_question',
  'interrupt_agent', 'list_agents', 'send_message', 'wait_agent',
  'team_task_create', 'team_task_get', 'team_task_list', 'team_task_update', 'spawn_teammate',
  'list_subagent_models',
  // 以下 9 个不在 tool-* 包里，或名字由配置决定
  'subagent', 'subagent_fork', 'workflow', 'exit_plan_mode',
  'subagent_claude_code',
  // deliverables/office 包：按技能激活，也属于官方内置
  'office_create', 'office_render', 'office_convert', 'office_recalculate',
  'list_mcp_resources', 'list_mcp_resource_templates', 'read_mcp_resource',
  'plugin_manager', 'plugin_market',
])

/** 名字以 mcp__ 开头的都是 MCP 工具。 */
export function isMcpToolName(name) {
  return typeof name === 'string' && name.startsWith('mcp__')
}

/** official / mcp / plugin 三分类。 */
export function categoryOfTool(name) {
  if (isMcpToolName(name)) return 'mcp'
  return OFFICIAL_TOOL_NAMES.has(name) ? 'official' : 'plugin'
}
