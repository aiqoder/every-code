<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import type {
  GitBranchListResult,
  GitCommit,
  GitCommitDetail,
  GitDiffResult,
  GitFileStatus,
  GitRepoInfo,
  GitStashEntry,
  GitStatusResult,
  GitWorktree
} from '@shared/git'
import { gitService } from '@/lib/gitService'
import {
  addHiddenEntry,
  isHidden,
  loadHidden,
  removeHiddenEntry,
  saveHidden,
  toHiddenEntry
} from '@/lib/gitHidden'
import { resolveCommitAgentId } from '@/lib/commitAgent'
import { generateCommitMessage } from '@/api/gitCommit'
import { listAgents } from '@/api/catalog'
import { useDialog, useMessage } from '@/components/ui/feedback'
import GitChangeList from './GitChangeList.vue'
import GitDiffView from './GitDiffView.vue'
import GitCommitBox from './GitCommitBox.vue'
import GitHistoryList from './GitHistoryList.vue'
import GitBranchList from './GitBranchList.vue'
import GitStashList from './GitStashList.vue'
import GitCommitDetailView from './GitCommitDetail.vue'
import GitPullDialog from './GitPullDialog.vue'

/**
 * Git 面板：左栏上下文（变更/历史/分支/储藏）+ 中栏差异 + 右栏提交与仓库状态。
 *
 * 原则：所有写操作都先刷新模型再渲染，不靠乐观更新猜结果；
 * 失败时把 git 原始 stderr 放在提交框下方，不吞错。
 * 面板可见时才轮询 status，关闭即停，避免大仓库白跑。
 */
const props = defineProps<{ dir: string }>()

type Tab = 'changes' | 'history' | 'branches' | 'stash'

const message = useMessage()
const dialog = useDialog()

const tab = ref<Tab>('changes')
const repo = ref<GitRepoInfo | null>(null)
const status = ref<GitStatusResult | null>(null)
const branches = ref<GitBranchListResult | null>(null)
const commits = ref<GitCommit[]>([])
const hasMore = ref(false)
const commitDetail = ref<GitCommitDetail | null>(null)
const selectedOid = ref('')
const stash = ref<GitStashEntry[]>([])
/** 工作区列表：分支面板按它分组，也决定哪条分支被占用。 */
const worktrees = ref<GitWorktree[]>([])

const selectedRel = ref('')
/** 中栏给用户看的解释（例如点到了未跟踪目录）。 */
const notice = ref('')
const diff = ref<GitDiffResult | null>(null)
const diffStaged = ref(false)
const diffLoading = ref(false)

const busy = ref(false)
const busyLabel = ref('')
const actionError = ref('')
const actionOutput = ref('')
/** 正在等服务端 git 工程师写提交说明；与 busy（执行 git 写操作）分开，互不阻塞。 */
const generatingCommit = ref(false)

const commitBox = ref<InstanceType<typeof GitCommitBox> | null>(null)

/** 已配置的远端名（来自分支列表的 remotes 字段）。 */
const branchRemotes = computed(() => branches.value?.remotes || [])

const staged = computed(() => status.value?.staged || [])
// 未跟踪也在「变更」里（VSCode 语义）：它们仍需要一次 add 才能入库。
// 文件树里它们与 .gitignore 命中的文件一起灰显，作为视觉提示。
const rawUnstaged = computed(() => status.value?.unstaged || [])
/**
 * 用户在面板里「忽略」的路径：只影响变更列表的显示，不写 .gitignore，
 * 也不改动 git 的忽略规则；已暂存的文件不受影响（那是准备提交的内容）。
 */
const hidden = ref<string[]>([])
const unstaged = computed(() =>
  rawUnstaged.value.filter((file) => !isHidden(file.rel, hidden.value))
)
const conflicted = computed(() => status.value?.conflicted || [])
// 忽略只影响列表显示：判断「工作区是否干净」按真实的 status 算，
// 免得被忽略的改动让储藏、空状态提示说错话。
const allClean = computed(
  () => !staged.value.length && !rawUnstaged.value.length && !conflicted.value.length
)

const selectedFile = computed<GitFileStatus | null>(() => {
  const rel = selectedRel.value
  if (!rel) return null
  return (
    [...staged.value, ...unstaged.value, ...conflicted.value].find((f) => f.rel === rel) || null
  )
})

const canStageSelected = computed(() => !!selectedFile.value && !selectedFile.value.staged)

/** 统一包一层忙碌态：期间禁掉重复点击，结束后刷新模型。 */
async function run(
  label: string,
  task: () => Promise<{ ok: boolean; error?: string; output?: string }>
): Promise<boolean> {
  if (busy.value) return false
  busy.value = true
  busyLabel.value = label
  actionError.value = ''
  actionOutput.value = ''
  try {
    const res = await task()
    if (!res.ok) {
      actionError.value = res.error || `${label}失败`
      message.error(res.error || `${label}失败`)
      return false
    }
    if (res.output) actionOutput.value = res.output
    return true
  } finally {
    busy.value = false
    busyLabel.value = ''
  }
}

