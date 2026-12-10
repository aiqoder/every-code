/**
 * 安装包（.cpk）落盘回归。
 *
 * 运行：node --experimental-strip-types tests/cpk-install.test.mjs
 *
 * 规则：包原样落在 packages/<id>/<版本>/，目录就是唯一事实来源——
 * 没有注册表文件，手工放进来的包也能识别，卸载只删自己的目录。
 */

import { existsSync, mkdirSync, mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { withMainModules } from './support/load-main.mjs'

const home = mkdtempSync(join(tmpdir(), 'everycode-cpk-'))
process.env.EVERYCODE_HOME = home
process.env.EVERYCODE_TEST_USERDATA = join(home, 'userdata')
process.env.EVERYCODE_TEST_HOME = home

/** 生成一个只用 stored（不压缩）的最小 zip，够我们的读取器用。 */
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
    local.writeUInt16LE(0, 8)
    local.writeUInt32LE(data.length, 18)
    local.writeUInt32LE(data.length, 22)
    local.writeUInt16LE(nameBuf.length, 26)
    locals.push(local, nameBuf, data)

    const central = Buffer.alloc(46)
    central.writeUInt32LE(0x02014b50, 0)
    central.writeUInt16LE(20, 4)
    central.writeUInt16LE(20, 6)
    central.writeUInt16LE(0x800, 8)
    central.writeUInt16LE(0, 10)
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

function packageZip(
  id,
  { skill = 'review', tool = 'echo', toolName = 'echo', ui = false, version = '1.0.0' } = {}
) {
  const files = {
    'manifest.yaml': [
      `id: ${id}`,
      `name: ${id} 助手`,
      'description: 用来测试的包',
      `version: ${version}`,
      'author: tester',
      'avatar: 🧪',
      'skills:',
      `  - ${skill}`,
      ''
    ].join('\n'),
    'prompt.md': `你是 ${id} 助手。\n`,
    [`skills/${skill}/SKILL.md`]: `---\nname: ${skill}\ndescription: ${skill} 技能\n---\n\n正文\n`,
    [`skills/${skill}/run.sh`]: '#!/bin/sh\necho hi\n',
    [`tools/${tool}.js`]: `module.exports = {\n  name: '${toolName}',\n  description: '测试工具',\n  parameters: [],\n  async run() { return 'ok' }\n}\n`
  }
  if (ui) {
    files['ui/index.html'] =
      '<!doctype html><html><head><title>cfg</title></head><body><input id="k"></body></html>'
    files['ui/app.js'] = 'console.log("ui")'
  }
  return storedZip(files)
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

await withMainModules({ pkgs: '/src/main/loop/local/agentPackage.ts' }, async ({ pkgs }) => {
  const first = pkgs.installAgentPackage(packageZip('demo', { ui: true }), 'demo-1.0.0.cpk')
  const pkgDir = join(home, 'packages', 'demo', '1.0.0')

  await check('整包原样落在 packages/<id>/<版本>/', () => {
    assert(first.id === 'demo', first.id)
    assert(first.dir === pkgDir, `dir ${first.dir}`)
    assert(existsSync(join(pkgDir, 'manifest.yaml')), 'manifest.yaml 缺失')
    assert(existsSync(join(pkgDir, 'prompt.md')), 'prompt.md 缺失')
    assert(existsSync(join(pkgDir, 'skills', 'review', 'SKILL.md')), '技能缺失')
    assert(existsSync(join(pkgDir, 'skills', 'review', 'run.sh')), '技能子文件缺失')
    assert(existsSync(join(pkgDir, 'tools', 'echo.js')), '工具缺失')
    assert(first.skills[0].dir === 'review', first.skills[0].dir)
    assert(first.skills[0].name === 'review', first.skills[0].name)
    assert(first.tools[0].file === 'echo.js', first.tools[0].file)
    assert(first.tools[0].name === 'echo', '工具注册名应保留包内原名')
  })

  await check('不再摊平到 skills/、tools/，也没有注册表', () => {
    assert(!existsSync(join(home, 'skills', 'demo_review')), '不应复制技能')
    assert(!existsSync(join(home, 'tools', 'demo_echo.js')), '不应复制工具')
    assert(!existsSync(join(home, 'agent-assets.json')), '不应写注册表')
    assert(!existsSync(join(home, 'agent-assets')), '不应再建 agent-assets')
  })

  await check('包自带 ui/ 一起落盘并标记 hasUi', () => {
    assert(first.hasUi === true, 'hasUi 应为 true')
    assert(existsSync(join(pkgDir, 'ui', 'index.html')), 'ui/index.html 缺失')
    assert(existsSync(join(pkgDir, 'ui', 'app.js')), 'ui 资源缺失')
    assert(pkgs.packageUiDir('demo') === join(pkgDir, 'ui'), pkgs.packageUiDir('demo'))
  })

  await check('提示词与头像从包里直接读', () => {
    assert(first.systemPrompt.includes('你是 demo 助手'), first.systemPrompt)
    assert(first.avatar === '🧪', first.avatar)
  })

  await check('重复安装同一版本视为覆盖，列表仍只有一条', () => {
    const second = pkgs.installAgentPackage(packageZip('demo'), 'demo-1.0.0-again.cpk')
    assert(second.version === '1.0.0', second.version)
    assert(pkgs.listAgentPackages().length === 1, '列表应只有一条')
    assert(!existsSync(join(pkgDir, 'ui')), '重装没带 ui 时旧界面应消失')
  })

  await check('升级到新版本后只保留最新目录', () => {
    pkgs.installAgentPackage(
      packageZip('demo', { skill: 'lint', version: '2.0.0' }),
      'demo-2.0.0.cpk'
    )
    const versions = pkgs.packageVersions('demo')
    assert(versions.length === 1 && versions[0] === '2.0.0', `版本目录 ${versions}`)
    assert(existsSync(join(home, 'packages', 'demo', '2.0.0', 'skills', 'lint')), '新技能缺失')
    assert(!existsSync(join(home, 'packages', 'demo', '1.0.0')), '旧版本目录应被删除')
    assert(pkgs.getAgentPackage('demo').skills[0].dir === 'lint', '读到的应是新技能')
  })

  await check('目录就是事实来源：手工放进去的包也能识别', () => {
    const manual = join(home, 'packages', 'manual', '0.9.0')
    mkdirSync(join(manual, 'skills', 'hand'), { recursive: true })
    writeFileSync(join(manual, 'manifest.yaml'), 'id: manual\nname: 手放\nversion: 0.9.0\n')
    writeFileSync(
      join(manual, 'skills', 'hand', 'SKILL.md'),
      '---\nname: hand\ndescription: 手放技能\n---\n'
    )
    const found = pkgs.getAgentPackage('manual')
    assert(found && found.name === '手放', '目录扫描没找到手放的包')
    assert(found.skills[0].name === 'hand', found.skills[0].name)
    assert(found.hasUi === false, '没带 ui 应为 false')
    assert(found.avatar === '', '没有 avatar 时为空串')
  })

  await check('别的包占用同名工具时拒绝安装', () => {
    expectError(
      () => pkgs.installAgentPackage(packageZip('other', { toolName: 'echo' }), 'other.cpk'),
      '已被安装包「demo」占用'
    )
  })

  await check('和本机用户工具重名时拒绝安装', () => {
    mkdirSync(join(home, 'tools'), { recursive: true })
    writeFileSync(
      join(home, 'tools', 'mine.js'),
      "module.exports={name:'mine',description:'自己的',parameters:[],run(){return ''}}"
    )
    expectError(
      () => pkgs.installAgentPackage(packageZip('third', { toolName: 'mine' }), 'third.cpk'),
      '已被本机工具'
    )
  })

  await check('安装包记录能按工具路径反查', () => {
    const owner = pkgs.agentPackageOfTool(
      join(home, 'packages', 'demo', '2.0.0', 'tools', 'echo.js')
    )
    assert(owner && owner.id === 'demo', '反查失败')
    assert(pkgs.agentPackageOfTool(join(home, 'tools', 'mine.js')) === null, '用户工具不该有归属')
  })

  await check('卸载只删自己的目录，用户文件不受影响', () => {
    const removed = pkgs.uninstallAgentPackage('demo')
    assert(removed.id === 'demo', removed.id)
    assert(!existsSync(join(home, 'packages', 'demo')), '包目录应被删除')
    assert(existsSync(join(home, 'tools', 'mine.js')), '用户工具不应被删')
    assert(pkgs.getAgentPackage('demo') === null, '卸载后不应再查到')
  })
})

if (failed > 0) {
  console.log(`\n${failed} 项失败`)
  process.exit(1)
}
console.log('\n全部通过')
