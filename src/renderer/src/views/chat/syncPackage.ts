import { syncPackageAgent } from '@/api/packages'

/**
 * 把已安装插件同步成服务器上的智能体（re-export）。
 *
 * 具体实现在 @/api/packages：走控制台同款 REST 接口（/agents、/library/tools、
 * /library/skills）做幂等 upsert，包自有工具/技能按 (用户, 本机客户端, 名字)
 * 归属本客户端；内置工具由服务端「全局工具库」统一提供，不再随包同步。
 *
 * 返回服务端智能体主键，供本机记录 remoteId 使用（定时任务依赖服务端数字 id）。
 */
export { syncPackageAgent }
