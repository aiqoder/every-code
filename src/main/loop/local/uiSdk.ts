/**
 * 注入到插件 ui/index.html 里的桥接脚本，等于 iframe 里的 window.ecpkg。
 *
 * 它只能通过 postMessage 和宿主说话：读写本插件自己的配置、拿包信息、关窗。
 * iframe 里没有 Node，也碰不到宿主 DOM，所以这是插件界面唯一的出入口。
 *
 * 注意：这个字符串会被原样内联进 <script>，不要在里面写反引号和 ${。
 */
export const uiSdkScript = `(function () {
  if (window.ecpkg) return
  var FROM = 'ecpkg'
  var HOST = 'ecpkg-host'
  var callTimeout = 30000
  var seq = 0
  var pending = Object.create(null)
  var themeListeners = []
  var saveListeners = []

  var palettes = {
    light: {
      '--ec-canvas': '#f5f5f7',
      '--ec-canvas-subtle': '#ffffff',
      '--ec-border': 'rgba(17, 17, 19, 0.08)',
      '--ec-border-strong': 'rgba(17, 17, 19, 0.16)',
      '--ec-fg': '#111113',
      '--ec-fg-muted': '#6b6b76',
      '--ec-accent': '#3557f5',
      '--ec-on-accent': '#ffffff',
      '--ec-success': '#0a7a56',
      '--ec-danger': '#e11d48',
      '--ec-attention': '#b45309',
      '--ec-field': '#ffffff',
      '--ec-field-border': 'rgba(17, 17, 19, 0.14)'
    },
    dark: {
      '--ec-canvas': '#09090b',
      '--ec-canvas-subtle': '#141418',
      '--ec-border': 'rgba(255, 255, 255, 0.10)',
      '--ec-border-strong': 'rgba(255, 255, 255, 0.16)',
      '--ec-fg': '#f4f4f5',
      '--ec-fg-muted': '#a1a1aa',
      '--ec-accent': '#6d8bff',
      '--ec-on-accent': '#10131c',
      '--ec-success': '#3ddc97',
      '--ec-danger': '#ff6b86',
      '--ec-attention': '#ffc14d',
      '--ec-field': '#24242a',
      '--ec-field-border': 'rgba(255, 255, 255, 0.34)'
    }
  }

  function readParam(name) {
    var match = new RegExp('[?&]' + name + '=([^&]*)').exec(window.location.search)
    return match ? decodeURIComponent(match[1]) : ''
  }

  function applyTheme(name) {
    var theme = name === 'dark' ? 'dark' : 'light'
    var palette = palettes[theme]
    var root = document.documentElement
    root.setAttribute('data-ec-theme', theme)
    root.style.colorScheme = theme
    for (var key in palette) root.style.setProperty(key, palette[key])
    return theme
  }

  var current = applyTheme(readParam('ecTheme'))

  function baseStyle() {
    var style = document.createElement('style')
    style.textContent =
      'html,body{margin:0}body{background:var(--ec-canvas-subtle);color:var(--ec-fg);' +
      'font-family:system-ui,-apple-system,"PingFang SC","Microsoft YaHei",sans-serif;' +
      'font-size:14px;line-height:1.6}'
    document.head.appendChild(style)
  }

  if (document.head) baseStyle()
  else document.addEventListener('DOMContentLoaded', baseStyle)

  function call(method, params) {
    return new Promise(function (resolve, reject) {
      var id = 'r' + ++seq
      var timer = setTimeout(function () {
        delete pending[id]
        reject(new Error('宿主没有响应：' + method))
      }, callTimeout)
      pending[id] = { resolve: resolve, reject: reject, timer: timer }
      window.parent.postMessage(
        { source: FROM, id: id, method: method, params: params || {} },
        '*'
      )
    })
  }

  function send(type, extra) {
    var message = { source: FROM, type: type }
    for (var key in extra || {}) message[key] = extra[key]
    window.parent.postMessage(message, '*')
  }

  window.addEventListener('message', function (event) {
    var data = event.data
    if (!data || typeof data !== 'object' || data.source !== HOST) return
    if (data.type === 'theme') {
      current = applyTheme(data.theme)
      for (var i = 0; i < themeListeners.length; i += 1) {
        try {
          themeListeners[i](current)
        } catch (err) {
          console.error(err)
        }
      }
      return
    }
    if (data.type === 'save') {
      for (var j = 0; j < saveListeners.length; j += 1) {
        try {
          saveListeners[j]()
        } catch (err) {
          console.error(err)
        }
      }
      return
    }
    var item = data.id ? pending[data.id] : null
    if (!item) return
    delete pending[data.id]
    clearTimeout(item.timer)
    if (data.ok) item.resolve(data.data)
    else item.reject(new Error(data.error || '调用失败'))
  })

  window.ecpkg = {
    info: function () {
      return call('info')
    },
    getEnv: function () {
      return call('env:get')
    },
    setEnv: function (values) {
      return call('env:set', { values: values || {} })
    },
    clearEnv: function () {
      return call('env:clear')
    },
    notify: function (text) {
      send('notify', { text: text == null ? '' : String(text) })
    },
    close: function () {
      send('close')
    },
    theme: function () {
      return current
    },
    onTheme: function (fn) {
      if (typeof fn === 'function') themeListeners.push(fn)
    },
    onSave: function (fn) {
      if (typeof fn === 'function') saveListeners.push(fn)
    }
  }
})()`
