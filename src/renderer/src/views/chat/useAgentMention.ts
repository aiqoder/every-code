import { computed, nextTick, ref, watch, type ComputedRef, type Ref } from 'vue'
import {
  applyMentionPick,
  filterMentionAgents,
  findMentionToken,
  type MentionAgent,
  type MentionToken
} from './agentMention'

/** 输入框对外暴露的最小能力：替换整段文本并落光标。 */
interface MentionArea {
  setValue(text: string, caret?: number): void
  focusAt(pos?: number): void
}

export interface AgentMentionHost {
  /** 本机可召唤的智能体。 */
  agents: () => MentionAgent[]
  /** 当前会话自己的主智能体：不能 @ 自己。 */
  excludeAgentId?: () => string
  /** 输入框里的纯文本 */
  text: () => string
  setText: (value: string) => void
  /** 富输入组件实例，选中后用来落光标 */
  area: () => MentionArea | null
}

/** 「@」召唤菜单的状态与操作。 */
export interface AgentMentionController {
  token: Ref<MentionToken | null>
  active: Ref<number>
  items: ComputedRef<MentionAgent[]>
  open: ComputedRef<boolean>
  total: ComputedRef<number>
  refresh: (pos?: number) => void
  track: (pos: number) => void
  moveActive: (delta: number) => void
  setActive: (index: number) => void
  pick: (index: number) => void
  close: () => void
  handleKeys: (event: KeyboardEvent) => boolean
}

/**
 * 输入框「@」召唤的交互状态。
 *
 * 和「/」技能菜单同一套骨架（token 识别、过滤、键盘导航、选中替换），
 * 但候选是智能体而不是技能，选中后插入的是 `@名称 `。
 */
export function useAgentMention(host: AgentMentionHost): AgentMentionController {
  const token = ref<MentionToken | null>(null)
  const active = ref(0)
  /** Esc 关闭后，同一个 token 不再自动弹出；继续输入或换位置才恢复。 */
  const dismissed = ref(false)
  const caret = ref(0)
  let picking = false

  const items = computed<MentionAgent[]>(() => {
    const current = token.value
    if (!current || dismissed.value) return []
    return filterMentionAgents(host.agents(), current.query, host.excludeAgentId?.() || '')
  })

  const open = computed(() => items.value.length > 0)
  const total = computed(
    () =>
      host
        .agents()
        .filter((agent) => agent.agentId && agent.agentId !== (host.excludeAgentId?.() || ''))
        .length
  )

  watch(
    () => items.value.length,
    (count) => {
      if (active.value >= count) active.value = Math.max(0, count - 1)
    }
  )

  function refresh(pos?: number): void {
    if (picking) return
    if (pos != null) caret.value = pos
    const found = findMentionToken(host.text(), caret.value)
    const prev = token.value
    if (!found || !prev || found.start !== prev.start || found.query !== prev.query) {
      dismissed.value = false
      active.value = 0
    }
    token.value = found
  }

  function track(pos: number): void {
    caret.value = pos
    refresh()
  }

  function moveActive(delta: number): void {
    const count = items.value.length
    if (!count) return
    active.value = (active.value + delta + count) % count
  }

  function setActive(index: number): void {
    active.value = index
  }

  function pick(index: number): void {
    const current = token.value
    const item = items.value[index]
    if (!current || !item) return
    const area = host.area()
    const result = applyMentionPick(host.text(), current, item.name)
    host.setText(result.text)
    token.value = null
    dismissed.value = false
    picking = true
    void nextTick(() => {
      area?.setValue(result.text, result.caret)
      area?.focusAt(result.caret)
      picking = false
    })
  }

  function close(): void {
    token.value = null
    dismissed.value = false
  }

  /** 菜单打开时的按键语义；返回 true 表示这次按键已经处理掉。 */
  function handleKeys(event: KeyboardEvent): boolean {
    if (!open.value) return false
    if (event.key === 'ArrowDown') {
      event.preventDefault()
      moveActive(1)
      return true
    }
    if (event.key === 'ArrowUp') {
      event.preventDefault()
      moveActive(-1)
      return true
    }
    if (event.key === 'Enter' || event.key === 'Tab') {
      event.preventDefault()
      pick(active.value)
      return true
    }
    if (event.key === 'Escape') {
      event.preventDefault()
      dismissed.value = true
      return true
    }
    return false
  }

  return {
    token,
    active,
    items,
    open,
    total,
    refresh,
    track,
    moveActive,
    setActive,
    pick,
    close,
    handleKeys
  }
}
