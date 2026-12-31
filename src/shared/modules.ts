import type { GwkConfig, ModuleDefinition, ModuleId } from "./types.js";

export const MODULE_DEFINITIONS: ModuleDefinition[] = [
  {
    id: "health.netStallReload",
    group: "health",
    title: "网络死流重载",
    description: "忙状态但无打开的流请求且 DOM 静止超阈值时刷新同标签页（保留 <crust-task> 豁免）",
    defaultEnabled: true,
    tier: "unsupervised",
    thresholdKeys: ["netStallMin", "maxReloadsPerHour", "reloadCooldownMin"],
  },
  {
    id: "health.silentBusyReload",
    group: "health",
    title: "忙无变化重载",
    description: "显示正在生成但长时间无任何活动时自动刷新同标签页（保留 <crust-task> 豁免）",
    defaultEnabled: true,
    tier: "unsupervised",
    thresholdKeys: ["silentBusyReloadMin", "maxReloadsPerHour", "reloadCooldownMin"],
  },
  {
    id: "health.skeletonReload",
    group: "health",
    title: "空壳页自愈重载",
    description: "未要求登录但长期没有输入框（加载成空壳）时有限次重载同标签页",
    defaultEnabled: true,
    tier: "unsupervised",
    thresholdKeys: ["skeletonReloadSec", "maxReloadsPerHour", "reloadCooldownMin"],
  },
  {
    id: "health.hungRendererReload",
    group: "health",
    title: "渲染卡死重载",
    description: "CDP 调用超时（渲染进程卡死）时强制重载恢复标签页",
    defaultEnabled: true,
    tier: "unsupervised",
    thresholdKeys: ["tickTimeoutMs", "maxReloadsPerHour", "reloadCooldownMin"],
  },
  {
    id: "health.viewBlockedReload",
    group: "health",
    title: "视图阻断重载",
    description: "会话视图持续被非回合错误阻断时有限次刷新，确保看到真实最新状态",
    defaultEnabled: true,
    tier: "unsupervised",
    thresholdKeys: ["viewBlockedReloadSec", "maxReloadsPerHour", "reloadCooldownMin"],
  },
  {
    id: "health.tabDriftRecovery",
    group: "health",
    title: "标签漂移回跳",
    description: "已绑定会话的标签页跳离目标 URL（如回到 /app）时自动导航回去",
    defaultEnabled: true,
    tier: "unsupervised",
    thresholdKeys: [],
  },
  {
    id: "health.dedupeTabs",
    group: "health",
    title: "重复标签去重",
    description: "同一会话最多保留一个标签页，多开的重复标签立刻关闭",
    defaultEnabled: true,
    tier: "unsupervised",
    thresholdKeys: [],
  },
  {
    id: "health.breakDismiss",
    group: "health",
    title: "休息提醒自动关",
    description: "仅关闭单一「知道了 / Got it」按钮的纯告知休息弹窗，不碰其他确认框",
    defaultEnabled: true,
    tier: "unsupervised",
    thresholdKeys: [],
  },
  {
    id: "discovery.autoOpen",
    group: "discovery",
    title: "自动发现新会话",
    description: "监听侧边栏置顶与最近区，新会话自动开标签并套用全局默认策略",
    defaultEnabled: true,
    tier: "unsupervised",
    thresholdKeys: ["discoveryIntervalSec", "topWindow", "maxOpensPerCycle", "pinnedProbeIntervalSec"],
  },
  {
    id: "discovery.memoryReclaim",
    group: "discovery",
    title: "内存与槽位回收",
    description: "严格限制同时打开的会话标签页上限，按空闲与内存预算回收旧标签",
    defaultEnabled: true,
    tier: "unsupervised",
    thresholdKeys: ["maxOpenTabs", "closeIdleMin", "loadingGraceMin", "reopenCooldownMin", "maxTabMemoryMb"],
  },
  {
    id: "approval.autoAllow",
    group: "approval",
    title: "自动批准 Allow",
    description: "优先点击「在此对话中允许 / Allow for this chat」，永不点击「不允许」",
    defaultEnabled: true,
    tier: "unsupervised",
    thresholdKeys: [],
  },
  {
    id: "approval.choiceCard",
    group: "approval",
    title: "方案选择卡自动提交",
    description: "默认关闭；开启后优先选中「推荐 / 默认」项并提交方案选择卡",
    defaultEnabled: false,
    tier: "unsupervised",
    thresholdKeys: [],
  },
  {
    id: "continue.sentinel",
    group: "continue",
    title: "哨兵符号自动续跑",
    description: "零 LLM 确定性识别独立成行的 <<<GW_REQ:CONTINUE>>>，按回合实例去重后发精确「继续」",
    defaultEnabled: true,
    tier: "unsupervised",
    thresholdKeys: ["settleMs", "maxSendAttempts", "reconcileMaxChecks", "reconcileIntervalMs"],
  },
  {
    id: "continue.errorPattern",
    group: "continue",
    title: "报错规则自动续跑",
    description: "零 LLM 匹配「Gemini 目前无法回答。请稍后重试。」等已知回合报错后发精确「继续」",
    defaultEnabled: true,
    tier: "unsupervised",
    thresholdKeys: ["settleMs", "maxSendAttempts", "reconcileMaxChecks", "reconcileIntervalMs"],
  },
  {
    id: "sandbox.diskCleanup",
    group: "sandbox",
    title: "沙箱满盘自动清理",
    description: "优先响应 <<<GW_REQ:DISK_CLEANUP>>>，兜底匹配满盘报错并安全清理远程代码执行数据",
    defaultEnabled: true,
    tier: "unsupervised",
    thresholdKeys: ["diskGraceMin", "diskCooldownMin"],
  },
  {
    id: "sandbox.driveBusGrant",
    group: "sandbox",
    title: "Drive 总线写授权",
    description: "默认关闭；开启后响应 <<<GW_REQ:DRIVE_WRITE>>> 或写保护拦截，发送固定本地模板授权写入总线目录（绝不回显不可信文本）",
    defaultEnabled: false,
    tier: "unsupervised",
    thresholdKeys: ["driveGrantCooldownMin"],
  },
  {
    id: "supervision.llmClassifier",
    group: "supervision",
    title: "AI 四分类监督",
    description: "有监督：对无哨兵的新完结回复或未知报错调无工具 LLM 分四类（继续/汇报/等异步/求助）",
    defaultEnabled: false,
    tier: "supervised",
    thresholdKeys: ["settleMs"],
  },
  {
    id: "supervision.manager",
    group: "supervision",
    title: "Manager 介入升级",
    description: "有监督：在 <<<GW_REQ:HELP>>>、写保护受阻、频繁 Allow 抖动或清理失败时唤醒外部 Manager 灵活协助",
    defaultEnabled: false,
    tier: "supervised",
    thresholdKeys: ["highAllowBurstCount", "highAllowBurstMin"],
  },
  {
    id: "supervision.notify",
    group: "supervision",
    title: "外部通知与回调",
    description: "有监督：在登录失效、确认发送不确定、需要求助或达成可选 goal 时发送通知/Webhook",
    defaultEnabled: false,
    tier: "supervised",
    thresholdKeys: [],
  },
];

export const MODULE_MAP: Record<ModuleId, ModuleDefinition> = Object.fromEntries(
  MODULE_DEFINITIONS.map((m) => [m.id, m]),
) as Record<ModuleId, ModuleDefinition>;

export const ALL_MODULE_IDS: ModuleId[] = MODULE_DEFINITIONS.map((m) => m.id);

export const DEFAULT_MODULES: Record<ModuleId, boolean> = Object.fromEntries(
  MODULE_DEFINITIONS.map((m) => [m.id, m.defaultEnabled]),
) as Record<ModuleId, boolean>;

export function resolveEffectiveModules(
  config: GwkConfig,
  overrides: Partial<Record<ModuleId, boolean>> = {},
): Record<ModuleId, boolean> {
  const out = {} as Record<ModuleId, boolean>;
  for (const id of ALL_MODULE_IDS) {
    out[id] = typeof overrides[id] === "boolean" ? overrides[id]! : config.modules[id] === true;
  }
  return out;
}
