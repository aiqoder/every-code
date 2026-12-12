import { defineStore } from 'pinia'
import { ref } from 'vue'

/** 设置弹窗的分区 id；和 SettingsDialog 里的页签一一对应。 */
export type SettingsTab = 'general' | 'models'

/**
 * 应用级 UI 状态：目前只有设置弹窗的开关与默认页签。
 *
 * 设置弹窗挂在侧栏底部（SidebarFooter），但聊天输入框的「配置自定义模型…」
 * 也要能打开它到「模型」页签。走一份轻量 store，避免把设置弹窗塞进聊天页、
 * 或者用事件总线到处传。
 */
export const useUiStore = defineStore('ui', () => {
  const settingsOpen = ref(false)
  const settingsTab = ref<SettingsTab>('general')

  function openSettings(tab: SettingsTab = 'general'): void {
    settingsTab.value = tab
    settingsOpen.value = true
  }

  function closeSettings(): void {
    settingsOpen.value = false
  }

  return { settingsOpen, settingsTab, openSettings, closeSettings }
})
