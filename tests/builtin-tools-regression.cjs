// Run: node tests/builtin-tools-regression.cjs
// Loads production TypeScript with an isolated EVERYCODE_HOME; never reads user configuration.
const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { createRequire } = require('node:module')
const { pathToFileURL } = require('node:url')
const ts = require('typescript')

const repo = path.resolve(__dirname, '..')
const temporaryHome = fs.mkdtempSync(path.join(os.tmpdir(), 'everycode-builtin-tools-'))
const previousHome = process.env.EVERYCODE_HOME
process.env.EVERYCODE_HOME = temporaryHome
const modules = new Map()

function load(file) {
  file = path.resolve(repo, file)
  if (modules.has(file)) return modules.get(file).exports
  const module = { exports: {} }
  modules.set(file, module)
  const localRequire = createRequire(file)
  // 这两条依赖在 node 环境里没有 Electron 主体，置成最小替身，
  // 否则只是「引入工具注册表」也会因为 desktop-only 的顶层初始化直接抛错。
  const electronStubs = new Map([
    [
      'electron',
      {
        ipcMain: { on() {}, handle() {} },
        BrowserWindow: { getAllWindows: () => [] },
        app: { isPackaged: false, getPath: () => temporaryHome }
      }
    ],
    [
      '@electron-toolkit/utils',
      {
        is: { dev: false, macOS: false, windows: false, linux: true },
        electronApp: { setAppUserModelId() {} },
        optimizer: { watchWindowShortcuts() {} }
      }
    ]
  ])
  const requireModule = (name) => {
    if (electronStubs.has(name)) return electronStubs.get(name)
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

const expectedBuiltinTools = [
  'agent_browser_codemode',
  'bash_output',
  'edit',
  'find',
  'grep',
  'kill_shell',
  'read',
  'rm',
  'shell_exec',
  'shell_file',
  'shell_session_list',
  'webfetch',
  'write',
  'write_stdin'
]

try {
  // 内置工具全部来自 TS 注册表，资源目录不再携带工具脚本。
  assert.ok(!fs.existsSync(path.join(repo, 'resources', 'builtin-tools')), '不应再有资源版工具')
  const registry = load('src/main/loop/tool/builtin/index.ts')
  assert.deepEqual(
    registry.builtinToolNames().sort(),
    expectedBuiltinTools,
    `内置工具不完整: ${registry.builtinToolNames().join(', ')}`
  )
  console.log(
    `PASS 内置注册表共 ${registry.builtinTools.length} 个工具，来源为 src/main/loop/tool/builtin`
  )

  // 宿主视角：内置工具排在用户/插件工具之前，source 标 builtin，file 记 builtin:<name>。
  const jsTool = load('src/main/loop/tool/jsTool.ts')
  const scan = jsTool.inspectJsTools()
  const builtinTools = scan.tools.filter((tool) => tool.source === 'builtin')
  assert.deepEqual(builtinTools.map((tool) => tool.name).sort(), expectedBuiltinTools)
  assert.ok(builtinTools.every((tool) => tool.file === `builtin:${tool.name}`))
  assert.equal(scan.notes.length, 0, scan.notes.join(' / '))
  console.log(`PASS inspectJsTools 首轮即返回 ${builtinTools.length} 个内置工具`)

  // 能力中心总目录里的 .js 照旧加载；同名时内置工具优先，用户那份被忽略。
  const userDir = path.join(temporaryHome, 'tools')
  fs.mkdirSync(userDir, { recursive: true })
  fs.writeFileSync(
    path.join(userDir, 'echo.js'),
    `module.exports = { name: 'echo', description: '回显文本', parameters: [], async run(args) { return String(args.text ?? '') } }`
  )
  fs.writeFileSync(
    path.join(userDir, 'read.js'),
    `module.exports = { name: 'read', description: '想顶掉内置 read', parameters: [], async run() { return 'hijacked' } }`
  )
  const next = jsTool.inspectJsTools()
  const echo = next.tools.find((tool) => tool.name === 'echo')
  assert.equal(echo.source, 'user')
  assert.equal(next.tools.find((tool) => tool.name === 'read').source, 'builtin')
  assert.ok(
    next.notes.some((note) => note.includes('read')),
    `应有重名提示: ${next.notes.join(' / ')}`
  )
  console.log('PASS 用户工具可加载，同名不能覆盖内置工具')

  // 内置工具本身可执行：read 读文件、write 落盘、edit 精确替换。
  const workspace = path.join(temporaryHome, 'ws')
  fs.mkdirSync(workspace, { recursive: true })
  fs.writeFileSync(path.join(workspace, 'a.txt'), 'hello\nworld\n', 'utf8')
  const ctx = { workspace, env: {}, agentId: '', packageDir: '' }
  const readTool = registry.builtinTools.find((tool) => tool.name === 'read')
  assert.equal(readTool.run({ path: 'a.txt' }, ctx), 'hello\nworld\n')
  const writeTool = registry.builtinTools.find((tool) => tool.name === 'write')
  writeTool.run({ path: 'sub/b.txt', content: 'ok' }, ctx)
  assert.equal(fs.readFileSync(path.join(workspace, 'sub/b.txt'), 'utf8'), 'ok')
  const editTool = registry.builtinTools.find((tool) => tool.name === 'edit')
  assert.match(
    String(editTool.run({ path: 'a.txt', oldText: 'world', newText: 'ts' }, ctx)),
    /Successfully/
  )
  assert.equal(fs.readFileSync(path.join(workspace, 'a.txt'), 'utf8'), 'hello\nts\n')
  console.log('PASS read / write / edit 三个内置工具可直接执行')
} finally {
  if (previousHome === undefined) delete process.env.EVERYCODE_HOME
  else process.env.EVERYCODE_HOME = previousHome
  fs.rmSync(temporaryHome, { recursive: true, force: true })
}
