/**
 * 三头六臂 —— Host half。
 *
 * 两处入口，同一套能力：
 *   · 左侧栏「三头六臂」→ 全局：MCP 服务器、技能、工具，改的是所有会话；
 *   · 输入框「三头六臂」→ 会话：同样三块开关，只改这一个会话。
 *
 * 三块共用一套约定：读 GET、写 POST + JSON，路由都在 /six-arms/* 下。
 * 会话级与全局级的开关语义也统一：关掉的东西不再进这一层会话的上下文，
 * 但仍按名字保留，明确点名时照样能调。
 */
import { applyMcp } from './lib/mcp.js'
import { applySkills } from './lib/skills.js'
import { applyTools } from './lib/tools.js'
import { createSessionPolicy } from './lib/session.js'
import { logTiming, startLagProbe } from './lib/timing.js'

export const name = 'three-head-six-arms'

/** 三块各自要用的服务；缺一个就整体不启动，免得只亮半边。 */
export const inject = ['webServer', 'tools', 'skills', 'agents', 'pluginManager']

export async function apply(ctx) {
  const bootAt = Date.now()
  const mark = (event, extra) => logTiming('host', event, { sinceApplyMs: Date.now() - bootAt, ...extra })
  mark('apply-start')
  startLagProbe()

  const hooks = { onHiddenChanged: () => {} }
  const mcp = applyMcp(ctx, hooks)
  mark('mcp-applied')
  // 预热只填一份缓存，别让它挡在启动路径上（要读配置、问 pluginManager）。
  // 预热完可能才拿到「从会话拿掉」的服务器名单，补一次影子重装。
  const warmAt = Date.now()
  void mcp.warm(ctx)
    .then(() => {
      mark('mcp-warm-done', { warmMs: Date.now() - warmAt })
      try {
        hooks.onHiddenChanged()
      } catch {
        /* 工具页还没接好就等它自己同步 */
      }
    })
    .catch((error) => {
      console.warn('[三头六臂] MCP 预热失败：', error && error.message ? error.message : error)
    })

  // 会话策略先就位：工具页和技能页都要按它的名单装影子。
  const session = createSessionPolicy(ctx)
  await session.ready
  mark('session-ready')

  const tools = await applyTools(ctx, {
    hiddenToolNames: mcp.hiddenToolNames,
    serverTitles: mcp.serverTitles,
    disabledServerNames: mcp.disabledServerNames,
    sessionOffTools: (agent) => session.offToolNames(agent),
    sessionOffMcp: (agent) => session.offMcpServers(agent),
    sessionOnTools: (agent) => session.onToolNames(agent),
    sessionOnMcp: (agent) => session.onMcpServers(agent),
  })
  // MCP 页改了隐藏名单后，请工具页重装影子（连接不动，只是上下文里看不见）。
  hooks.onHiddenChanged = () => {
    void tools.resyncGates()
  }
  mark('tools-ready')

  const skills = applySkills(ctx, {
    sessionOffSkills: (agent) => session.offSkillNames(agent),
    sessionOnSkills: (agent) => session.onSkillNames(agent),
    allSessionOffSkills: () => session.allOffSkillNames(),
  })

  // 会话面板的读写：目录借工具页/技能页，改完把两边的影子都重装一遍。
  session.attach({
    tools,
    skills,
    // 全局「从会话拿掉」的服务器：会话面板要把它们显示成「全局已关」。
    hiddenToolNames: mcp.hiddenToolNames,
    // 服务器全量卡片（含未连接、已停用的）：会话面板按它列，不再从工具反推。
    serverCards: mcp.serverCards,
    resync: async () => {
      await tools.resyncGates()
      skills.resync()
    },
  })
  mark('skills-session-attached')

  console.log('[三头六臂] 全局与会话两套接口已就绪')
  mark('apply-end')
}
