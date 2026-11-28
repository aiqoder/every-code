import axios, { type AxiosError, type AxiosRequestConfig } from 'axios'
import { readApiBase, readApiKey } from '@/lib/sessionConfig'
import { triggerNetworkError } from '@/lib/networkGuard'
import {
  classifyRequestError,
  markBusinessError,
  retryBaseDelay,
  retryDelay,
  retryLimit,
  shouldRetry
} from './retry'

const request = axios.create({
  timeout: 15000
})

request.interceptors.request.use(
  (config) => {
    config.baseURL = readApiBase()
    const apiKey = readApiKey()
    if (apiKey) {
      config.params = { ...config.params, api_key: apiKey }
    }
    return config
  },
  (error) => Promise.reject(error)
)

request.interceptors.response.use(
  (response) => {
    const body = response.data
    if (body && typeof body === 'object' && 'code' in body) {
      if (body.code !== 0) {
        const msg = body.msg || body.sysMsg || '请求失败'
        const detail = body.sysMsg && body.sysMsg !== msg ? `${msg}: ${body.sysMsg}` : msg
        // 业务错误不参与自动重试，也不弹「无法连接服务器」的断网弹窗。
        return Promise.reject(markBusinessError(new Error(detail)))
      }
      return body.data
    }
    return body
  },
  async (error: AxiosError) => {
    const cfg = error.config as AxiosRequestConfig | undefined
    // 瞬时故障：退避后带原配置重发；重试未耗尽前不弹全局网络弹窗。
    if (cfg && shouldRetry(error, cfg)) {
      const limit = retryLimit(cfg)
      const attempt = (cfg.__retryCount ?? 0) + 1
      if (attempt <= limit) {
        cfg.__retryCount = attempt
        await new Promise((resolve) =>
          setTimeout(resolve, retryDelay(attempt, retryBaseDelay(cfg)))
        )
        return request(cfg)
      }
    }
    const responseData = error?.response?.data as { msg?: string } | undefined
    const msg = responseData?.msg || error?.message || '网络错误'
    // 请求没有到达服务器（断网/超时/连接拒绝）时才弹全局网络错误弹窗；
    // 业务错误（参数/鉴权/模型报错）虽然也没有 response，但不该混进断网提示。
    if (!error?.response && classifyRequestError(error) !== 'business') {
      triggerNetworkError(msg)
    }
    return Promise.reject(new Error(msg))
  }
)

export default request
