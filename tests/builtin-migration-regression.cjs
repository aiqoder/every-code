/* eslint-disable @typescript-eslint/no-require-imports, @typescript-eslint/explicit-function-return-type -- Standalone CommonJS test harness. */
// Run: node tests/builtin-migration-regression.cjs
// Loads production TypeScript with an isolated EVERYCODE_HOME; never reads user configuration.
const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { createRequire } = require('node:module')
const { pathToFileURL } = require('node:url')
const ts = require('typescript')

const repo = path.resolve(__dirname, '..')
const temporaryHome = fs.mkdtempSync(path.join(os.tmpdir(), 'everycode-builtin-migration-'))
const previousHome = process.env.EVERYCODE_HOME
process.env.EVERYCODE_HOME = temporaryHome
const modules = new Map()

function load(file) {
  file = path.resolve(repo, file)
  if (modules.has(file)) return modules.get(file).exports
  const module = { exports: {} }
  modules.set(file, module)
  const localRequire = createRequire(file)
  const requireModule = (name) =>
    name.startsWith('.') ? load(path.resolve(path.dirname(file), `${name}.ts`)) : localRequire(name)
  const source = fs
    .readFileSync(file, 'utf8')
    .replaceAll('import.meta.url', JSON.stringify(pathToFileURL(file).href))
  const compiled = ts.transpileModule(source, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 }
  }).outputText
  new Function('require', 'module', 'exports', compiled)(requireModule, module, module.exports)
  return module.exports
}

try {
  const packages = path.join(temporaryHome, 'packages')
  const oldVersion = path.join(packages, 'coding-agent', '0.1.0')
  const unindexedVersion = path.join(packages, 'coding-agent', 'custom-backup')
  fs.mkdirSync(oldVersion, { recursive: true })
  fs.mkdirSync(unindexedVersion, { recursive: true })
  const customPrompt = 'Locally modified prompt that must survive software upgrades.\n'
  fs.writeFileSync(path.join(oldVersion, 'prompt.md'), customPrompt)
  fs.writeFileSync(path.join(unindexedVersion, 'notes.txt'), 'unindexed user content')
  const indexFile = path.join(packages, 'index.json')
  fs.writeFileSync(
    indexFile,
    JSON.stringify({
      packages: [
        {
          id: 'coding-agent',
          version: '0.1.0',
          remoteId: 42,
          installedAt: '2026-01-01T00:00:00.000Z',
          updatedAt: '2026-01-02T00:00:00.000Z'
        }
      ]
    })
  )

  const store = load('src/main/loop/package/store.ts')
  store.migrateBuiltins()
  const record = store.findRecord('coding-agent')
  assert.equal(record.builtin, true)
  // 内置智能体由服务端硬编码，客户端不再保存它对应的服务器编号。
  assert.equal(record.remoteId, null)
  assert.equal(record.installedAt, '2026-01-01T00:00:00.000Z')
  assert.equal(fs.readFileSync(path.join(oldVersion, 'prompt.md'), 'utf8'), customPrompt)
  assert.equal(
    fs.readFileSync(path.join(unindexedVersion, 'notes.txt'), 'utf8'),
    'unindexed user content'
  )
  assert.notEqual(store.recordRoot(record), oldVersion)
  assert.ok(fs.existsSync(path.join(store.recordRoot(record), 'manifest.yaml')))

  const migratedIndex = fs.readFileSync(indexFile, 'utf8')
  store.migrateBuiltins()
  assert.equal(fs.readFileSync(indexFile, 'utf8'), migratedIndex)
  assert.equal(fs.readFileSync(path.join(oldVersion, 'prompt.md'), 'utf8'), customPrompt)
  console.log(
    'PASS builtin migration clears remote ID, preserves timestamps, custom files and unindexed backups'
  )

  // 头像按清单声明的 avatar 读取（内置包是 icon.jpg），不能只认 icon.png。
  const view = load('src/main/loop/package/view.ts')
  const builtinView = view.listPackageViews().find((item) => item.id === 'coding-agent')
  assert.ok(builtinView, 'builtin package view missing')
  assert.ok(
    builtinView.avatar.startsWith('data:image/jpeg;base64,'),
    `builtin avatar should come from manifest.avatar, got ${builtinView.avatar.slice(0, 32)}`
  )
  console.log('PASS builtin avatar follows manifest.avatar instead of a hard-coded icon.png')
  console.log('PASS loading uses builtin resources and repeated migration is idempotent')
} finally {
  if (previousHome === undefined) delete process.env.EVERYCODE_HOME
  else process.env.EVERYCODE_HOME = previousHome
  fs.rmSync(temporaryHome, { recursive: true, force: true })
}
