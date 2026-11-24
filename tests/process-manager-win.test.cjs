// Run: node tests/process-manager-win.test.cjs
// 「进程管理器」在 Windows 上的数据通路：
//   shell_exec 起后台任务 -> managedProcessTree() / listManagedProcesses() -> 结束进程
// 面板只认这两条：树画不出来就是整块空白，detached 列表来自 listManagedProcesses。
//
// 与 shell-exec-tty.test.cjs 的分工：那边用 POSIX 命令（test -t / printf / nohup），
// 在 Windows 上第 3 步就断，进程管理器那几段从来没被覆盖过；这里用 PowerShell 语义重跑。
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const os = require('node:os')
const { createRequire } = require('node:module')
const { pathToFileURL } = require('node:url')
const ts = require('typescript')

const repo = path.resolve(__dirname, '..')
const modules = new Map()

function load(file) {
  file = path.resolve(repo, file)
  if (modules.has(file)) return modules.get(file).exports
  const module = { exports: {} }
  modules.set(file, module)
  const localRequire = createRequire(file)
  const requireModule = (name) => {
    if (!name.startsWith('.')) return localRequire(name)
    const base = path.resolve(path.dirname(file), name)
    const target = fs.existsSync(`${base}.ts`) ? `${base}.ts` : path.join(base, 'index.ts')
    return load(target)
  }
  const source = fs
    .readFileSync(file, 'utf8')
    .replaceAll('import.meta.url', JSON.stringify(pathToFileURL(file).href))
  const compiled = ts.transpileModule(source, {
    compilerOptions: {
      module: ts.ModuleKind.CommonJS,
      target: ts.ScriptTarget.ES2022,
      esModuleInterop: true
    }
  }).outputText
  new Function('require', 'module', 'exports', compiled)(requireModule, module, module.exports)
  return module.exports
}

const shell = load('src/main/loop/tool/builtin/lib/shell.ts')
const workspace = fs.mkdtempSync(path.join(os.tmpdir(), 'everycode-pm-'))
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

let pass = 0
const failures = []

async function check(name, fn) {
  try {
    await fn()
    pass += 1
    console.log(`PASS ${name}`)
  } catch (err) {
    failures.push(`${name}: ${err.message}`)
    console.log(`FAIL ${name}\n     ${String(err.message).split('\n')[0]}`)
  }
}

function walk(node, out = []) {
  out.push(node)
  for (const child of node.children ?? []) walk(child, out)
  return out
}

async function portUp(port) {
  try {
    await fetch(`http://127.0.0.1:${port}/`, { signal: AbortSignal.timeout(1500) })
    return true
  } catch {
    return false
  }
}

/** 等服务真的起来（node 启动 + 监听需要时间，别用固定 sleep 赌） */
async function waitPort(port, up = true, timeoutMs = 8000) {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    if ((await portUp(port)) === up) return true
    await sleep(250)
  }
  return false
}

const serverCommand = (port) =>
  `node -e "require('http').createServer((q,s)=>s.end('PM_OK')).listen(${port}); setInterval(()=>{},1000)"`

