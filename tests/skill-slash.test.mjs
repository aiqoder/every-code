/**
 * 输入框「/」选技能纯逻辑回归。
 *
 * 运行：node --experimental-strip-types tests/skill-slash.test.mjs
 *
 * 盯三件事：
 * 1. 斜杠 token 只在顶格或空白后成立，路径/网址里的「/」不触发；
 * 2. 过滤按名称优先、描述兜底；
 * 3. 选中替换只吃掉 token 本身，前后文本与光标落位正确。
 */
import {
  applySkillPick,
  filterQuickActions,
  filterSkills,
  findSlashToken,
  removeSlashToken
} from '../src/renderer/src/views/chat/skillSlash.ts'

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

function eq(actual, expected, label) {
  const a = JSON.stringify(actual)
  const b = JSON.stringify(expected)
  if (a !== b) throw new Error(`${label}: 期望 ${b}，实际 ${a}`)
}

const skills = [
  { name: 'html', description: '单页 HTML 开发' },
  { name: 'ppt', description: '生成和编辑幻灯片' },
  { name: 'Word', description: '生成和编辑 Office Word 文件' },
  { name: '表格', description: '创建、编辑和分析在线表格' }
]

check('顶格斜杠触发', () => {
  eq(findSlashToken('/', 1), { start: 0, query: '' }, '空 query')
  eq(findSlashToken('/ht', 3), { start: 0, query: 'ht' }, '带 query')
})

check('空白后的斜杠触发', () => {
  eq(findSlashToken('帮我 /ht', 6), { start: 3, query: 'ht' }, '空格后')
  eq(findSlashToken('第一行\n/wo', 7), { start: 4, query: 'wo' }, '换行后')
})

check('路径与网址不触发', () => {
  eq(findSlashToken('src/main', 8), null, '相对路径')
  eq(findSlashToken('https://a.com', 13), null, '网址')
  eq(findSlashToken('/a/b', 4), null, 'token 内再出现斜杠')
})

check('token 后输入空白即关闭', () => {
  eq(findSlashToken('/html ', 6), null, '尾随空格')
  eq(findSlashToken('/html 帮我', 8), null, '正文光标')
})

check('光标越界与空文本', () => {
  eq(findSlashToken('', 0), null, '空文本')
  eq(findSlashToken('/x', 0), null, '光标在斜杠前')
  eq(findSlashToken('/x', 9), null, '光标越界')
})

check('过滤：名称优先、描述兜底、忽略大小写', () => {
  eq(
    filterSkills(skills, 'HT').map((s) => s.name),
    ['html'],
    '名称命中'
  )
  eq(
    filterSkills(skills, '幻灯片').map((s) => s.name),
    ['ppt'],
    '描述命中'
  )
  eq(
    filterSkills(skills, 'o').map((s) => s.name),
    ['Word'],
    '大小写不敏感'
  )
  eq(
    filterSkills(
      [
        { name: 'zzz', description: 'apple pie' },
        { name: 'apple', description: 'fruit' }
      ],
      'apple'
    ).map((s) => s.name),
    ['apple', 'zzz'],
    '名称命中排在描述命中前'
  )
  eq(filterSkills(skills, '').length, 4, '空 query 全量')
  eq(filterSkills(skills, '不存在').length, 0, '无命中')
})

check('选中替换与光标落位', () => {
  const token = findSlashToken('帮我 /ht', 6)
  const picked = applySkillPick('帮我 /ht', token, 'html')
  eq(picked.text, '帮我 /html ', '替换 token')
  eq(picked.caret, picked.text.length, '光标在末尾空格后')
  const mid = applySkillPick('/ht 后面还有', { start: 0, query: 'ht' }, 'html')
  eq(mid.text, '/html  后面还有', '保留 token 后文本')
  eq(mid.caret, 6, '光标不越过后续文本')
})

check('替换后不再触发菜单', () => {
  const picked = applySkillPick('/ht', { start: 0, query: 'ht' }, 'html')
  eq(findSlashToken(picked.text, picked.caret), null, '光标在空格后')
})

check('快捷功能过滤', () => {
  eq(
    filterQuickActions('').map((a) => a.name),
    ['git', 'edit', 'ps'],
    '空 query 列出 git、edit 与 ps'
  )
  eq(
    filterQuickActions('gi').map((a) => a.name),
    ['git'],
    '按名称过滤'
  )
  eq(
    filterQuickActions('编辑器').map((a) => a.name),
    ['edit'],
    '按描述兜底'
  )
  eq(
    filterQuickActions('进程').map((a) => a.name),
    ['ps'],
    '进程管理器面板可按描述搜到'
  )
  eq(filterQuickActions('ps')[0].page, 'processes', 'ps 指向进程面板')
  eq(filterQuickActions('不存在').length, 0, '无命中')
})

check('快捷功能只删 token 不插文本', () => {
  const token = findSlashToken('帮我 /git', 7)
  const picked = removeSlashToken('帮我 /git', token)
  eq(picked.text, '帮我 ', '去掉 /git')
  eq(picked.caret, 3, '光标回到 token 起点')
  const head = removeSlashToken('/ed', { start: 0, query: 'ed' })
  eq(head.text, '', '顶格 token 删完为空')
  eq(head.caret, 0, '光标在开头')
  eq(findSlashToken(picked.text, picked.caret), null, '删完不再触发菜单')
})

if (failed) {
  console.error(`${failed} 项失败`)
  process.exit(1)
}
console.log('全部通过')
