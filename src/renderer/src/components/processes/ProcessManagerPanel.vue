<script setup lang="ts">
import { computed, onMounted, ref } from 'vue'
import type { ProcessInfo, ProcessNode, ProcessTree, ProcessOrigin } from '@shared/processManager'

/**
 * 「进程管理器」面板：以主应用为根，按 ppid 画成一棵进程树。
 *
 * 每一行是一个真实进程，带 CPU / 内存 / PID；点箭头折叠、点「结束」杀进程
 * （进程组首领按整组杀，叶子只杀自己）。
 * 不在树上的残留组（shell 退出后跑掉的 &、nohup）单独列在底部。
 *
 * 只在面板打开时查一次，不做轮询；手动看一眼按「刷新」。
 */
const props = withDefaults(defineProps<{ closable?: boolean }>(), { closable: false })
const emit = defineEmits<{ close: [] }>()

const tree = ref<ProcessTree | null>(null)
const error = ref('')
const busyPid = ref(0)
/** 首次加载中：Windows 的快照要起一次 PowerShell（约 1s），不能先闪一句“还没有进程”。 */
const loading = ref(true)
/** 折叠起来的 pid：默认全展开，点箭头才收起 */
const collapsed = ref(new Set<number>())

async function load(): Promise<void> {
  const api = window.api?.processManager
  if (!api) {
    loading.value = false
    return
  }
  loading.value = true
  try {
    tree.value = await api.tree()
    error.value = ''
  } catch (err) {
    error.value = err instanceof Error ? err.message : String(err)
  } finally {
    loading.value = false
  }
}

onMounted(() => {
  void load()
})

interface Row {
  node: ProcessNode
  depth: number
}

const rows = computed<Row[]>(() => {
  const out: Row[] = []
  const walk = (node: ProcessNode, depth: number): void => {
    out.push({ node, depth })
    if (collapsed.value.has(node.pid)) return
    for (const child of node.children) walk(child, depth + 1)
  }
  if (tree.value?.root) walk(tree.value.root, 0)
  return out
})

const detached = computed<ProcessInfo[]>(() => tree.value?.detached ?? [])

const processCount = computed(() => {
  let count = 0
  const walk = (node: ProcessNode): void => {
    count += 1
    node.children.forEach(walk)
  }
  if (tree.value?.root) walk(tree.value.root)
  return count
})

const groupCount = computed(() => {
  let count = 0
  const walk = (node: ProcessNode): void => {
    if (node.leader) count += 1
    node.children.forEach(walk)
  }
  if (tree.value?.root) walk(tree.value.root)
  return count
})

function toggle(node: ProcessNode): void {
  if (node.children.length === 0) return
  const next = new Set(collapsed.value)
  if (next.has(node.pid)) next.delete(node.pid)
  else next.add(node.pid)
  collapsed.value = next
}

function isCollapsed(node: ProcessNode): boolean {
  return collapsed.value.has(node.pid)
}

async function kill(node: ProcessNode): Promise<void> {
  if (busyPid.value) return
  busyPid.value = node.pid
  try {
    await window.api?.processManager.kill({
      sessionId: node.sessionId ?? undefined,
      // 组首领整组杀（pty 的 shell + 它拉起的一切），其余只杀自己
      pgid: node.leader ? node.pgid : undefined,
      pid: node.pid,
      tag: node.tag || undefined
    })
    await load()
  } catch (err) {
    error.value = err instanceof Error ? err.message : String(err)
  } finally {
    busyPid.value = 0
  }
}

async function killGroup(row: ProcessInfo): Promise<void> {
  if (busyPid.value) return
  busyPid.value = row.pgid
  try {
    await window.api?.processManager.kill({
      sessionId: row.sessionId ?? undefined,
      pgid: row.pgid,
      tag: row.tag || undefined
    })
    await load()
  } catch (err) {
    error.value = err instanceof Error ? err.message : String(err)
  } finally {
    busyPid.value = 0
  }
}

const ORIGIN_HINT: Record<ProcessOrigin, string> = {
  shell_exec: '工具拉起的进程',
  terminal: '终端页签里启动的进程',
  app: '主应用自己的子进程'
}

function memLabel(kb: number): string {
  if (kb <= 0) return '—'
  if (kb >= 1024 * 1024) return `${(kb / 1024 / 1024).toFixed(1)}G`
  if (kb >= 1024) return `${Math.round(kb / 1024)}M`
  return `${kb}K`
}

function cpuLabel(cpu: number): string {
  if (cpu <= 0) return '0'
  return cpu >= 10 ? String(Math.round(cpu)) : cpu.toFixed(1)
}

