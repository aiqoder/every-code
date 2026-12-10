import { defineStore } from 'pinia'
import { ref } from 'vue'
import type { SshProfile, SshSaveRequest } from '@shared/ssh'
import { listSshProfiles, removeSshProfile, saveSshProfile } from '@/api/ssh'

/**
 * SSH 服务器配置的渲染层视图。
 *
 * 数据真相源在主进程（userData/ssh-profiles.json）；这里只是缓存，给维护页面
 * 和终端「新建页签」下拉共用。页签、会话由终端注册表管，这里不碰。
 */
export const useSshStore = defineStore('ssh', () => {
  const profiles = ref<SshProfile[]>([])
  const loading = ref(false)
  const error = ref('')

  async function refresh(): Promise<void> {
    loading.value = true
    error.value = ''
    try {
      profiles.value = await listSshProfiles()
    } catch (err) {
      error.value = err instanceof Error ? err.message : '加载 SSH 配置失败'
    } finally {
      loading.value = false
    }
  }

  async function save(request: SshSaveRequest): Promise<void> {
    profiles.value = await saveSshProfile(request)
  }

  async function remove(id: string): Promise<void> {
    profiles.value = await removeSshProfile(id)
  }

  function ensureLoaded(): void {
    if (!loading.value && profiles.value.length === 0 && !error.value) void refresh()
  }

  return { profiles, loading, error, refresh, save, remove, ensureLoaded }
})