async function refreshRepo(): Promise<void> {
  if (!props.dir) return
  repo.value = await gitService.repo(props.dir)
}

async function refreshStatus(): Promise<void> {
  if (!props.dir) return
  const res = await gitService.status(props.dir)
  status.value = res
  if (res.ok && selectedRel.value) {
    const still = [...staged.value, ...unstaged.value, ...conflicted.value].some(
      (f) => f.rel === selectedRel.value
    )
    if (!still) clearSelection()
  }
}

async function refreshLog(): Promise<void> {
  const res = await gitService.log(props.dir, { limit: 20 })
  commits.value = res.commits
  hasMore.value = res.hasMore
}

async function refreshBranches(): Promise<void> {
  branches.value = await gitService.branches(props.dir)
}

async function refreshWorktrees(): Promise<void> {
  if (!props.dir) {
    worktrees.value = []
    return
  }
  const res = await gitService.worktrees(props.dir)
  worktrees.value = res.worktrees
}

async function refreshStash(): Promise<void> {
  const res = await gitService.stashList(props.dir)
  stash.value = res.entries
}

async function refreshAll(): Promise<void> {
  await refreshRepo()
  if (!repo.value?.isRepo) {
    status.value = null
    return
  }
  await Promise.all([
    refreshStatus(),
    refreshLog(),
    refreshBranches(),
    refreshStash(),
    refreshWorktrees()
  ])
}

const refreshing = ref(false)
/** 正在执行 git init；期间禁用按钮，避免连点。 */
const initializingRepo = ref(false)

/**
 * 手动刷新：外部改文件、切分支、用终端 push 之后，面板里的列表不会自己变，
 * 这个按钮把仓库信息、变更、历史、分支、储藏全部重读一遍。
 */
async function manualRefresh(): Promise<void> {
  if (refreshing.value || busy.value) return
  refreshing.value = true
  try {
    await refreshAll()
    message.success(repo.value?.isRepo ? '已刷新 Git 信息' : '当前目录仍未检测到 Git 仓库')
  } finally {
    refreshing.value = false
  }
}

/** 把当前目录初始化为 Git 仓库，成功后立即重读仓库信息与各列表。 */
async function initRepo(): Promise<void> {
  if (!props.dir || initializingRepo.value) return
  initializingRepo.value = true
  try {
    const res = await gitService.init(props.dir)
    if (!res.ok) {
      message.error(res.error || '初始化 Git 仓库失败')
      return
    }
    await refreshAll()
    message.success('已初始化 Git 仓库')
  } finally {
    initializingRepo.value = false
  }
}

function clearSelection(): void {
  selectedRel.value = ''
  notice.value = ''
  diff.value = null
}

async function loadDiff(rel: string, stagedSide?: boolean): Promise<void> {
  notice.value = ''
  // 未跟踪的目录（rel 以 / 结尾）没有文件级 diff，直接给一句可执行的解释，
  // 不要落到「没有差异内容」这种让人以为坏了的空状态。
  if (rel.endsWith('/')) {
    notice.value =
      '这是一个未跟踪目录。点左侧的「暂存」，整个目录会作为新增文件入库，之后就能看到行级差异。'
    diff.value = null
    diffStaged.value = false
    return
  }
  const file = [...staged.value, ...unstaged.value, ...conflicted.value].find((f) => f.rel === rel)
  // 已暂存文件默认看 index 侧，其余看工作区侧。
  const useStaged = stagedSide ?? (!!file?.staged && !file?.unstaged)
  diffLoading.value = true
  const res = await gitService.diff(props.dir, rel, { staged: useStaged })
  diffStaged.value = useStaged
  diff.value = res
  diffLoading.value = false
}

async function selectFile(file: GitFileStatus): Promise<void> {
  selectedRel.value = file.rel
  commitDetail.value = null
  selectedOid.value = ''
  await loadDiff(file.rel)
}

async function toggleDiffSide(): Promise<void> {
  if (!selectedRel.value) return
  await loadDiff(selectedRel.value, !diffStaged.value)
}

async function stageFiles(files: GitFileStatus[]): Promise<void> {
  const rels = files.map((f) => f.newRel || f.rel)
  const ok = await run('暂存', () => gitService.stage(props.dir, rels))
  if (!ok) return
  await refreshStatus()
  if (selectedRel.value) await loadDiff(selectedRel.value, false)
}

