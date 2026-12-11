// Run: node tests/shell-exec-server.test.cjs
// 验证 shell_exec 的 server 参数（连接 SSH 服务器）+ shell_session_list 的 servers 段。
// 用 setSshToolBridgeForTest 注入 SSH 桥替身，假 proc 回结束标记驱动终端执行，不碰真实 ssh2/electron。
const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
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

const { terminalRegistry: registry } = load('src/main/terminal/session.ts')
const { runShellExec, runShellSessionList, setSshToolBridgeForTest } = load(
  'src/main/loop/tool/builtin/lib/shell.ts'
)

const workspace = fs.mkdtempSync(path.join(os.tmpdir(), 'ec-shell-server-'))
const events = []

/** SSH 会话的假 proc：收到带结束标记的命令就回一段结果 + 「<marker>:0」。 */
function sshProc(id, reply) {
  return {
    pid: -1,
    write: (data) => {
      events.push({ type: 'write', id, data })
      const marker = /__EVERYCODE_[0-9a-f]+__/.exec(data)
      if (marker) registry.ingest(id, `${reply}\r\n${marker[0]}:0\r\n`)
    },
    resize: () => {},
    kill: () => events.push({ type: 'kill', id })
  }
}

let sessionSeq = 0
/** 桥替身：ensureSshSession 在注册表里建一个 ssh 会话，并按名字复用自己建过的。 */
function makeBridge({ reply = 'remote-output', servers = [] } = {}) {
  const state = { connectCount: 0 }
  const created = new Map() // ref -> sessionId
  const bridge = {
    async ensureSshSession(ref) {
      const existingId = created.get(ref)
      const session = existingId ? registry.get(existingId) : null
      if (existingId && session && session.alive && session.origin === 'ssh') {
        return {
          sessionId: existingId,
          profile: { name: ref, host: 'prod', username: 'root' },
          reused: true
        }
      }
      state.connectCount += 1
      sessionSeq += 1
      const id = `ssh-${sessionSeq}`
      registry.create({
        id,
        origin: 'ssh',
        title: ref,
        cwd: 'root@prod',
        shell: 'SSH',
        remote: 'root@prod',
        proc: sshProc(id, reply)
      })
      created.set(ref, id)
      return {
        sessionId: id,
        profile: { name: ref, host: 'prod', username: 'root' },
        reused: false
      }
    },
    listSshServers() {
      return servers
    }
  }
  return { bridge, state }
}

let failed = 0
async function check(name, fn) {
  try {
    await fn()
    console.log(`PASS  ${name}`)
  } catch (err) {
    failed += 1
    console.log(`FAIL  ${name}: ${err instanceof Error ? err.message : String(err)}`)
  }
}

async function main() {
  await check('server 无 command：只连接，返回 session_id', async () => {
    const { bridge } = makeBridge()
    setSshToolBridgeForTest(bridge)
    const out = JSON.parse(await runShellExec({ server: 'conn-only' }, workspace))
    assert.equal(out.origin, 'ssh')
    assert.equal(out.server, 'root@prod')
    assert.match(out.session_id, /^ssh-/)
    assert.equal(out.reused, false)
  })

  await check('server + command：在 SSH 会话里执行取回输出', async () => {
    const { bridge } = makeBridge({ reply: 'disk full' })
    setSshToolBridgeForTest(bridge)
    const out = JSON.parse(await runShellExec({ server: 'exec-target', command: 'df -h' }, workspace))
    assert.equal(out.exit_code, 0)
    assert.match(out.output, /disk full/)
    assert.equal(out.origin, 'ssh')
  })

  await check('重复连接同一台：reused=true', async () => {
    const { bridge, state } = makeBridge()
    setSshToolBridgeForTest(bridge)
    await runShellExec({ server: 'reuse-target' }, workspace)
    const out = JSON.parse(await runShellExec({ server: 'reuse-target' }, workspace))
    assert.equal(out.reused, true)
    assert.equal(state.connectCount, 1)
  })

  await check('server 与 session_id 同传报错', async () => {
    setSshToolBridgeForTest(makeBridge().bridge)
    await assert.rejects(runShellExec({ server: 'prod', session_id: 'x', command: 'ls' }, workspace), /二选一/)
  })

  await check('server 与 session_id=new 不冲突', async () => {
    setSshToolBridgeForTest(makeBridge().bridge)
    const out = JSON.parse(await runShellExec({ server: 'prod', session_id: 'new' }, workspace))
    assert.equal(out.origin, 'ssh')
  })

  await check('shell_session_list 含 servers 段', async () => {
    const servers = [
      {
        id: 's1',
        name: 'prod',
        host: 'prod',
        port: 22,
        username: 'root',
        hasSecret: true,
        session_alive: true,
        session_id: 'ssh-1'
      }
    ]
    setSshToolBridgeForTest(makeBridge({ servers }).bridge)
    const out = JSON.parse(runShellSessionList({}, workspace))
    assert.equal(out.counts.servers, 1)
    assert.equal(out.servers[0].name, 'prod')
    assert.equal(out.servers[0].connected, true)
    assert.equal(out.servers[0].session_id, 'ssh-1')
  })

  await check('桥不可用时 servers 为空并带 servers_note', async () => {
    // 注入一个建会话但 listSshServers 抛错的桥，模拟模块不可用
    setSshToolBridgeForTest({
      async ensureSshSession() {
        throw new Error('unused')
      },
      listSshServers() {
        throw new Error('模拟不可用')
      }
    })
    const out = JSON.parse(runShellSessionList({}, workspace))
    assert.equal(out.servers.length, 0)
    assert.match(out.servers_note, /模拟不可用/)
  })

  setSshToolBridgeForTest(null)
  fs.rmSync(workspace, { recursive: true, force: true })
  if (failed > 0) {
    console.log(`\n${failed} 个用例失败`)
    process.exit(1)
  }
  console.log('\nALL PASS')
}

main().catch((err) => {
  console.error(err)
  process.exit(1)
})
