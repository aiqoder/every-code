/**
 * 项目目录自动创建 —— 回归测试。
 *
 * 运行：node tests/workspace-project.test.mjs
 *
 * 覆盖：标题转文件夹名、重名处理、空目录复用、容器目录不进入目录列表。
 */
import { existsSync, readdirSync } from 'node:fs'
import { mkdtemp, readdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { withMainModules } from './support/load-main.mjs'

const results = []
function check(name, ok, detail = '') {
  results.push({ name, ok })
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? `  — ${detail}` : ''}`)
}

function isDirEmpty(dir) {
  try {
    return readdirSync(dir).length === 0
  } catch {
    return false
  }
}

async function main() {
  const home = await mkdtemp(join(tmpdir(), 'everycode-project-'))
  process.env.EVERYCODE_TEST_HOME = home
  process.env.EVERYCODE_TEST_USERDATA = join(home, 'userdata')

  try {
    await withMainModules(
      { workspace: '/src/main/loop/agent/workspace.ts' },
      async ({ workspace }) => {
        const {
          projectFolderName,
          projectSlug,
          createProject,
          defaultWorkspace,
          setWorkspace,
          prepareProjectPath,
          registerProjectPath
        } = workspace
        const at = new Date(2026, 11, 8, 15, 30)

        check(
          '时间戳打头',
          projectFolderName('帮我写一个记账软件', at).startsWith('20261208-1530-'),
          projectFolderName('帮我写一个记账软件', at)
        )
        check(
          '中文转拼音、中划线分隔',
          projectSlug('记账软件') === 'ji-zhang-ruan-jian',
          projectSlug('记账软件')
        )
        check(
          '长标题在单词边界截断',
          projectSlug('帮我写一个记账软件') === 'bang-wo-xie-yi-ge-ji',
          projectSlug('帮我写一个记账软件')
        )
        check(
          '英文单词整词保留',
          projectSlug('做一个 CLI 工具') === 'zuo-yi-ge-cli-gong-ju',
          projectSlug('做一个 CLI 工具')
        )
        check(
          '大小写统一小写',
          projectSlug('Water Log CLI') === 'water-log-cli',
          projectSlug('Water Log CLI')
        )
        check(
          '标点不当成词',
          projectSlug('贪吃蛇，带音效！') === 'tan-chi-she-dai-yin-xiao',
          projectSlug('贪吃蛇，带音效！')
        )
        check(
          '整名只有小写字母数字和中划线',
          /^\d{8}-\d{4}-[a-z0-9-]+$/.test(
            projectFolderName('帮我写一个记录每日喝水次数的小工具，用命令行就能跑')
          ),
          projectFolderName('帮我写一个记录每日喝水次数的小工具，用命令行就能跑')
        )
        check(
          'slug 按单词边界截断，不超过上限',
          projectFolderName('帮我写一个记录每日喝水次数的小工具，用命令行就能跑', at).length <=
            13 + 1 + 24,
          projectFolderName('帮我写一个记录每日喝水次数的小工具，用命令行就能跑', at)
        )
        check('空标题只有时间戳', /^\d{8}-\d{4}-project$/.test(projectFolderName('   ', at)))
        check('空串也不报错', /^\d{8}-\d{4}-project$/.test(projectFolderName('')))

        const root = defaultWorkspace()
        const first = createProject('贪吃蛇')
        check('项目建在容器目录下', first.path === join(root, first.name), first.path)
        check('目录真实存在', existsSync(first.path))
        check('侧栏显示名保留原话', first.displayName === '贪吃蛇', first.displayName)

        // 名字相同但已经有内容：另开一个目录，不覆盖。
        await writeFile(join(first.path, 'index.html'), '<html></html>', 'utf8')
        const second = createProject('贪吃蛇')
        check('同一分钟内重名加序号', second.name === `${first.name}-2`, second.name)

        // 上一轮失败留下的空目录可以直接复用，避免堆出 -3。
        const empty = createProject('待定需求')
        const reused = createProject('待定需求')
        check(
          '同名空目录复用',
          reused.name === empty.name && reused.path === empty.path,
          reused.path
        )

        await setWorkspace(second.path)
        const entries = workspace.listWorkspaceEntries()
        check(
          '目录列表包含项目',
          entries.some((entry) => entry.path === second.path)
        )
        check('目录列表不包含容器目录', !entries.some((entry) => entry.path === root))
        check(
          '目录列表带回显示名',
          entries.find((entry) => entry.path === second.path)?.name === '贪吃蛇',
          entries.find((entry) => entry.path === second.path)?.name
        )

        const dirs = await readdir(root)
        check(
          '容器目录里只有项目文件夹',
          dirs.sort().join(',') === [first.name, second.name, empty.name].sort().join(','),
          dirs.join(', ')
        )
        check(
          '磁盘上全是英文目录',
          dirs.every((dir) => /^\d{8}-\d{4}-[a-z0-9-]+$/.test(dir)),
          dirs.join(', ')
        )

        // 克隆流程：先预留空目录（不登记），克隆成功后再登记。
        const prepared = prepareProjectPath('远程仓库')
        check('预留目录真实存在且为空', existsSync(prepared.path) && isDirEmpty(prepared.path))
        check(
          '预留阶段不登记历史',
          !workspace.listWorkspaceEntries().some((entry) => entry.path === prepared.path)
        )
        check('预留阶段显示名为空', prepared.displayName === '')

        await writeFile(join(prepared.path, 'README.md'), '# repo', 'utf8')
        const registered = registerProjectPath(prepared.path, '远程仓库')
        check('登记后沿用同一目录', registered.path === prepared.path)
        check('登记后侧栏显示名用用户起的名字', registered.displayName === '远程仓库')
        check(
          '登记后进入目录列表',
          workspace.listWorkspaceEntries().some((entry) => entry.path === prepared.path)
        )

        // 不传显示名时回落到文件夹名，至少不是空串。
        const bare = prepareProjectPath('匿名仓库')
        const bareRegistered = registerProjectPath(bare.path)
        check(
          '不传显示名时回落到文件夹名',
          bareRegistered.displayName === bare.name,
          bareRegistered.displayName
        )
      }
    )
  } finally {
    await rm(home, { recursive: true, force: true })
  }

  const failed = results.filter((item) => !item.ok)
  console.log(`\n${results.length - failed.length}/${results.length} passed`)
  if (failed.length) {
    console.error('失败用例：', failed.map((item) => item.name).join('、'))
    process.exitCode = 1
  }
}

await main()
