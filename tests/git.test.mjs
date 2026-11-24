/**
 * Git 解析器与只读链路 —— 回归测试。
 *
 * 运行：node tests/git.test.mjs
 *
 * 覆盖：status porcelain v2 -z 分组解析、blame porcelain 解析、
 * 临时真实仓库的 status / blame 端到端。
 */

import { execFileSync } from 'node:child_process'
import { existsSync } from 'node:fs'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { withMainModules } from './support/load-main.mjs'

const results = []
function check(name, ok, detail = '') {
  results.push({ name, ok })
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? `  — ${detail}` : ''}`)
}

function git(root, args) {
  return execFileSync('git', args, {
    cwd: root,
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe']
  })
}

async function main() {
  const root = await mkdtemp(join(tmpdir(), 'everycode-git-'))
  try {
    await withMainModules(
      {
        status: '/src/main/loop/git/status.ts',
        blame: '/src/main/loop/git/blame.ts',
        repo: '/src/main/loop/git/repo.ts',
        diff: '/src/main/loop/git/diff.ts',
        image: '/src/main/loop/git/image.ts',
        log: '/src/main/loop/git/log.ts',
        branch: '/src/main/loop/git/branch.ts',
        commit: '/src/main/loop/git/commit.ts',
        stash: '/src/main/loop/git/stash.ts',
        worktree: '/src/main/loop/git/worktree.ts',
        guard: '/src/main/loop/git/guard.ts',
        context: '/src/main/loop/git/context.ts'
      },
      async ({
        status,
        blame,
        repo,
        diff,
        image,
        log,
        branch,
        commit,
        stash,
        guard,
        worktree,
        context
      }) => {
        // 1. status v2 -z 解析：已暂存修改、未暂存修改、未跟踪、冲突。
        const porcelain = [
          '1 M. N 100644 100644 100644 abc123 def456 staged.ts',
          '1 .M N 100644 100644 100644 abc123 def456 modified.ts',
          '? untracked.ts',
          'u UU 100644 100644 100644 100644 abc123 def456 conflict.ts'
        ].join('\0')
        const files = status.parseStatusPorcelain(porcelain)
        const byRel = Object.fromEntries(files.map((f) => [f.rel, f]))
        check('已暂存文件识别为 staged', byRel['staged.ts']?.staged === true)
        check('未暂存文件识别为 unstaged', byRel['modified.ts']?.unstaged === true)
        check('未跟踪文件标记为 ?', byRel['untracked.ts']?.kind === '?')
        check('冲突文件归入 conflict', byRel['conflict.ts']?.conflict === true)

        // 2. blame porcelain 解析：行号、作者、标题、时间。
        const sha = 'a'.repeat(40)
        const porcelainText = [
          `${sha} 1 1 2`,
          'author Alice',
          'author-mail <alice@example.com>',
          'author-time 1700000000',
          'summary init commit',
          '\tconst a = 1',
          `${sha} 2 2 1`,
          'author Alice',
          'author-mail <alice@example.com>',
          'author-time 1700000000',
          'summary init commit',
          '\tconst b = 2'
        ].join('\n')
        const lines = blame.parseBlamePorcelain(porcelainText)
        check('blame 解析出两行', lines.length === 2, `got ${lines.length}`)
        check('blame 行号映射正确', lines[0].line === 1 && lines[1].line === 2)
        check(
          'blame 作者/标题/时间回填',
          lines[0].author === 'Alice' &&
            lines[0].summary === 'init commit' &&
            lines[0].authorTime === 1700000000000
        )

        // 2b. 同组后续行是 3 字段短头，必须继承上一条作者；漏掉会让大文件只回几十行。
        const grouped = [
          `${sha} 1 1 3`,
          'author Bob',
          'author-mail <bob@example.com>',
          'author-time 1700000001',
          'summary grouped commit',
          '\tline one',
          `${sha} 2 2`,
          '\tline two',
          `${sha} 3 3`,
          '\tline three'
        ].join('\n')
        const groupedLines = blame.parseBlamePorcelain(grouped)
        check('短头行全部保留', groupedLines.length === 3, `got ${groupedLines.length}`)
        check(
          '短头行继承作者与标题',
          groupedLines[2].author === 'Bob' && groupedLines[2].summary === 'grouped commit'
        )

        // 2c. 同一提交在文件后面再次出现时只给块头、不给元数据，要按 oid 复用。
        const repeated = [
          `${sha} 1 1 1`,
          'author Carol',
          'author-mail <carol@example.com>',
          'author-time 1700000002',
          'summary repeat commit',
          '\tfirst',
          `${sha} 2 2 1`,
          '\tthird'
        ].join('\n')
        const repeatedLines = blame.parseBlamePorcelain(repeated)
        check(
          '重复出现的提交复用作者',
          repeatedLines.length === 2 &&
            repeatedLines[1].author === 'Carol' &&
            repeatedLines[1].summary === 'repeat commit'
        )

        // 3. unified diff 解析：hunk 头、行号、增删计数。
        const patch = [
          'diff --git a/a.ts b/a.ts',
          'index 111..222 100644',
          '--- a/a.ts',
          '+++ b/a.ts',
          '@@ -1,3 +1,4 @@',
          ' export const x = 1',
          '-export const y = 2',
          '+export const y = 20',
          '+export const w = 3',
          ' // tail'
        ].join('\n')
        const parsed = diff.parseUnifiedDiff(patch)
        check('diff 解析出一个 hunk', parsed.hunks.length === 1, `got ${parsed.hunks.length}`)
        const hunk = parsed.hunks[0]
        check('hunk 起止行号正确', hunk.oldStart === 1 && hunk.newStart === 1)
        check(
          'diff 增删行计数',
          parsed.added === 2 && parsed.deleted === 1,
          `${parsed.added}/${parsed.deleted}`
        )
        check(
          'diff 行号映射正确',
          hunk.lines[0].oldNo === 1 && hunk.lines[0].newNo === 1 && hunk.lines[2].newNo === 2
        )
        check(
          '二进制差异被识别',
          diff.parseUnifiedDiff('Binary files a/x.png and b/x.png differ').binary === true
        )

        // 4. log 解析：字段分隔、合并提交、时间换算。
        const c1 = 'a'.repeat(40)
        const c2 = 'b'.repeat(40)
        const logText = [
          [c1, 'Alice', 'alice@example.com', '1700000000', c2, 'feat: first'].join('\u001f'),
          [c2, 'Bob', 'bob@example.com', '1690000000', '', 'init'].join('\u001f'),
          ''
        ].join('\0')
        const commits = log.parseLog(logText)
        check('log 解析出两条提交', commits.length === 2, `got ${commits.length}`)
        check(
          'log 作者与标题回填',
          commits[0].author === 'Alice' && commits[0].summary === 'feat: first'
        )
        check('log 时间转毫秒', commits[0].authorTime === 1700000000000)
        check('合并提交无 parents 时 merge=false', commits[1].merge === false)

        // 5. 分支解析：当前分支标记、上游领先落后、本地/远程区分。
        //    注意本地分支名也可能带斜杠（feature/x），远程与否必须看 refname 前缀。
        const branches = branch.parseBranches(
          [
            [
              'refs/heads/main',
              'main',
              'abc1234',
              'origin/main',
              '*',
              'feat: latest',
              'ahead 2, behind 1'
            ].join('\u001f'),
            [
              'refs/heads/feature/x',
              'feature/x',
              'def5678',
              'origin/feature/x',
              '',
              'chore: wip',
              'ahead 1'
            ].join('\u001f'),
            ['refs/remotes/origin/main', 'origin/main', 'abc1234', '', '', 'feat: latest', ''].join(
              '\u001f'
            ),
            ['refs/remotes/origin/HEAD', 'origin', 'abc1234', '', '', 'feat: latest', ''].join(
              '\u001f'
            )
          ].join('\n')
        )
        check('分支数量正确（origin/HEAD 被过滤）', branches.length === 3, `got ${branches.length}`)
        check('识别当前分支', branches[0].current === true && branches[1].current === false)
        check(
          '带斜杠的本地分支不算远程',
          branches[1].name === 'feature/x' && branches[1].remote === false
        )
        check(
          '远程分支按 refname 识别',
          branches[2].name === 'origin/main' && branches[2].remote === true
        )
        check('解析 ahead/behind', branches[0].ahead === 2 && branches[0].behind === 1)

        // 5b. 工作区解析：第一块是主工作区，branch 去掉 refs/heads/ 前缀。
        const parsedWorktrees = worktree.parseWorktrees(
          [
            ['worktree /repo', 'HEAD abc1234', 'branch refs/heads/main', ''].join('\n'),
            ['worktree /wt/10', 'HEAD def5678', 'branch refs/heads/ade/10', ''].join('\n'),
            ['worktree /wt/detached', 'HEAD 999', 'detached', ''].join('\n')
          ].join('\n'),
          '/repo'
        )
        check('工作区解析出三块', parsedWorktrees.length === 3, `got ${parsedWorktrees.length}`)
        check(
          '第一块为主工作区',
          parsedWorktrees[0].main === true && parsedWorktrees[0].branch === 'main'
        )
        check(
          '挂出去的工作区非主',
          parsedWorktrees[1].main === false && parsedWorktrees[1].branch === 'ade/10'
        )
        check(
          'detached 工作区无分支名',
          parsedWorktrees[2].detached === true && !parsedWorktrees[2].branch
        )
        check('不存在的目录标记为失效', parsedWorktrees[1].exists === false)

        // 6. 储藏解析。
        const stashEntries = stash.parseStashList(
          [
            ['stash@{0}', 'WIP on main: 1a2b3c4 feat: latest', '1700000000'].join('\u001f'),
            ['stash@{1}', 'WIP on dev: 9f8e7d6 chore: wip', '1690000000'].join('\u001f')
          ].join('\n')
        )
        check('储藏解析出两条', stashEntries.length === 2, `got ${stashEntries.length}`)
        check(
          '储藏索引与信息回填',
          stashEntries[0].index === 0 && stashEntries[0].message.includes('WIP on main')
        )

        // 3. 端到端：临时真实仓库。
        git(root, ['init', '-b', 'main'])
        git(root, ['config', 'user.name', 'Test'])
        git(root, ['config', 'user.email', 'test@example.com'])
        await writeFile(
          join(root, 'a.ts'),
          ['export const x = 1', 'export const y = 2'].join('\n'),
          'utf8'
        )
        git(root, ['add', 'a.ts'])
        git(root, ['commit', '-m', 'init'])

        const info = await repo.getRepoInfo(root)
        check('识别为仓库', info.ok && info.isRepo === true, info.error || '')
        check('当前分支为 main', info.branch === 'main', info.branch || '')

        // 3b. 面板里的「初始化 Git 仓库」：空目录 git init，再来一次也不报错。
        const bareDir = await mkdtemp(join(tmpdir(), 'everycode-init-'))
        await writeFile(join(bareDir, 'keep.txt'), 'keep\n', 'utf8')
        const before = await repo.getRepoInfo(bareDir)
        check('初始化前不是仓库', before.ok && before.isRepo === false)
        const init = await repo.initRepo(bareDir)
        check('初始化成功', init.ok, init.error || '')
        check('.git 已创建', existsSync(join(bareDir, '.git')))
        check('原有文件未被改动', (await readFile(join(bareDir, 'keep.txt'), 'utf8')) === 'keep\n')
        const after = await repo.getRepoInfo(bareDir)
        check('初始化后识别为仓库', after.ok && after.isRepo === true, after.error || '')
        const again = await repo.initRepo(bareDir)
        check('重复初始化不报错', again.ok, again.error || '')
        const missing = await repo.initRepo(join(root, 'nope'))
        check('目录不存在时返回错误', !missing.ok && !!missing.error)
        await rm(bareDir, { recursive: true, force: true })

        // 改一行 + 新增未跟踪文件。
        await writeFile(
          join(root, 'a.ts'),
          ['export const x = 10', 'export const y = 2'].join('\n'),
          'utf8'
        )
        await writeFile(join(root, 'b.ts'), 'export const z = 3\n', 'utf8')
        const st = await status.getStatus(root)
        check('status 成功', st.ok, st.error || '')
        check(
          '检测到已修改文件',
          st.unstaged.some((f) => f.rel === 'a.ts' && f.kind === 'M')
        )
        check(
          '检测到未跟踪文件',
          st.unstaged.some((f) => f.rel === 'b.ts' && f.kind === '?')
        )

        // 6b. 未跟踪目录要展开成具体文件（--untracked-files=all），否则变更树里看不到内容。
        await mkdir(join(root, 'fresh', 'inner'), { recursive: true })
        await writeFile(join(root, 'fresh', 'one.ts'), 'x\n', 'utf8')
        await writeFile(join(root, 'fresh', 'inner', 'two.ts'), 'y\n', 'utf8')
        const stDir = await status.getStatus(root)
        const freshRels = stDir.unstaged.filter((f) => f.rel.startsWith('fresh/')).map((f) => f.rel)
        check(
          '未跟踪目录展开为具体文件',
          freshRels.includes('fresh/one.ts') && freshRels.includes('fresh/inner/two.ts'),
          freshRels.join(',')
        )
        check('不再返回目录占位项', !freshRels.includes('fresh/'))

        const bl = await blame.blameFile(root, 'a.ts')
        check('blame 跟踪成功', bl.ok && bl.tracked, bl.error || '')
        check('blame 覆盖两行', bl.lines.length === 2, `got ${bl.lines.length}`)
        check(
          '已提交行作者回填 Test',
          bl.lines.some((l) => l.author === 'Test')
        )
        check(
          '未提交行 oid 置空',
          bl.lines.some((l) => l.oid === null)
        )

        // 未跟踪文件 blame 应 tracked=false，不抛错。
        const untrackedBlame = await blame.blameFile(root, 'b.ts')
        check(
          '未跟踪文件不产生 blame',
          untrackedBlame.tracked === undefined || untrackedBlame.tracked === false
        )

        // 7. 单文件 diff：工作区侧应只有一个 hunk，且收进了未跟踪文件的全新增。
        const df = await diff.diffFile(root, 'a.ts', { staged: false })
        check('diff 成功', df.ok, df.error || '')
        check('diff 产生 hunk', df.hunks.length >= 1, `got ${df.hunks.length}`)
        check(
          'diff 计数与实际改动一致',
          df.added >= 1 && df.deleted >= 1,
          `${df.added}/${df.deleted}`
        )

        const untrackedDiff = await diff.diffFile(root, 'b.ts', { staged: false })
        check(
          '未跟踪文件按全新增生成 diff',
          untrackedDiff.ok && untrackedDiff.added === 1,
          `${untrackedDiff.added}`
        )

        // 7b. 提交说明上下文：暂存区为空时退回工作区，未跟踪文件也要进补丁。
        const ctxWork = await context.commitContext(root)
        check('未暂存时按工作区收集', ctxWork.ok && ctxWork.staged === false, ctxWork.error || '')
        check(
          '上下文含已修改与未跟踪文件',
          ctxWork.files.some((f) => f.rel === 'a.ts') && ctxWork.files.some((f) => f.rel === 'b.ts')
        )
        check(
          '工作区补丁包含未跟踪文件内容',
          ctxWork.patch.includes('b.ts') && ctxWork.patch.includes('+export const z = 3'),
          ctxWork.patch.slice(0, 80)
        )
        check('上下文带最近提交风格', ctxWork.recent.includes('init'))
        check('上下文带当前分支', ctxWork.branch === 'main', ctxWork.branch || '')

        // 8. 行内变更：第 1 行被改，应进 modified。
        const inline = await diff.inlineChanges(root, 'a.ts')
        check('行内变更返回成功', inline.ok, inline.error || '')
        check(
          '被修改的行进入 modified',
          inline.modified.includes(1),
          JSON.stringify(inline.modified)
        )
        const inlineUntracked = await diff.inlineChanges(root, 'b.ts')
        check('未跟踪文件整行进 added', inlineUntracked.added.includes(1))

        // 9. 暂存 / 取消暂存。
        const staged = await commit.stageFiles(root, ['a.ts'])
        check('暂存成功', staged.ok, staged.error || '')
        const st2 = await status.getStatus(root)
        check(
          '暂存后进入 staged 分组',
          st2.staged.some((f) => f.rel === 'a.ts')
        )

        // 9b. 暂存区非空时，提交说明上下文只取暂存区。
        const ctxStaged = await context.commitContext(root)
        check('暂存区优先', ctxStaged.ok && ctxStaged.staged === true, ctxStaged.error || '')
        check(
          '暂存上下文只含暂存文件',
          ctxStaged.files.length === 1 && ctxStaged.files[0].rel === 'a.ts',
          ctxStaged.files.map((f) => f.rel).join(',')
        )
        check(
          '暂存补丁不含未跟踪文件',
          !ctxStaged.patch.includes('b.ts'),
          ctxStaged.patch.slice(0, 80)
        )

        const diffStage = await diff.diffFile(root, 'a.ts', { staged: true })
        check('暂存侧 diff 可读', diffStage.ok && diffStage.hunks.length >= 1)

        const unstage = await commit.unstageFiles(root, ['a.ts'])
        check('取消暂存成功', unstage.ok, unstage.error || '')
        const st3 = await status.getStatus(root)
        check('取消暂存后 staged 为空', st3.staged.length === 0)

        // 10. 提交 + 历史。
        await commit.stageFiles(root, ['a.ts', 'b.ts'])
        const committed = await commit.commit(root, { message: 'feat: add b\n\nbody line' })
        check('提交成功', committed.ok, committed.error || '')
        check('返回新提交哈希', !!committed.oid)
        const lg = await log.gitLog(root, { limit: 5 })
        check('历史读取成功', lg.ok, lg.error || '')
        check('历史包含两条提交', lg.commits.length === 2, `got ${lg.commits.length}`)
        check('最新提交标题正确', lg.commits[0].summary === 'feat: add b')

        const detail = await log.gitCommitDetail(root, lg.commits[0].oid)
        check('提交详情成功', detail.ok, detail.error || '')
        check(
          '提交详情带文件列表',
          (detail.files || []).length === 2,
          `${(detail.files || []).length}`
        )
        check('提交详情统计增删', detail.additions >= 1 && detail.deletions >= 1)

        // 10b. 图片对比：二进制文件按两侧版本取原始字节，供面板并排展示。
        const pngA = Buffer.from(
          'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8DwHwAFAAH/q842iQAAAABJRU5ErkJggg==',
          'base64'
        )
        const pngB = Buffer.from(
          'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==',
          'base64'
        )
        await writeFile(join(root, 'logo.png'), pngA)
        git(root, ['add', 'logo.png'])
        git(root, ['commit', '-m', 'chore: add logo'])
        await writeFile(join(root, 'logo.png'), pngB)

        const imgWork = await image.imageDiff(root, 'logo.png', { staged: false })
        check('图片对比读取成功', imgWork.ok, imgWork.error || '')
        check(
          '修改前取 HEAD 版本字节',
          imgWork.before.dataUrl === `data:image/png;base64,${pngA.toString('base64')}` &&
            imgWork.before.size === pngA.length,
          `${imgWork.before.size}`
        )
        check(
          '修改后取工作区版本字节',
          imgWork.after.dataUrl === `data:image/png;base64,${pngB.toString('base64')}` &&
            imgWork.after.size === pngB.length,
          `${imgWork.after.size}`
        )
        check(
          '两侧版本标签',
          imgWork.beforeLabel === 'HEAD' && imgWork.afterLabel === '工作区',
          `${imgWork.beforeLabel}/${imgWork.afterLabel}`
        )

        git(root, ['add', 'logo.png'])
        const imgStaged = await image.imageDiff(root, 'logo.png', { staged: true })
        check('暂存侧图片对比读取成功', imgStaged.ok, imgStaged.error || '')
        check(
          '暂存侧修改后取 index 版本',
          imgStaged.after.dataUrl === `data:image/png;base64,${pngB.toString('base64')}` &&
            imgStaged.afterLabel === '暂存区',
          `${imgStaged.afterLabel}`
        )

        // 新增的未跟踪图片：修改前为空，只展示修改后。
        await writeFile(join(root, 'extra.png'), pngB)
        const imgNew = await image.imageDiff(root, 'extra.png', { staged: false })
        check('新增图片可读取', imgNew.ok, imgNew.error || '')
        check(
          '新增图片修改前为空',
          imgNew.before.dataUrl === null && imgNew.before.size === 0,
          `${imgNew.before.size}`
        )
        check('新增图片修改后有数据', !!imgNew.after.dataUrl)
        await rm(join(root, 'extra.png'), { force: true })

        const imgText = await image.imageDiff(root, 'a.ts', { staged: false })
        check('非图片文件不返回图片对比', imgText.ok === false && !!imgText.error)

        // 11. 分支：列表 / 新建 / 切换 / 删除。
        const branchList = await branch.listBranches(root)
        check('分支列表成功', branchList.ok, branchList.error || '')
        check(
          '识别当前分支为 main',
          branchList.branches.some((b) => b.name === 'main' && b.current)
        )

        const created = await branch.branchOp(root, { action: 'create', name: 'feature/x' })
        check('新建并切换分支成功', created.ok, created.error || '')
        const bl2 = await branch.listBranches(root)
        check(
          '当前分支变为 feature/x',
          bl2.branches.some((b) => b.name === 'feature/x' && b.current)
        )

        const back = await branch.branchOp(root, { action: 'switch', name: 'main' })
        check('切回 main 成功', back.ok, back.error || '')
        const deleted = await branch.branchOp(root, { action: 'delete', name: 'feature/x' })
        check('删除分支成功', deleted.ok, deleted.error || '')

        // 11b. 基于指定分支新建（from），以及改名。
        const fromMain = await branch.branchOp(root, {
          action: 'create',
          name: 'feature/from-main',
          from: 'main',
          checkout: true
        })
        check('基于 main 新建分支成功', fromMain.ok, fromMain.error || '')
        const bl3 = await branch.listBranches(root)
        check(
          '新分支祖先指向 main 的提交',
          bl3.branches.find((b) => b.name === 'feature/from-main')?.oid ===
            bl3.branches.find((b) => b.name === 'main')?.oid
        )
        const renamed = await branch.branchOp(root, {
          action: 'rename',
          name: 'feature/from-main',
          to: 'feature/renamed'
        })
        check('分支改名成功', renamed.ok, renamed.error || '')
        const bl4 = await branch.listBranches(root)
        check(
          '改名后旧名消失、新名存在',
          !bl4.branches.some((b) => b.name === 'feature/from-main') &&
            bl4.branches.some((b) => b.name === 'feature/renamed')
        )
        await branch.branchOp(root, { action: 'switch', name: 'main' })
        const forceDel = await branch.branchOp(root, {
          action: 'delete',
          name: 'feature/renamed',
          force: true
        })
        check('强制删除带改动分支成功', forceDel.ok, forceDel.error || '')

        // 12. 储藏：保存 / 列表 / pop。
        await writeFile(join(root, 'a.ts'), 'export const x = 99\n', 'utf8')
        const saved = await stash.stashOp(root, { action: 'save', message: 'wip check' })
        check('储藏保存成功', saved.ok, saved.error || '')
        const stashList = await stash.listStash(root)
        check(
          '储藏列表有一条',
          stashList.ok && stashList.entries.length === 1,
          `${stashList.entries.length}`
        )
        const popped = await stash.stashOp(root, { action: 'pop', index: 0 })
        check('储藏 pop 成功', popped.ok, popped.error || '')
        const stashList2 = await stash.listStash(root)
        check('pop 后储藏清空', stashList2.entries.length === 0)
        const contentAfterPop = await readFile(join(root, 'a.ts'), 'utf8')
        check('pop 恢复工作区改动', contentAfterPop.includes('99'))

        // 13. 护栏：硬重置前留备份；丢弃前留工作区快照。
        await commit.stageFiles(root, ['a.ts'])
        await commit.commit(root, { message: 'chore: bump x' })
        const backup = await guard.backupHead(root, 'reset-hard')
        check('备份 HEAD 成功', backup.ok && !!backup.ref, backup.error || '')
        const backups = await guard.listBackups(root)
        check('备份引用可列出', backups.ok && backups.refs.length >= 1, `${backups.refs.length}`)

        await writeFile(join(root, 'a.ts'), 'dirty content\n', 'utf8')
        const discarded = await commit.discardFiles(root, ['a.ts'])
        check('丢弃工作区修改成功', discarded.ok, discarded.error || '')
        const contentAfterDiscard = await readFile(join(root, 'a.ts'), 'utf8')
        check('丢弃后回到 index 内容', !contentAfterDiscard.includes('dirty content'))
        const backups2 = await guard.listBackups(root)
        check('丢弃前留下备份引用', backups2.refs.length >= 2, `${backups2.refs.length}`)

        // 14. 未跟踪文件丢弃：物理删除且不越界。
        await writeFile(join(root, 'tmp-untracked.txt'), 'temp\n', 'utf8')
        const discardUntracked = await commit.discardFiles(root, ['tmp-untracked.txt'])
        check('未跟踪文件丢弃成功', discardUntracked.ok, discardUntracked.error || '')
        let stillThere = true
        try {
          await readFile(join(root, 'tmp-untracked.txt'), 'utf8')
        } catch {
          stillThere = false
        }
        check('未跟踪文件已删除', stillThere === false)

        // 15. gitignore 命中路径：目录折叠成一条、文件按路径返回。
        await writeFile(join(root, '.gitignore'), 'dist/\n*.log\n', 'utf8')
        await mkdir(join(root, 'dist'), { recursive: true })
        await writeFile(join(root, 'dist', 'bundle.js'), 'x\n', 'utf8')
        await writeFile(join(root, 'debug.log'), 'x\n', 'utf8')
        const ignored = await repo.ignoredPaths(root)
        check('忽略列表读取成功', ignored.ok, ignored.error || '')
        check('忽略目录折叠成 dist/', ignored.paths.includes('dist/'), ignored.paths.join(','))
        check('忽略文件按路径返回', ignored.paths.includes('debug.log'))
        check('未忽略文件不出现', !ignored.paths.includes('a.ts'))

        // 7. 工作区端到端：挂一个工作区 → 分支被占用删不掉 → 移除后目录消失、分支可删。
        const wtPath = join(root, '..', `wt-${Date.now()}`)
        git(root, ['worktree', 'add', '-b', 'wt-branch', wtPath])
        const wtList = await worktree.listWorktrees(root)
        check('worktree list 读取成功', wtList.ok, wtList.error || '')
        check('主工作区在最前', wtList.worktrees[0]?.main === true)
        const extra = wtList.worktrees.find((w) => w.branch === 'wt-branch')
        check('挂出的工作区列出分支', !!extra && extra.exists === true, extra?.path || '')
        check('工作区目录存在', extra ? existsSync(extra.path) : false)

        const blocked = await branch.branchOp(root, {
          action: 'delete',
          name: 'wt-branch',
          force: true
        })
        check(
          '被占用的分支删不掉',
          blocked.ok === false && /used by worktree/i.test(blocked.error || ''),
          blocked.error || ''
        )

        const removed = await worktree.worktreeOp(root, { action: 'remove', path: extra.path })
        check('移除工作区成功', removed.ok, removed.error || '')
        check('工作区目录已删除', existsSync(extra.path) === false)
        const afterDel = await branch.branchOp(root, {
          action: 'delete',
          name: 'wt-branch',
          force: true
        })
        check('移除后可删分支', afterDel.ok, afterDel.error || '')

        const mainRemove = await worktree.worktreeOp(root, {
          action: 'remove',
          path: wtList.worktrees[0].path
        })
        check(
          '主工作区不可移除',
          mainRemove.ok === false && /主工作区/.test(mainRemove.error || '')
        )
      }
    )
  } finally {
    await rm(root, { recursive: true, force: true })
  }

  const failed = results.filter((r) => !r.ok)
  console.log(`\n${results.length - failed.length}/${results.length} 通过`)
  if (failed.length) process.exit(1)
}

main().catch((err) => {
  console.error(err)
  process.exit(1)
})
