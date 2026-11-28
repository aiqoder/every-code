import './assets/main.css'

import { createApp } from 'vue'
import { createPinia } from 'pinia'
import App from './App.vue'
import router from './router'
import { hydrateSession } from './lib/sessionConfig'
import { hydrateClientId } from './lib/clientId'
import { migrateLegacyAgentChoice } from './lib/preferredAgent'

// 旧版把「最近一次选择」记在全局键里，启动时并入默认智能体，避免两套口径互相覆盖。
migrateLegacyAgentChoice()

// 拖入文件时浏览器默认会导航到该文件，桌面端只允许页面自己处理文件拖放。
// 只拦截文件，保留拖拽文字到输入框的默认行为。
function isFileDrop(event: DragEvent): boolean {
  return Array.from(event.dataTransfer?.types || []).includes('Files')
}
window.addEventListener('dragover', (event) => {
  if (isFileDrop(event)) event.preventDefault()
})
window.addEventListener('drop', (event) => {
  if (isFileDrop(event)) event.preventDefault()
})

// 登录态在磁盘（<数据根>/session.json），先从主进程拉进内存再挂载：
// 路由守卫与 axios 拦截器都同步读内存副本，晚一步就会误判成未登录。
// clientId 同理：权威副本在 <数据根>/client-id，与包脚本共享同一个值。
Promise.all([hydrateSession(), hydrateClientId()]).finally(() => {
  const app = createApp(App)
  app.use(createPinia())
  app.use(router)
  app.mount('#app')
})

// 开发期自检：全屏浮层必须声明 window-no-drag。盖在 window-drag 拖拽区上的
// 浮层若不声明 no-drag，鼠标事件会被系统拿去拖窗口，表现为「界面点不动」。
// 只警告不阻断，命中时把节点打到控制台，方便定位新增的遮罩层。
if (import.meta.env.DEV) {
  const auditOverlay = (el: Element): void => {
    if (!(el instanceof HTMLElement)) return
    if (el.closest('.window-no-drag')) return
    const style = getComputedStyle(el)
    if (style.position !== 'fixed' || style.pointerEvents === 'none') return
    const rect = el.getBoundingClientRect()
    if (rect.width < window.innerWidth * 0.9 || rect.height < window.innerHeight * 0.9) return
    console.warn('[drag-region] 全屏浮层缺少 window-no-drag，盖在拖拽区上会点不动：', el)
  }
  const observer = new MutationObserver((records) => {
    for (const record of records) {
      for (const node of record.addedNodes) {
        if (!(node instanceof HTMLElement)) continue
        auditOverlay(node)
        node.querySelectorAll('*').forEach((child) => auditOverlay(child))
      }
    }
  })
  observer.observe(document.body, { childList: true, subtree: true })
}
