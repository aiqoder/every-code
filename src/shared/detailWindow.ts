/** 详情面板弹出为独立窗口时的 IPC 通道与载荷。 */
export const DetailWindowChannel = {
  open: 'detail-window:open',
  close: 'detail-window:close',
  closed: 'detail-window:closed',
  ensureVisible: 'detail-window:ensure-visible',
  openFile: 'detail-window:open-file',
  /** 弹窗里点了会话：转给主窗口去切会话 */
  selectConversation: 'detail-window:select-conversation',
  /** 主窗口当前会话变化：推给弹窗，让列表高亮跟上 */
  activeConversation: 'detail-window:active-conversation',
  /** 弹窗挂载时问一次主窗口当前会话 */
  requestActive: 'detail-window:request-active',
  setActiveConversation: 'detail-window:set-active-conversation',
  renameConversation: 'detail-window:rename-conversation',
  removeConversation: 'detail-window:remove-conversation',
  acknowledgeRun: 'detail-window:acknowledge-run',
  conversationsChanged: 'detail-window:conversations-changed'
} as const

export interface DetailWindowOpenRequest {
  /** 面板所属工作目录 */
  dir: string
  /** 期望宽度（跟随面板当前宽度） */
  width: number
  /** 目录展示名，仅用于调试 */
  dirLabel?: string
  /** 目录所属空间；会话列表按空间 + 目录过滤 */
  workspaceId?: number
  /** 打开面板时的当前会话，用于列表高亮 */
  conversationId?: number | null
}

/** 独立窗口关闭后回给主窗口，主窗口据此把停靠面板放回来。 */
export interface DetailWindowClosedEvent {
  dir: string
}