function formatElapsed(ms: number): string {
  const total = Math.max(0, Math.floor(ms / 1000))
  const minutes = Math.floor(total / 60)
  const seconds = total % 60
  if (minutes >= 60) return `${Math.floor(minutes / 60)}h ${minutes % 60}m`
  if (minutes > 0) return `${minutes}m ${seconds}s`
  return `${seconds}s`
}

/** 目录只留末尾两段，路径太长会把一行撑开；完整路径放在 title 里。 */
function dirLabel(cwd: string): string {
  const parts = cwd.split(/[\\/]/).filter(Boolean)
  if (parts.length <= 2) return cwd
  return `…/${parts.slice(-2).join('/')}`
}

/** 悬停提示：命令行 + pid/pgid + 目录 + 跑多久 + 来源。 */
function rowTitle(node: ProcessNode): string {
  const lines = [node.command, `pid ${node.pid} · pgid ${node.pgid} · ${ORIGIN_HINT[node.origin]}`]
  if (node.title) lines.push(node.title)
  if (node.cwd) lines.push(node.cwd)
  if (node.taskId) lines.push(node.taskId)
  lines.push(`已运行 ${formatElapsed(node.elapsedMs)}`)
  return lines.join('\n')
}
</script>

<template>
  <div class="flex min-h-0 min-w-0 flex-1 flex-col bg-[var(--ec-canvas)]">
    <div class="flex h-10 shrink-0 items-center gap-2 border-b border-[var(--ec-border)] px-4">
      <span class="text-xs font-medium text-[var(--ec-fg)]">进程管理器</span>
      <span class="text-xs text-[var(--ec-fg-muted)]">
        {{ processCount }} 个进程 · {{ groupCount }} 个进程组
      </span>
      <span
        v-if="detached.length > 0"
        class="rounded bg-[color-mix(in_srgb,var(--ec-attention)_14%,transparent)] px-1.5 py-0.5 text-[10px] text-[var(--ec-attention)]"
        title="shell 已退出但进程还在跑：多半是 &、nohup 留下的"
      >
        {{ detached.length }} 条脱离会话
      </span>
      <span class="min-w-0 flex-1" />
      <button
        type="button"
        class="rounded-md px-2 py-1 text-xs text-[var(--ec-fg-muted)] hover:bg-[var(--ec-canvas-inset)] hover:text-[var(--ec-fg)]"
        title="立即刷新"
        @click="load"
      >
        刷新
      </button>
      <button
        v-if="props.closable"
        type="button"
        class="flex h-7 w-7 shrink-0 items-center justify-center rounded-md text-[var(--ec-fg-muted)] hover:bg-[color-mix(in_srgb,var(--ec-danger)_14%,transparent)] hover:text-[var(--ec-danger)]"
        title="关闭（Esc）"
        @click="emit('close')"
      >
        <svg
          width="13"
          height="13"
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          stroke-width="2"
        >
          <path d="M18 6L6 18M6 6l12 12" />
        </svg>
      </button>
    </div>

    <div class="min-h-0 flex-1 overflow-auto">
      <div
        v-if="error"
        class="m-4 rounded-lg bg-[color-mix(in_srgb,var(--ec-danger)_12%,transparent)] px-3 py-2 text-xs text-[var(--ec-danger)]"
      >
        {{ error }}
      </div>

      <!-- 列头：名称自适应，其余固定宽度，和下面的行对齐 -->
      <div
        v-if="rows.length > 0"
        class="sticky top-0 z-10 flex h-6 items-center gap-2 border-b border-[var(--ec-border)] bg-[var(--ec-canvas)] px-3 text-[10px] text-[var(--ec-fg-muted)]"
      >
        <span class="min-w-0 flex-1 pl-6">进程名</span>
        <span class="w-12 shrink-0 text-right">CPU%</span>
        <span class="w-14 shrink-0 text-right">内存</span>
        <span class="w-16 shrink-0 text-right">PID</span>
        <span class="w-10 shrink-0" />
      </div>

      <div
        v-if="rows.length === 0 && !error && loading"
        class="flex h-full flex-col items-center justify-center gap-2 text-xs text-[var(--ec-fg-muted)]"
      >
        <span>正在读取进程列表…</span>
      </div>

      <div
        v-else-if="rows.length === 0 && !error"
        class="flex h-full flex-col items-center justify-center gap-2 text-xs text-[var(--ec-fg-muted)]"
      >
        <svg
          width="28"
          height="28"
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          stroke-width="1.6"
        >
          <rect x="3" y="4" width="18" height="16" rx="3" />
          <path d="M7 9l2.5 2.5L7 14M12 15h4" />
        </svg>
        <span>还没有启动任何进程</span>
        <span class="opacity-70">跑个命令或启动服务后，重新打开这里就能看到</span>
      </div>

      <div v-if="rows.length > 0" class="py-1">
        <div
          v-for="row in rows"
          :key="row.node.pid"
          class="group flex h-7 items-center gap-2 pr-2 hover:bg-[var(--ec-canvas-inset)]"
          :style="{ paddingLeft: `${12 + row.depth * 16}px` }"
          :title="rowTitle(row.node)"
        >
          <button
            type="button"
            class="flex h-4 w-4 shrink-0 items-center justify-center rounded text-[var(--ec-fg-muted)]"
            :class="row.node.children.length === 0 ? 'invisible' : 'hover:text-[var(--ec-fg)]'"
            :aria-label="isCollapsed(row.node) ? '展开' : '折叠'"
            @click="toggle(row.node)"
          >
            <svg
              width="9"
              height="9"
              viewBox="0 0 12 12"
              fill="none"
              stroke="currentColor"
              stroke-width="1.6"
              class="transition-transform"
              :class="isCollapsed(row.node) ? '-rotate-90' : ''"
            >
              <path d="M2 4l4 4 4-4" />
            </svg>
          </button>
          <span
            class="min-w-0 flex-1 truncate text-xs"
            :class="row.depth === 0 ? 'font-medium' : ''"
          >
            {{ row.node.name }}
            <span
              v-if="row.node.origin === 'terminal'"
              class="ml-1.5 rounded bg-[var(--ec-canvas-inset)] px-1 py-[1px] align-middle text-[10px] text-[var(--ec-fg-muted)]"
            >
              终端
            </span>
            <span
              v-else-if="row.node.taskId"
              class="ml-1.5 rounded bg-[color-mix(in_srgb,var(--ec-accent)_14%,transparent)] px-1 py-[1px] align-middle text-[10px] text-[var(--ec-accent)]"
            >
              {{ row.node.taskId }}
            </span>
          </span>
          <span class="w-12 shrink-0 text-right font-mono text-[11px] text-[var(--ec-fg-muted)]">
            {{ cpuLabel(row.node.cpu) }}
          </span>
          <span class="w-14 shrink-0 text-right font-mono text-[11px] text-[var(--ec-fg-muted)]">
            {{ memLabel(row.node.memoryKb) }}
          </span>
          <span class="w-16 shrink-0 text-right font-mono text-[11px] text-[var(--ec-fg-muted)]">
            {{ row.node.pid }}
          </span>
          <button
            type="button"
            class="invisible w-10 shrink-0 rounded px-1 py-0.5 text-[10px] text-[var(--ec-fg-muted)] hover:text-[var(--ec-danger)] group-hover:visible disabled:opacity-50"
            :disabled="busyPid === row.node.pid"
            :title="
              row.node.leader
                ? '结束这个进程组（含它拉起的子进程）'
                : '结束这个进程（子进程会被系统收养）'
            "
            @click="kill(row.node)"
          >
            结束
          </button>
        </div>
      </div>

      <!-- 逃出进程树的残留组：不在树上，单独列 -->
      <div v-if="detached.length > 0" class="mt-2 border-t border-[var(--ec-border)] py-1">
        <p class="px-4 py-1 text-[10px] text-[var(--ec-fg-muted)]">
          脱离会话的进程（shell 已退出，子孙还在跑）
        </p>
        <div
          v-for="row in detached"
          :key="`${row.kind}-${row.pgid}`"
          class="group flex items-start gap-2 px-4 py-1.5 hover:bg-[var(--ec-canvas-inset)]"
        >
          <div class="min-w-0 flex-1">
            <div class="truncate text-xs" :title="row.command">{{ row.title }}</div>
            <div class="truncate font-mono text-[10px] text-[var(--ec-fg-muted)]">
              pgid {{ row.pgid }} · {{ row.memberCount }} 个子进程<span v-if="row.cwd">
                · {{ dirLabel(row.cwd) }}</span
              >
            </div>
          </div>
          <button
            type="button"
            class="invisible shrink-0 rounded px-1 py-0.5 text-[10px] text-[var(--ec-fg-muted)] hover:text-[var(--ec-danger)] group-hover:visible disabled:opacity-50"
            :disabled="busyPid === row.pgid"
            title="结束整个进程组"
            @click="killGroup(row)"
          >
            结束
          </button>
        </div>
      </div>
    </div>
  </div>
</template>
