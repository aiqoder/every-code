/**
 * 窗口位置记忆 —— 回归测试。
 *
 * 运行：node tests/window-state.test.mjs
 *
 * 覆盖：位置校验（落在屏幕上才用，避免外接屏拔掉后窗口跑到看不见的地方）、
 * 最大化状态、文件缺失/损坏时的兜底。
 */
/* eslint-disable @typescript-eslint/explicit-function-return-type */
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { withMainModules } from './support/load-main.mjs'

const results = []
function check(name, ok, detail = '') {
  results.push({ name, ok })
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? `  — ${detail}` : ''}`)
}

async function main() {
  const root = await mkdtemp(join(tmpdir(), 'everycode-window-'))
  const userData = join(root, 'user-data')
  await mkdir(userData, { recursive: true })
  const stateFile = join(userData, 'window-state.json')
  const saved = process.env.EVERYCODE_TEST_USERDATA
  process.env.EVERYCODE_TEST_USERDATA = userData

  const writeState = (value) => writeFile(stateFile, JSON.stringify(value), 'utf8')

  try {
    await withMainModules({ windowState: '/src/main/windowState.ts' }, async ({ windowState: mod }) => {
      // 1. 文件不存在 / 内容损坏：按没有记录处理，用默认位置打开。
      check('文件不存在时返回空记录', JSON.stringify(mod.readWindowState()) === '{}')
      await writeFile(stateFile, 'not json', 'utf8')
      check('文件损坏时返回空记录', JSON.stringify(mod.readWindowState()) === '{}')

      // 2. 落在屏幕内的位置照常沿用。
      await writeState({ bounds: { x: 240, y: 26, width: 1440, height: 900 }, maximized: false })
      const inside = mod.readWindowState()
      check(
        '屏幕内的位置被沿用',
        inside.bounds?.x === 240 && inside.bounds?.width === 1440
      )
      check('未最大化时不带 maximized', inside.maximized === undefined)

      // 3. 外接屏拔掉后超出的位置要丢掉，否则窗口会跑到看不见的地方。
      await writeState({ bounds: { x: 5000, y: 3000, width: 1440, height: 900 } })
      check('屏幕外的位置被丢弃', mod.readWindowState().bounds === undefined)

      // 4. 太小的尺寸（历史脏数据）也丢掉。
      await writeState({ bounds: { x: 10, y: 10, width: 320, height: 200 } })
      check('过小的尺寸被丢弃', mod.readWindowState().bounds === undefined)

      // 5. 最大化状态保留，和位置一起还原。
      await writeState({
        bounds: { x: 240, y: 26, width: 1440, height: 900 },
        maximized: true
      })
      const max = mod.readWindowState()
      check(
        '最大化状态被保留',
        max.maximized === true && max.bounds?.width === 1440
      )

      // 6. 换到小屏时，按工作区判断是否还放得下。
      process.env.EVERYCODE_TEST_DISPLAYS = JSON.stringify([
        { workArea: { x: 0, y: 0, width: 1280, height: 800 } }
      ])
      await writeState({ bounds: { x: 2000, y: 100, width: 1440, height: 900 } })
      check('窗口不在任何当前屏幕上时丢弃位置', mod.readWindowState().bounds === undefined)
    })
  } finally {
    await rm(root, { recursive: true, force: true })
    delete process.env.EVERYCODE_TEST_DISPLAYS
    if (saved === undefined) delete process.env.EVERYCODE_TEST_USERDATA
    else process.env.EVERYCODE_TEST_USERDATA = saved
  }

  const failed = results.filter((item) => !item.ok)
  console.log(`\n${results.length - failed.length}/${results.length} passed`)
  if (failed.length > 0) process.exitCode = 1
}

main().catch((error) => {
  console.error(error)
  process.exitCode = 1
})