async function main() {
  console.log(`platform=${process.platform} node=${process.version}`)

  // 一、起一个真实后台任务（node 常驻 + 占端口，方便验证「杀干净」）
  const started = JSON.parse(
    await shell.runShellExec(
      { command: serverCommand(8231), run_in_background: true, description: '进程管理器探针服务' },
      workspace
    )
  )
  assert.match(String(started.task_id), /^bash_\d+$/, `后台任务没起来：${JSON.stringify(started)}`)
  await check('后台任务真的在跑（端口可访问）', async () => {
    assert.ok(await waitPort(8231), '端口 8231 起不来，后台任务没跑起来')
  })

  // 二、面板的树：必须以主应用为根画出来
  const t0 = Date.now()
  const tree = shell.managedProcessTree()
  const treeMs = Date.now() - t0

  await check('managedProcessTree 能画出以主应用为根的树', () => {
    assert.ok(tree.root, 'root 为 null：面板整块空白（“还没有启动任何进程”）')
    assert.equal(tree.root.pid, process.pid, '树根不是当前进程')
    assert.ok(walk(tree.root).length > 1, '树里只有根节点，没有任何子进程')
  })

  await check('树里能找到刚起的后台任务进程', () => {
    assert.ok(tree.root, 'root 为 null，树为空')
    const hit = walk(tree.root).filter((node) => /listen\(8231\)|setInterval/.test(node.command))
    assert.ok(hit.length > 0, `树里没有探针进程，已列 ${walk(tree.root).length} 个节点`)
    assert.ok(
      hit.some((node) => node.sessionId && node.sessionId === started.session_id),
      `探针进程没挂上 sessionId=${started.session_id}`
    )
  })

  await check('树节点带内存 / CPU / 运行时长', () => {
    assert.ok(tree.root, 'root 为 null，没有数据可查')
    const nodes = walk(tree.root)
    assert.ok(
      nodes.some((node) => node.memoryKb > 0),
      '所有节点 memoryKb 都是 0，内存列只会显示 —'
    )
    assert.ok(
      nodes.every((node) => node.cpu >= 0 && node.cpu <= 100),
      `CPU% 超出 0~100：${JSON.stringify(nodes.map((n) => n.cpu).slice(0, 10))}`
    )
    assert.ok(
      nodes.every((node) => Number.isFinite(node.elapsedMs) && node.elapsedMs >= 0),
      'elapsedMs 不合法'
    )
  })

  await check('快照耗时可用（面板打开不能卡住）', () => {
    assert.ok(treeMs < 5000, `一次快照用了 ${treeMs}ms`)
  })

  await check('进程名不带完整 Windows 路径', () => {
    assert.ok(tree.root, 'root 为 null')
    const bad = walk(tree.root).filter((node) => /^[A-Za-z]:[\\/]/.test(node.name))
    assert.deepEqual(bad.map((node) => node.name).slice(0, 5), [], '展示名仍是完整路径')
  })

  // 三、组合并视图：会话 + 成员
  const list = shell.listManagedProcesses()
  const sessionItem = list.find((item) => item.taskId === started.task_id)

  await check('listManagedProcesses 把后台任务列成会话', () => {
    assert.ok(
      sessionItem,
      `没找到 taskId=${started.task_id}，现有：${JSON.stringify(
        list.map((item) => ({ kind: item.kind, taskId: item.taskId, pid: item.pid }))
      )}`
    )
    assert.equal(sessionItem.origin, 'shell_exec')
  })

  await check('会话能列出子进程（memberCount > 0）', () => {
    assert.ok(sessionItem, '会话没列出来')
    assert.ok(sessionItem.memberCount > 0, 'memberCount=0：面板的“N 个子进程”永远是 0')
    assert.ok(sessionItem.members.length > 0, 'members 为空')
    assert.ok(
      sessionItem.members.some((m) => /listen\(8231\)|node/.test(m.command)),
      `members 里没有 node：${JSON.stringify(sessionItem.members)}`
    )
  })

  // 四、结束：面板「结束」按钮走 sessionId
  await check('按 sessionId 结束返回 true', async () => {
    assert.equal(await shell.killManagedProcess({ sessionId: started.session_id }), true)
  })

  await check('结束后端口释放（子孙被一起收掉）', async () => {
    assert.ok(await waitPort(8231, false, 6000), '端口 8231 仍可访问：shell 没了但 node 子进程活着')
  })

  await check('结束后会话从列表里消失', () => {
    const left = shell.listManagedProcesses().find((item) => item.taskId === started.task_id)
    assert.equal(left, undefined, '已结束的任务还在列表里（幽灵行）')
  })

  // 五、结束：只有 pgid（终端页签 / 首领已死后的残留组）
  const second = JSON.parse(
    await shell.runShellExec(
      { command: serverCommand(8232), run_in_background: true, description: 'pgid 结束探针' },
      workspace
    )
  )
  assert.ok(await waitPort(8232), '第二个探针服务没起来')
  const secondItem = shell.listManagedProcesses().find((item) => item.taskId === second.task_id)
  assert.ok(secondItem, '第二个探针会话没列出来')

  await check('按 pgid 结束进程组生效（不依赖会话）', async () => {
    const ok = await shell.killManagedProcess({ pgid: secondItem.pgid })
    assert.equal(ok, true, 'Windows 上按 pgid 结束被直接拒绝')
    assert.ok(await waitPort(8232, false, 6000), '端口 8232 仍可访问：整组没被收掉')
  })

  // 六、面板行数据自洽
  const after = shell.managedProcessTree()
  await check('每个进程组只标一个 leader', () => {
    assert.ok(after.root, 'root 为 null')
    const nodes = walk(after.root)
    const groups = new Map()
    for (const node of nodes) {
      if (node.leader) groups.set(node.pgid, (groups.get(node.pgid) ?? 0) + 1)
    }
    const dup = [...groups.entries()].filter(([, count]) => count > 1)
    assert.deepEqual(dup, [], `一个组标了多个 leader：${JSON.stringify(dup)}`)
  })

  await check('conhost / 快照自身进程不混进树', () => {
    assert.ok(after.root, 'root 为 null')
    const noise = walk(after.root).filter(
      (node) =>
        /conhost\.exe/i.test(node.command) || node.command.includes('everycode-proc-snapshot')
    )
    assert.deepEqual(
      noise.map((node) => node.command.slice(0, 50)),
      [],
      '控制台附属进程或快照进程出现在面板里'
    )
  })

  // 七、CPU%：Windows 上很容易静默退化成恒 0，单独验一次真实负载
  const burner = JSON.parse(
    await shell.runShellExec(
      {
        command: 'node -e "const t=Date.now(); while(Date.now()-t<9000){Math.sqrt(Math.random())}"',
        run_in_background: true,
        description: 'CPU 负载探针'
      },
      workspace
    )
  )
  await sleep(2500)
  await check('CPU% 能反映真实负载（恒为 0 就等于没有 CPU 列）', () => {
    const busyTree = shell.managedProcessTree()
    assert.ok(busyTree.root, 'root 为 null')
    const hot = walk(busyTree.root).filter((node) => /Math\.sqrt/.test(node.command))
    assert.ok(hot.length > 0, '树里没有负载探针进程')
    const best = Math.max(...hot.map((node) => node.cpu))
    assert.ok(best >= 30, `负载进程 CPU% 只有 ${best}`)
  })
  await shell.killManagedProcess({ sessionId: burner.session_id })

  // 收尾
  try {
    await shell.killManagedProcess({ sessionId: second.session_id })
  } catch {
    /* 已经结束 */
  }
  try {
    fs.rmSync(workspace, { recursive: true, force: true })
  } catch {
    /* Windows 偶发占用 */
  }

  console.log(`\n合计 ${pass + failures.length} 项：${pass} 通过 / ${failures.length} 失败`)
  if (failures.length > 0) {
    console.log('--- 失败详情 ---')
    for (const item of failures) console.log(`· ${item}`)
  }
  process.exit(failures.length > 0 ? 1 : 0)
}

main().catch((err) => {
  console.error('CRASH', err)
  process.exit(2)
})