async function unstageFiles(files: GitFileStatus[]): Promise<void> {
  const rels = files.map((f) => f.rel)
  const ok = await run('取消暂存', () => gitService.unstage(props.dir, rels))
  if (!ok) return
  // 取消暂存后这些文件只剩工作区改动：若正被忽略规则罩着，它们会直接从列表消失。
  // 用户刚主动操作过它们，这里顺手恢复显示，避免以为改动丢了。
  const nextHidden = hidden.value.filter((entry) => !rels.some((rel) => isHidden(rel, [entry])))
  if (nextHidden.length !== hidden.value.length) {
    hidden.value = nextHidden
    saveHidden(props.dir, nextHidden)
  }
  await refreshStatus()
  if (selectedRel.value) await loadDiff(selectedRel.value, true)
}

/**
 * 在变更列表里忽略一个文件或整个目录。
 *
 * 只维护面板自己的显示清单（按工作目录存在本机），不写 .gitignore、
 * 不改仓库设置；随时可以在「已忽略」里恢复。
 */
function hidePath(rel: string, isDir: boolean): void {
  const entry = toHiddenEntry(rel, isDir)
  if (!entry) return
  hidden.value = addHiddenEntry(hidden.value, entry)
  saveHidden(props.dir, hidden.value)
  if (selectedRel.value && isHidden(selectedRel.value, hidden.value)) clearSelection()
  message.info(`已在变更列表里忽略「${entry.replace(/\/+$/, '')}」，未写入 .gitignore`)
}

function unhidePath(entry: string): void {
  hidden.value = removeHiddenEntry(hidden.value, entry)
  saveHidden(props.dir, hidden.value)
}

function unhideAll(): void {
  hidden.value = []
  saveHidden(props.dir, [])
}

/** 忽略清单按工作目录保存：切目录时换一份，切回来还能恢复原样。 */
watch(
  () => props.dir,
  (dir) => {
    hidden.value = dir ? loadHidden(dir) : []
  },
  { immediate: true }
)

function discardFiles(files: GitFileStatus[]): void {
  const rels = files.map((f) => f.rel)
  const first = files[0]
  dialog.warning({
    title:
      files.length > 1 ? `丢弃 ${files.length} 个文件的改动？` : `丢弃「${first?.rel}」的改动？`,
    content: '未提交的修改会丢失；丢弃前会自动留一个备份引用，可在仓库里用 git reset 找回。',
    positiveText: '丢弃',
    danger: true,
    onPositiveClick: async () => {
      const ok = await run('丢弃', () => gitService.discard(props.dir, rels))
      if (!ok) return
      clearSelection()
      await refreshStatus()
    }
  })
}

async function doCommit(input: {
  message: string
  amend: boolean
  signoff: boolean
}): Promise<void> {
  const ok = await run('提交', () => gitService.commit(props.dir, input))
  if (!ok) return
  commitBox.value?.clear()
  await Promise.all([refreshStatus(), refreshLog(), refreshBranches()])
  message.success(input.amend ? '已改写上一次提交' : '提交完成')
}

/**
 * 生成提交说明：服务端内置 git 工程师一次性处理补丁，不建会话、不留聊天记录。
 * 暂存区有内容就按暂存区写，否则按全部未提交改动写。
 */
async function generateMessage(): Promise<void> {
  if (generatingCommit.value || busy.value) return
  generatingCommit.value = true
  actionError.value = ''
  try {
    const context = await gitService.commitContext(props.dir)
    if (!context.ok) {
      message.error(context.error || '没有可生成说明的改动')
      return
    }
    // 智能体在本机安装，本地只记用哪个；没选过时默认找 git-engineer。
    const agents = await listAgents().catch(() => [])
    const agentId = resolveCommitAgentId(agents)
    if (!agentId) {
      message.error('还没有可用的提交说明智能体，请先在能力中心安装智能体，再到「设置 - 通用」里选择')
      return
    }
    // 智能体的提示词在本机包里，服务端没有，生成时要一起带过去。
    const pkg = (await window.api?.loop?.listAgentHome?.().catch(() => null))?.packages?.find(
      (item) => item.id === agentId
    )
    if (!pkg?.systemPrompt) {
      message.error('没有读到这个智能体的提示词，请在能力中心重新安装后再试')
      return
    }
    // 沿用聊天里选过的模型；没有时交给服务端取该账号第一个可用模型。
    const remembered = Number(localStorage.getItem('everycode.modelId'))
    const modelId = Number.isFinite(remembered) && remembered > 0 ? remembered : 0
    const result = await generateCommitMessage(context, {
      agentId,
      modelId,
      localPrompt: pkg.systemPrompt,
      localAgentName: pkg.name
    })
    commitBox.value?.fill(result.message)
    const scope = context.staged ? '暂存区' : '未提交改动'
    message.success(
      `已由${result.agent || 'Git 工程师'}根据${scope} ${context.files.length} 个文件生成提交说明${
        result.model ? `（${result.model}）` : ''
      }`
    )
  } catch (err) {
    const text = err instanceof Error ? err.message : String(err)
    // 旧服务端没有这条路由时，把排查方向说清楚，别只丢一个 404。
    message.error(
      /404|not found/i.test(text) ? '服务端还没有提交说明接口，请更新并重启服务端' : text
    )
  } finally {
    generatingCommit.value = false
  }
}

