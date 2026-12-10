<script setup lang="ts">
import { computed, onMounted, ref, watch } from 'vue'
import UiPopover from '@/components/ui/UiPopover.vue'
import BrowserIcon from '@/components/icons/BrowserIcon.vue'
import TerminalPromptIcon from '@/components/icons/TerminalPromptIcon.vue'
import SshIcon from '@/components/icons/SshIcon.vue'
import { useSshStore } from '@/stores/sshStore'

/**
 * 浏览器 / 终端图标组的共用下拉：单层直出——浏览器 / 终端、
 * SSH 服务器分组（点一台直接连）和「维护服务器…」入口。
 * 触发器由父组件插槽提供，和两枚图标合并成一体式 Split Button。
 *
 * 用 UiPopover（Teleport 到 body + 自动翻转），因为它挂在标签栏里，
 * 标签栏本身是 overflow-x-auto，absolute 浮层会被裁掉。
 *
 * 浮层展开时面板会把浏览器 view 挂起（见 DetailPanel 的 suspended 汇总），
 * 否则 WebContentsView 会盖在菜单上。
 */
const props = withDefaults(defineProps<{ disabled?: boolean; allowTerminal?: boolean }>(), {
  allowTerminal: true
})

const emit = defineEmits<{
  browser: []
  terminal: []
  /** 点了一台 SSH 服务器：参数是 profile id，连接/开页签由父级做。 */
  ssh: [profileId: string]
  /** 「维护服务器…」入口：跳 SSH 维护页由父级/这里做路由跳转。 */
  manage: []
  'update:open': [value: boolean]
}>()

const anchor = ref<HTMLElement | null>(null)
const open = ref(false)
let hoverTimer: ReturnType<typeof setTimeout> | null = null

const ssh = useSshStore()

// 菜单挂载时就取一次配置；新增/编辑在维护页里发生，打开菜单时再刷一遍
onMounted(() => void ssh.ensureLoaded())
watch(open, (value) => {
  if (value) void ssh.refresh()
})

// 把开合状态传给父级：菜单展开时必须挂起浏览器 WebContentsView，否则会盖住菜单。
watch(open, (value) => emit('update:open', value))

/** 外部（⌘T）也能请求弹菜单。 */
function toggle(): void {
  if (props.disabled) return
  cancelHoverClose()
  open.value = !open.value
}

function cancelHoverClose(): void {
  if (hoverTimer) {
    clearTimeout(hoverTimer)
    hoverTimer = null
  }
}

/** 鼠标移入图标组就弹下拉；已开着时不重置层级，别把二级选项打断回第一层。 */
function openOnHover(): void {
  if (props.disabled) return
  cancelHoverClose()
  open.value = true
}

/** 移出后延迟一小会儿再关：留出跨过锚点与浮层之间缝隙的时间。 */
function scheduleHoverClose(): void {
  if (props.disabled) return
  cancelHoverClose()
  hoverTimer = setTimeout(() => {
    hoverTimer = null
    open.value = false
  }, 180)
}

/** ⌘T 也能请求弹菜单（与悬停/点击同层）。 */
function openCreateMenu(): void {
  if (props.disabled) return
  open.value = true
}

watch(open, (value) => {
  if (!value) cancelHoverClose()
})

function choose(kind: 'browser' | 'terminal'): void {
  open.value = false
  if (kind === 'browser') emit('browser')
  else emit('terminal')
}

function connect(profileId: string): void {
  open.value = false
  emit('ssh', profileId)
}

/** SSH 服务器很多时浮层会很长，最多直接列六台，其余引导去维护页。 */
const maxSshEntries = 6

function openManage(): void {
  open.value = false
  emit('manage')
}

const entries = computed(() =>
  [
    {
      key: 'browser' as const,
      label: '打开浏览器',
      hint: '内嵌网页',
      icon: BrowserIcon
    },
    {
      key: 'terminal' as const,
      label: '打开终端',
      hint: '在当前目录起 shell',
      icon: TerminalPromptIcon
    }
  ].filter((entry) => props.allowTerminal || entry.key !== 'terminal')
)

