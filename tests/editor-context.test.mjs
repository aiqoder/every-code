/**
 * 编辑器上下文 / 搜索 / 索引 —— 回归测试。
 *
 * 运行：node tests/editor-context.test.mjs
 *
 * 覆盖：文件名打分排序、选中段合并与编译、路径守卫、类型判定、
 * 文件名搜索、内容搜索（rg / 遍历兜底）、符号表与跳转定义。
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

function block(rel, from, to, text, dirty = false) {
  return { rel, name: rel.split('/').pop(), language: 'ts', from, to, text, dirty }
}

async function main() {
  const root = await mkdtemp(join(tmpdir(), 'everycode-editor-'))
  try {
    await mkdir(join(root, 'src', 'utils'), { recursive: true })
    await mkdir(join(root, 'node_modules', 'ignored'), { recursive: true })
    // 构建产物与版本库：产物要能在树里看见，node_modules / .git 不该出现。
    await mkdir(join(root, 'dist'), { recursive: true })
    await mkdir(join(root, '.git'), { recursive: true })
    await writeFile(join(root, 'dist', 'index.html'), '<!doctype html>\n', 'utf8')
    await writeFile(join(root, '.git', 'HEAD'), 'ref: refs/heads/main\n', 'utf8')
    await writeFile(
      join(root, 'src', 'index.ts'),
      [
        'export function createUser(name: string): string {',
        '  return `user:${name}`',
        '}',
        '',
        'export const DEFAULT_ROLE = "admin"'
      ].join('\n'),
      'utf8'
    )
    await writeFile(
      join(root, 'src', 'utils', 'format.ts'),
      ['export function formatUserName(name: string): string {', '  return name.trim()'].join('\n'),
      'utf8'
    )
    await writeFile(
      join(root, 'src', 'utils', 'format.test.ts'),
      'test("format", () => {})\n',
      'utf8'
    )
    await writeFile(
      join(root, 'src', 'utils', 'legacy.ts'),
      'export function createUser(name: string) { return name }\n',
      'utf8'
    )
    await writeFile(join(root, 'node_modules', 'ignored', 'a.ts'), 'export const x = 1\n', 'utf8')
    await writeFile(join(root, 'README.md'), '# demo\n\n搜索一下 createUser\n', 'utf8')
    await writeFile(join(root, 'note.bin'), Buffer.from([0x00, 0x01, 0x02]))
    await writeFile(join(root, 'logo.png'), Buffer.from([0x89, 0x50, 0x4e, 0x47]))

    await withMainModules(
      {
        search: '/src/shared/editorSearch.ts',
        fs: '/src/main/loop/editorFs.ts',
        index: '/src/main/loop/editorIndex.ts'
      },
      async ({ search, fs, index }) => {
        // 1. 文件名打分：全等 > 前缀 > 子序列。
        const hits = [
          { rel: 'src/utils/format.ts', name: 'format.ts' },
          { rel: 'src/utils/format.test.ts', name: 'format.test.ts' },
          { rel: 'src/formatting/helper.ts', name: 'helper.ts' },
          { rel: 'src/index.ts', name: 'index.ts' }
        ]
        const ranked = search.rankFileHits(hits, 'format', 10).map((hit) => hit.rel)
        check('文件名全等/前缀排在前面', ranked[0] === 'src/utils/format.ts', ranked.join(' > '))
        check('不相关文件被排除', !ranked.includes('src/index.ts'))

        // 2. 选中段合并：去重 + 行数/字符数封顶。
        const base = block('src/index.ts', 1, 3, 'export function createUser() {}')
        const merged = search.mergeContextBlocks(
          [base],
          [base, block('src/utils/format.ts', 1, 1, 'x')]
        )
        check('重复片段被去重', merged.blocks.length === 2 && merged.dropped === 0)
        const huge = block('big.ts', 1, 500, 'x'.repeat(20000))
        const capped = search.mergeContextBlocks([base], [huge])
        check('超上限的片段被丢弃并计数', capped.blocks.length === 1 && capped.dropped === 1)

        // 3. 编译成消息前缀：path:起止行 + 围栏 + 脏标记。
        const compiled = search.compileContexts([
          block('src/index.ts', 1, 3, 'line1\nline2\nline3', true)
        ])
        check('含 path:起止行 头', compiled.includes('src/index.ts:1-3'))
        check('含未保存标记', compiled.includes('未保存修改'))
        check('含围栏代码块', compiled.includes('```ts\nline1\nline2\nline3\n```'))
        check('空输入返回空串', search.compileContexts([]) === '')

        // 3.5 引用就地展开：同一条引用在消息里只出现一次，且代码块跟在它后面。
        const inlined = search.inlineContexts('src/index.ts:1-3这里的代码是什么', [
          block('src/index.ts', 1, 3, 'line1\nline2\nline3')
        ])
        check('引用头只出现一次', inlined.split('src/index.ts:1-3').length - 1 === 1, inlined)
        check('代码块跟在引用头后面', inlined.includes('src/index.ts:1-3\n```ts\nline1'))
        check('提问保留并另起一行', inlined.includes('```\n\n这里的代码是什么'), inlined)
        // 用户习惯在引用后面敲一个空格再写问题：空格不能让提问粘在结束围栏那行，
        // 否则 ```` 后面跟着的文字会被当成代码内容，气泡里什么都看不到。
        const spaced = search.inlineContexts('src/index.ts:1-3 这里的代码是什么', [
          block('src/index.ts', 1, 3, 'line1\nline2\nline3')
        ])
        check('引用后带空格也另起一行', spaced.includes('```\n\n这里的代码是什么'), spaced)
        check('结束围栏后面没有尾随文字', spaced.endsWith('```\n\n这里的代码是什么'), spaced)
        check('没有引用时原样返回', search.inlineContexts('普通提问', []) === '普通提问')

        // 4. 路径守卫：越界、绝对路径、.. 一律拒绝。
        check('正常相对路径通过', fs.inside(root, 'src/index.ts') !== null)
        check('.. 越界被拒绝', fs.inside(root, '../outside.ts') === null)
        check('绝对路径被拒绝', fs.inside(root, '/etc/passwd') === null)
        check('忽略目录被识别', fs.hasIgnoredSegment('node_modules/x/a.ts'))
        check('普通路径不算忽略', !fs.hasIgnoredSegment('src/index.ts'))

        // 4.5 文件树列表：构建产物要显示，依赖/版本库要藏，路径守卫照旧生效。
        const rootNames = fs.listDirEntries(root, '').map((entry) => entry.name)
        check('dist 出现在文件树', rootNames.includes('dist'), rootNames.join(','))
        check('普通目录正常显示', rootNames.includes('src'))
        check('node_modules 不进行文件树', !rootNames.includes('node_modules'))
        check('.git 不进行文件树', !rootNames.includes('.git'))
        check(
          'dist 展开后能看到产物文件',
          fs.listDirEntries(root, 'dist').some((entry) => entry.name === 'index.html')
        )
        let rejected = null
        try {
          fs.listDirEntries(root, '../')
        } catch (err) {
          rejected = err
        }
        check('树列表仍禁止越界', rejected !== null)

        // 5. 类型判定：扩展名优先，未知后缀嗅 NUL。
        check('ts 视为文本', fs.kindOf(join(root, 'src/index.ts')).kind === 'text')
        check('md 视为 markdown', fs.kindOf(join(root, 'README.md')).kind === 'markdown')
        check('未知后缀含 NUL 判为二进制', fs.kindOf(join(root, 'note.bin')).kind === 'binary')
        const png = fs.kindOf(join(root, 'logo.png'))
        check('png 按扩展名判图片且带 mime', png.kind === 'image' && png.mime === 'image/png')

        // 6. 文件名搜索：索引命中，忽略目录不出现。
        const files = await index.searchFiles(root, 'format', 20)
        check('文件名搜索命中', files.ok && files.items.length >= 2, `${files.items.length} 条`)
        check(
          '忽略目录不参与索引',
          files.items.every((hit) => !hit.rel.includes('node_modules'))
        )
        check('空查询返回索引前若干条', (await index.searchFiles(root, '', 5)).items.length <= 5)

        // 7. 内容搜索：rg 或遍历兜底都能找到。
        const content = await index.searchContent(root, 'createUser')
        check(
          '内容搜索命中多处',
          content.ok && content.items.length >= 2,
          `${content.items.length} 条`
        )
        check(
          '内容搜索行号从 1 开始',
          content.items.every((hit) => hit.line >= 1)
        )
        check(
          '内容搜索忽略 node_modules',
          content.items.every((hit) => !hit.rel.includes('node_modules'))
        )

        // 8. 符号索引 + 跳转：唯一命中给位置，多命中给候选。
        const def = await index.definitionOf(root, 'src/index.ts', 'formatUserName', 1)
        check(
          '跨文件唯一符号直接给位置',
          def.ok && def.rel === 'src/utils/format.ts' && def.line === 1
        )
        check('唯一命中回传符号名', def.ok && def.name === 'formatUserName', def.name)
        const dup = await index.definitionOf(root, 'src/index.ts', 'createUser', 1)
        check('多候选时返回列表', dup.ok && Array.isArray(dup.candidates))
        const keyword = await index.definitionOf(root, 'src/index.ts', 'return', 2)
        check('关键字不当符号', !keyword.ok)
        const shortName = await index.definitionOf(root, 'src/index.ts', 'x', 1)
        check('单字符不当符号', !shortName.ok)
      }
    )
  } finally {
    await rm(root, { recursive: true, force: true })
  }

  const failed = results.filter((item) => !item.ok)
  console.log(`\n${results.length - failed.length}/${results.length} 通过`)
  if (failed.length > 0) process.exitCode = 1
}

await main()
