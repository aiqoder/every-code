// Run: node tests/shell-file-sftp.test.cjs
// 验证 shell_file 的业务层（lib/shellFile.ts + lib/sftp.ts），用假 SftpLike 不碰真实 ssh2：
// - upload/download/list/mkdir 四个动作；本地路径越界被拒；server/session_id 互斥；
// - mkdir recursive 校验；超时返回中文错误；SFTP 错误翻译。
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

function makeSftp(overrides = {}) {
  const calls = []
  const sftp = {
    calls,
    fastPut(local, remote, opts, cb) {
      calls.push({ op: 'put', local, remote })
      opts.step?.(100, 100, 100)
      cb(null)
    },
    fastGet(remote, local, opts, cb) {
      calls.push({ op: 'get', remote, local })
      fs.writeFileSync(local, 'downloaded')
      opts.step?.(10, 10, 10)
      cb(null)
    },
    readdir(dir, cb) {
      cb(null, [
        { filename: 'b.txt', attrs: { isDirectory: () => false, size: 2, mtime: 1 } },
        { filename: 'a', attrs: { isDirectory: () => true, size: 0, mtime: 1 } }
      ])
    },
    mkdir(p, cb) {
      calls.push({ op: 'mkdir', path: p })
      cb(null)
    },
    stat(p, cb) {
      // 除 /existing 外都不存在，驱动 mkdir 逐级创建
      if (p === '/existing') cb(null, { isDirectory: () => true, size: 0, mtime: 1 })
      else cb(new Error('no such file'))
    },
    end() {
      calls.push({ op: 'end' })
    },
    ...overrides
  }
  return sftp
}

function depsFor(sftp, sessions = {}) {
  return {
    async ensureSshSession(ref) {
      return {
        sessionId: 'ssh-session',
        profile: { name: ref, host: 'prod', username: 'root' },
        reused: false
      }
    },
    async sftpForSession(id) {
      assert.equal(id, sessions.expectId ?? 'ssh-session')
      return sftp
    }
  }
}

let failed = 0
function check(name, fn) {
  return Promise.resolve()
    .then(fn)
    .then(() => console.log(`PASS  ${name}`))
    .catch((err) => {
      failed += 1
      console.log(`FAIL  ${name}: ${err instanceof Error ? err.message : String(err)}`)
    })
}

async function main() {
  const { runShellFile } = load('src/main/loop/tool/builtin/lib/shellFile.ts')
  const { sftpErrorText } = load('src/main/loop/tool/builtin/lib/sftp.ts')
  const workspace = fs.mkdtempSync(path.join(os.tmpdir(), 'ec-shell-file-'))
  fs.writeFileSync(path.join(workspace, 'up.txt'), 'hello')

  await check('upload：本地→远端', async () => {
    const sftp = makeSftp()
    const out = JSON.parse(
      await runShellFile(
        { action: 'upload', server: 'prod', local_path: 'up.txt', remote_path: '/tmp/x' },
        workspace,
        depsFor(sftp)
      )
    )
    assert.equal(out.ok, true)
    assert.equal(out.action, 'upload')
    assert.equal(out.remote_path, '/tmp/x')
    assert.equal(out.local_path, 'up.txt')
    const put = sftp.calls.find((c) => c.op === 'put')
    assert.equal(put.local, path.join(workspace, 'up.txt'))
  })

  await check('download：远端→本地', async () => {
    const sftp = makeSftp()
    const out = JSON.parse(
      await runShellFile(
        { action: 'download', server: 'prod', remote_path: '/etc/motd', local_path: 'down.txt' },
        workspace,
        depsFor(sftp)
      )
    )
    assert.equal(out.ok, true)
    assert.equal(fs.readFileSync(path.join(workspace, 'down.txt'), 'utf8'), 'downloaded')
  })

  await check('list：目录在前、带 truncated 标记', async () => {
    const sftp = makeSftp()
    const out = JSON.parse(
      await runShellFile(
        { action: 'list', server: 'prod', remote_path: '/var' },
        workspace,
        depsFor(sftp)
      )
    )
    assert.equal(out.entries[0].name, 'a')
    assert.equal(out.entries[0].type, 'dir')
    assert.equal(out.entries[1].name, 'b.txt')
    assert.equal(out.truncated, false)
  })

  await check('mkdir recursive：逐级创建缺失目录', async () => {
    const sftp = makeSftp()
    const out = JSON.parse(
      await runShellFile(
        { action: 'mkdir', server: 'prod', remote_path: '/new/sub/dir', recursive: true },
        workspace,
        depsFor(sftp)
      )
    )
    assert.equal(out.ok, true)
    assert.ok(out.created >= 1)
    // /existing 已存在则跳过，其余逐级 mkdir
  })

  await check('mkdir 非 recursive 且上级缺失时报错', async () => {
    const sftp = makeSftp()
    await assert.rejects(
      runShellFile(
        { action: 'mkdir', server: 'prod', remote_path: '/nope/sub', recursive: false },
        workspace,
        depsFor(sftp)
      ),
      /recursive:true/
    )
  })

  await check('本地路径越界被拒（../ 逃逸）', async () => {
    const sftp = makeSftp()
    await assert.rejects(
      runShellFile(
        { action: 'upload', server: 'prod', local_path: '../evil.txt', remote_path: '/tmp/x' },
        workspace,
        depsFor(sftp)
      ),
      /越界/
    )
  })

  await check('本地绝对路径越界被拒', async () => {
    const sftp = makeSftp()
    await assert.rejects(
      runShellFile(
        { action: 'upload', server: 'prod', local_path: '/etc/passwd', remote_path: '/tmp/x' },
        workspace,
        depsFor(sftp)
      ),
      /越界/
    )
  })

  await check('server 与 session_id 同传报错', async () => {
    await assert.rejects(
      runShellFile(
        { action: 'list', server: 'prod', session_id: 'ssh-1', remote_path: '/' },
        workspace,
        depsFor(makeSftp())
      ),
      /二选一/
    )
  })

  await check('server 与 session_id 都缺报错', async () => {
    await assert.rejects(
      runShellFile({ action: 'list', remote_path: '/' }, workspace, depsFor(makeSftp())),
      /server.*session_id/
    )
  })

  await check('未知 action 列出可用值', async () => {
    await assert.rejects(
      runShellFile({ action: 'remove', server: 'prod' }, workspace, depsFor(makeSftp())),
      /upload.*download.*list.*mkdir/
    )
  })

  await check('session_id 入口复用活会话', async () => {
    const sftp = makeSftp()
    const out = JSON.parse(
      await runShellFile(
        { action: 'list', session_id: 'ssh-session', remote_path: '/' },
        workspace,
        depsFor(sftp, { expectId: 'ssh-session' })
      )
    )
    assert.equal(out.session_id, 'ssh-session')
  })

  await check('SFTP 错误码翻译成中文', async () => {
    assert.match(sftpErrorText({ code: 2 }, '上传', '/x'), /路径不存在/)
    assert.match(sftpErrorText({ code: 3 }, '下载', '/x'), /权限不足/)
    assert.match(sftpErrorText({ code: 7 }, '列目录'), /连接已断开/)
  })

  await check('超时返回中文错误', async () => {
    const { sftpList } = load('src/main/loop/tool/builtin/lib/sftp.ts')
    const hang = makeSftp({ readdir: () => {} })
    await assert.rejects(sftpList(hang, '/', 10, 30), /超时/)
  })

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
