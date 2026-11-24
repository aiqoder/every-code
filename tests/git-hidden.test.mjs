/**
 * 变更列表「忽略」清单 —— 回归测试。
 *
 * 运行：node tests/git-hidden.test.mjs
 *
 * 覆盖：目录 / 文件条目归一化、前缀匹配、添加去重、恢复删除。
 * 清单只影响面板显示，不写 .gitignore；这里验证匹配语义即可。
 */

import { withMainModules } from './support/load-main.mjs'

const results = []
function check(name, ok, detail = '') {
  results.push({ name, ok })
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? `  — ${detail}` : ''}`)
}

async function main() {
  await withMainModules({ hidden: '/src/renderer/src/lib/gitHidden.ts' }, async ({ hidden }) => {
    const { toHiddenEntry, isHidden, addHiddenEntry, removeHiddenEntry } = hidden

    check('文件条目保持原样', toHiddenEntry('src/a.ts', false) === 'src/a.ts')
    check('目录条目补尾 /', toHiddenEntry('dist', true) === 'dist/')
    check('Windows 反斜杠归一', toHiddenEntry('a\\b\\c.ts', false) === 'a/b/c.ts')
    check('空路径拒绝', toHiddenEntry('', false) === '')

    const entries = ['dist/', 'notes.txt']

    check('目录命中自身', isHidden('dist', entries))
    check('目录命中最深层文件', isHidden('dist/assets/app.js', entries))
    check('同名前缀不算命中', isHidden('distant/x.js', entries) === false)
    check('文件精确命中', isHidden('notes.txt', entries))
    check('文件不命中同目录其他文件', isHidden('notes.md', entries) === false)
    check('非清单路径不命中', isHidden('src/main.ts', entries) === false)

    const withFiles = addHiddenEntry(['dist/a.js', 'dist/b.js'], 'dist/')
    check(
      '目录条目吸收子项',
      withFiles.length === 1 && withFiles[0] === 'dist/',
      withFiles.join(',')
    )

    const appended = addHiddenEntry(['.env'], 'src/a.ts')
    check('新条目追加', appended.join(',') === '.env,src/a.ts', appended.join(','))
    check('重复条目去重', addHiddenEntry(['src/a.ts'], 'src/a.ts').length === 1)

    const restored = removeHiddenEntry(['dist/', 'notes.txt'], 'notes.txt')
    check('恢复删除单条', restored.join(',') === 'dist/', restored.join(','))
    check('恢复不存在的条目保持原样', removeHiddenEntry(['dist/'], 'x').length === 1)
  })

  const failed = results.filter((r) => !r.ok)
  console.log(`\n${results.length - failed.length}/${results.length} 通过`)
  if (failed.length) process.exit(1)
}

main().catch((err) => {
  console.error(err)
  process.exit(1)
})
