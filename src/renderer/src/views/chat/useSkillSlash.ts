import { computed, nextTick, ref, watch, type ComputedRef, type Ref } from 'vue'
import {
  applySkillPick,
  filterQuickActions,
  filterSkills,
  findSlashToken,
  removeSlashToken,
  type QuickAction,
  type SkillOption,
  type SlashMenuItem,
  type SlashToken
} from './skillSlash'

/** 输入框对外暴露的最小能力：替换整段文本并落光标。 */
interface SlashArea {
  setValue(text: string, caret?: number): void
  focusAt(pos?: number): void
}

export interface SkillSlashHost {
  /** 当前智能体绑定的技能 */
  skills: () => SkillOption[]
  /** 输入框里的纯文本 */
  text: () => string
  setText: (value: string) => void
  /** 富输入组件实例，选中技能后用来落光标 */
  area: () => SlashArea | null
  /** 选中 /git、/edit 这类快捷功能 */
  onAction?: (page: QuickAction['page']) => void
  /** 菜单刚打开：让上层刷新一次技能绑定 */
  onOpen?: () => void
  /** 是否把 /git、/edit 这类快捷功能混进菜单，默认开启；编辑旧消息时只需要技能 */
  quickActions?: () => boolean
}

/** 「/」菜单的状态与操作，两个输入框各自持有一份。 */
export interface SkillSlashController {
  token: Ref<SlashToken | null>
  active: Ref<number>
  items: ComputedRef<SlashMenuItem[]>
  open: ComputedRef<boolean>
  skillTotal: ComputedRef<number>
  skillNames: ComputedRef<string[]>
  refresh: (pos?: number) => void
  track: (pos: number) => void
  moveActive: (delta: number) => void
  setActive: (index: number) => void
  pick: (index: number) => void
  close: () => void
  handleKeys: (event: KeyboardEvent) => boolean
}

/**
 * 输入框「/」选技能的交互状态。
 *
 * 聊天主输入框和「编辑消息」共用这套逻辑：token 识别、过滤、键盘导航、
 * 选中后替换文本并落光标，两处行为保持一致。
 */
export function useSkillSlash(host: SkillSlashHost): SkillSlashController {
  const token = ref<SlashToken | null>(null)
  const active = ref(0)
  /** Esc 关闭后，同一个 token 不再自动弹出；继续输入或换位置才恢复。 */
  const dismissed = ref(false)
  /** 当前光标在纯文本里的位置。 */
  const caret = ref(0)
  /** 选中替换后、光标落位前，忽略一次重算，避免菜单闪回。 */
  let picking = false

  const items = computed<SlashMenuItem[]>(() => {
    const current = token.value
    if (!current || dismissed.value) return []
    const withActions = host.quickActions?.() ?? true
    const actions = withActions
      ? filterQuickActions(current.query).map<SlashMenuItem>((item) => ({
          kind: 'action',
          name: item.name,
          description: item.description,
          page: item.page
        }))
      : []
    const skills = filterSkills(host.skills(), current.query).map<SlashMenuItem>((item) => ({
      kind: 'skill',
      name: item.name,
      description: item.description
    }))
    return [...actions, ...skills]
  })

  const open = computed(() => items.value.length > 0)
  const skillTotal = computed(() => host.skills().length)
  const skillNames = computed(() => host.skills().map((skill) => skill.name))

  watch(
    () => items.value.length,
    (count) => {
      if (active.value >= count) active.value = Math.max(0, count - 1)
    }
  )

  /** 输入、点击、方向键移动光标后重算斜杠 token；pos 省略时沿用上次光标。 */
  function refresh(pos?: number): void {
    if (picking) return
    if (pos != null) caret.value = pos
    const found = findSlashToken(host.text(), caret.value)
    const prev = token.value
    // 菜单从关闭变成打开：先让上层刷新一次技能绑定，避免刚绑好的技能看不到。
    if (found && !prev) host.onOpen?.()
    if (!found || !prev || found.start !== prev.start || found.query !== prev.query) {
      dismissed.value = false
      active.value = 0
    }
    token.value = found
  }

  /** 输入或光标变化：先记光标再重算。 */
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
    // 快捷功能不插文本：去掉刚输入的 /git，再让上层打开页面。
    if (item.kind === 'action') {
      const result = removeSlashToken(host.text(), current)
      host.setText(result.text)
      token.value = null
      dismissed.value = false
      picking = true
      void nextTick(() => {
        area?.setValue(result.text, result.caret)
        picking = false
      })
      if (item.page) host.onAction?.(item.page)
      return
    }
    const result = applySkillPick(host.text(), current, item.name)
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

  /**
   * 菜单打开时的按键语义；返回 true 表示这次按键已经处理掉，
   * 调用方不要再走「回车发送」那条路。
   */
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
    skillTotal,
    skillNames,
    refresh,
    track,
    moveActive,
    setActive,
    pick,
    close,
    handleKeys
  }
}
