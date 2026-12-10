import type { SshProfile, SshSaveRequest, SshTestResult } from '@shared/ssh'

/**
 * SSH 配置的渲染层封装。机密只在 save/test 的请求里出现一次，
 * 列表永远只回 SshProfile（hasSecret 表示「已存凭据」）。
 */

export async function listSshProfiles(): Promise<SshProfile[]> {
  return (await window.api?.ssh?.list().catch(() => [])) ?? []
}

export async function saveSshProfile(request: SshSaveRequest): Promise<SshProfile[]> {
  const api = window.api?.ssh
  if (!api) throw new Error('SSH 模块不可用')
  return api.save(request)
}

export async function removeSshProfile(id: string): Promise<SshProfile[]> {
  const api = window.api?.ssh
  if (!api) throw new Error('SSH 模块不可用')
  return api.remove(id)
}

export async function testSshProfile(request: SshSaveRequest): Promise<SshTestResult> {
  const api = window.api?.ssh
  if (!api) throw new Error('SSH 模块不可用')
  return api.test(request)
}
