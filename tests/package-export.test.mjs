/**
 * 打包输出 —— 回归测试。
 *
 * 运行：node --experimental-strip-types tests/package-export.test.mjs
 *
 * 覆盖：
 * 1. 已安装的包能重新打成 `<id>-<version>.cpk`，包内清单与提示词一致；
 * 2. 打出来的包能按安装规则再读回来（zip 结构合法、内容校验通过）；
 * 3. 包内容不合规（缺 prompt.md）时导出前就报错，不产出半成品；
 * 4. 未安装的 id 直接报错。
 *
 * 数据目录用 EVERYCODE_HOME 指到临时目录，不碰真实的 ~/.every-buddy-dev。
 */
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { existsSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { withMainModules } from './support/load-main.mjs'

const manifestText = [
  'id: demo-pkg',
  'name: 演示插件',
  'description: 打包输出的测试包',
  'version: 1.0.0',
  'author: me',
  'avatar: icon.png',
  'maxSteps: 0',
  'skills:',
  '  - demo'
].join('\n')

let failed = 0

function check(name, fn) {
  try {
    fn()
    console.log(`PASS  ${name}`)
  } catch (err) {
    failed += 1
    console.log(`FAIL  ${name}: ${err instanceof Error ? err.message : String(err)}`)
  }
}

function assert(cond, msg) {
  if (!cond) throw new Error(msg)
}

async function main() {
  const root = await mkdtemp(join(tmpdir(), 'everycode-export-'))
  const saved = process.env.EVERYCODE_HOME
  process.env.EVERYCODE_HOME = root
  try {
    await withMainModules(
      {
        export: '/src/main/loop/package/export.ts',
        install: '/src/main/loop/package/install.ts',
        store: '/src/main/loop/package/store.ts',
        zip: '/src/main/loop/package/zip.ts'
      },
      async ({ export: exporter, install, store, zip }) => {
        // 造一份已安装的包：index.json + packages/demo-pkg/1.0.0/。
        const pkgDir = join(root, 'packages', 'demo-pkg', '1.0.0')
        await mkdir(join(pkgDir, 'skills', 'demo'), { recursive: true })
        await writeFile(join(pkgDir, 'manifest.yaml'), `${manifestText}\n`, 'utf8')
        await writeFile(join(pkgDir, 'prompt.md'), '你是演示助手\n', 'utf8')
        await writeFile(
          join(pkgDir, 'skills', 'demo', 'SKILL.md'),
          '---\nname: demo\ndescription: 演示技能\n---\n\n# 演示\n',
          'utf8'
        )
        store.upsertRecord({
          id: 'demo-pkg',
          version: '1.0.0',
          remoteId: null,
          installedAt: new Date().toISOString(),
          updatedAt: new Date().toISOString()
        })

        const archive = exporter.packageArchive('demo-pkg')
        check('产物名按 id + 版本固定', () => {
          assert(archive.file === 'demo-pkg-1.0.0.cpk', `实际 ${archive.file}`)
          assert(archive.bytes.byteLength > 0, '包内容为空')
        })

        check('打出来的包能按安装规则读回来', () => {
          const files = zip.readPackageZip(Buffer.from(archive.bytes))
          assert(files.has('manifest.yaml'), '包内缺 manifest.yaml')
          assert(files.has('prompt.md'), '包内缺 prompt.md')
          assert(files.has('skills/demo/SKILL.md'), '包内缺技能文件')
          // 包内清单与安装目录一致
          const back = zip.zipText(files, 'manifest.yaml')
          assert(back.includes('id: demo-pkg'), `清单内容不对: ${back}`)
        })

        const outDir = join(root, 'out')
        await mkdir(outDir, { recursive: true })
        check('写到用户选择的目录并覆盖同名文件', () => {
          const dest = exporter.writeArchive(outDir, archive)
          assert(existsSync(dest), `没有落盘: ${dest}`)
          const bytes = readFileSync(dest)
          assert(bytes.byteLength === archive.bytes.byteLength, '落盘内容与内存包不一致')
          assert(exporter.archiveExists(outDir, archive), '同名包检查失效')
        })

        // 内容不合规：缺 prompt.md 时不能产出包。
        await rm(join(pkgDir, 'prompt.md'))
        check('缺 prompt.md 时导出前报错', () => {
          let message = ''
          try {
            exporter.packageArchive('demo-pkg')
          } catch (err) {
            message = err instanceof Error ? err.message : String(err)
          }
          assert(message.includes('prompt.md'), `报错不明确: ${message}`)
        })

        check('未安装的包不能导出', () => {
          let message = ''
          try {
            exporter.packageArchive('missing-pkg')
          } catch (err) {
            message = err instanceof Error ? err.message : String(err)
          }
          assert(message.includes('未安装'), `报错不明确: ${message}`)
        })

        // 端到端：把导出的 .cpk 装进另一个空数据目录，客户端应能正常接收。
        const dest = join(outDir, archive.file)
        const freshRoot = join(root, 'fresh-home')
        process.env.EVERYCODE_HOME = freshRoot
        try {
          check('导出的包能被安装流程重新装上', () => {
            const installed = install.installPackageFile(dest, new Set())
            assert(installed.id === 'demo-pkg', `装出来的 id 不对: ${installed.id}`)
            assert(installed.version === '1.0.0', `装出来的版本不对: ${installed.version}`)
            assert(
              store.listRecords().some((item) => item.id === 'demo-pkg'),
              '索引里没有记录'
            )
          })
        } finally {
          process.env.EVERYCODE_HOME = root
        }
      }
    )
  } finally {
    if (saved === undefined) delete process.env.EVERYCODE_HOME
    else process.env.EVERYCODE_HOME = saved
    await rm(root, { recursive: true, force: true })
  }

  if (failed > 0) {
    console.log(`\n${failed} 项失败`)
    process.exit(1)
  }
  console.log('\n全部通过')
}

await main()
