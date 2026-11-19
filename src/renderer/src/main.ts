import './assets/main.css'

import { createApp } from 'vue'
import { createPinia } from 'pinia'
import App from './App.vue'
import router from './router'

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

const app = createApp(App)
app.use(createPinia())
app.use(router)
app.mount('#app')