async function fetchRemote(): Promise<void> {
  const ok = await run('拉取远端', () => gitService.remoteOp(props.dir, { action: 'fetch' }))
  if (ok) {
    await Promise.all([refreshRepo(), refreshStatus(), refreshBranches()])
    message.success('已获取远端更新')
  }
}

/** 拉取弹窗：从哪条远端分支拉、用什么策略，都由用户选。 */
const pullOpen = ref(false)

function openPull(): void {
  if (!repo.value?.isRepo) return
  pullOpen.value = true
}

async function pullRemote(payload: {
  remote: string
  branch?: string
  strategy: 'ff-only' | 'merge' | 'rebase'
}): Promise<void> {
  pullOpen.value = false
  const ok = await run('Pull', () => gitService.remoteOp(props.dir, { action: 'pull', ...payload }))
  if (ok) {
    await Promise.all([refreshRepo(), refreshStatus(), refreshLog(), refreshBranches()])
    message.success(`已从 ${payload.remote}${payload.branch ? `/${payload.branch}` : ' 上游'} 拉取`)
    return
  }
  actionError.value =
    (actionError.value || '') + '\n可在「拉取」弹窗里改用合并或变基策略，或换成其他远端分支再试。'
}

async function pushRemote(force = false): Promise<void> {
  if (force) {
    dialog.warning({
      title: '强制推送？',
      content:
        '会用本地历史覆盖远端，仅在自己的分支上使用。走 --force-with-lease，远端有新提交时会拒绝。',
      positiveText: '强制推送',
      danger: true,
      onPositiveClick: async () => {
        const ok = await run('强制推送', () =>
          gitService.remoteOp(props.dir, { action: 'push', forceWithLease: true })
        )
        if (ok) {
          await refreshRepo()
          message.success('已强制推送')
        }
      }
    })
    return
  }
  const needsUpstream = !repo.value?.upstream
  const ok = await run('推送', () =>
    gitService.remoteOp(
      props.dir,
      needsUpstream
        ? { action: 'push', remote: 'origin', setUpstream: true, branch: repo.value?.branch }
        : { action: 'push' }
    )
  )
  if (ok) {
    await refreshRepo()
    message.success('已推送')
  }
}

async function selectCommit(oid: string): Promise<void> {
  selectedOid.value = oid
  commitDetail.value = await gitService.commitDetail(props.dir, oid)
}

async function loadMoreCommits(): Promise<void> {
  const res = await gitService.log(props.dir, { limit: 20, skip: commits.value.length })
  commits.value = [...commits.value, ...res.commits]
  hasMore.value = res.hasMore
}

function revertCommit(oid: string): void {
  dialog.warning({
    title: '反向提交？',
    content: '会为这次提交生成一个新的反向提交，不改写历史；后续可以正常推送。',
    positiveText: '反向提交',
    onPositiveClick: async () => {
      const ok = await run('revert', () => gitService.revert(props.dir, oid))
      if (ok) {
        await Promise.all([refreshStatus(), refreshLog()])
        message.success('已生成反向提交')
      }
    }
  })
}

async function copyHash(oid: string): Promise<void> {
  if (!oid) return
  await navigator.clipboard?.writeText(oid)
  message.info('已复制提交哈希')
}

async function switchBranch(name: string): Promise<void> {
  const ok = await run('切换分支', () => gitService.branchOp(props.dir, { action: 'switch', name }))
  if (!ok) return
  clearSelection()
  await refreshAll()
  message.success(`已切换到 ${name}`)
}

async function createBranch(name: string, from?: string): Promise<void> {
  const ok = await run('新建分支', () =>
    gitService.branchOp(props.dir, { action: 'create', name, from, checkout: true })
  )
  if (!ok) return
  await refreshAll()
  message.success(from ? `已从 ${from} 创建并切换到 ${name}` : `已创建并切换到 ${name}`)
}

async function deleteBranchConfirmed(name: string, force: boolean): Promise<boolean> {
  const ok = await run(force ? '强制删除分支' : '删除分支', () =>
    gitService.branchOp(props.dir, { action: 'delete', name, force })
  )
  if (!ok) return false
  await Promise.all([refreshBranches(), refreshRepo()])
  message.success('已删除分支')
  return true
}

