/**
 * 打包前清空输出目录。
 *
 * electron-builder 不会自己清理 outDir：上一版留下的 .dmg / .exe 会和这一版混在
 * 同一个 dist 里，光看目录分不清哪个是本次产物，上传 artifact 或发给别人时也容易拿错。
 * 这里在打包前统一删一遍，macOS / Windows / Linux 走同一套 fs API。
 *
 * 只清产物目录，不动 out/：那是 electron-vite 的编译输出，`npm run build` 自己会
 * 清空重建，提前删掉只会让编译失败时连上一次的产物都没了。
 *
 * 用法：
 *   node scripts/clean-dist.mjs            清 dist
 *   node scripts/clean-dist.mjs dist out   清指定目录（相对仓库根）
 */
import { existsSync, rmSync } from 'node:fs'
import { dirname, relative, resolve, sep } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = dirname(dirname(fileURLToPath(import.meta.url)))
const requested = process.argv.slice(2)
const dirs = requested.length > 0 ? requested : ['dist']

for (const dir of dirs) {
  const target = resolve(root, dir)
  // 只允许删仓库内的子目录，避免手滑传入 ../ 或绝对路径把别处清掉
  const rel = relative(root, target)
  if (!rel || rel.startsWith('..') || rel.includes(`..${sep}`)) {
    console.error(`[clean] 跳过 ${dir}：不在仓库目录内`)
    process.exitCode = 1
    continue
  }
  if (!existsSync(target)) {
    console.log(`[clean] ${rel} 不存在，跳过`)
    continue
  }
  rmSync(target, { recursive: true, force: true })
  console.log(`[clean] 已删除 ${rel}${sep}`)
}
