import { sdkCall } from '@/lib/sdk'

export type { AuthUser } from 'chengzi-agent-sdk/browser'
import type { AuthUser } from 'chengzi-agent-sdk/browser'

/** 当前登录用户。 */
export function getMe(): Promise<AuthUser> {
  return sdkCall((client) => client.auth.me())
}
