import { runGit } from './runner'

/**
 * 破坏性动作护栏。
 *
 * 原则：先留后手再动手。任何丢弃工作区、硬重置、强推之前，
 * 把当前 HEAD 或工作区快照写进 `refs/backup/<时间戳>-<动作>`，
 * 出事后 `git reset <ref>` 就能回来。备份失败不阻断主操作，
 * 但会通过返回值告诉调用方「这次没有留后手」。
 */

const ZERO = '0'.repeat(40)

export interface BackupResult {
  ok: boolean
  /** 备份引用名；没有可备份内容时为空。 */
  ref?: string
  /** 备份指向的提交哈希。 */
  oid?: string
  error?: string
}

/** 把当前 HEAD 存成备份引用。空仓库（HEAD 不存在）时跳过，不算失败。 */
export async function backupHead(root: string, action: string): Promise<BackupResult> {
  try {
    const { stdout } = await runGit(root, ['rev-parse', '--verify', 'HEAD'], { readonly: true })
    const oid = stdout.trim()
    if (!oid || oid === ZERO) return { ok: true }
    return await pinRef(root, oid, action)
  } catch {
    // 没有 HEAD：没有可丢的提交，无需备份。
    return { ok: true }
  }
}

/**
 * 用 `git stash create` 生成一个不落 worktree、不改 index 的提交快照，
 * 再挂到备份引用上。丢弃工作区修改前调用，能救回被丢掉的改动。
 */
export async function backupWorktree(root: string, action: string): Promise<BackupResult> {
  try {
    const { stdout } = await runGit(root, ['stash', 'create'], { readonly: false })
    const oid = stdout.trim()
    if (!oid) return { ok: true }
    return await pinRef(root, oid, action)
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : String(err) }
  }
}

async function pinRef(root: string, oid: string, action: string): Promise<BackupResult> {
  const stamp = new Date().toISOString().replace(/[:.]/g, '-')
  const ref = `refs/backup/${stamp}-${sanitize(action)}`
  try {
    await runGit(root, ['update-ref', ref, oid])
    return { ok: true, ref, oid }
  } catch (err) {
    return { ok: false, oid, error: err instanceof Error ? err.message : String(err) }
  }
}

function sanitize(action: string): string {
  return action.replace(/[^\w.-]+/g, '-').slice(0, 40) || 'action'
}

/** 列出已有的备份引用，供「恢复入口」使用。 */
export async function listBackups(
  root: string
): Promise<{ ok: boolean; error?: string; refs: { ref: string; oid: string; time: number }[] }> {
  try {
    const { stdout } = await runGit(
      root,
      [
        'for-each-ref',
        '--format=%(refname)%x1f%(objectname)%x1f%(creatordate:unix)',
        'refs/backup'
      ],
      { readonly: true }
    )
    const refs = stdout
      .split('\n')
      .map((line) => line.trim())
      .filter(Boolean)
      .map((line) => {
        const [ref, oid, time] = line.split('\u001f')
        return { ref: ref || '', oid: oid || '', time: Number(time || 0) * 1000 }
      })
    // 新的在前。
    refs.sort((a, b) => b.time - a.time)
    return { ok: true, refs }
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : String(err), refs: [] }
  }
}
