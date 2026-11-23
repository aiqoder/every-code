/** 终端输出里能识别的网址（http/https），与点击判定共用。 */
const URL_RE = /https?:\/\/[^\s"'`<>()[\]{}|\\^]+/g

/** 找出某一行文字里覆盖第 col 个字符的网址；没有则返回 null。 */
export function findUrlAt(text: string, col: number): string | null {
  URL_RE.lastIndex = 0
  let match: RegExpExecArray | null
  while ((match = URL_RE.exec(text))) {
    const start = match.index
    const end = start + match[0].length
    if (col >= start && col < end) {
      // 行尾常见的标点不算网址的一部分（如 "打开 http://a.com。" 或 "见 https://a.com,"）
      return match[0].replace(/[,.;:!?。，；：！？]+$/u, '')
    }
  }
  return null
}
