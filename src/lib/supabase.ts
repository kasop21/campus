import { createClient, type AuthError, type SupabaseClient, type User } from '@supabase/supabase-js'
const url = import.meta.env.VITE_SUPABASE_URL
const key = import.meta.env.VITE_SUPABASE_ANON_KEY
/** 연결 정보가 없으면 null: 호출부는 성공으로 처리하지 않는다 */
export const supabase = url && key ? createClient(url, key) : null

/* ================= 인증 ================= */

export const isEmail = (v: string) => /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(v.trim())
export const PASSWORD_MIN = 8
/** 문제가 없으면 빈 문자열 */
export const checkPassword = (pw: string) =>
  pw.length < PASSWORD_MIN ? `비밀번호는 ${PASSWORD_MIN}자 이상이어야 합니다.` : ''

export type AuthUser = { id: string; email: string; displayName: string }
export type AuthResult = { ok: true; needsEmailConfirm?: boolean } | { ok: false; message: string }

export interface AuthApi {
  mode: 'supabase' | 'local'
  getUser(): Promise<AuthUser | null>
  /** 로그인 상태가 바뀔 때마다 호출. 해제 함수를 돌려준다 */
  onChange(cb: (user: AuthUser | null) => void): () => void
  signIn(email: string, password: string): Promise<AuthResult>
  signUp(email: string, password: string, displayName: string): Promise<AuthResult>
  signOut(): Promise<void>
  requestPasswordReset(email: string): Promise<AuthResult>
  updatePassword(password: string): Promise<AuthResult>
}

const fail = (message: string): AuthResult => ({ ok: false, message })

const MESSAGES: Record<string, string> = {
  invalid_credentials: '이메일 또는 비밀번호가 올바르지 않습니다.',
  email_not_confirmed: '이메일 인증을 먼저 완료해 주세요. 받은 편지함을 확인해 주세요.',
  user_already_exists: '이미 가입된 이메일입니다.',
  weak_password: '비밀번호가 너무 단순합니다. 더 길고 복잡하게 정해 주세요.',
  same_password: '기존 비밀번호와 다른 비밀번호를 입력해 주세요.',
  over_email_send_rate_limit: '메일을 너무 자주 요청했습니다. 잠시 후 다시 시도해 주세요.',
  over_request_rate_limit: '요청이 너무 많습니다. 잠시 후 다시 시도해 주세요.',
}

/* ---------- Supabase ---------- */

const fromError = (e: AuthError) =>
  fail((e.code && MESSAGES[e.code]) || (e.status === 0 ? '서버에 연결할 수 없습니다. 네트워크를 확인해 주세요.' : e.message))

const toUser = (u: User): AuthUser => ({
  id: u.id,
  email: u.email ?? '',
  displayName: typeof u.user_metadata?.display_name === 'string' ? u.user_metadata.display_name : '',
})

function supabaseAuth(sb: SupabaseClient): AuthApi {
  return {
    mode: 'supabase',
    async getUser() {
      const { data } = await sb.auth.getSession()
      return data.session ? toUser(data.session.user) : null
    },
    onChange(cb) {
      const { data } = sb.auth.onAuthStateChange((_event, session) => cb(session ? toUser(session.user) : null))
      return () => data.subscription.unsubscribe()
    },
    async signIn(email, password) {
      const { error } = await sb.auth.signInWithPassword({ email, password })
      return error ? fromError(error) : { ok: true }
    },
    async signUp(email, password, displayName) {
      const { data, error } = await sb.auth.signUp({ email, password, options: { data: { display_name: displayName } } })
      if (error) return fromError(error)
      // 이메일 인증이 켜져 있으면 기존 가입자에게도 오류 대신 빈 identities를 돌려준다
      if (data.user && data.user.identities?.length === 0) return fail(MESSAGES.user_already_exists)
      return { ok: true, needsEmailConfirm: !data.session }
    },
    async signOut() {
      await sb.auth.signOut()
    },
    async requestPasswordReset(email) {
      const { error } = await sb.auth.resetPasswordForEmail(email, { redirectTo: `${location.origin}${import.meta.env.BASE_URL}reset-password` })
      return error ? fromError(error) : { ok: true }
    },
    async updatePassword(password) {
      const { error } = await sb.auth.updateUser({ password })
      return error ? fromError(error) : { ok: true }
    },
  }
}

/* ---------- 로컬 모드 (개발용: 이 브라우저의 localStorage에만 저장) ---------- */

type LocalAccount = AuthUser & { salt: string; hash: string }
const USERS_KEY = 'cf.local.users'
const SESSION_KEY = 'cf.local.session'

async function hashPassword(password: string, salt: string) {
  const buf = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(salt + password))
  return Array.from(new Uint8Array(buf), (b) => b.toString(16).padStart(2, '0')).join('')
}

function localAuth(): AuthApi {
  const listeners = new Set<(u: AuthUser | null) => void>()
  const readUsers = (): LocalAccount[] => {
    try { return JSON.parse(localStorage.getItem(USERS_KEY) ?? '[]') } catch { return [] }
  }
  const current = (): AuthUser | null => {
    const id = localStorage.getItem(SESSION_KEY)
    const a = id ? readUsers().find((u) => u.id === id) : undefined
    return a ? { id: a.id, email: a.email, displayName: a.displayName } : null
  }
  const emit = () => { const u = current(); listeners.forEach((cb) => cb(u)) }
  const setSession = (id: string | null) => {
    if (id) localStorage.setItem(SESSION_KEY, id)
    else localStorage.removeItem(SESSION_KEY)
    emit()
  }
  // 다른 탭에서 로그인/로그아웃하면 이 탭도 따라간다
  window.addEventListener('storage', (e) => { if (e.key === SESSION_KEY || e.key === USERS_KEY) emit() })

  return {
    mode: 'local',
    async getUser() { return current() },
    onChange(cb) { listeners.add(cb); return () => { listeners.delete(cb) } },
    async signIn(email, password) {
      const a = readUsers().find((u) => u.email === email.toLowerCase())
      if (!a || (await hashPassword(password, a.salt)) !== a.hash) return fail(MESSAGES.invalid_credentials)
      setSession(a.id)
      return { ok: true }
    },
    async signUp(email, password, displayName) {
      const users = readUsers()
      const normalized = email.toLowerCase()
      if (users.some((u) => u.email === normalized)) return fail(MESSAGES.user_already_exists)
      const salt = crypto.randomUUID()
      const account: LocalAccount = { id: crypto.randomUUID(), email: normalized, displayName, salt, hash: await hashPassword(password, salt) }
      localStorage.setItem(USERS_KEY, JSON.stringify([...users, account]))
      setSession(account.id)
      return { ok: true }
    },
    async signOut() { setSession(null) },
    async requestPasswordReset() {
      return fail('로컬 모드에서는 비밀번호 재설정 메일을 보낼 수 없습니다. Supabase를 연결하면 사용할 수 있습니다.')
    },
    async updatePassword(password) {
      const id = localStorage.getItem(SESSION_KEY)
      const users = readUsers()
      const a = users.find((u) => u.id === id)
      if (!a) return fail('로그인 상태가 아닙니다. 다시 로그인해 주세요.')
      a.salt = crypto.randomUUID()
      a.hash = await hashPassword(password, a.salt)
      localStorage.setItem(USERS_KEY, JSON.stringify(users))
      return { ok: true }
    },
  }
}

/** Supabase 키가 있으면 Supabase Auth, 없으면 로컬 모드 */
export const auth: AuthApi = supabase ? supabaseAuth(supabase) : localAuth()
