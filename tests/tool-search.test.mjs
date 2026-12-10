/**
 * 内置 grep / find 工具 —— 回归测试。
 *
 * 运行：node tests/tool-search.test.mjs
 *
 * 覆盖：固定字符串 / 正则 / 忽略大小写 / 上下文行 / glob 过滤 /
 * 深层目录（并发遍历不能漏文件）、忽略 node_modules、二进制与超大文件跳过、
 * limit 截断、路径不存在。
 */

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
  const root = await mkdtemp(join(tmpdir(), 'everycode-search-'))
  try {
    const deep = join(root, 'src', 'pages', 'a', 'b', 'c', 'd')
    await mkdir(deep, { recursive: true })
    await mkdir(join(root, 'node_modules', 'pkg'), { recursive: true })
    await writeFile(
      join(deep, 'Deep.vue'),
      ['<template>', '  <span>要求完成时间</span>', '</template>', ''].join('\n'),
      'utf8'
    )
    await writeFile(
      join(root, 'src', 'index.ts'),
      ['const a = 1', 'export const Deadline = 2', 'const b = 3', ''].join('\n'),
      'utf8'
    )
    await writeFile(join(root, 'node_modules', 'pkg', 'index.js'), 'deadline\n', 'utf8')
    await writeFile(
      join(root, 'logo.bin'),
      Buffer.from([0x00, 0x01, 0x64, 0x65, 0x61, 0x64]),
      'binary'
    )

    await withMainModules(
      { search: '/src/main/loop/tool/builtin/lib/search.ts' },
      async ({ search }) => {
        const literal = await search.runGrep({ pattern: '要求完成时间', literal: true }, root)
        check(
          '固定字符串命中深层目录',
          literal.includes('src/pages/a/b/c/d/Deep.vue'),
          literal.slice(0, 80)
        )
        check('命中行带行号', literal.includes('Deep.vue:2:'), literal.slice(0, 80))

        const lower = await search.runGrep({ pattern: 'deadline', ignoreCase: true }, root)
        check('忽略大小写', lower.includes('src/index.ts:2:'), lower.slice(0, 100))
        check('默认忽略 node_modules', !lower.includes('node_modules'), lower.slice(0, 100))
        check('跳过二进制文件', !lower.includes('logo.bin'), lower.slice(0, 100))

        const exact = await search.runGrep({ pattern: 'deadline' }, root)
        check('区分大小写时只命中一处', !exact.includes('src/index.ts:2:'), exact.slice(0, 100))

        const regex = await search.runGrep({ pattern: 'export const \\w+', context: 1 }, root)
        check('正则 + 上下文行', regex.includes('src/index.ts-1-const a = 1'), regex.slice(0, 120))
        check('上下文命中行用冒号', regex.includes('src/index.ts:2:'), regex.slice(0, 120))

        const globbed = await search.runGrep(
          { pattern: '要求完成时间', literal: true, glob: '*.vue' },
          root
        )
        check('glob 过滤命中 .vue', globbed.includes('Deep.vue'), globbed.slice(0, 80))
        const globbedOut = await search.runGrep(
          { pattern: '要求完成时间', literal: true, glob: '*.ts' },
          root
        )
        check('glob 过滤排除非目标', globbedOut === '没有匹配', globbedOut)

        const limited = await search.runGrep({ pattern: 'e', limit: 1 }, root)
        check('limit 截断带提示', limited.includes('已达到上限 1'), limited)

        check(
          '无命中返回固定文案',
          (await search.runGrep({ pattern: '不存在的词', literal: true }, root)) === '没有匹配'
        )

        const files = await search.runFind({ pattern: '*.vue' }, root)
        check('find 命中深层文件', files.includes('src/pages/a/b/c/d/Deep.vue'), files.slice(0, 80))
        check('find 跳过 node_modules', !files.includes('node_modules'), files.slice(0, 120))

        const fragment = await search.runFind({ pattern: 'Deep', path: 'src/pages' }, root)
        check(
          'find 片段匹配（不带通配符）',
          fragment.includes('src/pages/a/b/c/d/Deep.vue'),
          fragment
        )

        const fragmentCase = await search.runFind({ pattern: 'deep.vue', path: 'src/pages' }, root)
        check('find 片段全小写时忽略大小写', fragmentCase.includes('Deep.vue'), fragmentCase)

        const charClass = await search.runFind({ pattern: '*[dD]eep*', path: 'src/pages' }, root)
        check('find 支持字符类（模型常用的 [sS] 写法）', charClass.includes('Deep.vue'), charClass)

        const braces = await search.runFind(
          { pattern: '{Deep,Missing}.vue', path: 'src/pages' },
          root
        )
        check('find 支持 {a,b} 花括号', braces.includes('Deep.vue'), braces)

        const regexStyle = await search.runFind({ pattern: '.*Deep.*', path: 'src/pages' }, root)
        check('find 兼容按正则写的 pattern', regexStyle.includes('Deep.vue'), regexStyle)

        const fragmentMiss = await search.runFind({ pattern: 'Nope', path: 'src/pages' }, root)
        check('find 片段不匹配时返回固定文案', fragmentMiss === '没有匹配', fragmentMiss)

        const subdirFiles = await search.runFind({ pattern: 'Deep.vue', path: 'src/pages/a' }, root)
        check(
          'find 从子目录起点遍历',
          subdirFiles.includes('src/pages/a/b/c/d/Deep.vue'),
          subdirFiles
        )

        const subdirHits = await search.runGrep(
          { pattern: '要求完成时间', literal: true, path: 'src/pages' },
          root
        )
        check('grep 从子目录起点遍历', subdirHits.includes('Deep.vue:2:'), subdirHits)

        let missing = ''
        try {
          await search.runFind({ pattern: '*.vue', path: 'nope' }, root)
        } catch (err) {
          missing = err instanceof Error ? err.message : String(err)
        }
        check('路径不存在报错', missing.includes('路径不存在'), missing)
      }
    )
  } finally {
    await rm(root, { recursive: true, force: true })
  }

  const failed = results.filter((item) => !item.ok)
  console.log(`\n${results.length - failed.length}/${results.length} 通过`)
  if (failed.length > 0) process.exitCode = 1
}

main()
