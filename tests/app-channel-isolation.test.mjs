/**
 * 开发版 / 正式版的通道隔离 —— 回归测试。
 *
 * 运行：node tests/app-channel-isolation.test.mjs
 *
 * 覆盖：
 * 1. 未打包是开发版，打包后是正式版，EVERYCODE_CHANNEL 可显式固定；
 * 2. 两个通道的 app 名、userData 目录、Windows 应用编号都不同
 *    （单实例锁按 userData 区分，锁不会互相抢）；
 * 3. 本机数据根目录、默认工作目录各自独立，正式版是 ~/.every-buddy 和 ~/EveryBuddy；
 * 4. EVERYCODE_HOME 仍然是最高优先级的覆盖项，测试和自定义目录不受通道影响。
 *
 * 不写任何真实目录：只做路径计算，目录读写交给调用方。
 */
/* eslint-disable @typescript-eslint/explicit-function-return-type */
import { mkdtemp, rm } from 'node:fs/promises'
import { homedir, tmpdir } from 'node:os'
import { join } from 'node:path'
import { withMainModules } from './support/load-main.mjs'

const results = []
function check(name, ok, detail = '') {
  results.push({ name, ok })
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? `  — ${detail}` : ''}`)
}

async function main() {
  const root = await mkdtemp(join(tmpdir(), 'everycode-channel-'))
  const saved = {
    channel: process.env.EVERYCODE_CHANNEL,
    home: process.env.EVERYCODE_TEST_HOME,
    userData: process.env.EVERYCODE_TEST_USERDATA,
    dataHome: process.env.EVERYCODE_HOME
  }
  process.env.EVERYCODE_TEST_HOME = join(root, 'home')
  process.env.EVERYCODE_TEST_USERDATA = join(root, 'user-data')
  delete process.env.EVERYCODE_CHANNEL
  delete process.env.EVERYCODE_HOME

  try {
    await withMainModules(
      {
        channel: '/src/main/channel.ts',
        paths: '/src/main/loop/package/paths.ts',
        workspace: '/src/main/loop/agent/workspace.ts'
      },
      async ({ channel, paths, workspace }) => {
        // 1. 默认判定：electron 替身没有 isPackaged，按正式版处理。
        check('未打包信息缺失时按正式版处理', channel.appChannel() === 'prod')
        check(
          '正式版数据目录名是 .every-buddy',
          channel.localDataDirName() === '.every-buddy',
          channel.localDataDirName()
        )
        check(
          '正式版默认工作目录保持 ~/EveryBuddy',
          workspace.defaultWorkspace() === join(root, 'home', 'EveryBuddy')
        )
        check(
          '正式版 userData 是 appData/Every Buddy',
          channel.userDataDir() === join(root, 'user-data', 'Every Buddy')
        )
        check('正式版应用编号不变', channel.appUserModelId() === 'com.everycode.desktop')
        check(
          '正式版数据根目录是 ~/.every-buddy',
          paths.dataRoot() === join(homedir(), '.every-buddy')
        )

        // 2. 开发版：名字、userData、数据目录、默认工作目录全部另起一套。
        process.env.EVERYCODE_CHANNEL = 'dev'
        check('EVERYCODE_CHANNEL=dev 强制开发版', channel.appChannel() === 'dev')
        check('开发版 app 名带 Dev 后缀', channel.appDisplayName() === 'Every Buddy Dev')
        check(
          '开发版 userData 与正式版不同',
          channel.userDataDir() === join(root, 'user-data', 'Every Buddy Dev') &&
            channel.userDataDir() !== join(root, 'user-data', 'Every Buddy')
        )
        check(
          '开发版数据目录与正式版不同',
          channel.localDataDirName() === '.every-buddy-dev' &&
            paths.dataRoot() === join(homedir(), '.every-buddy-dev')
        )
        check(
          '开发版默认工作目录与正式版不同',
          workspace.defaultWorkspace() === join(root, 'home', 'EveryBuddy-Dev')
        )
        check(
          '开发版应用编号与正式版不同',
          channel.appUserModelId() === 'com.everycode.desktop.dev'
        )

        // 3. EVERYCODE_HOME 优先级最高，两个通道都听它。
        const override = join(root, 'custom-data')
        process.env.EVERYCODE_HOME = override
        check('EVERYCODE_HOME 覆盖开发版数据目录', paths.dataRoot() === override)
        process.env.EVERYCODE_CHANNEL = 'prod'
        check('EVERYCODE_HOME 覆盖正式版数据目录', paths.dataRoot() === override)
      }
    )
  } finally {
    await rm(root, { recursive: true, force: true })
    for (const [key, value] of Object.entries(saved)) {
      const name =
        key === 'channel'
          ? 'EVERYCODE_CHANNEL'
          : key === 'home'
            ? 'EVERYCODE_TEST_HOME'
            : key === 'userData'
              ? 'EVERYCODE_TEST_USERDATA'
              : 'EVERYCODE_HOME'
      if (value === undefined) delete process.env[name]
      else process.env[name] = value
    }
  }

  const failed = results.filter((item) => !item.ok)
  console.log(`\n${results.length - failed.length}/${results.length} passed`)
  if (failed.length > 0) process.exitCode = 1
}

main().catch((error) => {
  console.error(error)
  process.exitCode = 1
})
