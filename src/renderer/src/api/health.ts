import { sdkCall } from '@/lib/sdk'

/** 服务端健康检查。 */
export function getHealth(): Promise<{ status: string }> {
  return sdkCall((client) => client.health.status())
}
