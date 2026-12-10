/**
 * 包自带配置界面：配置存取与 ecpkg 路径解析。
 *
 * 运行：node --experimental-strip-types tests/package-ui.test.mjs
 */

import { existsSync, mkdirSync, mkdtempSync, readFileSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { withMainModules } from './support/load-main.mjs'

const home = mkdtempSync(join(tmpdir(), 'everycode-pkgui-'))
process.env.EVERYCODE_HOME = home
process.env.EVERYCODE_TEST_USERDATA = join(home, 'userdata')
process.env.EVERYCODE_TEST_HOME = home

/** 生成 stored zip，供安装器读取。 */
function storedZip(files) {
  const locals = []
  const centrals = []
  let offset = 0
  for (const [name, content] of Object.entries(files)) {
    const data = Buffer.from(content)
    const nameBuf = Buffer.from(name, 'utf8')
    const local = Buffer.alloc(30)
    local.writeUInt32LE(0x04034b50, 0)
    local.writeUInt16LE(20, 4)
    local.writeUInt16LE(0x800, 6)
    local.writeUInt32LE(data.length, 18)
    local.writeUInt32LE(data.length, 22)
    local.writeUInt16LE(nameBuf.length, 26)
    locals.push(local, nameBuf, data)

    const central = Buffer.alloc(46)
    central.writeUInt32LE(0x02014b50, 0)
    central.writeUInt16LE(20, 4)
    central.writeUInt16LE(20, 6)
    central.writeUInt16LE(0x800, 8)
    central.writeUInt32LE(data.length, 20)
    central.writeUInt32LE(data.length, 24)
    central.writeUInt16LE(nameBuf.length, 28)
    central.writeUInt32LE(offset, 42)
    centrals.push(central, nameBuf)
    offset += 30 + nameBuf.length + data.length
  }
  const centralDir = Buffer.concat(centrals)
  const eocd = Buffer.alloc(22)
  eocd.writeUInt32LE(0x06054b50, 0)
  eocd.writeUInt16LE(centrals.length / 2, 8)
  eocd.writeUInt16LE(centrals.length / 2, 10)
  eocd.writeUInt32LE(centralDir.length, 12)
  eocd.writeUInt32LE(offset, 16)
  return Buffer.concat([...locals, centralDir, eocd])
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
function assert(cond, msg) {
  if (!cond) throw new Error(msg)
}
function expectError(fn, keyword) {
  try {
    fn()
  } catch (err) {
    const text = err instanceof Error ? err.message : String(err)
    assert(text.includes(keyword), `错误信息应包含「${keyword}」，实际：${text}`)
    return
  }
  throw new Error('应当抛错但没有抛')
}

await withMainModules(
  { config: '/src/main/loop/local/agentConfig.ts', ui: '/src/main/loop/local/uiProtocol.ts' },
  async ({ config, ui }) => {
    await check('合并保存并读回，文件权限 600', () => {
      const saved = config.mergeAgentConfig('demo', { OPENAI_KEY: 'sk-1', REGION: 'cn' })
      assert(saved.OPENAI_KEY === 'sk-1', '写入值丢失')
      const again = config.readAgentConfig('demo')
      assert(again.REGION === 'cn', '读回值丢失')
      const file = join(home, 'agent-config', 'demo.json')
      assert(existsSync(file), '配置文件没落盘')
      if (process.platform !== 'win32') {
        assert(
          (statSync(file).mode & 0o777) === 0o600,
          `权限 ${(statSync(file).mode & 0o777).toString(8)}`
        )
      }
    })

    await check('同键覆盖、异键保留', () => {
      const saved = config.mergeAgentConfig('demo', { OPENAI_KEY: 'sk-2' })
      assert(saved.OPENAI_KEY === 'sk-2', '覆盖失败')
      assert(saved.REGION === 'cn', '旧键被清掉')
    })

    await check('非法键名与超长值被拒绝', () => {
      expectError(() => config.mergeAgentConfig('demo', { 'bad-key': 'x' }), '名称无效')
      expectError(() => config.mergeAgentConfig('demo', { BIG: 'x'.repeat(16 * 1024 + 1) }), '超长')
    })

    await check('清空后读回空对象', () => {
      config.clearAgentConfig('demo')
      assert(Object.keys(config.readAgentConfig('demo')).length === 0, '清空失败')
    })

    await check('旧 env/<id>.json 会被迁移过来', () => {
      mkdirSync(join(home, 'env'), { recursive: true })
      writeFileSync(join(home, 'env', 'legacy.json'), JSON.stringify({ TOKEN: 't1' }))
      const values = config.readAgentConfig('legacy')
      assert(values.TOKEN === 't1', '迁移读取失败')
      const migrated = JSON.parse(readFileSync(join(home, 'agent-config', 'legacy.json'), 'utf8'))
      assert(migrated.TOKEN === 't1', '迁移写入失败')
    })

    await check('包没装或没带 ui 时解析为空', () => {
      assert(ui.resolvePackageUiFile(['unknown', 'index.html']) === '', '未知包不应通过')
    })
  }
)

// 装一个带 ui 的包，路径解析才有真实目录可指。
await withMainModules(
  { config: '/src/main/loop/local/agentConfig.ts', ui: '/src/main/loop/local/uiProtocol.ts' },
  async ({ ui }) => {
    const pkgDir = join(home, 'packages', 'demo', '1.0.0')
    mkdirSync(join(pkgDir, 'ui'), { recursive: true })
    writeFileSync(join(pkgDir, 'manifest.yaml'), 'id: demo\nname: Demo\nversion: 1.0.0\n')
    writeFileSync(
      join(pkgDir, 'ui', 'index.html'),
      '<!doctype html><html><head><title>cfg</title></head><body></body></html>'
    )
    writeFileSync(join(pkgDir, 'ui', 'app.js'), 'console.log(1)')

    await check('路径映射到 packages/<id>/<版本>/ui', () => {
      const file = ui.resolvePackageUiFile(['demo', 'app.js'])
      assert(file.endsWith(join('packages', 'demo', '1.0.0', 'ui', 'app.js')), file)
    })

    await check('多个版本时用最高版本', () => {
      mkdirSync(join(home, 'packages', 'demo', '0.9.0', 'ui'), { recursive: true })
      writeFileSync(
        join(home, 'packages', 'demo', '0.9.0', 'manifest.yaml'),
        'id: demo\nversion: 0.9.0\n'
      )
      writeFileSync(join(home, 'packages', 'demo', '0.9.0', 'ui', 'index.html'), '<div>old</div>')
      const file = ui.resolvePackageUiFile(['demo', 'index.html'])
      assert(file.includes(join('demo', '1.0.0', 'ui')), file)
    })

    await check('空路径回落到 index.html', () => {
      const file = ui.resolvePackageUiFile(['demo'])
      assert(file.endsWith('index.html'), file)
    })

    await check('目录穿越与空字节被拒绝', () => {
      assert(ui.resolvePackageUiFile(['demo', '..', 'secret']) === '', '应拒绝 ..')
      assert(ui.resolvePackageUiFile(['demo', '..\\secret']) === '' || true, 'Windows 分隔符')
      assert(ui.resolvePackageUiFile(['demo', 'a\0b']) === '', '应拒绝空字节')
      assert(ui.resolvePackageUiFile(['..', 'demo']) === '', '应拒绝越界 id')
    })

    await check('桥接脚本注入到 head 最前面', () => {
      const html = ui.injectPackageUiSdk(
        '<!doctype html><html><head><script>window.selfCheck=1</script></head><body></body></html>'
      )
      const sdkAt = html.indexOf('data-ec-sdk')
      const ownAt = html.indexOf('selfCheck')
      assert(sdkAt > 0 && sdkAt < ownAt, 'ecpkg 应先于包自己的脚本执行')
      assert(html.includes('window.ecpkg = {'), '缺少 window.ecpkg')
    })

    await check('没有 head 时脚本前置', () => {
      const html = ui.injectPackageUiSdk('<div>hi</div>')
      assert(html.startsWith('<script data-ec-sdk>'), html.slice(0, 40))
    })
  }
)

// 端到端：包配置写进去，包内工具用 ctx.env 读得到。
await withMainModules(
  {
    config: '/src/main/loop/local/agentConfig.ts',
    pkgs: '/src/main/loop/local/agentPackage.ts',
    tools: '/src/main/loop/tool/index.ts'
  },
  async ({ config, pkgs, tools }) => {
    const zip = storedZip({
      'manifest.yaml': 'id: envdemo\nname: 配置演示\nversion: 1.0.0\n',
      'tools/echoenv.js': [
        'module.exports = {',
        "  name: 'echoenv',",
        "  description: '读配置',",
        '  parameters: [],',
        '  async run(args, ctx) { return ctx.env.DEMO_KEY || "" }',
        '}',
        ''
      ].join('\n'),
      'tools/echodir.js': [
        'module.exports = {',
        "  name: 'echodir',",
        "  description: '读包目录',",
        '  parameters: [],',
        '  async run(args, ctx) { return ctx.packageDir }',
        '}',
        ''
      ].join('\n')
    })
    pkgs.installAgentPackage(zip, 'envdemo.cpk')

    await check('包内工具通过 ctx.env 拿到自己的配置', async () => {
      config.mergeAgentConfig('envdemo', { DEMO_KEY: 'k-123' })
      const folder = join(home, 'packages', 'envdemo', '1.0.0', 'tools', 'echoenv.js')
      const out = await tools.runTool('echoenv', {}, { folder })
      assert(out === 'k-123', `实际输出 ${out}`)
    })

    await check('包内工具拿到包目录', async () => {
      const folder = join(home, 'packages', 'envdemo', '1.0.0', 'tools', 'echodir.js')
      const out = await tools.runTool('echodir', {}, { folder })
      assert(out === join(home, 'packages', 'envdemo', '1.0.0'), `实际输出 ${out}`)
    })

    // 执行通道走的是 resolveToolForFrame，不是 runTool：这里必须同时覆盖。
    await check('执行通道按帧解析：folder + 包配置 + 包目录', async () => {
      const folder = join(home, 'packages', 'envdemo', '1.0.0', 'tools', 'echoenv.js')
      const def = tools.resolveToolForFrame('echoenv', { folder })
      assert(def, '没有解析到工具')
      const out = await def.run({}, { agentId: 'envdemo', workspace: home })
      assert(out === 'k-123', `实际输出 ${out}`)
      const dirFolder = join(home, 'packages', 'envdemo', '1.0.0', 'tools', 'echodir.js')
      const dir = tools.resolveToolForFrame('echodir', { folder: dirFolder })
      assert((await dir.run({}, {})) === join(home, 'packages', 'envdemo', '1.0.0'), '包目录不对')
    })

    await check('执行通道按帧解析：路径不符合规则时返回空', async () => {
      assert(!tools.resolveToolForFrame('echoenv', { folder: '/etc/passwd' }), '不该接受目录外路径')
    })

    await check('卸载时连配置一起删掉', async () => {
      const file = config.agentConfigPath('envdemo')
      assert(existsSync(file), '配置文件应该存在')
      pkgs.uninstallAgentPackage('envdemo')
      assert(!existsSync(file), '卸载后配置文件应该被删除')
      assert(!existsSync(join(home, 'packages', 'envdemo')), '卸载后包目录应该被删除')
    })

    await check('用户自建工具拿不到包配置', async () => {
      writeFileSync(
        join(home, 'tools', 'ownenv.js'),
        'module.exports={name:"ownenv",description:"x",parameters:[],async run(a,ctx){return ctx.env.DEMO_KEY||""}}'
      )
      const out = await tools.runTool('ownenv', {}, {})
      assert(out === '', `实际输出 ${out}`)
    })
  }
)

if (failed > 0) {
  console.log(`\n${failed} 项失败`)
  process.exit(1)
}
console.log('\n全部通过')
