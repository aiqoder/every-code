/**
 * 极简 zip 读取器：只做安装包需要的事——按中央目录读出每个文件。
 *
 * 不引入第三方依赖，是因为安装包场景固定：小体积、deflate/store 两种算法、
 * 不加密、不需要 zip64。遇到超出这个范围的文件直接报错，而不是猜。
 */

import { inflateRawSync } from 'zlib'

export interface ZipEntry {
  /** 归档内路径，已统一成 `/` 分隔，且去掉了开头的 `./`。 */
  name: string
  data: Buffer
}

const EOCD_SIGNATURE = 0x06054b50
const CENTRAL_SIGNATURE = 0x02014b50
const LOCAL_SIGNATURE = 0x04034b50
const EOCD_MIN_SIZE = 22
const MAX_COMMENT = 0xffff
const MAX_ENTRIES = 4000
const MAX_UNPACKED = 64 * 1024 * 1024

/** 读取 zip 里的全部文件（目录项会被跳过）。 */
export function readZip(buffer: Buffer): ZipEntry[] {
  const eocd = findEocd(buffer)
  if (eocd < 0) throw new Error('不是有效的 zip：找不到中央目录')
  const total = buffer.readUInt16LE(eocd + 10)
  const centralOffset = buffer.readUInt32LE(eocd + 16)
  if (total > MAX_ENTRIES) throw new Error(`包内文件过多：${total} 个（上限 ${MAX_ENTRIES}）`)
  if (centralOffset >= buffer.length) throw new Error('不是有效的 zip：中央目录偏移越界')

  const entries: ZipEntry[] = []
  let unpacked = 0
  let offset = centralOffset
  for (let index = 0; index < total; index += 1) {
    if (offset + 46 > buffer.length) throw new Error('zip 中央目录被截断')
    if (buffer.readUInt32LE(offset) !== CENTRAL_SIGNATURE) throw new Error('zip 中央目录损坏')

    const flags = buffer.readUInt16LE(offset + 8)
    const method = buffer.readUInt16LE(offset + 10)
    const compressedSize = buffer.readUInt32LE(offset + 20)
    const uncompressedSize = buffer.readUInt32LE(offset + 24)
    const nameLength = buffer.readUInt16LE(offset + 28)
    const extraLength = buffer.readUInt16LE(offset + 30)
    const commentLength = buffer.readUInt16LE(offset + 32)
    const localOffset = buffer.readUInt32LE(offset + 42)
    const rawName = buffer.subarray(offset + 46, offset + 46 + nameLength)
    offset += 46 + nameLength + extraLength + commentLength

    if ((flags & 0x1) !== 0) throw new Error('不支持加密的 zip')
    const name = normalizeEntryName(decodeName(rawName, flags))
    if (!name || name.endsWith('/')) continue

    unpacked += uncompressedSize
    if (unpacked > MAX_UNPACKED) {
      throw new Error(`解压后体积超过 ${Math.round(MAX_UNPACKED / 1024 / 1024)}MB`)
    }
    if (localOffset + 30 > buffer.length) throw new Error(`zip 条目越界：${name}`)
    if (buffer.readUInt32LE(localOffset) !== LOCAL_SIGNATURE) {
      throw new Error(`zip 条目头损坏：${name}`)
    }
    const localNameLength = buffer.readUInt16LE(localOffset + 26)
    const localExtraLength = buffer.readUInt16LE(localOffset + 28)
    const start = localOffset + 30 + localNameLength + localExtraLength
    const end = start + compressedSize
    if (end > buffer.length) throw new Error(`zip 条目被截断：${name}`)
    const raw = buffer.subarray(start, end)

    entries.push({ name, data: inflateEntry(raw, method, name) })
  }
  return entries
}

function findEocd(buffer: Buffer): number {
  const start = Math.max(0, buffer.length - EOCD_MIN_SIZE - MAX_COMMENT)
  for (let i = buffer.length - EOCD_MIN_SIZE; i >= start; i -= 1) {
    if (buffer.readUInt32LE(i) === EOCD_SIGNATURE) return i
  }
  return -1
}

function decodeName(raw: Buffer, flags: number): string {
  if ((flags & 0x800) !== 0) return raw.toString('utf8')
  // 没打 UTF-8 标记的包多半是 ASCII；按 UTF-8 解，坏字节替换成占位符而不是抛错。
  return raw.toString('utf8')
}

/** 统一分隔符并挡住路径穿越；返回空串表示这条记录不可用。 */
function normalizeEntryName(name: string): string {
  const unified = name.replace(/\\/g, '/').replace(/^\.\/+/, '')
  if (!unified || unified.startsWith('/') || /^[a-zA-Z]:/.test(unified)) {
    throw new Error(`包内路径非法：${name}`)
  }
  const segments = unified.split('/')
  if (segments.some((segment) => segment === '..')) {
    throw new Error(`包内路径非法：${name}`)
  }
  return segments.filter((segment) => segment !== '.').join('/')
}

function inflateEntry(raw: Buffer, method: number, name: string): Buffer {
  if (method === 0) return Buffer.from(raw)
  if (method === 8) {
    try {
      return inflateRawSync(raw)
    } catch (err) {
      throw new Error(`解压失败：${name}`, { cause: err })
    }
  }
  throw new Error(`不支持的压缩方式 ${method}：${name}`)
}