function deleteBranch(name: string): void {
  dialog.warning({
    title: `删除分支 ${name}？`,
    content: '只删除本地分支；未合并的提交会被 git 拒绝，届时可再选择强制删除。',
    positiveText: '删除',
    danger: true,
    onPositiveClick: async () => {
      const ok = await deleteBranchConfirmed(name, false)
      if (ok) return
      // 分支正被别的工作区检出：git 无论 -d 还是 -D 都会拒绝，直接指出占用它的工作区。
      const usedBy = actionError.value.match(/used by worktree at '([^']+)'/)
      if (usedBy) {
        message.error(
          `分支正被工作区「${usedBy[1]}」检出，先在分支页的「工作区」里移除它，再删分支`
        )
        return
      }
      // 未合并导致拒绝：给一次明确的强制删除机会，避免用户被迫去终端。
      if (!/not fully merged/i.test(actionError.value)) return
      // 等前一个对话框收起再弹，否则新对话框会被直接吞掉。
      window.setTimeout(() => {
        dialog.warning({
          title: `强制删除 ${name}？`,
          content:
            '分支上有未合并的提交，强制删除后这些提交将不再有分支指向（reflog 里仍可找回）。',
          positiveText: '强制删除',
          danger: true,
          onPositiveClick: async () => {
            await deleteBranchConfirmed(name, true)
          }
        })
      }, 150)
    }
  })
}

async function renameBranch(from: string, to: string): Promise<void> {
  const ok = await run('重命名分支', () =>
    gitService.branchOp(props.dir, { action: 'rename', name: from, to })
  )
  if (ok) {
    await Promise.all([refreshBranches(), refreshRepo()])
    message.success('已重命名')
  }
}

/** 移除工作区：目录会被删除，占用的分支随之释放，主仓库不受影响。 */
async function removeWorktreeConfirmed(path: string, force: boolean): Promise<boolean> {
  const ok = await run(force ? '强制移除工作区' : '移除工作区', () =>
    gitService.worktreeOp(props.dir, { action: 'remove', path, force })
  )
  if (!ok) return false
  await Promise.all([refreshWorktrees(), refreshBranches(), refreshRepo()])
  message.success('已移除工作区，它占用的分支现在可以删除了')
  return true
}

function removeWorktree(path: string): void {
  const name = path.split(/[\\/]/).filter(Boolean).pop() || path
  dialog.warning({
    title: `移除工作区「${name}」？`,
    content: `${path}\n\n目录会被整个删除（里面未提交的改动、没推送的提交也会一起丢掉），主仓库和其他工作区不受影响。移除后它占用的分支就能删了。`,
    positiveText: '移除',
    danger: true,
    onPositiveClick: async () => {
      const ok = await removeWorktreeConfirmed(path, false)
      if (ok) return
      // 有未提交改动时 git 会拒绝，这里给一次明确的强制移除机会
      if (!/modified or untracked files|use --force/i.test(actionError.value)) return
      window.setTimeout(() => {
        dialog.warning({
          title: `强制移除「${name}」？`,
          content: '工作区里还有未提交的改动或未跟踪文件，强制移除会把这些内容一起删掉，无法恢复。',
          positiveText: '强制移除',
          danger: true,
          onPositiveClick: async () => {
            await removeWorktreeConfirmed(path, true)
          }
        })
      }, 150)
    }
  })
}

/** 目录已经被手动删掉的工作区，只剩一条登记，用 prune 清干净。 */
async function pruneWorktrees(): Promise<void> {
  const ok = await run('清理工作区登记', () =>
    gitService.worktreeOp(props.dir, { action: 'prune' })
  )
  if (!ok) return
  await Promise.all([refreshWorktrees(), refreshBranches(), refreshRepo()])
  message.success('已清理失效的工作区登记')
}

async function saveStash(text: string, jumpToStash = false): Promise<void> {
  const ok = await run('储藏', () =>
    gitService.stashOp(props.dir, { action: 'save', message: text })
  )
  if (!ok) return
  await Promise.all([refreshStatus(), refreshStash()])
  if (jumpToStash) {
    // 从「变更」页一键储藏后直接切到储藏页，让用户马上看到这条记录和恢复入口
    clearSelection()
    tab.value = 'stash'
    message.success('已储藏当前改动，需要时在列表里点「应用」或「弹出」恢复')
    return
  }
  message.success('已储藏')
}

async function stashApply(index: number, pop: boolean): Promise<void> {
  const ok = await run(pop ? '弹出储藏' : '应用储藏', () =>
    gitService.stashOp(props.dir, { action: pop ? 'pop' : 'apply', index })
  )
  if (!ok) return
  await Promise.all([refreshStatus(), refreshStash()])
  message.success(pop ? '已弹出' : '已应用')
}

function stashDrop(index: number): void {
  dialog.warning({
    title: `删除 stash@{${index}}？`,
    content: '删除后这条储藏记录无法从列表恢复（内容可能仍在 reflog 里，但不在 stash 列表）。',
    positiveText: '删除',
    danger: true,
    onPositiveClick: async () => {
      const ok = await run('删除储藏', () =>
        gitService.stashOp(props.dir, { action: 'drop', index })
      )
      if (ok) {
        await refreshStash()
        message.success('已删除储藏')
      }
    }
  })
}

let pollTimer: ReturnType<typeof setInterval> | null = null

