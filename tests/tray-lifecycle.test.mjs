/**
 * 托盘与退出流程 —— 回归测试。
 *
 * 运行：node tests/tray-lifecycle.test.mjs
 *
 * 覆盖：
 * 1. 托盘菜单里的「显示主窗口」和「退出」分别接到对应回调；
 * 2. 退出标记默认为 false，markQuitting 后为 true——主窗口关闭拦截据此放行；
 * 3. 托盘图标按 16/32 两档缩放；
 * 4. 图标加载失败（空图）时建不出托盘，调用方会把关闭按钮保持为旧行为。
 *
 * 注意：主进程模块与测试文件各自 import 同一个 electron 替身，但经 Vite 的模块图
 * 被实例化成两份。替身里的 trayInstances 从主模块的 electron 读，所以这里从
 * 加载进来的模块反查，而不是从本文件的 import 拿。
 */

import { withMainModules } from './support/load-main.mjs'

const results = []
function check(name, ok, detail = '') {
  results.push({ name, ok })
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? `  — ${detail}` : ''}`)
}

async function main() {
  await withMainModules(
    // 把 electron 一起加载进来：和托盘模块拿到的是同一个替身实例。
    { tray: '/src/main/tray.ts', electron: 'electron' },
    async ({ tray: mod, electron }) => {
      const { trayInstances, nativeImage } = electron
      // 0. 退出标记的初始状态与切换。
      check('初始不是退出流程', mod.isQuitting() === false)
      mod.markQuitting()
      check('markQuitting 之后进入退出流程', mod.isQuitting() === true)

      // 1. 建托盘：菜单项回调要通到传入的 actions。
      let shown = 0
      let quit = 0
      const ok = mod.registerTray({
        show: () => (shown += 1),
        quit: () => (quit += 1),
        iconPath: '/tmp/icon.png'
      })
      check('图标可用时建出托盘', ok === true && mod.hasTray() === true)
      const instance = trayInstances.at(-1)
      check('设置了提示文字', instance.toolTip === 'Every Buddy Test', instance.toolTip)
      const labels = instance.menu.template.map((item) => item.label)
      check('菜单含显示主窗口', labels.includes('显示主窗口'), JSON.stringify(labels))
      check(
        '菜单含退出项',
        labels.some((label) => label?.startsWith('退出')),
        JSON.stringify(labels)
      )
      instance.menu.template.find((item) => item.label === '显示主窗口').click()
      instance.menu.template.find((item) => item.label?.startsWith('退出')).click()
      check('显示回调被调用', shown === 1)
      check('退出回调被调用', quit === 1)

      // 2. 重复注册复用已有托盘，不再建第二个。
      const before = trayInstances.length
      mod.registerTray({ show: () => {}, quit: () => {}, iconPath: '/tmp/icon.png' })
      check('重复注册不新建托盘', trayInstances.length === before)

      // 3. 图标缩放到 16/32 两档。
      const sizes = []
      const source = nativeImage.createFromPath('/tmp/icon.png')
      const realResize = source.resize.bind(source)
      source.resize = (opts) => {
        sizes.push(opts.width)
        return realResize(opts)
      }
      const scaled = mod.trayImage(source)
      check('托盘图标是 16px 底图', sizes[0] === 16, JSON.stringify(sizes))
      check('补一张 2x 图', sizes[1] === 32, JSON.stringify(sizes))
      check('缩放后的图非空', scaled.isEmpty() === false)

      // 4. 空图标建不出托盘——部分 Linux 桌面 / 缺资源时是这条路径。
      mod.resetTrayForTest()
      const empty = nativeImage.createFromPath('/tmp/icon.png')
      empty.empty = true
      const failed = mod.registerTray({
        show: () => {},
        quit: () => {},
        iconPath: '/tmp/icon.png',
        icon: empty
      })
      check('空图标时不建托盘', failed === false && mod.hasTray() === false)
    }
  )

  const failed = results.filter((item) => !item.ok)
  console.log(`\n${results.length - failed.length}/${results.length} passed`)
  if (failed.length > 0) process.exitCode = 1
}

main().catch((error) => {
  console.error(error)
  process.exitCode = 1
})