defineExpose({ openMenu: () => toggle(), openCreateMenu })
</script>

<template>
  <div
    ref="anchor"
    class="new-tab-wrap relative inline-flex"
    @pointerenter="openOnHover"
    @pointerleave="scheduleHoverClose"
  >
    <slot />

    <UiPopover v-model:open="open" :anchor="anchor" :max-width="240" :gap="4">
      <div
        class="flex flex-col gap-0.5 p-1"
        @pointerenter="cancelHoverClose"
        @pointerleave="scheduleHoverClose"
      >
          <button
            v-for="entry in entries"
            :key="entry.key"
            type="button"
            class="flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left text-xs text-[var(--ec-fg)] hover:bg-[var(--ec-canvas-inset)]"
            @click="choose(entry.key)"
          >
            <component
              :is="entry.icon"
              width="14"
              height="14"
              class="shrink-0 text-[var(--ec-fg-muted)]"
            />
            <span class="min-w-0 flex-1 truncate">{{ entry.label }}</span>
            <span class="shrink-0 text-[10px] text-[var(--ec-fg-muted)]">{{ entry.hint }}</span>
          </button>

          <!-- 区块: SSH 快速连接分组 · .new-tab-ssh（第一层直接可见，点一台直接连） -->
          <div v-if="ssh.profiles.length > 0" class="new-tab-ssh">
            <p class="new-tab-ssh__label">SSH 服务器</p>
            <button
              v-for="profile in ssh.profiles.slice(0, maxSshEntries)"
              :key="profile.id"
              type="button"
              class="flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left text-xs text-[var(--ec-fg)] hover:bg-[var(--ec-canvas-inset)]"
              @click="connect(profile.id)"
            >
              <SshIcon width="14" height="14" class="shrink-0 text-[var(--ec-fg-muted)]" />
              <span class="min-w-0 flex-1 truncate">{{ profile.name }}</span>
              <span class="shrink-0 text-[10px] text-[var(--ec-fg-muted)]">
                {{ profile.username }}@{{ profile.host }}
              </span>
            </button>
            <button
              v-if="ssh.profiles.length > maxSshEntries"
              type="button"
              class="new-tab-ssh__more"
              @click="openManage"
            >
              还有 {{ ssh.profiles.length - maxSshEntries }} 台，去维护页查看…
            </button>
          </div>

          <button
            type="button"
            class="flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left text-xs text-[var(--ec-fg-muted)] hover:bg-[var(--ec-canvas-inset)] hover:text-[var(--ec-fg)]"
            @click="openManage"
          >
            <SshIcon width="14" height="14" class="shrink-0" />
            <span class="min-w-0 flex-1 truncate">维护服务器…</span>
          </button>
      </div>
    </UiPopover>
  </div>
</template>

<style scoped>
/* 头部是窗口拖拽区；插槽里的图标按钮必须单独声明 no-drag。 */
.new-tab-wrap,
.new-tab-wrap :slotted(button) {
  -webkit-app-region: no-drag;
}

/* 区块: SSH 快速连接分组 · .new-tab-ssh */
.new-tab-ssh {
  display: flex;
  flex-direction: column;
  gap: 2px;
  margin-top: 2px;
  padding-top: 4px;
  border-top: 1px solid var(--ec-border);
}
.new-tab-ssh__label {
  padding: 2px 8px 0;
  font-size: 10px;
  color: var(--ec-fg-muted);
  opacity: 0.75;
}
.new-tab-ssh__more {
  padding: 2px 8px 2px 30px;
  font-size: 10px;
  color: var(--ec-fg-muted);
  text-align: left;
}
.new-tab-ssh__more:hover {
  color: var(--ec-fg);
}
</style>