function startPolling(): void {
  stopPolling()
  // 5 秒够跟上外部改动，又不至于在 5 万文件的仓库里反复跑 status。
  pollTimer = setInterval(() => {
    if (busy.value || document.hidden) return
    void refreshStatus()
  }, 5000)
}

function stopPolling(): void {
  if (pollTimer) clearInterval(pollTimer)
  pollTimer = null
}

watch(
  () => props.dir,
  () => {
    clearSelection()
    commits.value = []
    commitDetail.value = null
    selectedOid.value = ''
    void refreshAll()
  }
)

onMounted(() => {
  void refreshAll()
  startPolling()
})

onBeforeUnmount(stopPolling)

defineExpose({
  refresh: refreshAll,
  focusCommit: refreshLog
})
</script>

<template>
  <div class="flex min-h-0 flex-1 flex-col bg-[var(--ec-canvas)] text-[var(--ec-fg)]">
    <!-- 仓库头：分支、领先落后、同步动作 -->
    <div class="flex h-10 shrink-0 items-center gap-2 border-b border-[var(--ec-border)] px-3">
      <svg
        width="14"
        height="14"
        viewBox="0 0 16 16"
        fill="none"
        stroke="currentColor"
        stroke-width="1.6"
        class="text-[var(--ec-accent)]"
      >
        <circle cx="4" cy="3" r="1.6" />
        <circle cx="4" cy="13" r="1.6" />
        <circle cx="12" cy="6" r="1.6" />
        <path d="M4 4.6V11.4M12 7.6v1.4c0 1.6-1.3 2.6-3 2.6H5.6" />
      </svg>
      <span class="max-w-[40%] truncate text-xs font-medium">
        {{
          repo?.isRepo ? repo.branch || (repo.detached ? 'detached' : '未命名分支') : '非 Git 仓库'
        }}
      </span>
      <span v-if="repo?.ahead" class="text-[11px] text-[var(--ec-fg-muted)]"
        >↑{{ repo.ahead }}</span
      >
      <span v-if="repo?.behind" class="text-[11px] text-[var(--ec-fg-muted)]"
        >↓{{ repo.behind }}</span
      >
      <span class="flex-1" />
      <button
        type="button"
        class="rounded-md p-1 text-[var(--ec-fg-muted)] hover:bg-[var(--ec-canvas-inset)] hover:text-[var(--ec-fg)] disabled:opacity-40"
        :disabled="busy || refreshing"
        title="重新读取 Git 信息（分支 / 变更 / 历史 / 储藏）"
        aria-label="刷新 Git 信息"
        @click="manualRefresh"
      >
        <svg
          width="13"
          height="13"
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          stroke-width="2"
          :class="refreshing ? 'animate-spin' : ''"
        >
          <path d="M21 12a9 9 0 1 1-2.6-6.3M21 3v6h-6" />
        </svg>
      </button>
      <span class="mx-0.5 h-3.5 w-px bg-[var(--ec-border)]" />
      <button
        type="button"
        class="rounded-md p-1.5 text-[var(--ec-fg-muted)] hover:bg-[var(--ec-canvas-inset)] hover:text-[var(--ec-fg)] disabled:opacity-40"
        :disabled="busy || !repo?.isRepo"
        title="Fetch：只从远端取回提交并清理已删分支，不动工作区（git fetch --prune）"
        aria-label="Fetch"
        @click="fetchRemote"
      >
        <svg
          width="14"
          height="14"
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          stroke-width="2"
          stroke-linecap="round"
          stroke-linejoin="round"
        >
          <path d="M6.5 15.5a3.5 3.5 0 0 1 .6-7A5.5 5.5 0 0 1 17 9.4a3 3 0 0 1 .4 5.9" />
          <path d="M12 11v7" />
          <path d="M9 15.5l3 3 3-3" />
        </svg>
      </button>
      <button
        type="button"
        class="rounded-md p-1.5 text-[var(--ec-fg-muted)] hover:bg-[var(--ec-canvas-inset)] hover:text-[var(--ec-fg)] disabled:opacity-40"
        :disabled="busy || !repo?.isRepo || !branches?.remotes.length"
        title="Pull：弹窗选择从哪条远端分支拉取，以及合并策略"
        aria-label="Pull"
        @click="openPull"
      >
        <svg
          width="14"
          height="14"
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          stroke-width="2"
          stroke-linecap="round"
          stroke-linejoin="round"
        >
          <path d="M12 4v11" />
          <path d="M8 11l4 4 4-4" />
          <path d="M5 20h14" />
        </svg>
      </button>
      <button
        type="button"
        class="rounded-md p-1.5 text-[var(--ec-fg-muted)] hover:bg-[var(--ec-canvas-inset)] hover:text-[var(--ec-fg)] disabled:opacity-40"
        :disabled="busy || !repo?.isRepo"
        title="Push：推送当前分支（无上游时自动 -u origin 当前分支）"
        aria-label="Push"
        @click="pushRemote(false)"
      >
        <svg
          width="14"
          height="14"
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          stroke-width="2"
          stroke-linecap="round"
          stroke-linejoin="round"
        >
          <path d="M12 20V9" />
          <path d="M8 13l4-4 4 4" />
          <path d="M5 4h14" />
        </svg>
      </button>
      <button
        type="button"
        class="rounded-md p-1.5 text-[var(--ec-fg-muted)] hover:bg-[var(--ec-canvas-inset)] hover:text-[var(--ec-attention,#f5a524)] disabled:opacity-40"
        :disabled="busy || !repo?.isRepo"
        title="Force Push：git push --force-with-lease，远端有新提交时会拒绝"
        aria-label="Force Push"
        @click="pushRemote(true)"
      >
        <svg
          width="14"
          height="14"
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          stroke-width="2"
          stroke-linecap="round"
          stroke-linejoin="round"
        >
          <path d="M7 12.5l5-5 5 5" />
          <path d="M7 18.5l5-5 5 5" />
        </svg>
      </button>
    </div>

    <div
      v-if="repo && !repo.isRepo"
      class="flex flex-1 flex-col items-center justify-center gap-3 px-8 text-center"
    >
      <p class="text-sm">当前目录还不是 Git 仓库</p>
      <p class="max-w-md text-xs text-[var(--ec-fg-muted)]">
        直接在这里初始化即可：创建 .git 目录，不改动现有文件，之后就能暂存和提交。
      </p>
      <button
        type="button"
        class="rounded-md border border-[var(--ec-accent)] bg-[var(--ec-accent)] px-3 py-1.5 text-xs text-white hover:opacity-90 disabled:opacity-50"
        :disabled="initializingRepo"
        @click="initRepo"
      >
        {{ initializingRepo ? '正在初始化…' : '初始化 Git 仓库' }}
      </button>
    </div>

    <div v-else class="flex min-h-0 flex-1">
      <!-- 左栏：上下文 -->
      <aside class="flex w-[290px] shrink-0 flex-col border-r border-[var(--ec-border)]">
        <nav
          class="flex shrink-0 items-center gap-0.5 border-b border-[var(--ec-border)] px-1.5 py-1 text-[11px]"
        >
          <button
            v-for="item in [
              ['changes', `变更 ${staged.length + unstaged.length + conflicted.length}`],
              ['history', '历史'],
              ['branches', '分支'],
              ['stash', stash.length ? `储藏 ${stash.length}` : '储藏']
            ] as const"
            :key="item[0]"
            type="button"
            class="flex-1 rounded-md px-1 py-1 text-[var(--ec-fg-muted)] hover:text-[var(--ec-fg)]"
            :class="
              tab === item[0] ? 'bg-[var(--ec-canvas-inset)] font-medium text-[var(--ec-fg)]' : ''
            "
            @click="((tab = item[0]), (notice = ''))"
          >
            {{ item[1] }}
          </button>
        </nav>

        <div class="flex min-h-0 flex-1 flex-col overflow-auto">
          <GitChangeList
            v-if="tab === 'changes'"
            class="min-h-0 flex-1"
            :staged="staged"
            :unstaged="unstaged"
            :conflicted="conflicted"
            :selected="selectedRel"
            :hidden="hidden"
            @select="selectFile"
            @stage="stageFiles"
            @unstage="unstageFiles"
            @discard="discardFiles"
            @hide="hidePath"
            @unhide="unhidePath"
            @unhide-all="unhideAll"
            @stage-all="stageFiles([...unstaged, ...conflicted])"
            @unstage-all="unstageFiles(staged)"
            @stash="saveStash('', true)"
          />
          <GitHistoryList
            v-else-if="tab === 'history'"
            :commits="commits"
            :has-more="hasMore"
            :loading="busy"
            :selected-oid="selectedOid"
            @select="selectCommit"
            @load-more="loadMoreCommits"
          />
          <GitBranchList
            v-else-if="tab === 'branches'"
            :branches="branches?.branches || []"
            :worktrees="worktrees"
            :detached="!!branches?.detached"
            :head="branches?.head"
            :busy="busy"
            @switch="switchBranch"
            @create="createBranch"
            @delete="deleteBranch"
            @rename="renameBranch"
            @remove-worktree="removeWorktree"
            @prune-worktrees="pruneWorktrees"
          />
          <GitStashList
            v-else
            :entries="stash"
            :busy="busy"
            :has-changes="!allClean"
            @save="saveStash"
            @apply="(index) => stashApply(index, false)"
            @pop="(index) => stashApply(index, true)"
            @drop="stashDrop"
          />
        </div>
      </aside>

      <!-- 中栏：提交详情 / 文件差异 -->
      <div class="flex min-w-0 flex-1 flex-col">
        <GitCommitDetailView
          v-if="tab === 'history' && commitDetail?.ok"
          :detail="commitDetail"
          @revert="revertCommit"
          @copy-hash="copyHash"
          @close="((commitDetail = null), (selectedOid = ''))"
        />
        <div
          v-else-if="notice && tab === 'changes'"
          class="flex flex-1 flex-col items-center justify-center gap-2 px-8 text-center"
        >
          <p class="max-w-md text-xs leading-relaxed text-[var(--ec-fg-muted)]">{{ notice }}</p>
          <button
            v-if="selectedFile && !selectedFile.staged"
            type="button"
            class="rounded-md border border-[var(--ec-border)] px-3 py-1 text-[11px] hover:border-[var(--ec-accent)] hover:text-[var(--ec-accent)]"
            @click="stageFiles([selectedFile])"
          >
            暂存这个目录
          </button>
        </div>
        <GitDiffView
          v-else-if="selectedRel && tab === 'changes'"
          :dir="dir"
          :diff="diff"
          :staged="diffStaged"
          :can-stage="canStageSelected"
          :loading="diffLoading"
          @stage="selectedFile && stageFiles([selectedFile])"
          @unstage="selectedFile && unstageFiles([selectedFile])"
          @toggle-side="toggleDiffSide"
        />
        <div v-else class="flex flex-1 flex-col items-center justify-center gap-2 px-8 text-center">
          <p class="text-xs text-[var(--ec-fg-muted)]">
            {{
              tab === 'history'
                ? '点开一条提交，这里显示它的改动文件与增删统计。'
                : tab === 'changes'
                  ? '左侧点开一个变更文件，这里显示行级差异。'
                  : tab === 'branches'
                    ? '左侧选择分支进行切换、改名或删除。'
                    : '左侧保存或恢复储藏。'
            }}
          </p>
          <p
            v-if="tab !== 'history' && allClean && repo?.isRepo"
            class="text-[11px] text-[var(--ec-fg-muted)]"
          >
            工作区没有改动，可以切到「历史」看最近提交。
          </p>
        </div>
      </div>

      <!-- 右栏：提交 + 仓库状态 -->
      <aside
        class="flex w-[300px] shrink-0 flex-col gap-3 overflow-auto border-l border-[var(--ec-border)] p-3"
      >
        <GitCommitBox
          ref="commitBox"
          :staged-count="staged.length"
          :busy="busy"
          :generating="generatingCommit"
          :has-commit="!!repo?.head"
          :output="actionOutput || undefined"
          :error="actionError || undefined"
          @submit="doCommit"
          @generate="generateMessage"
        />

        <section class="rounded-lg border border-[var(--ec-border)] p-2.5">
          <p class="text-[11px] font-medium">仓库状态</p>
          <dl class="mt-1 space-y-1 text-[11px] text-[var(--ec-fg-muted)]">
            <div class="flex justify-between gap-2">
              <dt>分支</dt>
              <dd class="truncate">{{ repo?.branch || '—' }}</dd>
            </div>
            <div class="flex justify-between gap-2">
              <dt>上游</dt>
              <dd class="truncate">{{ repo?.upstream || '未设置' }}</dd>
            </div>
            <div class="flex justify-between gap-2">
              <dt>领先 / 落后</dt>
              <dd>{{ repo?.ahead }} / {{ repo?.behind }}</dd>
            </div>
            <div class="flex justify-between gap-2">
              <dt>冲突</dt>
              <dd>{{ conflicted.length }}</dd>
            </div>
            <div class="flex justify-between gap-2">
              <dt>git</dt>
              <dd>{{ repo?.version || '未知' }}</dd>
            </div>
          </dl>
        </section>

        <section v-if="commits.length" class="rounded-lg border border-[var(--ec-border)] p-2.5">
          <p class="text-[11px] font-medium">最近提交</p>
          <ul class="mt-1 space-y-1">
            <li
              v-for="commit in commits.slice(0, 4)"
              :key="commit.oid"
              class="flex items-center gap-1.5"
            >
              <code class="shrink-0 font-mono text-[10px] text-[var(--ec-fg-muted)]">{{
                commit.oid.slice(0, 6)
              }}</code>
              <span class="min-w-0 flex-1 truncate text-[11px]" :title="commit.summary">{{
                commit.summary
              }}</span>
            </li>
          </ul>
        </section>

        <p
          v-if="busy"
          class="rounded-md bg-[var(--ec-canvas-inset)] px-2 py-1.5 text-[11px] text-[var(--ec-fg-muted)]"
        >
          {{ busyLabel }}…
        </p>
      </aside>
    </div>

    <!-- 拉取弹窗：远端 + 分支 + 策略 -->
    <GitPullDialog
      :visible="pullOpen"
      :remotes="branchRemotes"
      :branches="branches?.branches || []"
      :upstream="repo?.upstream"
      :current-branch="repo?.branch"
      :busy="busy"
      @close="pullOpen = false"
      @confirm="pullRemote"
    />
  </div>
</template>
