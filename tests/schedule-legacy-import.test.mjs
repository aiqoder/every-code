/**
 * 旧版本任务导入规划回归。
 *
 * 运行：node --experimental-strip-types tests/schedule-legacy-import.test.mjs
 *
 * 只构造内存数据：不读真实 userData、不启动服务端、不写文件。
 */
import {
  buildBindings,
  detectPathStyle,
  normalizePath,
  planLegacyImport
} from '../src/renderer/src/views/schedules/legacyMatch.ts'
import { applyLegacyImport } from '../src/renderer/src/views/schedules/legacyApply.ts'
import { legacyTaskKey } from '../src/shared/schedule.ts'

const keyOf = legacyTaskKey

let failed = 0
// eslint-disable-next-line @typescript-eslint/explicit-function-return-type
function check(name, ok, detail = '') {
  if (!ok) failed += 1
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail && !ok ? `  — ${detail}` : ''}`)
}

// eslint-disable-next-line @typescript-eslint/explicit-function-return-type
function legacy(id, workspace, extra = {}) {
  return {
    legacyId: id,
    name: extra.name || `任务 ${id}`,
    prompt: extra.prompt || '执行',
    agentId: extra.agentId || 'coding-agent',
    agentName: '编程助手',
    modelId: extra.modelId === undefined ? null : extra.modelId,
    workspace,
    rule: {
      repeat: 'daily',
      intervalMinutes: 60,
      time: '09:00',
      onceAt: '',
      weekdays: [1],
      monthDays: [1],
      month: 1,
      day: 1,
      startDate: '',
      endDate: ''
    },
    enabled: true,
    anchorDate: '',
    createdAt: '',
    updatedAt: '',
    lastRunAt: null,
    lastStatus: null,
    lastError: '',
    ...(extra.rule ? { rule: { ...extra.rule } } : {})
  }
}

// eslint-disable-next-line @typescript-eslint/explicit-function-return-type
function base(overrides = {}) {
  return {
    tasks: [],
    invalid: 0,
    runs: 0,
    currentWorkspaceId: 7,
    currentPath: '/work/alpha',
    bindings: [{ id: 7, path: '/work/alpha' }],
    marked: new Set(),
    existing: [],
    now: Date.parse('2026-01-01T00:00:00.000Z'),
    style: 'posix',
    keyOf,
    ...overrides
  }
}

const plan = planLegacyImport(
  base({
    tasks: [
      legacy('same', '/work/alpha'),
      legacy('same-slash', '/work/alpha/'),
      legacy('other', '/work/beta'),
      legacy('empty', ''),
      legacy('old-once', '/work/alpha', {
        rule: { repeat: 'once', onceAt: '2025-01-01T00:00:00.000Z' }
      }),
      legacy('no-agent', '/work/alpha', { agentId: ' ' }),
      legacy('done', '/work/alpha')
    ],
    marked: new Set(['done'])
  })
)
// eslint-disable-next-line @typescript-eslint/explicit-function-return-type
const statusOf = (id) => plan.items.find((item) => item.task.legacyId === id)?.status
check(
  '只导入当前空间目录的旧任务',
  plan.importable.map((item) => item.task.legacyId).join(',') === 'same,same-slash',
  plan.importable.map((item) => item.task.legacyId).join(',')
)
check('其他空间不导入', statusOf('other') === 'skipped')
check('未记录目录不导入', statusOf('empty') === 'skipped')
check('单次任务已过期跳过', statusOf('old-once') === 'skipped')
check('缺智能体跳过', statusOf('no-agent') === 'skipped')
check('已导入过不再上传', statusOf('done') === 'imported' && plan.alreadyImported === 1)
check('跳过统计正确', plan.skipped === 4, `skipped=${plan.skipped}`)

const dedupe = planLegacyImport(
  base({
    tasks: [legacy('dup', '/work/alpha')],
    // 服务端任务一定带 modelId 和完整规则；去重键也按这两项区分计划。
    existing: [{ ...legacy('dup', '/work/alpha'), id: 'server-1' }]
  })
)
check('当前空间已有同内容任务不重复创建', dedupe.importable.length === 0 && dedupe.duplicate === 1)

const differentRule = planLegacyImport(
  base({
    tasks: [
      legacy('w', '/work/alpha', { name: '同一任务', prompt: '同样内容' }),
      legacy('d', '/work/alpha', {
        name: '同一任务',
        prompt: '同样内容',
        rule: { repeat: 'weekly', weekdays: [5] }
      })
    ]
  })
)
check(
  '名称相同但计划不同都要导入',
  differentRule.importable.length === 2 && differentRule.duplicate === 0,
  `importable=${differentRule.importable.length} duplicate=${differentRule.duplicate}`
)

const differentModel = planLegacyImport(
  base({
    tasks: [
      legacy('m1', '/work/alpha', { name: '同一任务', prompt: '同样内容' }),
      legacy('m2', '/work/alpha', { name: '同一任务', prompt: '同样内容', modelId: 13 })
    ]
  })
)
check(
  '名称相同但模型不同都要导入',
  differentModel.importable.length === 2 && differentModel.duplicate === 0
)

const sameContent = planLegacyImport(
  base({
    tasks: [
      legacy('a', '/work/alpha', { name: '重复任务', prompt: '同样内容' }),
      legacy('b', '/work/alpha', { name: '重复任务', prompt: '同样内容' })
    ]
  })
)
check(
  '同批重复内容只上传一次',
  sameContent.importable.length === 1 && sameContent.duplicate === 1,
  `importable=${sameContent.importable.length} duplicate=${sameContent.duplicate}`
)

const noPath = planLegacyImport(base({ currentPath: '', tasks: [legacy('x', '/work/alpha')] }))
check('当前空间没绑定目录时不导入', noPath.importable.length === 0 && noPath.skipped === 1)

const ambiguous = planLegacyImport(
  base({
    tasks: [legacy('x', '/work/alpha')],
    bindings: [
      { id: 7, path: '/work/alpha' },
      { id: 9, path: '/work/alpha' }
    ]
  })
)
check(
  '同目录多空间标记含糊但按当前空间导入',
  ambiguous.ambiguous && ambiguous.importable.length === 1
)
check(
  '仅其他空间绑定时仍导入当前空间',
  (() => {
    const only = planLegacyImport(
      base({ tasks: [legacy('x', '/work/alpha')], bindings: [{ id: 9, path: '/work/alpha' }] })
    )
    return only.ambiguous && only.importable.length === 1
  })()
)

check('Windows 平台识别', detectPathStyle('Win32') === 'windows')
check(
  '其他平台保留大小写',
  detectPathStyle('Linux x86_64') === 'posix' && detectPathStyle('MacIntel') === 'posix'
)

check('posix 不做小写化', normalizePath('/Work/Alpha', 'posix') === '/Work/Alpha')
check('posix 只去掉末尾分隔符', normalizePath('/Work/Alpha///', 'posix') === '/Work/Alpha')
check(
  'windows 统一分隔符并忽略大小写',
  normalizePath('C:\\Work\\Alpha\\', 'windows') === 'c:/work/alpha'
)

const windowsPlan = planLegacyImport(
  base({
    style: 'windows',
    currentPath: 'C:\\Work\\Alpha',
    bindings: [{ id: 7, path: 'c:/work/alpha/' }],
    tasks: [legacy('win', 'C:\\Work\\Alpha\\')]
  })
)
check('Windows 路径大小写不同仍匹配', windowsPlan.importable.length === 1)

const posixCase = planLegacyImport(
  base({
    style: 'posix',
    tasks: [legacy('upper', '/Work/Alpha')]
  })
)
check('大小写敏感系统不误匹配', posixCase.importable.length === 0 && posixCase.skipped === 1)

const multi = buildBindings(
  [
    { id: 3, path: '/a' },
    { id: 4, path: '/a/' },
    { id: 3, path: '/a' }
  ],
  'posix'
)
check('同一目录的绑定全部保留', (multi.get('/a') || []).join(',') === '3,4')

const draftEnabled = planLegacyImport(base({ tasks: [legacy('enabled-legacy', '/work/alpha')] }))
check('规划不改变已导入列表', draftEnabled.importable[0].task.enabled === true)

// 执行阶段：逐个上传并逐次落标记；换账号后立即停止。
const identity = { apiBase: 'http://a', apiKey: 'k1', clientId: 'c1', userId: '1' }

// eslint-disable-next-line @typescript-eslint/explicit-function-return-type
function planFor(tasks, marked = new Set()) {
  return planLegacyImport(
    base({
      tasks,
      marked,
      existing: [],
      bindings: [{ id: 7, path: '/work/alpha' }]
    })
  )
}

// eslint-disable-next-line @typescript-eslint/explicit-function-return-type
function applyInput(plan, overrides = {}) {
  return {
    plan,
    identity,
    captureIdentity: () => identity,
    marked: new Set(),
    saveMarked: () => undefined,
    save: async () => undefined,
    ...overrides
  }
}

const importTasks = [
  legacy('a', '/work/alpha'),
  legacy('b', '/work/alpha'),
  legacy('c', '/work/beta')
]

const marks = []
const saved = []
const applied = await applyLegacyImport(
  applyInput(planFor(importTasks), {
    saveMarked: (ids) => marks.push([...ids].sort().join(',')),
    save: async (task) => {
      saved.push(task.legacyId)
    }
  })
)
check('只上传属于当前空间的任务', saved.join(',') === 'a,b', saved.join(','))
check('每成功一个就落一次标记', marks.join('|') === 'a|a,b', marks.join('|'))
check('跳过其他空间并如实统计', applied.imported === 2 && applied.skipped === 1)

const retryMarks = []
const retried = await applyLegacyImport(
  applyInput(planFor(importTasks), {
    saveMarked: (ids) => retryMarks.push([...ids].sort().join(',')),
    save: async (task) => {
      if (task.legacyId === 'b') throw new Error('network')
    }
  })
)
check('失败的任务不上传标记，下次仍会重试', retried.failed === 1 && retried.imported === 1)
check('失败后的标记只包含成功的', retryMarks.join('|') === 'a', retryMarks.join('|'))

const switched = { ...identity, apiKey: 'k2', userId: '2' }
let current = identity
const switchSaved = []
const aborted = await applyLegacyImport(
  applyInput(planFor(importTasks), {
    captureIdentity: () => current,
    save: async (task) => {
      switchSaved.push(task.legacyId)
      // 第一个上传期间换了账号：后续任务必须停止。
      current = switched
    }
  })
)
check(
  '换账号后停止上传剩余旧任务',
  aborted.aborted && switchSaved.join(',') === 'a',
  `${aborted.aborted} ${switchSaved.join(',')}`
)

const uploaded = []
const markedSkip = await applyLegacyImport(
  applyInput(planFor(importTasks, new Set(['a'])), {
    marked: new Set(['a']),
    save: async (task) => {
      uploaded.push(task.legacyId)
    }
  })
)
check(
  '已标记的旧任务不重复上传',
  markedSkip.alreadyImported === 1 && uploaded.join(',') === 'b' && markedSkip.imported === 1,
  uploaded.join(',')
)

const noDirPlan = planLegacyImport(base({ currentPath: '', tasks: importTasks }))
const noDir = await applyLegacyImport(applyInput(noDirPlan))
check(
  '当前空间没有目录时不上传',
  noDir.imported === 0 && noDirPlan.importable.length === 0 && noDir.skipped === 3
)

// 空间在上、目录在下：当前空间下的多个目录都算本空间，导入进同一个空间。
const multiDirPlan = planLegacyImport(
  base({
    currentPath: '/work/alpha',
    currentPaths: ['/work/alpha', '/work/beta'],
    tasks: [
      legacy('m-alpha', '/work/alpha'),
      legacy('m-beta', '/work/beta'),
      legacy('m-other', '/work/gamma')
    ]
  })
)
check(
  '多目录都属于当前空间',
  multiDirPlan.importable.length === 2 &&
    multiDirPlan.importable.map((item) => item.task.legacyId).join(',') === 'm-alpha,m-beta',
  multiDirPlan.items.map((item) => `${item.task.legacyId}:${item.status}`).join(',')
)
check(
  '空间外的目录仍被跳过',
  multiDirPlan.skipped === 1 && multiDirPlan.currentPaths.length === 2,
  `${multiDirPlan.skipped} ${multiDirPlan.currentPaths.join(',')}`
)

// 任一空间目录出现在其他空间时提示同目录多空间。
const shared = planLegacyImport(
  base({
    currentPath: '/work/alpha',
    currentPaths: ['/work/alpha', '/work/beta'],
    bindings: [
      { id: 7, path: '/work/alpha' },
      { id: 8, path: '/work/beta' }
    ],
    tasks: [legacy('s-alpha', '/work/alpha'), legacy('s-beta', '/work/beta')]
  })
)
check(
  '多目录中任一目录共享也提示多空间',
  shared.ambiguous && shared.importable.length === 2,
  `${shared.ambiguous} ${shared.importable.length}`
)

if (failed > 0) {
  console.error(`\n${failed} 项失败`)
  process.exit(1)
}
console.log('\n全部通过')
