/** 登录态替身：固定一个账号，隐藏会话登记表按它隔离。 */
export function useSessionStore() {
  return { apiBase: 'https://fake.example', clientId: 'client-1', loggedIn: true }
}
