import type { TimelineItem } from './types'

type AssistantItem = Extract<TimelineItem, { kind: 'assistant' }>

function lastUserIndex(items: TimelineItem[]): number {
  for (let i = items.length - 1; i >= 0; i -= 1) {
    if (items[i]?.kind === 'user') return i
  }
  return -1
}

function hasReplyAfter(items: TimelineItem[], index: number): boolean {
  for (let i = index + 1; i < items.length; i += 1) {
    const item = items[i]
    if (item?.kind === 'assistant' && item.text.trim()) return true
  }
  return false
}

/** 服务端落库的用户消息 id（`m-<消息id>`）；其余都是本机临时气泡。 */
const SERVER_USER_ID = /^m-\d+$/

/**
 * 同一条用户消息：优先按 id 对，本地气泡还没换成服务端 id 时按内容对。
 *
 * 按内容只在「一侧是本机气泡、一侧是服务端消息」时成立，那是同一条消息换了 id。
 * 两侧都是服务端 id 却不同，就是两条消息，文字一样也不能当成同一条——否则连续
 * 发两次「执行ls」时，第二轮会被认成第一轮，上一轮的回答就补到新一轮下面。
 */
function matchingUserIndex(items: TimelineItem[], target: TimelineItem): number {
  if (target.kind !== 'user') return -1
  const byId = items.findIndex((item) => item.kind === 'user' && item.id === target.id)
  if (byId >= 0) return byId
  for (let i = items.length - 1; i >= 0; i -= 1) {
    const item = items[i]
    if (item?.kind !== 'user' || item.text !== target.text) continue
    // 旧时间轴里这条已经落库却是另一个 id：是另一条消息，不能按内容认成同一条。
    if (SERVER_USER_ID.test(item.id)) continue
    return i
  }
  return -1
}

function userCount(items: TimelineItem[]): number {
  let count = 0
  for (const item of items) if (item.kind === 'user') count += 1
  return count
}

/**
 * 最后一轮用户消息后面有没有正文。
 * 用于判断内存里的快照是否是一份「收尾时历史还没落库」的空回复。
 */
export function lacksLastReply(items: TimelineItem[]): boolean {
  const index = lastUserIndex(items)
  return index >= 0 && !hasReplyAfter(items, index)
}

/**
 * 保住刚流出来的回复。
 *
 * 一轮结束时 SDK 会用最新历史整表替换时间轴；服务端可能还没有把最后一条助手消息落库，
 * 刷新回来的历史就缺这一条正文，界面于是从流式正文直接变成空白。
 * 这里发现新时间轴同一轮没有正文、而旧时间轴有时，就把旧正文补回去。
 *
 * 只在「同一轮用户消息」内补，不会把上一轮的回复串到新一轮里。
 */
export function keepStreamedReply(previous: TimelineItem[], next: TimelineItem[]): TimelineItem[] {
  if (!previous.length || !next.length) return next
  const userIndex = lastUserIndex(next)
  if (userIndex < 0) return next
  if (hasReplyAfter(next, userIndex)) return next
  // 新时间轴多出了用户消息：它的最后一轮就是刚发出去的那条，旧时间轴里不可能有这轮的
  // 回复。此时按内容去找同一条消息，只会撞上更早那轮同样的话（比如连续两次「执行ls」），
  // 把上一轮的回答当成「缺失的正文」补到新一轮后面——正是重复回答冒出来的原因。
  if (userCount(next) > userCount(previous)) return next
  const user = next[userIndex]
  if (!user) return next

  const prevUserIndex = matchingUserIndex(previous, user)
  if (prevUserIndex < 0) return next
  const missing = previous
    .slice(prevUserIndex + 1)
    .filter((item): item is AssistantItem => Boolean(item.kind === 'assistant' && item.text.trim()))
  if (!missing.length) return next

  // 补回去的条目 id 若和新时间轴撞车，换个后缀，避免 Vue 复用错节点。
  const ids = new Set(next.map((item) => item.id))
  const restored = missing.map((item) =>
    ids.has(item.id) ? { ...item, id: `${item.id}-kept` } : item
  )
  return [...next, ...restored]
}

/**
 * 把「服务端刚刷回来的历史」合并进屏幕上已有的时间轴。
 *
 * 只补最后一条助手正文还不够：服务端落库比 SSE 慢的时候，刷新回来的历史里可能
 * 连这一轮的用户消息都还没有。此时新历史的最后一轮是上一轮、且它后面有正文，
 * keepStreamedReply 会认为「不缺东西」直接放行，屏幕上的这一问一答就整段消失，
 * 等下一次历史到达才又冒出来。收尾后的短时间内（guard 为真）遇到这种「历史比
 * 屏幕旧」的情况，宁可先留着旧时间轴，等服务端把这一轮补齐。
 */
export function mergeTimeline(
  previous: TimelineItem[],
  next: TimelineItem[],
  guard = false
): TimelineItem[] {
  if (!previous.length) return next
  if (!next.length) return guard ? previous : next
  if (!guard) return keepStreamedReply(previous, next)

  // 服务端历史只追加不删改：用户消息比屏幕上少，说明这份历史还没落到最新一轮
  // （刚跑完就刷新 / 写库慢），先留着屏幕，等服务端补齐。
  if (userCount(next) < userCount(previous)) return previous
  return keepStreamedReply(previous, next)
}
