import { StrictMode, createContext, useCallback, useContext, useEffect, useState, type FormEvent, type ReactNode } from 'react'
import { createRoot } from 'react-dom/client'
import { BrowserRouter, Link, Navigate, NavLink, Outlet, Route, Routes, useLocation } from 'react-router-dom'
import type { SupabaseClient } from '@supabase/supabase-js'
import { auth, checkPassword, isEmail, PASSWORD_MIN, supabase, type AuthUser } from './lib/supabase'
import { formatDate, todayKey } from './lib/date'
import './index.css'

const menus: [path: string, name: string, stage: number][] = [
  ['/', '홈', 4], ['/assignments', '과제', 5], ['/timetable', '시간표', 6], ['/calendar', '캘린더', 7],
  ['/projects', '팀 프로젝트', 10], ['/focus', '집중', 8], ['/campus', '캠퍼스', 11], ['/expenses', '생활비', 9],
  ['/files', '자료 보관함', 9], ['/analytics', '학업 분석', 8], ['/notifications', '알림', 11], ['/career', '진로·성장', 12], ['/settings', '설정', 3],
]

/* ================= 도메인 타입 ================= */

type EventType = 'holiday' | 'makeup' | 'exam' | 'etc' | 'assignment' | 'meeting' | 'presentation' | 'checkpoint' | 'deadline'
type CalEvent = { id: string; date: string; type: EventType; title: string; memo?: string }
type AsgStatus = 'todo' | 'doing' | 'done'
type Assignment = { id: string; title: string; subject: string; due: string; status: AsgStatus; progress: number; memo?: string; completedAt?: string }
type TimetableSel = { dept: string; grade: string; semester: string }
type Course = { name: string; day: number; start: number; end: number; room?: string }
type FocusSession = { id: string; startedAt: string; durationSec: number; mode: 'pomodoro' | 'free' }
type Grade = { id: string; subject: string; term: string; score: number }
type Snapshot = { timetable: TimetableSel; events: CalEvent[]; assignments: Assignment[]; focus: FocusSession[]; grades: Grade[] }

/* ================= 로그인 상태 ================= */

type AuthState = { user: AuthUser | null; loading: boolean }
const AuthContext = createContext<AuthState>({ user: null, loading: true })
const useAuth = () => useContext(AuthContext)

function AuthProvider({ children }: { children: ReactNode }) {
  const [state, setState] = useState<AuthState>({ user: null, loading: true })
  useEffect(() => {
    let alive = true
    auth.getUser().then((user) => { if (alive) setState({ user, loading: false }) })
    const off = auth.onChange((user) => setState({ user, loading: false }))
    return () => { alive = false; off() }
  }, [])
  return <AuthContext.Provider value={state}>{children}</AuthContext.Provider>
}

const Loading = () => <p className="p-6 text-sm">불러오는 중…</p>

/** 로그인해야 볼 수 있는 화면. 로그인 후 원래 가려던 곳으로 돌아간다 */
function RequireAuth() {
  const { user, loading } = useAuth()
  const location = useLocation()
  if (loading) return <Loading />
  if (!user) return <Navigate to="/login" replace state={{ from: location.pathname + location.search }} />
  return <Outlet />
}

/** 로그인·회원가입 화면: 이미 로그인했으면 원래 가려던 곳(없으면 홈)으로 보낸다 */
function GuestOnly() {
  const { user, loading } = useAuth()
  const location = useLocation()
  if (loading) return <Loading />
  if (user) {
    const from = (location.state as { from?: string } | null)?.from
    return <Navigate to={from && from.startsWith('/') ? from : '/'} replace />
  }
  return <Outlet />
}

/* ================= 데이터 계층: Supabase (연결 시) 또는 이 브라우저 (로컬 모드) ================= */

const DEFAULT_TT: TimetableSel = { dept: '', grade: '1', semester: '1' }
const EMPTY: Snapshot = { timetable: DEFAULT_TT, events: [], assignments: [], focus: [], grades: [] }

type Repo = {
  load(userId: string): Promise<Snapshot>
  saveTimetable(userId: string, t: TimetableSel): Promise<void>
  addEvent(userId: string, e: Omit<CalEvent, 'id'>): Promise<void>
  updateEvent(e: CalEvent): Promise<void>
  removeEvent(id: string): Promise<void>
  addAssignment(userId: string, a: Omit<Assignment, 'id'>): Promise<void>
  updateAssignment(a: Assignment): Promise<void>
  removeAssignment(id: string): Promise<void>
  addFocus(userId: string, f: Omit<FocusSession, 'id'>): Promise<void>
  addGrade(userId: string, g: Omit<Grade, 'id'>): Promise<void>
  removeGrade(id: string): Promise<void>
}

type Row = Record<string, any>
const check = (error: { message: string } | null) => { if (error) throw new Error(error.message) }
/** 시각(ISO)을 한국 날짜 문자열 YYYY-MM-DD로 */
const kstDate = (iso: string) => todayKey(new Date(iso))
const dayStart = (day: string) => `${day}T00:00:00+09:00`
/** 과제 마감은 그날 23:59(한국 시간)로 저장한다 */
/** 완료로 바꾼 시각을 기록한다 (이미 완료였다면 처음 기록한 시각을 유지) */
const doneAt = (a: { status: AsgStatus; completedAt?: string }) =>
  a.status === 'done' ? (a.completedAt ?? new Date().toISOString()) : null
const asgRow = (a: Omit<Assignment, 'id'>) => ({
  title: a.title,
  subject_name: a.subject,
  due_at: `${a.due}T23:59:00+09:00`,
  status: a.status,
  progress: a.status === 'done' ? 100 : a.progress,
  memo: a.memo ?? null,
  completed_at: doneAt(a),
})

function supabaseRepo(sb: SupabaseClient): Repo {
  return {
    async load(userId) {
      const [p, ev, asg, fo, gr] = await Promise.all([
        sb.from('profiles').select('department, grade, semester').eq('id', userId).maybeSingle(),
        sb.from('events').select('id, title, memo, kind, day').is('project_id', null).order('day'),
        sb.from('assignments').select('id, title, subject_name, due_at, status, progress, memo, completed_at').order('due_at'),
        sb.from('focus_sessions').select('id, started_at, duration_sec, mode').order('started_at', { ascending: false }).limit(500),
        sb.from('grades').select('id, subject_name, term, score').order('term').order('created_at'),
      ])
      check(p.error); check(ev.error); check(asg.error); check(fo.error); check(gr.error)
      const prof: Row = p.data ?? {}
      return {
        focus: ((fo.data ?? []) as Row[]).map((r) => ({ id: r.id, startedAt: r.started_at, durationSec: r.duration_sec, mode: r.mode })),
        grades: ((gr.data ?? []) as Row[]).map((r) => ({ id: r.id, subject: r.subject_name, term: r.term, score: Number(r.score) })),
        timetable: { dept: prof.department ?? '', grade: String(prof.grade ?? 1), semester: String(prof.semester ?? 1) },
        events: ((ev.data ?? []) as Row[]).map((r) => ({ id: r.id, title: r.title, memo: r.memo ?? undefined, type: r.kind as EventType, date: r.day })),
        assignments: ((asg.data ?? []) as Row[]).map((r) => ({
          id: r.id, title: r.title, subject: r.subject_name ?? '', due: kstDate(r.due_at),
          status: r.status as AsgStatus, progress: r.progress, memo: r.memo ?? undefined,
          completedAt: r.completed_at ?? undefined,
        })),
      }
    },
    async saveTimetable(userId, t) {
      const r = await sb.from('profiles').update({ department: t.dept, grade: Number(t.grade), semester: Number(t.semester) }).eq('id', userId)
      check(r.error)
    },
    async addEvent(_userId, e) {
      const r = await sb.from('events').insert({ title: e.title, memo: e.memo ?? null, kind: e.type, day: e.date, starts_at: dayStart(e.date), ends_at: dayStart(e.date) })
      check(r.error)
    },
    async updateEvent(e) {
      const r = await sb.from('events').update({ title: e.title, memo: e.memo ?? null, kind: e.type, day: e.date, starts_at: dayStart(e.date), ends_at: dayStart(e.date) }).eq('id', e.id)
      check(r.error)
    },
    async removeEvent(id) {
      check((await sb.from('events').delete().eq('id', id)).error)
    },
    async addAssignment(_userId, a) {
      check((await sb.from('assignments').insert(asgRow(a))).error)
    },
    async updateAssignment(a) {
      check((await sb.from('assignments').update(asgRow(a)).eq('id', a.id)).error)
    },
    async removeAssignment(id) {
      check((await sb.from('assignments').delete().eq('id', id)).error)
    },
    async addFocus(_userId, f) {
      check((await sb.from('focus_sessions').insert({ started_at: f.startedAt, duration_sec: f.durationSec, mode: f.mode })).error)
    },
    async addGrade(_userId, g) {
      check((await sb.from('grades').insert({ subject_name: g.subject, term: g.term, score: g.score })).error)
    },
    async removeGrade(id) {
      check((await sb.from('grades').delete().eq('id', id)).error)
    },
  }
}

const readJSON = <T,>(key: string, fallback: T): T => {
  try { return JSON.parse(localStorage.getItem(key) ?? 'null') ?? fallback } catch { return fallback }
}
const writeJSON = (key: string, value: unknown) => localStorage.setItem(key, JSON.stringify(value))

/** Supabase 키가 없을 때: 이 브라우저의 localStorage에 저장 */
const localRepo: Repo = {
  async load() {
    return {
      timetable: { ...DEFAULT_TT, ...readJSON<Partial<TimetableSel>>('cf.timetable', {}) },
      events: readJSON<CalEvent[]>('cf.calendar', []),
      assignments: readJSON<Assignment[]>('cf.assignments', []),
      focus: readJSON<FocusSession[]>('cf.focus', []),
      grades: readJSON<Grade[]>('cf.grades', []),
    }
  },
  async saveTimetable(_u, t) { writeJSON('cf.timetable', t) },
  async addEvent(_u, e) { writeJSON('cf.calendar', [...readJSON<CalEvent[]>('cf.calendar', []), { ...e, id: crypto.randomUUID() }]) },
  async updateEvent(e) { writeJSON('cf.calendar', readJSON<CalEvent[]>('cf.calendar', []).map((x) => (x.id === e.id ? e : x))) },
  async removeEvent(id) { writeJSON('cf.calendar', readJSON<CalEvent[]>('cf.calendar', []).filter((x) => x.id !== id)) },
  async addAssignment(_u, a) { writeJSON('cf.assignments', [...readJSON<Assignment[]>('cf.assignments', []), { ...a, id: crypto.randomUUID(), completedAt: doneAt(a) ?? undefined }]) },
  async updateAssignment(a) { writeJSON('cf.assignments', readJSON<Assignment[]>('cf.assignments', []).map((x) => (x.id === a.id ? { ...a, completedAt: doneAt(a) ?? undefined } : x))) },
  async removeAssignment(id) { writeJSON('cf.assignments', readJSON<Assignment[]>('cf.assignments', []).filter((x) => x.id !== id)) },
  async addFocus(_u, f) { writeJSON('cf.focus', [{ ...f, id: crypto.randomUUID() }, ...readJSON<FocusSession[]>('cf.focus', [])]) },
  async addGrade(_u, g) { writeJSON('cf.grades', [...readJSON<Grade[]>('cf.grades', []), { ...g, id: crypto.randomUUID() }]) },
  async removeGrade(id) { writeJSON('cf.grades', readJSON<Grade[]>('cf.grades', []).filter((x) => x.id !== id)) },
}

const repo: Repo = supabase ? supabaseRepo(supabase) : localRepo

type DataApi = Snapshot & {
  ready: boolean
  readIds: string[]
  markRead: (ids: string[]) => void
  saveTimetable: (t: TimetableSel) => Promise<void>
  addEvent: (e: Omit<CalEvent, 'id'>) => Promise<void>
  updateEvent: (e: CalEvent) => Promise<void>
  removeEvent: (id: string) => Promise<void>
  addAssignment: (a: Omit<Assignment, 'id'>) => Promise<void>
  updateAssignment: (a: Assignment) => Promise<void>
  removeAssignment: (id: string) => Promise<void>
  addFocus: (f: Omit<FocusSession, 'id'>) => Promise<void>
  addGrade: (g: Omit<Grade, 'id'>) => Promise<void>
  removeGrade: (id: string) => Promise<void>
}
const DataContext = createContext<DataApi | null>(null)
const useData = () => {
  const ctx = useContext(DataContext)
  if (!ctx) throw new Error('useData는 DataProvider 안에서만 사용할 수 있습니다.')
  return ctx
}

function DataProvider({ children }: { children: ReactNode }) {
  const { user } = useAuth()
  const userId = user?.id
  const [snap, setSnap] = useState<Snapshot>(EMPTY)
  const [ready, setReady] = useState(false)
  const [readIds, setReadIds] = useState<string[]>(() => readJSON<string[]>('cf.notif.read', []))
  useEffect(() => { writeJSON('cf.notif.read', readIds) }, [readIds])

  const refresh = useCallback(async () => {
    if (!userId) return
    try { setSnap(await repo.load(userId)) }
    catch (e) { alert(`데이터를 불러오지 못했습니다.\n${(e as Error).message}`) }
  }, [userId])

  useEffect(() => {
    if (!userId) { setSnap(EMPTY); setReady(true); return }
    let alive = true
    setReady(false)
    refresh().finally(() => { if (alive) setReady(true) })
    return () => { alive = false }
  }, [userId, refresh])

  /** 저장 후 서버 상태를 다시 읽어 화면과 맞춘다 */
  const write = async (fn: () => Promise<void>) => {
    try { await fn(); await refresh() }
    catch (e) { alert(`저장하지 못했습니다.\n${(e as Error).message}`) }
  }
  const uid = userId ?? ''

  const api: DataApi = {
    ...snap,
    ready,
    readIds,
    markRead: (ids) => setReadIds((prev) => Array.from(new Set([...prev, ...ids]))),
    saveTimetable: (t) => { setSnap((s) => ({ ...s, timetable: t })); return write(() => repo.saveTimetable(uid, t)) },
    addEvent: (e) => write(() => repo.addEvent(uid, e)),
    updateEvent: (e) => write(() => repo.updateEvent(e)),
    removeEvent: (id) => write(() => repo.removeEvent(id)),
    addAssignment: (a) => write(() => repo.addAssignment(uid, a)),
    updateAssignment: (a) => write(() => repo.updateAssignment(a)),
    removeAssignment: (id) => write(() => repo.removeAssignment(id)),
    addFocus: (f) => write(() => repo.addFocus(uid, f)),
    addGrade: (g) => write(() => repo.addGrade(uid, g)),
    removeGrade: (id) => write(() => repo.removeGrade(id)),
  }
  return <DataContext.Provider value={api}>{children}</DataContext.Provider>
}

/* ================= 인증 화면 공통 ================= */

function AuthLayout({ title, children, footer }: { title: string; children: ReactNode; footer?: ReactNode }) {
  return (
    <div className="flex min-h-screen items-center justify-center bg-surface p-4">
      <div className="w-full max-w-sm">
        <p className="mb-6 text-center">
          <strong className="text-xl tracking-wide">CAMPUS FLOW</strong>
          <span className="mt-1 block text-sm opacity-70">Your Campus, Your Flow.</span>
        </p>
        <div className="rounded-[14px] bg-bg p-6 shadow-sm">
          <h1 className="mb-5 text-lg font-bold">{title}</h1>
          {auth.mode === 'local' && (
            <p className="mb-4 rounded-lg bg-surface p-3 text-xs">로컬 모드 — Supabase가 연결되지 않아 계정이 이 브라우저에만 저장됩니다.</p>
          )}
          {children}
        </div>
        {footer && <div className="mt-4 text-center text-sm">{footer}</div>}
      </div>
    </div>
  )
}

function Field(props: { label: string; type: string; value: string; onChange: (v: string) => void; autoComplete: string; hint?: string }) {
  return (
    <label className="mb-4 block text-sm">
      <span className="mb-1 block font-medium">{props.label}</span>
      <input
        type={props.type} value={props.value} autoComplete={props.autoComplete} required
        onChange={(e) => props.onChange(e.target.value)}
        className="w-full rounded-lg border border-ink/15 bg-bg px-3 py-2 outline-none focus:border-brand focus:ring-2 focus:ring-brand/20"
      />
      {props.hint && <span className="mt-1 block text-xs opacity-60">{props.hint}</span>}
    </label>
  )
}

const ErrorText = ({ children }: { children: string }) =>
  children ? <p role="alert" className="mb-4 rounded-lg bg-danger/10 p-3 text-sm text-danger">{children}</p> : null
const Notice = ({ children }: { children: ReactNode }) =>
  <p role="status" className="rounded-lg bg-ok/10 p-3 text-sm text-ok">{children}</p>
const Submit = ({ busy, children }: { busy: boolean; children: string }) => (
  <button type="submit" disabled={busy} className="w-full rounded-lg bg-brand py-2.5 font-semibold text-white disabled:opacity-60">
    {busy ? '처리 중…' : children}
  </button>
)
const linkCls = 'font-medium text-brand hover:underline'
const inputCls = 'w-full rounded-lg border border-ink/15 bg-bg px-3 py-2 text-sm outline-none focus:border-brand'
const card = 'rounded-[14px] border border-ink/10 bg-bg p-5'

/** 제출 중 상태와 오류 메시지를 함께 관리 */
function useSubmit() {
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const run = async (fn: () => Promise<string | void>) => {
    setError(''); setBusy(true)
    try { const msg = await fn(); if (msg) setError(msg) }
    catch { setError('알 수 없는 오류가 발생했습니다. 잠시 후 다시 시도해 주세요.') }
    finally { setBusy(false) }
  }
  return { busy, error, setError, run }
}

/* ================= 로그인 · 회원가입 · 비밀번호 재설정 ================= */

function LoginPage() {
  const [email, setEmail] = useState('')
  const [password, setPassword] = useState('')
  const { busy, error, run } = useSubmit()

  const submit = (e: FormEvent) => {
    e.preventDefault()
    run(async () => {
      if (!isEmail(email)) return '이메일 형식을 확인해 주세요.'
      const r = await auth.signIn(email.trim(), password)
      if (!r.ok) return r.message
    })
  }

  return (
    <AuthLayout title="로그인" footer={<>계정이 없나요? <Link to="/signup" className={linkCls}>회원가입</Link></>}>
      <form onSubmit={submit} noValidate>
        <ErrorText>{error}</ErrorText>
        <Field label="이메일" type="email" value={email} onChange={setEmail} autoComplete="email" />
        <Field label="비밀번호" type="password" value={password} onChange={setPassword} autoComplete="current-password" />
        <Submit busy={busy}>로그인</Submit>
        <p className="mt-4 text-center text-sm"><Link to="/reset-password" className={linkCls}>비밀번호를 잊으셨나요?</Link></p>
      </form>
    </AuthLayout>
  )
}

function SignupPage() {
  const [name, setName] = useState('')
  const [email, setEmail] = useState('')
  const [password, setPassword] = useState('')
  const [confirm, setConfirm] = useState('')
  const [sentTo, setSentTo] = useState('')
  const { busy, error, run } = useSubmit()

  const submit = (e: FormEvent) => {
    e.preventDefault()
    run(async () => {
      if (!name.trim()) return '이름을 입력해 주세요.'
      if (!isEmail(email)) return '이메일 형식을 확인해 주세요.'
      const pwError = checkPassword(password)
      if (pwError) return pwError
      if (password !== confirm) return '비밀번호 확인이 일치하지 않습니다.'
      const r = await auth.signUp(email.trim(), password, name.trim())
      if (!r.ok) return r.message
      if (r.needsEmailConfirm) setSentTo(email.trim())
    })
  }

  if (sentTo) {
    return (
      <AuthLayout title="인증 메일을 보냈습니다" footer={<Link to="/login" className={linkCls}>로그인으로 돌아가기</Link>}>
        <Notice><b>{sentTo}</b>로 보낸 메일의 링크를 누르면 가입이 완료됩니다.</Notice>
      </AuthLayout>
    )
  }

  return (
    <AuthLayout title="회원가입" footer={<>이미 계정이 있나요? <Link to="/login" className={linkCls}>로그인</Link></>}>
      <form onSubmit={submit} noValidate>
        <ErrorText>{error}</ErrorText>
        <Field label="이름" type="text" value={name} onChange={setName} autoComplete="name" />
        <Field label="이메일" type="email" value={email} onChange={setEmail} autoComplete="email" />
        <Field label="비밀번호" type="password" value={password} onChange={setPassword} autoComplete="new-password" hint={`${PASSWORD_MIN}자 이상`} />
        <Field label="비밀번호 확인" type="password" value={confirm} onChange={setConfirm} autoComplete="new-password" />
        <Submit busy={busy}>가입하기</Submit>
      </form>
    </AuthLayout>
  )
}

function ResetPasswordPage() {
  // 메일의 재설정 링크로 들어오면 Supabase가 임시 로그인 상태를 만든다 → 새 비밀번호 입력
  const { user, loading } = useAuth()
  if (loading) return <Loading />
  return user ? <NewPasswordForm /> : <RequestResetForm />
}

function RequestResetForm() {
  const [email, setEmail] = useState('')
  const [sent, setSent] = useState(false)
  const { busy, error, run } = useSubmit()

  const submit = (e: FormEvent) => {
    e.preventDefault()
    run(async () => {
      if (!isEmail(email)) return '이메일 형식을 확인해 주세요.'
      const r = await auth.requestPasswordReset(email.trim())
      if (!r.ok) return r.message
      setSent(true)
    })
  }

  return (
    <AuthLayout title="비밀번호 재설정" footer={<Link to="/login" className={linkCls}>로그인으로 돌아가기</Link>}>
      {sent ? (
        <Notice>가입된 이메일이라면 재설정 링크가 담긴 메일이 도착합니다. 받은 편지함을 확인해 주세요.</Notice>
      ) : (
        <form onSubmit={submit} noValidate>
          <p className="mb-4 text-sm opacity-80">가입한 이메일을 입력하면 비밀번호 재설정 링크를 보내드립니다.</p>
          <ErrorText>{error}</ErrorText>
          <Field label="이메일" type="email" value={email} onChange={setEmail} autoComplete="email" />
          <Submit busy={busy}>재설정 메일 보내기</Submit>
        </form>
      )}
    </AuthLayout>
  )
}

function NewPasswordForm() {
  const [password, setPassword] = useState('')
  const [confirm, setConfirm] = useState('')
  const [done, setDone] = useState(false)
  const { busy, error, run } = useSubmit()

  const submit = (e: FormEvent) => {
    e.preventDefault()
    run(async () => {
      const pwError = checkPassword(password)
      if (pwError) return pwError
      if (password !== confirm) return '비밀번호 확인이 일치하지 않습니다.'
      const r = await auth.updatePassword(password)
      if (!r.ok) return r.message
      setDone(true)
    })
  }

  return (
    <AuthLayout title="새 비밀번호 설정" footer={<Link to="/" className={linkCls}>홈으로</Link>}>
      {done ? (
        <Notice>비밀번호를 변경했습니다.</Notice>
      ) : (
        <form onSubmit={submit} noValidate>
          <ErrorText>{error}</ErrorText>
          <Field label="새 비밀번호" type="password" value={password} onChange={setPassword} autoComplete="new-password" hint={`${PASSWORD_MIN}자 이상`} />
          <Field label="새 비밀번호 확인" type="password" value={confirm} onChange={setConfirm} autoComplete="new-password" />
          <Submit busy={busy}>비밀번호 변경</Submit>
        </form>
      )}
    </AuthLayout>
  )
}

/* ================= 설정 (계정 · 비밀번호 변경) ================= */

function SettingsPage() {
  const { user } = useAuth()
  const [open, setOpen] = useState(false)
  const [done, setDone] = useState(false)
  const [current, setCurrent] = useState('')
  const [password, setPassword] = useState('')
  const [confirm, setConfirm] = useState('')
  const { busy, error, setError, run } = useSubmit()

  const close = () => { setCurrent(''); setPassword(''); setConfirm(''); setError(''); setOpen(false) }

  const submit = (e: FormEvent) => {
    e.preventDefault()
    run(async () => {
      if (!user) return '로그인 상태가 아닙니다. 다시 로그인해 주세요.'
      if (!current) return '현재 비밀번호를 입력해 주세요.'
      const pwError = checkPassword(password)
      if (pwError) return pwError
      if (password !== confirm) return '새 비밀번호 확인이 일치하지 않습니다.'
      if (password === current) return '현재 비밀번호와 다른 비밀번호를 입력해 주세요.'
      // 본인 확인: 현재 비밀번호로 다시 로그인해 본다 (실패해도 지금 로그인 상태는 그대로)
      const check = await auth.signIn(user.email, current)
      if (!check.ok) return '현재 비밀번호가 올바르지 않습니다.'
      const r = await auth.updatePassword(password)
      if (!r.ok) return r.message
      close()
      setDone(true)
    })
  }

  return (
    <>
      <h1 className="text-2xl font-bold">설정</h1>
      <section className={`mt-6 max-w-md ${card}`}>
        <h2 className="font-semibold">계정</h2>
        <dl className="mt-3 grid grid-cols-[5rem_1fr] gap-y-1 text-sm">
          <dt className="opacity-60">이름</dt><dd>{user?.displayName || '-'}</dd>
          <dt className="opacity-60">이메일</dt><dd className="break-all">{user?.email}</dd>
        </dl>
        {done && <div className="mt-4"><Notice>비밀번호를 변경했습니다.</Notice></div>}
        {open ? (
          <form onSubmit={submit} noValidate className="mt-5 border-t border-ink/10 pt-5">
            <ErrorText>{error}</ErrorText>
            <Field label="현재 비밀번호" type="password" value={current} onChange={setCurrent} autoComplete="current-password" />
            <Field label="새 비밀번호" type="password" value={password} onChange={setPassword} autoComplete="new-password" hint={`${PASSWORD_MIN}자 이상`} />
            <Field label="새 비밀번호 확인" type="password" value={confirm} onChange={setConfirm} autoComplete="new-password" />
            <div className="flex gap-2">
              <button type="button" onClick={close} disabled={busy}
                className="w-full rounded-lg border border-ink/15 py-2.5 font-semibold">취소</button>
              <Submit busy={busy}>변경하기</Submit>
            </div>
          </form>
        ) : (
          <button type="button" onClick={() => { setDone(false); setOpen(true) }}
            className="mt-4 rounded-lg border border-ink/15 px-4 py-2 text-sm font-semibold hover:border-brand hover:text-brand">
            비밀번호 변경
          </button>
        )}
      </section>
      <p className="mt-6 text-sm opacity-70">테마·알림 등 나머지 설정은 이후 단계에서 구현합니다.</p>
    </>
  )
}

/* ================= 캠퍼스 (교내 지도) ================= */

const campusBuildings = ['본관', '교수회관', '백호체육관', '연서관', '창조관', '청문관', '공학관', '도서관', '정보관', '유아교육관', '동문', '서문']

function CampusPage() {
  return (
    <>
      <h1 className="text-2xl font-bold">캠퍼스</h1>
      <p className="mt-2 max-w-2xl text-sm opacity-80">
        교내 건물 위치를 한눈에 볼 수 있는 배치도입니다. 지도에 표시된 건물 이름을 보고 찾아가실 수 있습니다.
      </p>
      <section className={`mt-6 ${card} p-4`}>
        {/* 전체가 잘리지 않도록 너비에 맞춰 세로 비율을 그대로 유지 */}
        <img
          src={`${import.meta.env.BASE_URL}images/campus-map.webp`}
          alt={`캠퍼스 건물 배치도: ${campusBuildings.join(', ')}`}
          className="mx-auto block h-auto w-full max-w-5xl rounded-lg"
        />
      </section>
      <section className="mt-6 max-w-2xl">
        <h2 className="font-semibold">주요 건물</h2>
        <ul className="mt-3 flex flex-wrap gap-2 text-sm">
          {campusBuildings.map((b) => (
            <li key={b} className="rounded-full bg-surface px-3 py-1">{b}</li>
          ))}
        </ul>
      </section>
    </>
  )
}

/* ================= 시간표 (학과 · 학년 · 학기별 과목) ================= */

const DEPARTMENTS = [
  '컴퓨터정보계열', '컴퓨터응용기계계열', '전자정보통신계열', '신재생에너지전기계열',
  '건축인테리어디자인계열', '스마트경영계열', '국제관광조리계열', '부사관계열',
  '콘텐츠디자인과', '사회복지과', '유아교육과', '간호학과',
]
const DAYS = ['월', '화', '수', '목', '금']
const HOUR_START = 9
const HOUR_END = 18
const ROW = '3rem'

/** day: 1=월 … 5=금, start/end: 시각(시 단위, 예: 9.5 = 9시 30분) */
/** 과목 목록. 키는 `학과|학년|학기`. 과목을 이 객체에 추가하면 화면에 나타납니다. */
const COURSES: Record<string, Course[]> = {}

const selectCls = 'rounded-lg border border-ink/15 bg-bg px-3 py-2 text-sm'

function TimetablePage() {
  const { timetable: sel, saveTimetable } = useData()
  const courses = sel.dept ? COURSES[`${sel.dept}|${sel.grade}|${sel.semester}`] ?? [] : []
  const pick = (k: keyof TimetableSel) => (e: { target: { value: string } }) => saveTimetable({ ...sel, [k]: e.target.value })
  const gridHeight = `calc(${HOUR_END - HOUR_START} * ${ROW})`

  return (
    <>
      <h1 className="text-2xl font-bold">시간표</h1>
      <div className="mt-4 flex flex-wrap gap-3">
        <label className="text-sm">
          <span className="mr-2 font-medium">학과</span>
          <select value={sel.dept} onChange={pick('dept')} className={selectCls}>
            <option value="">선택</option>
            {DEPARTMENTS.map((d) => <option key={d} value={d}>{d}</option>)}
          </select>
        </label>
        <label className="text-sm">
          <span className="mr-2 font-medium">학년</span>
          <select value={sel.grade} onChange={pick('grade')} className={selectCls}>
            {[1, 2, 3].map((g) => <option key={g} value={g}>{g}학년</option>)}
          </select>
        </label>
        <label className="text-sm">
          <span className="mr-2 font-medium">학기</span>
          <select value={sel.semester} onChange={pick('semester')} className={selectCls}>
            {[1, 2].map((s) => <option key={s} value={s}>{s}학기</option>)}
          </select>
        </label>
      </div>

      {!sel.dept ? (
        <p className="mt-6 text-sm opacity-70">학과를 선택하면 이번 학기 시간표가 보입니다.</p>
      ) : courses.length === 0 ? (
        <p className="mt-6 text-sm opacity-70">{sel.dept} {sel.grade}학년 {sel.semester}학기 과목이 아직 등록되지 않았습니다.</p>
      ) : (
        <>
          <div className="mt-6 overflow-x-auto rounded-[14px] border border-ink/10 bg-bg p-2">
            <div className="grid min-w-[36rem] grid-cols-[3rem_repeat(5,1fr)] text-sm">
              <div />
              {DAYS.map((d) => <div key={d} className="py-2 text-center font-semibold">{d}</div>)}
              <div className="relative" style={{ height: gridHeight }}>
                {Array.from({ length: HOUR_END - HOUR_START }, (_, i) => (
                  <span key={i} className="absolute right-2 -translate-y-1/2 text-xs opacity-60"
                    style={{ top: `calc(${i} * ${ROW})` }}>{HOUR_START + i}</span>
                ))}
              </div>
              {DAYS.map((_, dayIdx) => (
                <div key={dayIdx} className="relative border-l border-ink/10" style={{ height: gridHeight }}>
                  {Array.from({ length: HOUR_END - HOUR_START }, (_, i) => (
                    <div key={i} className="absolute inset-x-0 border-t border-ink/5" style={{ top: `calc(${i} * ${ROW})` }} />
                  ))}
                  {courses.filter((c) => c.day === dayIdx + 1).map((c) => (
                    <div key={c.name + c.start} className="absolute inset-x-1 overflow-hidden rounded-md bg-brand/15 p-1.5 text-xs text-brand"
                      style={{ top: `calc(${c.start - HOUR_START} * ${ROW})`, height: `calc(${c.end - c.start} * ${ROW})` }}>
                      <b className="block truncate">{c.name}</b>
                      {c.room && <span className="block truncate opacity-80">{c.room}</span>}
                    </div>
                  ))}
                </div>
              ))}
            </div>
          </div>
          <ul className="mt-6 max-w-2xl divide-y divide-ink/10 text-sm">
            {courses.map((c) => (
              <li key={c.name + c.start} className="flex justify-between gap-4 py-2">
                <span className="font-medium">{c.name}</span>
                <span className="opacity-70">{DAYS[c.day - 1]} {c.start}–{c.end}시{c.room ? ` · ${c.room}` : ''}</span>
              </li>
            ))}
          </ul>
        </>
      )}
    </>
  )
}

/* ================= 캘린더 (학사 일정) ================= */

const EVENT_TYPES: Record<EventType, { label: string; cls: string }> = {
  holiday: { label: '휴일', cls: 'bg-danger/15 text-danger' },
  makeup: { label: '보강', cls: 'bg-ok/15 text-ok' },
  exam: { label: '시험', cls: 'bg-brand/15 text-brand' },
  etc: { label: '일정', cls: 'bg-surface text-ink' },
  assignment: { label: '과제', cls: 'bg-ink/10 text-ink' },
  meeting: { label: '회의', cls: 'bg-sky-100 text-sky-800' },
  presentation: { label: '발표', cls: 'bg-violet-100 text-violet-800' },
  checkpoint: { label: '중간 점검', cls: 'bg-amber-100 text-amber-800' },
  deadline: { label: '마감', cls: 'bg-rose-100 text-rose-700' },
}
/** 팀 프로젝트에서만 쓰는 일정 종류 (개인 캘린더 입력 목록에서는 숨긴다) */
const TEAM_KINDS: EventType[] = ['meeting', 'presentation', 'checkpoint', 'deadline']
/** 날짜가 고정된 법정 공휴일 (음력 명절·대체공휴일은 직접 휴일로 추가) */
const FIXED_HOLIDAYS: Record<string, string> = {
  '01-01': '신정', '03-01': '삼일절', '05-05': '어린이날', '06-06': '현충일',
  '08-15': '광복절', '10-03': '개천절', '10-09': '한글날', '12-25': '성탄절',
}
const WEEK = ['일', '월', '화', '수', '목', '금', '토']
const pad = (n: number) => String(n).padStart(2, '0')
/** m은 0부터 시작하는 월 */
const dateKey = (y: number, m: number, d: number) => `${y}-${pad(m + 1)}-${pad(d)}`
type EditTarget = { event?: CalEvent; date: string }

function CalendarPage() {
  const now = new Date()
  const { events, addEvent, updateEvent, removeEvent } = useData()
  const [cursor, setCursor] = useState({ y: now.getFullYear(), m: now.getMonth() })
  const [picked, setPicked] = useState<string | null>(null)
  const [editing, setEditing] = useState<EditTarget | null>(null)
  const today = todayKey(now)

  const move = (delta: number) => setCursor((c) => {
    const d = new Date(c.y, c.m + delta, 1)
    return { y: d.getFullYear(), m: d.getMonth() }
  })

  const cells: (number | null)[] = []
  for (let i = 0; i < new Date(cursor.y, cursor.m, 1).getDay(); i++) cells.push(null)
  const last = new Date(cursor.y, cursor.m + 1, 0).getDate()
  for (let d = 1; d <= last; d++) cells.push(d)
  while (cells.length % 7) cells.push(null)

  const eventsOn = (key: string) => events.filter((e) => e.date === key)
  const fixedOn = (key: string) => FIXED_HOLIDAYS[key.slice(5)]
  const save = async (data: Omit<CalEvent, 'id'>) => {
    if (editing?.event) await updateEvent({ ...data, id: editing.event.id })
    else await addEvent(data)
    setPicked(data.date)
    setEditing(null)
  }
  const pickedEvents = picked ? eventsOn(picked) : []

  return (
    <>
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h1 className="text-2xl font-bold">캘린더</h1>
        <div className="flex items-center gap-2">
          <button type="button" onClick={() => move(-1)} className="rounded-lg border border-ink/15 px-3 py-1.5 text-sm hover:border-brand">‹</button>
          <span className="w-28 text-center font-semibold tabular-nums">{cursor.y}년 {cursor.m + 1}월</span>
          <button type="button" onClick={() => move(1)} className="rounded-lg border border-ink/15 px-3 py-1.5 text-sm hover:border-brand">›</button>
          <button type="button" onClick={() => setCursor({ y: now.getFullYear(), m: now.getMonth() })}
            className="ml-1 rounded-lg border border-ink/15 px-3 py-1.5 text-sm hover:border-brand">오늘</button>
        </div>
      </div>

      <div className="mt-5 overflow-hidden rounded-[14px] border border-ink/10 bg-bg">
        <div className="grid grid-cols-7 bg-surface text-center text-sm font-semibold">
          {WEEK.map((w, i) => (
            <div key={w} className={`py-2 ${i === 0 ? 'text-danger' : ''}`}>{w}</div>
          ))}
        </div>
        <div className="grid grid-cols-7">
          {cells.map((d, idx) => {
            if (d === null) return <div key={idx} className="min-h-24 border-t border-ink/5 bg-surface/40" />
            const key = dateKey(cursor.y, cursor.m, d)
            const dayEvents = eventsOn(key)
            const fixed = fixedOn(key)
            const isToday = key === today
            const isSunday = idx % 7 === 0
            return (
              <button key={idx} type="button" onClick={() => setPicked(key)}
                className={`min-h-24 border-t border-l border-ink/5 p-1.5 text-left align-top hover:bg-surface ${picked === key ? 'ring-2 ring-inset ring-brand' : ''}`}>
                <span className={`inline-flex h-6 min-w-6 items-center justify-center rounded-full px-1 text-sm tabular-nums
                  ${isToday ? 'bg-brand font-bold text-white' : ''} ${isSunday || fixed ? 'text-danger' : ''}`}>{d}</span>
                {fixed && <span className="mt-0.5 block truncate text-[11px] text-danger">{fixed}</span>}
                <span className="mt-0.5 flex flex-col gap-0.5">
                  {dayEvents.slice(0, 2).map((e) => (
                    <span key={e.id} className={`truncate rounded px-1 text-[11px] ${EVENT_TYPES[e.type].cls}`}>{e.title}</span>
                  ))}
                  {dayEvents.length > 2 && <span className="text-[11px] opacity-60">+{dayEvents.length - 2}개</span>}
                </span>
              </button>
            )
          })}
        </div>
      </div>

      <section className={`mt-5 max-w-2xl ${card} p-4`}>
        {picked ? (
          <>
            <div className="flex items-center justify-between">
              <h2 className="font-semibold tabular-nums">{picked}</h2>
              <button type="button" onClick={() => setEditing({ date: picked })}
                className="rounded-lg bg-brand px-3 py-1.5 text-sm font-semibold text-white">일정 추가</button>
            </div>
            <ul className="mt-3 divide-y divide-ink/10 text-sm">
              {fixedOn(picked) && (
                <li className="flex items-center gap-2 py-2">
                  <span className="rounded bg-danger/15 px-1.5 py-0.5 text-xs text-danger">휴일</span>
                  <span>{fixedOn(picked)} (법정 공휴일)</span>
                </li>
              )}
              {pickedEvents.map((e) => (
                <li key={e.id} className="flex items-center gap-2 py-2">
                  <span className={`rounded px-1.5 py-0.5 text-xs ${EVENT_TYPES[e.type].cls}`}>{EVENT_TYPES[e.type].label}</span>
                  <span className="flex-1">{e.title}{e.memo ? <span className="opacity-60"> · {e.memo}</span> : null}</span>
                  <button type="button" onClick={() => setEditing({ event: e, date: e.date })} className="text-brand hover:underline">수정</button>
                  <button type="button" onClick={() => removeEvent(e.id)} className="text-danger hover:underline">삭제</button>
                </li>
              ))}
              {!fixedOn(picked) && pickedEvents.length === 0 && <li className="py-2 opacity-60">등록된 일정이 없습니다.</li>}
            </ul>
          </>
        ) : (
          <p className="text-sm opacity-70">날짜를 누르면 그날의 휴일·보강·시험 일정을 보고 추가하거나 수정할 수 있습니다.</p>
        )}
      </section>

      {editing && (
        <EventForm key={editing.event?.id ?? `new-${editing.date}`} target={editing}
          onSave={save} onCancel={() => setEditing(null)} />
      )}
    </>
  )
}

function EventForm({ target, onSave, onCancel }: { target: EditTarget; onSave: (e: Omit<CalEvent, 'id'>) => void; onCancel: () => void }) {
  const [date, setDate] = useState(target.date)
  const [type, setType] = useState<EventType>(target.event?.type ?? 'exam')
  const [title, setTitle] = useState(target.event?.title ?? '')
  const [memo, setMemo] = useState(target.event?.memo ?? '')
  const [error, setError] = useState('')

  const submit = (e: FormEvent) => {
    e.preventDefault()
    if (!title.trim()) { setError('일정 이름을 입력해 주세요.'); return }
    onSave({ date, type, title: title.trim(), memo: memo.trim() || undefined })
  }

  return (
    <div className="fixed inset-0 z-10 flex items-center justify-center bg-ink/30 p-4" role="dialog" aria-modal="true">
      <form onSubmit={submit} className="w-full max-w-sm rounded-[14px] bg-bg p-5 shadow-lg">
        <h2 className="mb-4 font-bold">{target.event ? '일정 수정' : '일정 추가'}</h2>
        {error && <p role="alert" className="mb-3 rounded-lg bg-danger/10 p-2 text-sm text-danger">{error}</p>}
        <label className="mb-3 block text-sm"><span className="mb-1 block font-medium">날짜</span>
          <input type="date" value={date} onChange={(e) => setDate(e.target.value)} required className={inputCls} /></label>
        <label className="mb-3 block text-sm"><span className="mb-1 block font-medium">구분</span>
          <select value={type} onChange={(e) => setType(e.target.value as EventType)} className={inputCls}>
            {(Object.keys(EVENT_TYPES) as EventType[]).filter((t) => t !== 'assignment' && !TEAM_KINDS.includes(t)).map((t) => <option key={t} value={t}>{EVENT_TYPES[t].label}</option>)}
          </select></label>
        <label className="mb-3 block text-sm"><span className="mb-1 block font-medium">이름</span>
          <input type="text" value={title} onChange={(e) => setTitle(e.target.value)} placeholder="예: 중간고사, 프로그래밍 보강" className={inputCls} /></label>
        <label className="mb-4 block text-sm"><span className="mb-1 block font-medium">메모 (선택)</span>
          <input type="text" value={memo} onChange={(e) => setMemo(e.target.value)} className={inputCls} /></label>
        <div className="flex gap-2">
          <button type="button" onClick={onCancel} className="w-full rounded-lg border border-ink/15 py-2.5 font-semibold">취소</button>
          <button type="submit" className="w-full rounded-lg bg-brand py-2.5 font-semibold text-white">저장</button>
        </div>
      </form>
    </div>
  )
}

/* ================= 알림 계산 (캘린더 일정 + 끝나지 않은 과제) ================= */

/** 기준일로부터 며칠 남았는지 (0 = 오늘, 한국 날짜 기준) */
const daysUntil = (key: string, base: Date) => {
  const [y, m, d] = key.split('-').map(Number)
  const [by, bm, bd] = todayKey(base).split('-').map(Number)
  return Math.round((Date.UTC(y, m - 1, d) - Date.UTC(by, bm - 1, bd)) / 864e5)
}
const allNotifEvents = (events: CalEvent[], assignments: Assignment[]): CalEvent[] => [
  ...events,
  ...assignments
    .filter((a) => a.status !== 'done')
    .map((a) => ({ id: `asg-${a.id}`, date: a.due, type: 'assignment' as const, title: `${a.title}${a.subject ? ` (${a.subject})` : ''}` })),
]
/** 이번 달 오늘 이후(오늘 포함)의 일정, 휴일 제외, 남은 날짜 순 */
const upcomingNotifs = (list: CalEvent[], now: Date) => {
  const monthPrefix = `${now.getFullYear()}-${pad(now.getMonth() + 1)}-`
  return list
    .filter((e) => e.type !== 'holiday' && e.date.startsWith(monthPrefix))
    .map((e) => ({ e, left: daysUntil(e.date, now) }))
    .filter((x) => x.left >= 0)
    .sort((a, b) => a.left - b.left)
}

/* ================= 과제 ================= */

const ASG_STATUS: Record<AsgStatus, { label: string; cls: string }> = {
  todo: { label: '할 일', cls: 'bg-surface text-ink' },
  doing: { label: '진행 중', cls: 'bg-brand/15 text-brand' },
  done: { label: '완료', cls: 'bg-ok/15 text-ok' },
}

function AssignmentsPage() {
  const now = new Date()
  const today = todayKey(now)
  const { assignments: items, addAssignment, updateAssignment, removeAssignment } = useData()
  const [filter, setFilter] = useState<'all' | 'late' | AsgStatus>('all')
  const [editing, setEditing] = useState<Assignment | 'new' | null>(null)

  const isLate = (a: Assignment) => a.status !== 'done' && a.due < today
  const counts = {
    all: items.length,
    late: items.filter(isLate).length,
    todo: items.filter((a) => a.status === 'todo').length,
    doing: items.filter((a) => a.status === 'doing').length,
    done: items.filter((a) => a.status === 'done').length,
  }
  const shown = items
    .filter((a) => (filter === 'all' ? true : filter === 'late' ? isLate(a) : a.status === filter))
    .sort((a, b) => Number(a.status === 'done') - Number(b.status === 'done') || a.due.localeCompare(b.due))

  const save = async (data: Omit<Assignment, 'id'>) => {
    if (editing && editing !== 'new') await updateAssignment({ ...data, id: editing.id })
    else await addAssignment(data)
    setEditing(null)
  }
  const nextStatus = (a: Assignment) => {
    const next: AsgStatus = a.status === 'todo' ? 'doing' : a.status === 'doing' ? 'done' : 'todo'
    updateAssignment({ ...a, status: next, progress: next === 'done' ? 100 : next === 'todo' ? 0 : a.progress })
  }

  const chips: { key: 'all' | 'late' | AsgStatus; label: string }[] = [
    { key: 'all', label: `전체 ${counts.all}` },
    { key: 'late', label: `지연 ${counts.late}` },
    { key: 'todo', label: `할 일 ${counts.todo}` },
    { key: 'doing', label: `진행 중 ${counts.doing}` },
    { key: 'done', label: `완료 ${counts.done}` },
  ]

  return (
    <>
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h1 className="text-2xl font-bold">과제</h1>
        <button type="button" onClick={() => setEditing('new')}
          className="rounded-lg bg-brand px-3 py-2 text-sm font-semibold text-white">과제 추가</button>
      </div>

      <div className="mt-4 flex flex-wrap gap-2">
        {chips.map((c) => (
          <button key={c.key} type="button" onClick={() => setFilter(c.key)}
            className={`rounded-full border px-3 py-1 text-sm ${filter === c.key ? 'border-brand bg-brand/10 font-semibold text-brand' : 'border-ink/15'}`}>
            {c.label}
          </button>
        ))}
      </div>

      {shown.length === 0 ? (
        <p className="mt-6 rounded-[14px] border border-ink/10 bg-bg p-5 text-sm opacity-80">
          {items.length === 0 ? '등록된 과제가 없습니다. 과제 추가를 눌러 마감일과 함께 등록해 보세요.' : '이 조건에 맞는 과제가 없습니다.'}
        </p>
      ) : (
        <ul className="mt-5 max-w-3xl space-y-3">
          {shown.map((a) => {
            const late = isLate(a)
            const left = daysUntil(a.due, now)
            const dday = a.status === 'done' ? '완료' : late ? `D+${Math.abs(left)}` : left === 0 ? 'D-DAY' : `D-${left}`
            const label = late ? { label: '지연', cls: 'bg-danger/15 text-danger' } : ASG_STATUS[a.status]
            return (
              <li key={a.id} className="flex gap-4 rounded-[14px] border border-ink/10 bg-bg p-4">
                <span className={`flex h-12 w-16 shrink-0 items-center justify-center rounded-xl text-sm font-bold tabular-nums
                  ${late ? 'bg-danger text-white' : a.status === 'done' ? 'bg-ok/15 text-ok' : 'bg-brand/15 text-brand'}`}>{dday}</span>
                <div className="min-w-0 flex-1">
                  <div className="flex flex-wrap items-center gap-2">
                    <b className="truncate">{a.title}</b>
                    <span className={`rounded px-1.5 py-0.5 text-xs ${label.cls}`}>{label.label}</span>
                  </div>
                  <p className="mt-0.5 text-xs opacity-60 tabular-nums">{a.subject ? `${a.subject} · ` : ''}마감 {a.due}</p>
                  <div className="mt-2 h-1.5 overflow-hidden rounded-full bg-surface">
                    <div className="h-full bg-brand" style={{ width: `${a.progress}%` }} />
                  </div>
                  <p className="mt-1 text-xs opacity-60 tabular-nums">진행률 {a.progress}%</p>
                  <div className="mt-2 flex gap-3 text-sm">
                    <button type="button" onClick={() => nextStatus(a)} className="text-brand hover:underline">
                      {a.status === 'todo' ? '진행 시작' : a.status === 'doing' ? '완료 처리' : '다시 할 일로'}
                    </button>
                    <button type="button" onClick={() => setEditing(a)} className="hover:underline">수정</button>
                    <button type="button" onClick={() => removeAssignment(a.id)} className="text-danger hover:underline">삭제</button>
                  </div>
                </div>
              </li>
            )
          })}
        </ul>
      )}

      {editing && (
        <AssignmentForm key={editing === 'new' ? 'new' : editing.id} initial={editing === 'new' ? undefined : editing}
          onSave={save} onCancel={() => setEditing(null)} />
      )}
    </>
  )
}

function AssignmentForm({ initial, onSave, onCancel }: { initial?: Assignment; onSave: (a: Omit<Assignment, 'id'>) => void; onCancel: () => void }) {
  const [title, setTitle] = useState(initial?.title ?? '')
  const [subject, setSubject] = useState(initial?.subject ?? '')
  const [due, setDue] = useState(initial?.due ?? '')
  const [status, setStatus] = useState<AsgStatus>(initial?.status ?? 'todo')
  const [progress, setProgress] = useState(initial?.progress ?? 0)
  const [memo, setMemo] = useState(initial?.memo ?? '')
  const [error, setError] = useState('')

  const submit = (e: FormEvent) => {
    e.preventDefault()
    if (!title.trim()) { setError('과제 이름을 입력해 주세요.'); return }
    if (!due) { setError('마감일을 선택해 주세요.'); return }
    onSave({
      title: title.trim(),
      subject: subject.trim(),
      due,
      status,
      progress: status === 'done' ? 100 : progress,
      memo: memo.trim() || undefined,
    })
  }

  return (
    <div className="fixed inset-0 z-10 flex items-center justify-center bg-ink/30 p-4" role="dialog" aria-modal="true">
      <form onSubmit={submit} className="max-h-[90vh] w-full max-w-sm overflow-y-auto rounded-[14px] bg-bg p-5 shadow-lg">
        <h2 className="mb-4 font-bold">{initial ? '과제 수정' : '과제 추가'}</h2>
        {error && <p role="alert" className="mb-3 rounded-lg bg-danger/10 p-2 text-sm text-danger">{error}</p>}
        <label className="mb-3 block text-sm"><span className="mb-1 block font-medium">과제 이름</span>
          <input type="text" value={title} onChange={(e) => setTitle(e.target.value)} className={inputCls} /></label>
        <label className="mb-3 block text-sm"><span className="mb-1 block font-medium">과목 (선택)</span>
          <input type="text" value={subject} onChange={(e) => setSubject(e.target.value)} placeholder="예: 프로그래밍 기초" className={inputCls} /></label>
        <label className="mb-3 block text-sm"><span className="mb-1 block font-medium">마감일</span>
          <input type="date" value={due} onChange={(e) => setDue(e.target.value)} className={inputCls} /></label>
        <label className="mb-3 block text-sm"><span className="mb-1 block font-medium">상태</span>
          <select value={status} onChange={(e) => setStatus(e.target.value as AsgStatus)} className={inputCls}>
            {(Object.keys(ASG_STATUS) as AsgStatus[]).map((s) => <option key={s} value={s}>{ASG_STATUS[s].label}</option>)}
          </select></label>
        <label className="mb-3 block text-sm"><span className="mb-1 block font-medium">진행률 {status === 'done' ? 100 : progress}%</span>
          <input type="range" min={0} max={100} step={5} value={status === 'done' ? 100 : progress} disabled={status === 'done'}
            onChange={(e) => setProgress(Number(e.target.value))} className="w-full accent-brand" /></label>
        <label className="mb-4 block text-sm"><span className="mb-1 block font-medium">메모 (선택)</span>
          <input type="text" value={memo} onChange={(e) => setMemo(e.target.value)} className={inputCls} /></label>
        <div className="flex gap-2">
          <button type="button" onClick={onCancel} className="w-full rounded-lg border border-ink/15 py-2.5 font-semibold">취소</button>
          <button type="submit" className="w-full rounded-lg bg-brand py-2.5 font-semibold text-white">저장</button>
        </div>
      </form>
    </div>
  )
}

/* ================= 알림 (D-day) ================= */

function NotificationsPage() {
  const now = new Date()
  const { events, assignments, readIds, markRead } = useData()
  const items = upcomingNotifs(allNotifEvents(events, assignments), now)
  const isRead = (id: string) => readIds.includes(id)
  const unread = items.filter((x) => !isRead(x.e.id)).length

  return (
    <>
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h1 className="flex items-center gap-2 text-2xl font-bold">
          알림
          {unread > 0 && (
            <span className="rounded-full bg-danger px-2 py-0.5 text-sm font-semibold tabular-nums text-white">{unread}</span>
          )}
        </h1>
        <button type="button" onClick={() => markRead(items.map((x) => x.e.id))} disabled={unread === 0}
          className="rounded-lg border border-ink/15 px-3 py-1.5 text-sm hover:border-brand disabled:opacity-40">
          모두 읽음
        </button>
      </div>
      <p className="mt-1 text-sm opacity-70">이번 달 시험·보강·일정과 끝나지 않은 과제까지 남은 날짜를 알려 드립니다.</p>

      {items.length === 0 ? (
        <p className="mt-6 rounded-[14px] border border-ink/10 bg-bg p-5 text-sm opacity-80">
          이번 달에 남은 일정이 없습니다. <Link to="/calendar" className="font-medium text-brand hover:underline">캘린더</Link>에서 시험이나 보강을 추가하면 여기에 알려 드려요.
        </p>
      ) : (
        <ul className="mt-5 max-w-2xl space-y-2">
          {items.map(({ e, left }) => {
            const read = isRead(e.id)
            return (
              <li key={e.id}
                className={`flex items-center gap-3 rounded-[14px] border p-4 ${read ? 'border-ink/10 bg-bg opacity-70' : 'border-brand/30 bg-surface'}`}>
                <span className={`flex h-12 w-16 shrink-0 flex-col items-center justify-center rounded-xl text-sm font-bold tabular-nums
                  ${left <= 3 ? 'bg-danger text-white' : 'bg-brand/15 text-brand'}`}>
                  {left === 0 ? 'D-DAY' : `D-${left}`}
                </span>
                <div className="min-w-0 flex-1">
                  <p className="flex items-center gap-2">
                    {!read && <span aria-label="읽지 않음" className="h-2 w-2 shrink-0 rounded-full bg-danger" />}
                    <span className={`rounded px-1.5 py-0.5 text-xs ${EVENT_TYPES[e.type].cls}`}>{EVENT_TYPES[e.type].label}</span>
                    <b className="truncate">{e.title}</b>
                  </p>
                  <p className="mt-0.5 text-xs opacity-60 tabular-nums">{e.date}{e.memo ? ` · ${e.memo}` : ''}</p>
                </div>
                {!read && (
                  <button type="button" onClick={() => markRead([e.id])} className="shrink-0 text-sm text-brand hover:underline">읽음</button>
                )}
              </li>
            )
          })}
        </ul>
      )}
    </>
  )
}

/* ================= 홈 (오늘 흐름) ================= */

const HOME_QUICK = [
  { to: '/timetable', label: '시간표', desc: '이번 학기 수업' },
  { to: '/calendar', label: '캘린더', desc: '휴일·시험·보강' },
  { to: '/campus', label: '캠퍼스', desc: '건물 배치도' },
  { to: '/settings', label: '설정', desc: '비밀번호 변경' },
]

function HomePage() {
  const { user } = useAuth()
  const { timetable, events, assignments } = useData()
  const now = new Date()
  const today = todayKey(now)
  const weekday = now.getDay() // 0=일 … 6=토, 수업 요일은 1=월 … 5=금
  const fixedHoliday = FIXED_HOLIDAYS[today.slice(5)]

  const courses = timetable.dept ? COURSES[`${timetable.dept}|${timetable.grade}|${timetable.semester}`] ?? [] : []
  const todayCourses = courses.filter((c) => c.day === weekday).sort((a, b) => a.start - b.start)
  const todayEvents = events.filter((e) => e.date === today)
  const isHoliday = Boolean(fixedHoliday) || todayEvents.some((e) => e.type === 'holiday')
  const upcoming = allNotifEvents(events, assignments)
    .map((e) => ({ e, left: daysUntil(e.date, now) }))
    .filter((x) => x.left >= 1 && x.left <= 7)
    .sort((a, b) => a.left - b.left)
    .slice(0, 5)

  // 타임라인: 수업 사이의 빈 시간은 공강으로 채운다
  const segs: { start: number; end: number; course?: Course }[] = []
  let cursor = HOUR_START
  for (const c of todayCourses) {
    const s = Math.max(c.start, HOUR_START)
    const e = Math.min(c.end, HOUR_END)
    if (e <= s) continue
    if (s > cursor) segs.push({ start: cursor, end: s })
    segs.push({ start: s, end: e, course: c })
    cursor = Math.max(cursor, e)
  }
  if (cursor < HOUR_END) segs.push({ start: cursor, end: HOUR_END })
  const total = HOUR_END - HOUR_START

  const name = user?.displayName || '학생'

  return (
    <>
      <h1 className="text-2xl font-bold">안녕하세요, {name}님</h1>
      <p className="mt-1 text-sm opacity-70">오늘의 수업과 일정을 한눈에 확인하세요.</p>

      {isHoliday && (
        <p className="mt-4 rounded-[14px] bg-danger/10 p-3 text-sm font-semibold text-danger">
          오늘은 {fixedHoliday ?? todayEvents.find((e) => e.type === 'holiday')?.title ?? '휴일'}입니다.
        </p>
      )}

      <section className={`mt-5 ${card}`}>
        <div className="flex items-baseline justify-between">
          <h2 className="font-bold">오늘 흐름</h2>
          <span className="text-xs opacity-60">{now.getMonth() + 1}월 {now.getDate()}일 · 9시~18시</span>
        </div>
        {!timetable.dept ? (
          <p className="mt-4 text-sm opacity-70">
            <Link to="/timetable" className="font-medium text-brand hover:underline">시간표</Link>에서 학과를 고르면 오늘 수업과 공강이 여기에 보입니다.
          </p>
        ) : courses.length === 0 ? (
          <p className="mt-4 text-sm opacity-70">등록된 과목이 없습니다. 과목이 추가되면 여기에 보입니다.</p>
        ) : (
          <>
            <div className="mt-4 flex h-14 overflow-hidden rounded-xl bg-surface text-xs">
              {segs.map((s, i) => (
                <div key={i} title={s.course ? s.course.name : '공강'}
                  style={{ width: `${((s.end - s.start) / total) * 100}%` }}
                  className={`flex min-w-0 flex-col justify-center overflow-hidden px-2 ${s.course ? 'bg-brand text-white' : 'text-ink/50'}`}>
                  {s.course ? (
                    <>
                      <b className="truncate">{s.course.name}</b>
                      <span className="truncate opacity-80">{s.start}–{s.end}시{s.course.room ? ` · ${s.course.room}` : ''}</span>
                    </>
                  ) : (
                    (s.end - s.start) >= 1 && <span className="truncate">공강</span>
                  )}
                </div>
              ))}
            </div>
            <div className="mt-1 flex justify-between text-[11px] tabular-nums opacity-50">
              {[9, 12, 15, 18].map((h) => <span key={h}>{h}시</span>)}
            </div>
          </>
        )}
      </section>

      <div className="mt-5 grid gap-5 md:grid-cols-2">
        <section className={card}>
          <h2 className="font-bold">오늘의 일정</h2>
          {todayEvents.length === 0 ? (
            <p className="mt-3 text-sm opacity-70">오늘 등록된 일정이 없습니다.</p>
          ) : (
            <ul className="mt-3 divide-y divide-ink/10 text-sm">
              {todayEvents.map((e) => (
                <li key={e.id} className="flex items-center gap-2 py-2">
                  <span className={`rounded px-1.5 py-0.5 text-xs ${EVENT_TYPES[e.type].cls}`}>{EVENT_TYPES[e.type].label}</span>
                  <span className="truncate">{e.title}</span>
                </li>
              ))}
            </ul>
          )}
        </section>

        <section className={card}>
          <h2 className="font-bold">7일 이내 일정</h2>
          {upcoming.length === 0 ? (
            <p className="mt-3 text-sm opacity-70">다가오는 일정이 없습니다.</p>
          ) : (
            <ul className="mt-3 divide-y divide-ink/10 text-sm">
              {upcoming.map(({ e }) => (
                <li key={e.id} className="flex items-center gap-3 py-2">
                  <span className="w-12 shrink-0 tabular-nums opacity-60">{e.date.slice(5).replace('-', '/')}</span>
                  <span className={`rounded px-1.5 py-0.5 text-xs ${EVENT_TYPES[e.type].cls}`}>{EVENT_TYPES[e.type].label}</span>
                  <span className="truncate">{e.title}</span>
                </li>
              ))}
            </ul>
          )}
        </section>
      </div>

      <section className="mt-5 grid grid-cols-2 gap-3 md:grid-cols-4">
        {HOME_QUICK.map((q) => (
          <Link key={q.to} to={q.to} className="rounded-[14px] border border-ink/10 bg-surface p-4 transition hover:border-brand">
            <b className="block">{q.label}</b>
            <span className="mt-1 block text-xs opacity-70">{q.desc}</span>
          </Link>
        ))}
      </section>
    </>
  )
}

/* ================= 집중 (타이머 · 기록) ================= */

type Phase = 'focus' | 'break'
type PresetKey = 'p25' | 'p50' | 'custom'
type Timer = { phase: Phase; running: boolean; endAt: number; remain: number; startIso: string }

const PRESET_LABEL: Record<PresetKey, string> = { p25: '25분 집중 / 5분 휴식', p50: '50분 집중 / 10분 휴식', custom: '직접 시간 설정' }
const clampMin = (n: number) => Math.min(240, Math.max(1, Math.round(n) || 1))
const cfgFor = (p: PresetKey, cf: number, cr: number) =>
  p === 'custom' ? { focus: clampMin(cf), rest: clampMin(cr), mode: 'free' as const }
  : p === 'p25' ? { focus: 25, rest: 5, mode: 'pomodoro' as const }
  : { focus: 50, rest: 10, mode: 'pomodoro' as const }
const fmtClock = (sec: number) => `${pad(Math.floor(sec / 60))}:${pad(sec % 60)}`
const fmtHM = (sec: number) => {
  const h = Math.floor(sec / 3600)
  const m = Math.floor((sec % 3600) / 60)
  return h ? `${h}시간 ${m}분` : `${m}분`
}
/** 이번 주 월요일 날짜 (한국 날짜 기준, YYYY-MM-DD) */
const weekStartKey = (base: Date) => {
  const [y, m, d] = todayKey(base).split('-').map(Number)
  const dow = new Date(Date.UTC(y, m - 1, d)).getUTCDay()
  return new Date(Date.UTC(y, m - 1, d - ((dow + 6) % 7))).toISOString().slice(0, 10)
}

type FocusApi = {
  preset: PresetKey; customFocus: number; customRest: number
  timer: Timer; left: number; full: number; fresh: boolean; msg: string
  start: () => void; pause: () => void; reset: () => void
  choose: (p: PresetKey) => void; changeCustom: (kind: 'focus' | 'rest', v: number) => void
}
const FocusContext = createContext<FocusApi | null>(null)
const useFocusTimer = () => {
  const ctx = useContext(FocusContext)
  if (!ctx) throw new Error('useFocusTimer는 FocusTimerProvider 안에서만 사용할 수 있습니다.')
  return ctx
}

/** 타이머는 집중 페이지가 아니라 앱 전체에서 돈다. 다른 메뉴로 가도 시간이 계속 가고, 끝나면 기록도 저장된다 */
function FocusTimerProvider({ children }: { children: ReactNode }) {
  const { addFocus } = useData()
  const [preset, setPreset] = useState<PresetKey>('p25')
  const [customFocus, setCustomFocus] = useState(30)
  const [customRest, setCustomRest] = useState(5)
  const cfg = cfgFor(preset, customFocus, customRest)
  const [timer, setTimer] = useState<Timer>({ phase: 'focus', running: false, endAt: 0, remain: 25 * 60, startIso: '' })
  const [now, setNow] = useState(() => Date.now())
  const [msg, setMsg] = useState('')

  // 실행 중에만 0.5초마다 현재 시각을 갱신 (끝 시각 기준이라 탭을 바꿔도 시간이 맞다)
  useEffect(() => {
    if (!timer.running) return
    setNow(Date.now())
    const id = setInterval(() => setNow(Date.now()), 500)
    return () => clearInterval(id)
  }, [timer.running])

  // 시간이 다 되면: 집중이면 기록하고 휴식으로, 휴식이면 대기 상태로
  useEffect(() => {
    if (!timer.running || now < timer.endAt) return
    if (timer.phase === 'focus') {
      addFocus({
        startedAt: timer.startIso || new Date(timer.endAt - cfg.focus * 60000).toISOString(),
        durationSec: cfg.focus * 60,
        mode: cfg.mode,
      })
      setTimer({ phase: 'break', running: true, endAt: Date.now() + cfg.rest * 60000, remain: cfg.rest * 60, startIso: '' })
      setMsg('집중 완료! 기록에 저장했어요. 휴식을 시작합니다.')
    } else {
      setTimer({ phase: 'focus', running: false, endAt: 0, remain: cfg.focus * 60, startIso: '' })
      setMsg('휴식 끝! 다음 집중을 시작해 볼까요?')
    }
  })

  const left = timer.running ? Math.max(0, Math.ceil((timer.endAt - now) / 1000)) : timer.remain
  const full = (timer.phase === 'focus' ? cfg.focus : cfg.rest) * 60
  const fresh = !timer.running && timer.phase === 'focus' && !timer.startIso

  const start = () => {
    setMsg('')
    setTimer((s) => (s.running ? s : {
      ...s,
      running: true,
      endAt: Date.now() + s.remain * 1000,
      startIso: s.phase === 'focus' && !s.startIso ? new Date().toISOString() : s.startIso,
    }))
  }
  const pause = () => setTimer((s) => (s.running
    ? { ...s, running: false, endAt: 0, remain: Math.max(0, Math.ceil((s.endAt - Date.now()) / 1000)) }
    : s))
  const reset = () => {
    setMsg('초기화했습니다. 중간에 멈춘 집중은 기록되지 않습니다.')
    setTimer({ phase: 'focus', running: false, endAt: 0, remain: cfg.focus * 60, startIso: '' })
  }
  const choose = (p: PresetKey) => {
    setPreset(p)
    setMsg('')
    setTimer({ phase: 'focus', running: false, endAt: 0, remain: cfgFor(p, customFocus, customRest).focus * 60, startIso: '' })
  }
  const changeCustom = (kind: 'focus' | 'rest', v: number) => {
    const n = clampMin(v)
    const nextFocus = kind === 'focus' ? n : customFocus
    if (kind === 'focus') setCustomFocus(n)
    else setCustomRest(n)
    setTimer({ phase: 'focus', running: false, endAt: 0, remain: nextFocus * 60, startIso: '' })
  }

  const api: FocusApi = { preset, customFocus, customRest, timer, left, full, fresh, msg, start, pause, reset, choose, changeCustom }
  return <FocusContext.Provider value={api}>{children}</FocusContext.Provider>
}

function FocusPage() {
  const { focus } = useData()
  const { preset, customFocus, customRest, timer, left, full, fresh, msg, start, pause, reset, choose, changeCustom } = useFocusTimer()

  // 기록 집계: 한국 날짜 기준, 주는 월요일부터
  const todayStr = todayKey(new Date())
  const wk = weekStartKey(new Date())
  const sum = (list: FocusSession[]) => list.reduce((a, f) => a + f.durationSec, 0)
  const todayList = focus.filter((f) => kstDate(f.startedAt) === todayStr)
  const weekList = focus.filter((f) => {
    const k = kstDate(f.startedAt)
    return k >= wk && k <= todayStr
  })
  const recent = [...focus].sort((a, b) => b.startedAt.localeCompare(a.startedAt)).slice(0, 5)

  return (
    <>
      <h1 className="text-2xl font-bold">집중</h1>
      <div className="mt-5 grid gap-5 lg:grid-cols-2">
        <section className={card}>
          <h2 className="font-bold">집중 타이머</h2>
          <div className="mt-4 flex flex-col gap-2">
            {(Object.keys(PRESET_LABEL) as PresetKey[]).map((p) => (
              <button key={p} type="button" onClick={() => choose(p)} disabled={timer.running}
                className={`rounded-lg border px-3 py-2 text-left text-sm disabled:opacity-50 ${preset === p ? 'border-brand bg-brand/10 font-semibold text-brand' : 'border-ink/15'}`}>
                {PRESET_LABEL[p]}
              </button>
            ))}
          </div>
          {preset === 'custom' && (
            <div className="mt-3 flex gap-3 text-sm">
              <label className="flex-1">
                <span className="mb-1 block font-medium">집중 (분)</span>
                <input type="number" min={1} max={240} value={customFocus} disabled={timer.running}
                  onChange={(e) => changeCustom('focus', Number(e.target.value))} className={inputCls} />
              </label>
              <label className="flex-1">
                <span className="mb-1 block font-medium">휴식 (분)</span>
                <input type="number" min={1} max={240} value={customRest} disabled={timer.running}
                  onChange={(e) => changeCustom('rest', Number(e.target.value))} className={inputCls} />
              </label>
            </div>
          )}

          <div className="mt-6 text-center">
            <p className="text-sm opacity-70">
              {timer.phase === 'focus' ? '집중 시간' : '휴식 시간'}{timer.running ? '' : ' · 대기 중'}
            </p>
            <p className="mt-1 text-6xl font-bold tabular-nums">{fmtClock(left)}</p>
            <div className="mx-auto mt-4 h-2 max-w-xs overflow-hidden rounded-full bg-surface">
              <div className="h-full bg-brand transition-all" style={{ width: `${full ? (left / full) * 100 : 0}%` }} />
            </div>
          </div>

          <div className="mt-6 flex justify-center gap-2">
            {timer.running ? (
              <button type="button" onClick={pause} className="rounded-lg bg-brand px-5 py-2 font-semibold text-white">일시정지</button>
            ) : (
              <button type="button" onClick={start} className="rounded-lg bg-brand px-5 py-2 font-semibold text-white">
                {fresh ? '시작' : '재개'}
              </button>
            )}
            <button type="button" onClick={reset} className="rounded-lg border border-ink/15 px-5 py-2 font-semibold hover:border-brand">초기화</button>
          </div>
          {msg && <p role="status" className="mt-4 rounded-lg bg-ok/10 p-3 text-center text-sm text-ok">{msg}</p>}
        </section>

        <section className={card}>
          <h2 className="font-bold">집중 기록</h2>
          <ul className="mt-4 grid gap-3 sm:grid-cols-3">
            <li className="rounded-xl bg-surface p-4">
              <p className="text-xs opacity-70">오늘 집중한 시간</p>
              <p className="mt-1 text-xl font-bold tabular-nums">{fmtHM(sum(todayList))}</p>
            </li>
            <li className="rounded-xl bg-surface p-4">
              <p className="text-xs opacity-70">이번 주 총 공부 시간</p>
              <p className="mt-1 text-xl font-bold tabular-nums">{fmtHM(sum(weekList))}</p>
              <p className="mt-0.5 text-xs opacity-60">월요일부터 오늘까지</p>
            </li>
            <li className="rounded-xl bg-surface p-4">
              <p className="text-xs opacity-70">집중 횟수</p>
              <p className="mt-1 text-xl font-bold tabular-nums">{todayList.length}회</p>
              <p className="mt-0.5 text-xs opacity-60">이번 주 {weekList.length}회</p>
            </li>
          </ul>

          <h3 className="mt-6 text-sm font-semibold">최근 기록</h3>
          {recent.length === 0 ? (
            <p className="mt-2 text-sm opacity-70">아직 기록이 없습니다. 타이머를 한 번 끝내면 여기에 쌓입니다.</p>
          ) : (
            <ul className="mt-2 divide-y divide-ink/10 text-sm">
              {recent.map((f) => (
                <li key={f.id} className="flex justify-between py-2">
                  <span className="tabular-nums opacity-70">{kstDate(f.startedAt)}</span>
                  <span className="tabular-nums">{Math.round(f.durationSec / 60)}분 · {f.mode === 'pomodoro' ? '뽀모도로' : '직접 설정'}</span>
                </li>
              ))}
            </ul>
          )}
        </section>
      </div>
    </>
  )
}

/* ================= 학업 분석 (① 성적 · ② 공부 시간 · ③ 과제 달성률) ================= */

const TERM_RE = /^\d{4}-[12]$/
const avg = (xs: number[]) => (xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : null)
const termLabel = (t: string) => { const [y, s] = t.split('-'); return `${y}년 ${s}학기` }
const shiftKey = (key: string, n: number) => {
  const [y, m, d] = key.split('-').map(Number)
  return new Date(Date.UTC(y, m - 1, d + n)).toISOString().slice(0, 10)
}

function Kpi({ label, value, sub }: { label: string; value: string; sub?: string }) {
  return (
    <li className="rounded-[14px] border border-ink/10 bg-bg p-4">
      <p className="text-xs opacity-70">{label}</p>
      <p className="mt-1 text-xl font-bold tabular-nums">{value}</p>
      {sub && <p className="mt-0.5 text-xs opacity-60">{sub}</p>}
    </li>
  )
}

function AnalyticsPage() {
  const { grades, focus, assignments, addGrade, removeGrade } = useData()
  const [subject, setSubject] = useState('')
  const [term, setTerm] = useState('')
  const [score, setScore] = useState('')
  const [err, setErr] = useState('')
  const today = todayKey(new Date())

  // ① 성적
  const terms = Array.from(new Set(grades.map((g) => g.term))).sort()
  const termAvg = terms.map((t) => ({ term: t, avg: avg(grades.filter((g) => g.term === t).map((g) => g.score)) ?? 0 }))
  const latest = termAvg[termAvg.length - 1]
  const subjectRows = Array.from(new Set(grades.map((g) => g.subject))).map((name) => {
    const list = grades.filter((g) => g.subject === name)
    return { name, avg: avg(list.map((g) => g.score)) ?? 0, count: list.length }
  })
  const W = 320
  const H = 120
  const pts = termAvg.map((t, i) => ({
    ...t,
    x: termAvg.length > 1 ? (i / (termAvg.length - 1)) * (W - 40) + 20 : W / 2,
    y: H - (t.avg / 100) * (H - 20) - 10,
  }))

  const addG = (e: FormEvent) => {
    e.preventDefault()
    if (!subject.trim()) { setErr('과목 이름을 입력해 주세요.'); return }
    if (!TERM_RE.test(term)) { setErr('학기는 2026-1 형식으로 입력해 주세요. (끝 숫자: 1학기 1, 2학기 2)'); return }
    const s = Number(score)
    if (score === '' || Number.isNaN(s) || s < 0 || s > 100) { setErr('점수는 0~100 사이로 입력해 주세요.'); return }
    setErr('')
    addGrade({ subject: subject.trim(), term, score: s })
    setSubject('')
    setScore('')
  }

  // ② 주간 공부 시간 (최근 7일, 한국 날짜 기준, 집중 기록에서 집계)
  const week = Array.from({ length: 7 }, (_, i) => shiftKey(today, i - 6))
  const dayRows = week.map((k) => ({
    key: k,
    sec: focus.filter((f) => kstDate(f.startedAt) === k).reduce((a, f) => a + f.durationSec, 0),
  }))
  const weekSec = dayRows.reduce((a, d) => a + d.sec, 0)
  const maxSec = Math.max(3600, ...dayRows.map((d) => d.sec))

  // ③ 과제 달성률
  const total = assignments.length
  const doneList = assignments.filter((a) => a.status === 'done')
  const recorded = doneList.filter((a): a is Assignment & { completedAt: string } => Boolean(a.completedAt))
  const onTime = recorded.filter((a) => kstDate(a.completedAt) <= a.due)
  const undone = assignments.filter((a) => a.status !== 'done').sort((a, b) => a.due.localeCompare(b.due))
  const late = undone.filter((a) => a.due < today)
  const doneRate = total ? Math.round((doneList.length / total) * 100) : null
  const onTimeRate = recorded.length ? Math.round((onTime.length / recorded.length) * 100) : null

  const sortedGrades = [...grades].sort((a, b) => b.term.localeCompare(a.term) || a.subject.localeCompare(b.subject))

  return (
    <>
      <h1 className="text-2xl font-bold">학업 분석</h1>
      <p className="mt-1 text-sm opacity-70">성적, 공부 시간, 과제 달성률을 한눈에 확인하세요.</p>

      <ul className="mt-5 grid grid-cols-2 gap-3 lg:grid-cols-4">
        <Kpi label="최근 학기 평균" value={latest ? `${latest.avg.toFixed(1)}점` : '-'} sub={latest ? termLabel(latest.term) : '성적을 입력해 주세요'} />
        <Kpi label="과제 완료율" value={doneRate === null ? '-' : `${doneRate}%`} sub={`전체 ${total}개 중 ${doneList.length}개 완료`} />
        <Kpi label="이번 주 공부 시간" value={fmtHM(weekSec)} sub="최근 7일" />
        <Kpi label="제출 기한 준수율" value={onTimeRate === null ? '-' : `${onTimeRate}%`} sub={`완료 기록 ${recorded.length}건 기준`} />
      </ul>

      <section className={`mt-5 ${card}`}>
        <h2 className="font-bold">① 성적 분석</h2>
        <form onSubmit={addG} noValidate className="mt-3 flex flex-wrap items-end gap-2 text-sm">
          <label className="flex-1 min-w-32"><span className="mb-1 block font-medium">과목</span>
            <input value={subject} onChange={(e) => setSubject(e.target.value)} placeholder="예: 프로그래밍 기초" className={inputCls} /></label>
          <label className="w-28"><span className="mb-1 block font-medium">학기</span>
            <input value={term} onChange={(e) => setTerm(e.target.value)} placeholder="2026-1" className={inputCls} /></label>
          <label className="w-24"><span className="mb-1 block font-medium">점수</span>
            <input type="number" min={0} max={100} value={score} onChange={(e) => setScore(e.target.value)} className={inputCls} /></label>
          <button type="submit" className="rounded-lg bg-brand px-4 py-2 font-semibold text-white">성적 추가</button>
        </form>
        {err && <p role="alert" className="mt-3 rounded-lg bg-danger/10 p-2 text-sm text-danger">{err}</p>}

        {grades.length === 0 ? (
          <p className="mt-4 text-sm opacity-70">아직 입력한 성적이 없습니다. 과목·학기·점수를 입력하면 평균과 변화 그래프가 나타납니다.</p>
        ) : (
          <div className="mt-5 grid gap-5 md:grid-cols-2">
            <div>
              <h3 className="text-sm font-semibold">학기별 비교 (평균)</h3>
              <div className="mt-3 flex gap-4 px-2">
                {termAvg.map((t) => (
                  <div key={t.term} className="flex flex-1 flex-col items-center gap-1">
                    <span className="text-xs font-semibold tabular-nums">{t.avg.toFixed(1)}</span>
                    <div className="flex h-28 w-full items-end">
                      <div className="w-full max-w-16 mx-auto rounded-t-md bg-brand" style={{ height: `${t.avg}%` }} />
                    </div>
                    <span className="text-xs opacity-70">{termLabel(t.term)}</span>
                  </div>
                ))}
              </div>
            </div>
            <div>
              <h3 className="text-sm font-semibold">성적 변화</h3>
              {pts.length < 2 ? (
                <p className="mt-3 text-sm opacity-70">학기가 2개 이상 쌓이면 변화 그래프가 보입니다.</p>
              ) : (
                <svg viewBox={`0 0 ${W} ${H}`} className="mt-3 w-full text-brand" role="img" aria-label="학기별 평균 점수 변화">
                  <polyline fill="none" stroke="currentColor" strokeWidth="2" points={pts.map((p) => `${p.x},${p.y}`).join(' ')} />
                  {pts.map((p) => (
                    <g key={p.term}>
                      <circle cx={p.x} cy={p.y} r="4" fill="currentColor" />
                      <text x={p.x} y={p.y - 8} textAnchor="middle" fontSize="11" fill="currentColor">{p.avg.toFixed(1)}</text>
                    </g>
                  ))}
                </svg>
              )}
            </div>
          </div>
        )}

        {grades.length > 0 && (
          <div className="mt-5 grid gap-5 md:grid-cols-2">
            <div>
              <h3 className="text-sm font-semibold">과목별 평균</h3>
              <ul className="mt-2 divide-y divide-ink/10 text-sm">
                {subjectRows.map((s) => (
                  <li key={s.name} className="flex justify-between py-2">
                    <span>{s.name} <span className="opacity-60">({s.count}회)</span></span>
                    <b className="tabular-nums">{s.avg.toFixed(1)}점</b>
                  </li>
                ))}
              </ul>
            </div>
            <div>
              <h3 className="text-sm font-semibold">입력한 성적</h3>
              <ul className="mt-2 divide-y divide-ink/10 text-sm">
                {sortedGrades.map((g) => (
                  <li key={g.id} className="flex items-center gap-2 py-2">
                    <span className="w-20 shrink-0 tabular-nums opacity-70">{g.term}</span>
                    <span className="flex-1 truncate">{g.subject}</span>
                    <span className="tabular-nums font-semibold">{g.score}점</span>
                    <button type="button" onClick={() => removeGrade(g.id)} className="text-danger hover:underline">삭제</button>
                  </li>
                ))}
              </ul>
            </div>
          </div>
        )}
      </section>

      <section className={`mt-5 ${card}`}>
        <h2 className="font-bold">② 주간 공부 시간</h2>
        <div className="mt-4 flex gap-2 px-1">
          {dayRows.map((d) => (
            <div key={d.key} className="flex flex-1 flex-col items-center gap-1">
              <span className="h-4 text-[11px] tabular-nums opacity-70">{d.sec ? fmtHM(d.sec) : ''}</span>
              <div className="flex h-28 w-full items-end">
                <div className="w-full rounded-t-md bg-brand/70" style={{ height: `${(d.sec / maxSec) * 100}%` }} />
              </div>
              <span className="text-xs opacity-70">{WEEK[new Date(d.key + 'T00:00:00Z').getUTCDay()]}</span>
            </div>
          ))}
        </div>
        <p className="mt-3 text-xs opacity-60">집중 메뉴의 타이머 기록으로 계산합니다.</p>
      </section>

      <section className={`mt-5 ${card}`}>
        <h2 className="font-bold">③ 과제 달성률</h2>
        <ul className="mt-4 grid grid-cols-2 gap-3 sm:grid-cols-4">
          <Kpi label="전체 과제" value={`${total}개`} />
          <Kpi label="완료한 과제" value={`${doneList.length}개`} />
          <Kpi label="미완료 과제" value={`${undone.length}개`} sub={late.length ? `지연 ${late.length}개` : '지연 없음'} />
          <Kpi label="제출 기한 준수율" value={onTimeRate === null ? '-' : `${onTimeRate}%`} sub={`기한 내 ${onTime.length} / 완료 기록 ${recorded.length}건`} />
        </ul>
        {doneList.length > recorded.length && (
          <p className="mt-2 text-xs opacity-60">완료 시각이 기록되지 않은 {doneList.length - recorded.length}개 과제는 준수율 계산에서 제외했습니다.</p>
        )}
        <h3 className="mt-5 text-sm font-semibold">미완료 과제</h3>
        {undone.length === 0 ? (
          <p className="mt-2 text-sm opacity-70">미완료 과제가 없습니다.</p>
        ) : (
          <ul className="mt-2 divide-y divide-ink/10 text-sm">
            {undone.slice(0, 5).map((a) => (
              <li key={a.id} className="flex items-center gap-2 py-2">
                {a.due < today && <span className="rounded bg-danger/15 px-1.5 py-0.5 text-xs text-danger">지연</span>}
                <span className="flex-1 truncate">{a.title}{a.subject ? <span className="opacity-60"> · {a.subject}</span> : null}</span>
                <span className="tabular-nums opacity-70">마감 {a.due}</span>
              </li>
            ))}
          </ul>
        )}
      </section>
    </>
  )
}

/* ================= 팀 프로젝트 (① 관리 · ② 팀원 · ③ 업무 · ④ 팀 일정, Supabase 연결 시 사용) ================= */

type Proj = { id: string; ownerId: string; name: string; description: string; startOn: string; dueOn: string }
type Mem = { projectId: string; userId: string; role: string; duty: string; name: string }
type Task = { id: string; projectId: string; title: string; assigneeId: string; status: AsgStatus; dueOn: string }
type TeamEvent = { id: string; projectId: string; title: string; memo: string; kind: EventType; date: string }
type TeamData = { projects: Proj[]; members: Mem[]; tasks: Task[]; events: TeamEvent[] }
type ProjectValues = { name: string; description: string; startOn: string; dueOn: string }
type PanelProps = { sb: SupabaseClient; project: Proj; meId: string; act: (fn: () => Promise<unknown>) => Promise<void> }

const projectRow = (v: ProjectValues) => ({
  name: v.name,
  description: v.description || null,
  start_on: v.startOn || null,
  due_at: v.dueOn ? `${v.dueOn}T23:59:00+09:00` : null,
})
const NEXT_TASK_LABEL: Record<AsgStatus, string> = { todo: '진행 시작', doing: '완료 처리', done: '다시 할 일로' }
const nextTask = (s: AsgStatus): AsgStatus => (s === 'todo' ? 'doing' : s === 'doing' ? 'done' : 'todo')

async function loadTeam(sb: SupabaseClient): Promise<TeamData> {
  const [pr, mb, tk, ev] = await Promise.all([
    sb.from('projects').select('id, owner_id, name, description, start_on, due_at').order('created_at', { ascending: false }),
    sb.from('project_members').select('project_id, user_id, role, duty'),
    sb.from('project_tasks').select('id, project_id, assignee_id, title, status, due_at'),
    sb.from('events').select('id, project_id, title, memo, kind, day').not('project_id', 'is', null).order('day'),
  ])
  check(pr.error); check(mb.error); check(tk.error); check(ev.error)
  const memRows = (mb.data ?? []) as Row[]
  const ids = Array.from(new Set(memRows.map((r) => r.user_id as string)))
  const names = new Map<string, string>()
  if (ids.length) {
    const pf = await sb.from('profiles').select('id, display_name').in('id', ids)
    check(pf.error)
    for (const p of (pf.data ?? []) as Row[]) names.set(p.id, p.display_name || '이름 없음')
  }
  return {
    projects: ((pr.data ?? []) as Row[]).map((r) => ({
      id: r.id, ownerId: r.owner_id, name: r.name, description: r.description ?? '',
      startOn: r.start_on ?? '', dueOn: r.due_at ? kstDate(r.due_at) : '',
    })),
    members: memRows.map((r) => ({
      projectId: r.project_id, userId: r.user_id, role: r.role, duty: r.duty ?? '', name: names.get(r.user_id) ?? '이름 없음',
    })),
    tasks: ((tk.data ?? []) as Row[]).map((r) => ({
      id: r.id, projectId: r.project_id, title: r.title, assigneeId: r.assignee_id ?? '',
      status: r.status as AsgStatus, dueOn: r.due_at ? kstDate(r.due_at) : '',
    })),
    events: ((ev.data ?? []) as Row[]).map((r) => ({
      id: r.id, projectId: r.project_id, title: r.title, memo: r.memo ?? '', kind: r.kind as EventType, date: r.day,
    })),
  }
}

function ProjectsPage() {
  const { user } = useAuth()
  if (!supabase) {
    return (
      <>
        <h1 className="text-2xl font-bold">팀 프로젝트</h1>
        <p className="mt-4 text-sm opacity-70">팀 프로젝트는 Supabase에 연결된 상태에서만 사용할 수 있습니다. 로컬 모드에서는 팀원을 초대할 수 없습니다.</p>
      </>
    )
  }
  if (!user) return null
  return <TeamView sb={supabase} meId={user.id} />
}

function ProjectFields({ initial, onSave, onCancel }: { initial?: ProjectValues; onSave: (v: ProjectValues) => void; onCancel: () => void }) {
  const [v, setV] = useState<ProjectValues>(initial ?? { name: '', description: '', startOn: '', dueOn: '' })
  const [err, setErr] = useState('')
  const set = <K extends keyof ProjectValues>(k: K, val: string) => setV((s) => ({ ...s, [k]: val }))
  const submit = (e: FormEvent) => {
    e.preventDefault()
    if (!v.name.trim()) { setErr('프로젝트 이름을 입력해 주세요.'); return }
    if (v.startOn && v.dueOn && v.dueOn < v.startOn) { setErr('마감일은 시작일보다 뒤여야 합니다.'); return }
    setErr('')
    onSave({ ...v, name: v.name.trim(), description: v.description.trim() })
  }
  return (
    <form onSubmit={submit} noValidate className={`${card} grid gap-3 text-sm sm:grid-cols-2`}>
      <h2 className="font-bold sm:col-span-2">{initial ? '프로젝트 수정' : '새 프로젝트'}</h2>
      {err && <p role="alert" className="rounded-lg bg-danger/10 p-2 text-danger sm:col-span-2">{err}</p>}
      <label className="sm:col-span-2"><span className="mb-1 block font-medium">프로젝트 이름</span>
        <input value={v.name} onChange={(e) => set('name', e.target.value)} placeholder="예: 캡스톤 디자인 발표" className={inputCls} /></label>
      <label className="sm:col-span-2"><span className="mb-1 block font-medium">설명 (선택)</span>
        <textarea rows={2} value={v.description} onChange={(e) => set('description', e.target.value)} className={inputCls} /></label>
      <label><span className="mb-1 block font-medium">시작일</span>
        <input type="date" value={v.startOn} onChange={(e) => set('startOn', e.target.value)} className={inputCls} /></label>
      <label><span className="mb-1 block font-medium">마감일</span>
        <input type="date" value={v.dueOn} onChange={(e) => set('dueOn', e.target.value)} className={inputCls} /></label>
      <div className="flex gap-2 sm:col-span-2">
        <button type="button" onClick={onCancel} className="w-full rounded-lg border border-ink/15 py-2.5 font-semibold">취소</button>
        <button type="submit" className="w-full rounded-lg bg-brand py-2.5 font-semibold text-white">저장</button>
      </div>
    </form>
  )
}

function TeamView({ sb, meId }: { sb: SupabaseClient; meId: string }) {
  const [data, setData] = useState<TeamData>({ projects: [], members: [], tasks: [], events: [] })
  const [ready, setReady] = useState(false)
  const [selId, setSelId] = useState('')
  const [creating, setCreating] = useState(false)

  const refresh = useCallback(async () => {
    try { setData(await loadTeam(sb)) } catch (e) { alert(`불러오지 못했습니다.\n${(e as Error).message}`) }
    setReady(true)
  }, [sb])
  useEffect(() => { refresh() }, [refresh])

  /** 쓰기 작업 후 서버 상태를 다시 읽는다 (실패하면 이유를 알려 준다) */
  const act = async (fn: () => Promise<unknown>) => {
    try { await fn(); await refresh() } catch (e) { alert((e as Error).message) }
  }

  if (!ready) return <p className="text-sm opacity-70">불러오는 중…</p>

  const project = data.projects.find((p) => p.id === selId) ?? data.projects[0]
  const progressOf = (pid: string) => {
    const ts = data.tasks.filter((t) => t.projectId === pid)
    return ts.length ? Math.round((ts.filter((t) => t.status === 'done').length / ts.length) * 100) : 0
  }

  const createProject = (v: ProjectValues) => act(async () => {
    const r = await sb.from('projects').insert(projectRow(v)).select('id').single()
    check(r.error)
    if (r.data) setSelId(r.data.id)
    setCreating(false)
  })
  const saveProject = (v: ProjectValues) => act(async () => {
    if (!project) return
    check((await sb.from('projects').update(projectRow(v)).eq('id', project.id)).error)
  })
  const removeProject = () => {
    if (!project || !confirm(`'${project.name}' 프로젝트를 삭제할까요? 업무와 팀 일정도 함께 사라집니다.`)) return
    act(async () => {
      check((await sb.from('projects').delete().eq('id', project.id)).error)
      setSelId('')
    })
  }

  return (
    <>
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h1 className="text-2xl font-bold">팀 프로젝트</h1>
        <button type="button" onClick={() => setCreating((c) => !c)}
          className="rounded-lg bg-brand px-3 py-2 text-sm font-semibold text-white">{creating ? '닫기' : '새 프로젝트'}</button>
      </div>
      {creating && <div className="mt-4 max-w-2xl"><ProjectFields onSave={createProject} onCancel={() => setCreating(false)} /></div>}

      {!project ? (
        <p className="mt-6 rounded-[14px] border border-ink/10 bg-bg p-5 text-sm opacity-80">
          아직 프로젝트가 없습니다. '새 프로젝트'를 눌러 팀 프로젝트를 만들어 보세요.
        </p>
      ) : (() => {
        const pTasks = data.tasks.filter((t) => t.projectId === project.id)
        const pEvents = data.events.filter((e) => e.projectId === project.id)
        const pMembers = data.members.filter((m) => m.projectId === project.id)
        const progress = progressOf(project.id)
        const now = new Date()
        const alerts = [
          ...(project.dueOn ? [{ key: 'p', label: `${project.name} 프로젝트 마감`, date: project.dueOn, late: progress < 100 }] : []),
          ...pTasks.filter((t) => t.status !== 'done' && t.dueOn).map((t) => ({ key: t.id, label: `업무: ${t.title}`, date: t.dueOn, late: true })),
          ...pEvents.map((e) => ({ key: e.id, label: `${EVENT_TYPES[e.kind].label}: ${e.title}`, date: e.date, late: false })),
        ]
          .map((a) => ({ ...a, left: daysUntil(a.date, now) }))
          .filter((a) => (a.left >= 0 ? a.left <= 7 : a.late))
          .sort((a, b) => a.left - b.left)
        const isOwner = project.ownerId === meId
        const props = { sb, project, meId, act }

        return (
          <>
            <ul className="mt-5 flex flex-wrap gap-2">
              {data.projects.map((p) => (
                <li key={p.id}>
                  <button type="button" onClick={() => setSelId(p.id)}
                    className={`rounded-xl border px-3 py-2 text-left text-sm ${p.id === project.id ? 'border-brand bg-brand/10' : 'border-ink/15'}`}>
                    <b>{p.name}</b>
                    <span className="ml-2 tabular-nums opacity-70">{progressOf(p.id)}%</span>
                    {p.ownerId === meId && <span className="ml-2 text-xs text-brand">내가 팀장</span>}
                  </button>
                </li>
              ))}
            </ul>

            {alerts.length > 0 && (
              <section className="mt-5 rounded-[14px] border border-danger/30 bg-danger/5 p-4 text-sm">
                <h2 className="font-bold">마감일 알림</h2>
                <ul className="mt-2 space-y-1">
                  {alerts.map((a) => (
                    <li key={a.key} className="flex gap-3">
                      <b className={`w-20 shrink-0 tabular-nums ${a.left < 0 ? 'text-danger' : ''}`}>
                        {a.left < 0 ? `D+${-a.left} 지연` : a.left === 0 ? 'D-DAY' : `D-${a.left}`}
                      </b>
                      <span className="truncate">{a.label}</span>
                      <span className="ml-auto shrink-0 tabular-nums opacity-60">{a.date}</span>
                    </li>
                  ))}
                </ul>
              </section>
            )}

            <ProjectInfo project={project} progress={progress} isOwner={isOwner} onSave={saveProject} onDelete={removeProject} />
            <MembersPanel {...props} members={pMembers} tasks={pTasks} />
            <TasksPanel {...props} members={pMembers} tasks={pTasks} />
            <SchedulePanel {...props} events={pEvents} />
          </>
        )
      })()}
    </>
  )
}

function ProjectInfo({ project, progress, isOwner, onSave, onDelete }: {
  project: Proj; progress: number; isOwner: boolean; onSave: (v: ProjectValues) => Promise<void>; onDelete: () => void
}) {
  const [editing, setEditing] = useState(false)
  if (editing) {
    return (
      <div className="mt-5">
        <ProjectFields
          initial={{ name: project.name, description: project.description, startOn: project.startOn, dueOn: project.dueOn }}
          onSave={async (v) => { await onSave(v); setEditing(false) }}
          onCancel={() => setEditing(false)} />
      </div>
    )
  }
  const left = project.dueOn ? daysUntil(project.dueOn, new Date()) : null
  return (
    <section className={`mt-5 ${card}`}>
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0">
          <h2 className="font-bold">① 프로젝트 관리</h2>
          <p className="mt-2 text-lg font-bold">{project.name}</p>
          {project.description && <p className="mt-1 whitespace-pre-wrap text-sm opacity-80">{project.description}</p>}
          <p className="mt-2 text-sm tabular-nums opacity-70">
            {project.startOn || '시작일 미정'} ~ {project.dueOn || '마감일 미정'}
            {left !== null && (
              <span className={`ml-2 font-semibold ${left < 0 ? 'text-danger' : 'text-brand'}`}>
                {left < 0 ? `마감 ${-left}일 지남` : left === 0 ? '오늘 마감' : `D-${left}`}
              </span>
            )}
          </p>
        </div>
        {isOwner && (
          <div className="flex gap-3 text-sm">
            <button type="button" onClick={() => setEditing(true)} className="hover:underline">수정</button>
            <button type="button" onClick={onDelete} className="text-danger hover:underline">삭제</button>
          </div>
        )}
      </div>
      <div className="mt-4">
        <div className="flex justify-between text-sm"><span>진행률</span><b className="tabular-nums">{progress}%</b></div>
        <div className="mt-1.5 h-2.5 overflow-hidden rounded-full bg-surface">
          <div className="h-full bg-brand transition-all" style={{ width: `${progress}%` }} />
        </div>
        <p className="mt-1 text-xs opacity-60">완료한 업무의 비율로 자동 계산됩니다.</p>
      </div>
    </section>
  )
}

function DutyEditor({ value, canEdit, onSave }: { value: string; canEdit: boolean; onSave: (duty: string) => void }) {
  const [text, setText] = useState(value)
  if (!canEdit) return <p className="mt-1 text-xs"><span className="opacity-60">역할: </span>{value || '미지정'}</p>
  return (
    <form onSubmit={(e) => { e.preventDefault(); onSave(text) }} className="mt-1.5 flex gap-2 text-xs">
      <span className="self-center opacity-60">역할</span>
      <input value={text} onChange={(e) => setText(e.target.value)} placeholder="예: 자료 조사" className="min-w-0 flex-1 rounded border border-ink/15 bg-bg px-2 py-1" />
      <button type="submit" className="rounded border border-ink/15 px-2 py-1 hover:border-brand">저장</button>
    </form>
  )
}

function MembersPanel({ sb, project, meId, act, members, tasks }: PanelProps & { members: Mem[]; tasks: Task[] }) {
  const isOwner = project.ownerId === meId
  const [email, setEmail] = useState('')
  const [msg, setMsg] = useState('')
  const [err, setErr] = useState('')

  const invite = (e: FormEvent) => {
    e.preventDefault()
    if (!email.trim()) { setErr('초대할 이메일을 입력해 주세요.'); return }
    setErr('')
    act(async () => {
      const r = await sb.rpc('invite_team_member', { p_project: project.id, p_email: email.trim() })
      check(r.error)
      setMsg(`${r.data} 님을 팀원으로 추가했습니다.`)
      setEmail('')
    })
  }
  const removeMember = (m: Mem) => {
    const self = m.userId === meId
    if (!confirm(self ? '이 프로젝트에서 나갈까요?' : `${m.name} 님을 팀에서 내보낼까요?`)) return
    act(async () => {
      check((await sb.from('project_members').delete().eq('project_id', project.id).eq('user_id', m.userId)).error)
    })
  }
  const makeLeader = (m: Mem) => {
    if (!confirm(`${m.name} 님을 팀장으로 지정할까요? 지정하면 팀장 권한은 ${m.name} 님에게 넘어갑니다.`)) return
    act(async () => { check((await sb.rpc('set_team_leader', { p_project: project.id, p_user: m.userId })).error) })
  }
  const saveDuty = (m: Mem, duty: string) => act(async () => {
    check((await sb.from('project_members').update({ duty: duty.trim() || null }).eq('project_id', project.id).eq('user_id', m.userId)).error)
  })

  return (
    <section className={`mt-5 ${card}`}>
      <h2 className="font-bold">② 팀원 및 역할 분담</h2>

      {isOwner && (
        <>
          <form onSubmit={invite} noValidate className="mt-3 flex flex-wrap items-end gap-2 text-sm">
            <label className="min-w-48 flex-1"><span className="mb-1 block font-medium">팀원 초대 (이메일)</span>
              <input type="email" value={email} onChange={(e) => setEmail(e.target.value)} placeholder="팀원의 가입 이메일" className={inputCls} /></label>
            <button type="submit" className="rounded-lg bg-brand px-4 py-2 font-semibold text-white">초대</button>
          </form>
          {err && <p role="alert" className="mt-2 rounded-lg bg-danger/10 p-2 text-sm text-danger">{err}</p>}
          {msg && <p role="status" className="mt-2 rounded-lg bg-ok/10 p-2 text-sm text-ok">{msg}</p>}
          <p className="mt-1 text-xs opacity-60">초대할 사람이 먼저 회원가입을 해 두어야 합니다.</p>
        </>
      )}

      <ul className="mt-4 divide-y divide-ink/10 text-sm">
        {members.map((m) => {
          const mine = tasks.filter((t) => t.assigneeId === m.userId && t.status !== 'done')
          const self = m.userId === meId
          return (
            <li key={m.userId} className="py-3">
              <div className="flex flex-wrap items-center gap-2">
                <b>{m.name}</b>
                {m.role === 'owner' && <span className="rounded bg-brand/15 px-1.5 py-0.5 text-xs text-brand">팀장</span>}
                {self && <span className="text-xs opacity-60">(나)</span>}
                <span className="flex-1" />
                {isOwner && !self && (
                  <button type="button" onClick={() => makeLeader(m)} className="text-xs text-brand hover:underline">팀장 지정</button>
                )}
                {((isOwner && !self) || (self && !isOwner)) && (
                  <button type="button" onClick={() => removeMember(m)} className="text-xs text-danger hover:underline">
                    {self ? '나가기' : '내보내기'}
                  </button>
                )}
              </div>
              <p className="mt-1 text-xs opacity-80">담당 업무: {mine.length ? mine.map((t) => t.title).join(', ') : '없음'}</p>
              <DutyEditor key={`${m.userId}-${m.duty}`} value={m.duty} canEdit={isOwner && m.role !== 'owner'} onSave={(d) => saveDuty(m, d)} />
            </li>
          )
        })}
      </ul>
      {members.length === 0 && <p className="mt-3 text-sm opacity-70">아직 팀원이 없습니다.</p>}
    </section>
  )
}

function TasksPanel({ sb, project, meId, act, members, tasks }: PanelProps & { members: Mem[]; tasks: Task[] }) {
  const [title, setTitle] = useState('')
  const [assignee, setAssignee] = useState(meId)
  const [due, setDue] = useState('')
  const [err, setErr] = useState('')
  const now = new Date()

  const add = (e: FormEvent) => {
    e.preventDefault()
    if (!title.trim()) { setErr('업무 내용을 입력해 주세요.'); return }
    setErr('')
    act(async () => {
      check((await sb.from('project_tasks').insert({
        project_id: project.id,
        title: title.trim(),
        assignee_id: assignee || null,
        status: 'todo',
        due_at: due ? `${due}T23:59:00+09:00` : null,
      })).error)
      setTitle('')
      setDue('')
    })
  }
  const update = (id: string, patch: Record<string, unknown>) => act(async () => {
    check((await sb.from('project_tasks').update(patch).eq('id', id)).error)
  })
  const remove = (id: string) => act(async () => { check((await sb.from('project_tasks').delete().eq('id', id)).error) })

  return (
    <section className={`mt-5 ${card}`}>
      <h2 className="font-bold">③ 업무 진행 상황</h2>
      <form onSubmit={add} noValidate className="mt-3 flex flex-wrap items-end gap-2 text-sm">
        <label className="min-w-40 flex-1"><span className="mb-1 block font-medium">업무</span>
          <input value={title} onChange={(e) => setTitle(e.target.value)} placeholder="예: 발표 자료 제작" className={inputCls} /></label>
        <label><span className="mb-1 block font-medium">담당자</span>
          <select value={assignee} onChange={(e) => setAssignee(e.target.value)} className={inputCls}>
            <option value="">미지정</option>
            {members.map((m) => <option key={m.userId} value={m.userId}>{m.name}</option>)}
          </select></label>
        <label><span className="mb-1 block font-medium">마감일</span>
          <input type="date" value={due} onChange={(e) => setDue(e.target.value)} className={inputCls} /></label>
        <button type="submit" className="rounded-lg bg-brand px-4 py-2 font-semibold text-white">업무 추가</button>
      </form>
      {err && <p role="alert" className="mt-2 rounded-lg bg-danger/10 p-2 text-sm text-danger">{err}</p>}

      <div className="mt-4 grid gap-3 md:grid-cols-3">
        {(['todo', 'doing', 'done'] as AsgStatus[]).map((g) => {
          const list = tasks.filter((t) => t.status === g).sort((a, b) => (a.dueOn || '9999').localeCompare(b.dueOn || '9999'))
          return (
            <div key={g} className="rounded-xl bg-surface p-3">
              <h3 className="text-sm font-semibold">{ASG_STATUS[g].label} <span className="opacity-60">{list.length}</span></h3>
              <ul className="mt-2 space-y-2">
                {list.map((t) => {
                  const left = t.dueOn ? daysUntil(t.dueOn, now) : null
                  return (
                    <li key={t.id} className="rounded-lg bg-bg p-2.5 text-sm">
                      <p className="font-medium">{t.title}</p>
                      <div className="mt-1 flex flex-wrap items-center gap-2 text-xs">
                        <select value={t.assigneeId} onChange={(e) => update(t.id, { assignee_id: e.target.value || null })}
                          className="rounded border border-ink/15 bg-bg px-1 py-0.5">
                          <option value="">담당자 없음</option>
                          {members.map((m) => <option key={m.userId} value={m.userId}>{m.name}</option>)}
                        </select>
                        {left !== null && (
                          <span className={`tabular-nums ${left < 0 && g !== 'done' ? 'font-semibold text-danger' : 'opacity-80'}`}>
                            {left < 0 ? `D+${-left}` : left === 0 ? 'D-DAY' : `D-${left}`}
                          </span>
                        )}
                      </div>
                      <div className="mt-2 flex gap-3 text-xs">
                        <button type="button" onClick={() => update(t.id, { status: nextTask(t.status) })} className="text-brand hover:underline">{NEXT_TASK_LABEL[t.status]}</button>
                        <button type="button" onClick={() => remove(t.id)} className="text-danger hover:underline">삭제</button>
                      </div>
                    </li>
                  )
                })}
                {list.length === 0 && <li className="text-xs opacity-60">없음</li>}
              </ul>
            </div>
          )
        })}
      </div>
    </section>
  )
}

function SchedulePanel({ sb, project, act, events }: PanelProps & { events: TeamEvent[] }) {
  const [kind, setKind] = useState<EventType>('meeting')
  const [title, setTitle] = useState('')
  const [date, setDate] = useState('')
  const [memo, setMemo] = useState('')
  const [err, setErr] = useState('')
  const today = todayKey(new Date())

  const add = (e: FormEvent) => {
    e.preventDefault()
    if (!title.trim()) { setErr('일정 이름을 입력해 주세요.'); return }
    if (!date) { setErr('날짜를 선택해 주세요.'); return }
    setErr('')
    act(async () => {
      check((await sb.from('events').insert({
        project_id: project.id,
        title: title.trim(),
        memo: memo.trim() || null,
        kind,
        day: date,
        starts_at: dayStart(date),
        ends_at: dayStart(date),
      })).error)
      setTitle('')
      setMemo('')
    })
  }
  const remove = (id: string) => act(async () => { check((await sb.from('events').delete().eq('id', id)).error) })
  const sorted = [...events].sort((a, b) => a.date.localeCompare(b.date))

  return (
    <section className={`mt-5 ${card}`}>
      <h2 className="font-bold">④ 팀 일정 관리</h2>
      <form onSubmit={add} noValidate className="mt-3 grid gap-2 text-sm sm:grid-cols-2 md:grid-cols-[10rem_1fr_11rem_auto] md:items-end">
        <label><span className="mb-1 block font-medium">종류</span>
          <select value={kind} onChange={(e) => setKind(e.target.value as EventType)} className={inputCls}>
            {TEAM_KINDS.map((k) => <option key={k} value={k}>{EVENT_TYPES[k].label}</option>)}
          </select></label>
        <label><span className="mb-1 block font-medium">일정 이름</span>
          <input value={title} onChange={(e) => setTitle(e.target.value)} placeholder="예: 주간 회의" className={inputCls} /></label>
        <label><span className="mb-1 block font-medium">날짜</span>
          <input type="date" value={date} onChange={(e) => setDate(e.target.value)} className={inputCls} /></label>
        <button type="submit" className="rounded-lg bg-brand px-4 py-2 font-semibold text-white">추가</button>
        <label className="sm:col-span-2 md:col-span-4"><span className="mb-1 block font-medium">메모 (선택)</span>
          <input value={memo} onChange={(e) => setMemo(e.target.value)} className={inputCls} /></label>
      </form>
      {err && <p role="alert" className="mt-2 rounded-lg bg-danger/10 p-2 text-sm text-danger">{err}</p>}

      {sorted.length === 0 ? (
        <p className="mt-4 text-sm opacity-70">등록된 팀 일정이 없습니다. 회의, 발표, 중간 점검, 마감 날짜를 추가해 보세요.</p>
      ) : (
        <ul className="mt-4 divide-y divide-ink/10 text-sm">
          {sorted.map((e) => {
            const left = daysUntil(e.date, new Date())
            const past = e.date < today
            return (
              <li key={e.id} className={`flex items-center gap-3 py-2 ${past ? 'opacity-50' : ''}`}>
                <span className="w-24 shrink-0 tabular-nums opacity-70">{e.date}</span>
                <span className={`rounded px-1.5 py-0.5 text-xs ${EVENT_TYPES[e.kind].cls}`}>{EVENT_TYPES[e.kind].label}</span>
                <span className="min-w-0 flex-1 truncate">{e.title}{e.memo ? <span className="opacity-60"> · {e.memo}</span> : null}</span>
                {!past && <span className="shrink-0 tabular-nums text-brand">{left === 0 ? 'D-DAY' : `D-${left}`}</span>}
                <button type="button" onClick={() => remove(e.id)} className="shrink-0 text-danger hover:underline">삭제</button>
              </li>
            )
          })}
        </ul>
      )}
    </section>
  )
}

/* ================= 자료 보관함 (업로드 · 폴더 · 검색 · 즐겨찾기 · 휴지통, Supabase 연결 시 사용) ================= */

type FileKind = 'pdf' | 'ppt' | 'word' | 'image' | 'etc'
type FileRow = {
  id: string; name: string; path: string; size: number; mime: string; kind: FileKind
  folderId: string; projectId: string; fav: boolean; important: boolean
  lastOpened: string; deletedAt: string; createdAt: string
}
type FolderRow = { id: string; name: string; kind: 'subject' | 'semester' | 'personal'; term: string }
type ProjRef = { id: string; name: string }
type ViewKey = 'all' | 'recent' | 'fav' | 'important' | 'opened' | 'trash'
type Nav = { type: 'view'; key: ViewKey } | { type: 'folder'; id: string } | { type: 'project'; id: string }

const MAX_UPLOAD = 50 * 1024 * 1024
const FILE_KIND_LABEL: Record<FileKind, string> = { pdf: 'PDF', ppt: 'PPT', word: 'Word', image: '이미지', etc: '기타' }
const FILE_KIND_CLS: Record<FileKind, string> = {
  pdf: 'bg-rose-100 text-rose-700', ppt: 'bg-orange-100 text-orange-800', word: 'bg-sky-100 text-sky-800',
  image: 'bg-emerald-100 text-emerald-800', etc: 'bg-ink/10 text-ink',
}
const VIEWS: { key: ViewKey; label: string }[] = [
  { key: 'all', label: '전체 자료' }, { key: 'recent', label: '최근 업로드' }, { key: 'fav', label: '즐겨찾기' },
  { key: 'important', label: '중요 자료' }, { key: 'opened', label: '최근 열어본 파일' }, { key: 'trash', label: '휴지통' },
]
const FOLDER_GROUP: Record<FolderRow['kind'], string> = { subject: '과목별 폴더', semester: '학기별 폴더', personal: '개인 자료 폴더' }

/** 확장자로 종류를 나눈다 */
const kindOf = (name: string): FileKind => {
  const ext = name.includes('.') ? name.split('.').pop()!.toLowerCase() : ''
  if (ext === 'pdf') return 'pdf'
  if (['ppt', 'pptx'].includes(ext)) return 'ppt'
  if (['doc', 'docx'].includes(ext)) return 'word'
  if (['jpg', 'jpeg', 'png', 'gif', 'webp', 'bmp'].includes(ext)) return 'image'
  return 'etc'
}
const fmtBytes = (n: number) => (n >= 1024 * 1024 ? `${(n / 1024 / 1024).toFixed(1)}MB` : n >= 1024 ? `${Math.round(n / 1024)}KB` : `${n}B`)
const folderLabel = (f: FolderRow) => (f.kind === 'semester' ? `${termLabel(f.term)} · ${f.name}` : f.name)
const navCls = (on: boolean) => `flex w-full items-center justify-between gap-2 rounded-lg px-3 py-1.5 text-left ${on ? 'bg-brand/10 font-semibold text-brand' : 'hover:bg-surface'}`

async function loadFiles(sb: SupabaseClient) {
  const [f, fo, pr] = await Promise.all([
    sb.from('files').select('id, name, storage_path, size_bytes, mime_type, folder_id, project_id, is_favorite, is_important, last_opened_at, deleted_at, created_at')
      .order('created_at', { ascending: false }).limit(1000),
    sb.from('folders').select('id, name, kind, term').order('name'),
    sb.from('projects').select('id, name').order('name'),
  ])
  check(f.error); check(fo.error); check(pr.error)
  return {
    files: ((f.data ?? []) as Row[]).map((r): FileRow => ({
      id: r.id, name: r.name, path: r.storage_path, size: Number(r.size_bytes ?? 0), mime: r.mime_type ?? '', kind: kindOf(r.name),
      folderId: r.folder_id ?? '', projectId: r.project_id ?? '', fav: r.is_favorite, important: r.is_important,
      lastOpened: r.last_opened_at ?? '', deletedAt: r.deleted_at ?? '', createdAt: r.created_at,
    })),
    folders: ((fo.data ?? []) as Row[]).map((r): FolderRow => ({ id: r.id, name: r.name, kind: r.kind, term: r.term ?? '' })),
    projects: (pr.data ?? []) as ProjRef[],
  }
}

function FilesPage() {
  const { user } = useAuth()
  if (!supabase) {
    return (
      <>
        <h1 className="text-2xl font-bold">자료 보관함</h1>
        <p className="mt-4 text-sm opacity-70">자료 보관함은 Supabase에 연결된 상태에서만 사용할 수 있습니다. 파일은 서버 저장소에 올라갑니다.</p>
      </>
    )
  }
  if (!user) return null
  return <FilesView sb={supabase} meId={user.id} />
}

function FilesView({ sb, meId }: { sb: SupabaseClient; meId: string }) {
  const [data, setData] = useState<{ files: FileRow[]; folders: FolderRow[]; projects: ProjRef[] }>({ files: [], folders: [], projects: [] })
  const [ready, setReady] = useState(false)
  const [nav, setNav] = useState<Nav>({ type: 'view', key: 'all' })
  const [q, setQ] = useState('')
  const [kind, setKind] = useState<'all' | FileKind>('all')
  const [target, setTarget] = useState('none')
  const [busy, setBusy] = useState('')
  const [preview, setPreview] = useState<{ file: FileRow; url: string } | null>(null)
  const [fName, setFName] = useState('')
  const [fKind, setFKind] = useState<FolderRow['kind']>('subject')
  const [fTerm, setFTerm] = useState('')
  const [fErr, setFErr] = useState('')

  const refresh = useCallback(async () => {
    try { setData(await loadFiles(sb)) } catch (e) { alert(`불러오지 못했습니다.\n${(e as Error).message}`) }
    setReady(true)
  }, [sb])
  useEffect(() => { refresh() }, [refresh])

  const act = async (fn: () => Promise<unknown>) => {
    try { await fn(); await refresh() } catch (e) { alert((e as Error).message) }
  }

  if (!ready) return <p className="text-sm opacity-70">불러오는 중…</p>

  const { files, folders, projects } = data
  const live = files.filter((f) => !f.deletedAt)
  const trashed = files.filter((f) => f.deletedAt)
  const folderName = (id: string) => folders.find((f) => f.id === id)?.name ?? ''
  const locationOf = (f: FileRow) => {
    if (f.projectId) return projects.find((p) => p.id === f.projectId)?.name ?? '팀 프로젝트'
    return f.folderId ? folderName(f.folderId) || '미분류' : '미분류'
  }

  // 목록: 선택한 보기(전체·즐겨찾기 등) 또는 폴더·팀 프로젝트 안의 파일, 그다음 검색과 종류 필터
  let list = nav.type === 'view' && nav.key === 'trash' ? trashed : live
  if (nav.type === 'folder') list = list.filter((f) => f.folderId === nav.id)
  if (nav.type === 'project') list = list.filter((f) => f.projectId === nav.id)
  if (nav.type === 'view') {
    if (nav.key === 'fav') list = list.filter((f) => f.fav)
    if (nav.key === 'important') list = list.filter((f) => f.important)
    if (nav.key === 'opened') list = list.filter((f) => f.lastOpened).sort((a, b) => b.lastOpened.localeCompare(a.lastOpened))
    if (nav.key === 'recent') list = list.slice(0, 10)
    if (nav.key === 'trash') list = [...list].sort((a, b) => b.deletedAt.localeCompare(a.deletedAt))
  }
  if (q.trim()) { const k = q.trim().toLowerCase(); list = list.filter((f) => f.name.toLowerCase().includes(k)) }
  if (kind !== 'all') list = list.filter((f) => f.kind === kind)

  const viewCount = (key: ViewKey) => {
    if (key === 'trash') return trashed.length
    if (key === 'fav') return live.filter((f) => f.fav).length
    if (key === 'important') return live.filter((f) => f.important).length
    if (key === 'opened') return live.filter((f) => f.lastOpened).length
    return live.length
  }
  const scopeTitle = nav.type === 'view' ? VIEWS.find((v) => v.key === nav.key)?.label ?? ''
    : nav.type === 'folder' ? folders.find((f) => f.id === nav.id)?.name ?? ''
    : projects.find((p) => p.id === nav.id)?.name ?? ''

  // ① 업로드
  const upload = async (picked: File[]) => {
    if (picked.length === 0) return
    const tooBig = picked.filter((f) => f.size > MAX_UPLOAD)
    if (tooBig.length) alert(`50MB를 넘는 파일은 올릴 수 없습니다: ${tooBig.map((f) => f.name).join(', ')}`)
    const ok = picked.filter((f) => f.size <= MAX_UPLOAD)
    const folderId = target.startsWith('f:') ? target.slice(2) : null
    const projectId = target.startsWith('p:') ? target.slice(2) : null
    for (let i = 0; i < ok.length; i++) {
      const file = ok[i]
      setBusy(`업로드 중 ${i + 1}/${ok.length}: ${file.name}`)
      try {
        // 저장소 경로는 영문·숫자만 쓰고, 원래 이름은 데이터베이스에 따로 기록한다
        const ext = file.name.includes('.') ? file.name.split('.').pop()!.toLowerCase().replace(/[^a-z0-9]/g, '') : ''
        const path = `${projectId ? `projects/${projectId}` : `users/${meId}`}/${crypto.randomUUID()}${ext ? `.${ext}` : ''}`
        check((await sb.storage.from('files').upload(path, file, { contentType: file.type || undefined })).error)
        check((await sb.from('files').insert({
          name: file.name, storage_path: path, size_bytes: file.size, mime_type: file.type || null,
          folder_id: folderId, project_id: projectId,
        })).error)
      } catch (e) {
        alert(`'${file.name}' 업로드에 실패했습니다.\n${(e as Error).message}`)
      }
    }
    setBusy('')
    refresh()
  }

  // ② 폴더
  const addFolder = (e: FormEvent) => {
    e.preventDefault()
    if (!fName.trim()) { setFErr('폴더 이름을 입력해 주세요.'); return }
    if (fKind === 'semester' && !TERM_RE.test(fTerm)) { setFErr('학기는 2026-1 형식으로 입력해 주세요.'); return }
    setFErr('')
    act(async () => {
      check((await sb.from('folders').insert({ name: fName.trim(), kind: fKind, term: fKind === 'semester' ? fTerm : null })).error)
      setFName(''); setFTerm('')
    })
  }
  const removeFolder = (f: FolderRow) => {
    if (!confirm(`'${folderLabel(f)}' 폴더를 삭제할까요? 안의 파일은 미분류로 옮겨집니다.`)) return
    act(async () => {
      check((await sb.from('folders').delete().eq('id', f.id)).error)
      if (nav.type === 'folder' && nav.id === f.id) setNav({ type: 'view', key: 'all' })
    })
  }

  // ④ 상태 바꾸기 · 열기 · 휴지통
  const patch = (id: string, p: Record<string, unknown>) => act(async () => { check((await sb.from('files').update(p).eq('id', id)).error) })
  const signedUrl = async (f: FileRow, download: boolean) => {
    const r = await sb.storage.from('files').createSignedUrl(f.path, 600, download ? { download: f.name } : undefined)
    check(r.error)
    await sb.from('files').update({ last_opened_at: new Date().toISOString() }).eq('id', f.id)
    return r.data?.signedUrl ?? ''
  }
  const openPreview = (f: FileRow) => act(async () => {
    const url = await signedUrl(f, false)
    setPreview({ file: f, url })
  })
  const download = (f: FileRow) => act(async () => {
    const url = await signedUrl(f, true)
    const a = document.createElement('a')
    a.href = url
    a.download = f.name
    a.click()
  })
  const purge = (f: FileRow) => {
    if (!confirm(`'${f.name}'을(를) 영구 삭제할까요? 삭제하면 되돌릴 수 없습니다.`)) return
    act(async () => {
      check((await sb.storage.from('files').remove([f.path])).error)
      check((await sb.from('files').delete().eq('id', f.id)).error)
    })
  }

  return (
    <>
      <h1 className="text-2xl font-bold">자료 보관함</h1>
      <p className="mt-1 text-sm opacity-70">강의 자료와 과제 파일을 한곳에 모아 두세요. PDF, PPT, Word, 이미지를 올릴 수 있습니다.</p>

      <section className={`mt-5 ${card}`}>
        <h2 className="font-bold">① 파일 보관</h2>
        <div className="mt-3 flex flex-wrap items-end gap-3 text-sm">
          <label className="min-w-56"><span className="mb-1 block font-medium">저장 위치</span>
            <select value={target} onChange={(e) => setTarget(e.target.value)} className={inputCls}>
              <option value="none">개인 자료 (미분류)</option>
              <optgroup label="폴더">
                {folders.map((f) => <option key={f.id} value={`f:${f.id}`}>{folderLabel(f)}</option>)}
              </optgroup>
              <optgroup label="팀 프로젝트">
                {projects.map((p) => <option key={p.id} value={`p:${p.id}`}>{p.name}</option>)}
              </optgroup>
            </select></label>
          <label className="cursor-pointer rounded-lg bg-brand px-4 py-2 font-semibold text-white">
            파일 선택
            <input type="file" multiple className="hidden" onChange={(e) => {
              const picked = Array.from(e.target.files ?? [])
              e.target.value = ''
              upload(picked)
            }} />
          </label>
          {busy && <span className="text-sm opacity-70">{busy}</span>}
        </div>
        <p className="mt-2 text-xs opacity-60">한 파일당 최대 50MB. 여러 파일을 한 번에 고를 수 있습니다.</p>
      </section>

      <div className="mt-5 grid gap-5 lg:grid-cols-[16rem_1fr]">
        <aside className="space-y-5 text-sm">
          <section className={card}>
            <h2 className="font-bold">④ 중요 자료 관리</h2>
            <ul className="mt-3 space-y-1">
              {VIEWS.map((v) => (
                <li key={v.key}>
                  <button type="button" onClick={() => setNav({ type: 'view', key: v.key })} className={navCls(nav.type === 'view' && nav.key === v.key)}>
                    <span>{v.label}</span><span className="tabular-nums opacity-60">{viewCount(v.key)}</span>
                  </button>
                </li>
              ))}
            </ul>
          </section>

          <section className={card}>
            <h2 className="font-bold">② 폴더 관리</h2>
            {(['subject', 'semester', 'personal'] as const).map((k) => (
              <div key={k} className="mt-3">
                <h3 className="text-xs font-semibold opacity-70">{FOLDER_GROUP[k]}</h3>
                <ul className="mt-1 space-y-1">
                  {folders.filter((f) => f.kind === k).map((f) => (
                    <li key={f.id} className="flex items-center gap-1">
                      <button type="button" onClick={() => setNav({ type: 'folder', id: f.id })}
                        className={`${navCls(nav.type === 'folder' && nav.id === f.id)} min-w-0`}>
                        <span className="truncate">{folderLabel(f)}</span>
                        <span className="shrink-0 tabular-nums opacity-60">{live.filter((x) => x.folderId === f.id).length}</span>
                      </button>
                      <button type="button" onClick={() => removeFolder(f)} className="shrink-0 text-xs text-danger hover:underline">삭제</button>
                    </li>
                  ))}
                  {folders.filter((f) => f.kind === k).length === 0 && <li className="px-3 text-xs opacity-50">없음</li>}
                </ul>
              </div>
            ))}
            <div className="mt-3">
              <h3 className="text-xs font-semibold opacity-70">팀 프로젝트 폴더</h3>
              <ul className="mt-1 space-y-1">
                {projects.map((p) => (
                  <li key={p.id}>
                    <button type="button" onClick={() => setNav({ type: 'project', id: p.id })} className={navCls(nav.type === 'project' && nav.id === p.id)}>
                      <span className="truncate">{p.name}</span>
                      <span className="shrink-0 tabular-nums opacity-60">{live.filter((x) => x.projectId === p.id).length}</span>
                    </button>
                  </li>
                ))}
                {projects.length === 0 && <li className="px-3 text-xs opacity-50">참여 중인 팀 프로젝트가 없습니다</li>}
              </ul>
            </div>

            <form onSubmit={addFolder} noValidate className="mt-4 space-y-2 border-t border-ink/10 pt-3">
              <p className="text-xs font-semibold opacity-70">새 폴더</p>
              <select value={fKind} onChange={(e) => setFKind(e.target.value as FolderRow['kind'])} className={inputCls}>
                <option value="subject">과목별</option>
                <option value="semester">학기별</option>
                <option value="personal">개인 자료</option>
              </select>
              <input value={fName} onChange={(e) => setFName(e.target.value)}
                placeholder={fKind === 'subject' ? '예: 프로그래밍 기초' : fKind === 'semester' ? '예: 1학년' : '예: 시험 대비'} className={inputCls} />
              {fKind === 'semester' && (
                <input value={fTerm} onChange={(e) => setFTerm(e.target.value)} placeholder="학기 2026-1" className={inputCls} />
              )}
              {fErr && <p role="alert" className="text-xs text-danger">{fErr}</p>}
              <button type="submit" className="w-full rounded-lg border border-ink/15 py-2 font-semibold hover:border-brand">폴더 만들기</button>
            </form>
          </section>
        </aside>

        <div>
          <section className={card}>
            <h2 className="font-bold">③ 파일 검색</h2>
            <div className="mt-3 flex flex-wrap items-center gap-2 text-sm">
              <input type="search" value={q} onChange={(e) => setQ(e.target.value)} placeholder="파일명으로 검색" className={`${inputCls} max-w-xs`} />
              {(['all', 'pdf', 'ppt', 'word', 'image', 'etc'] as const).map((k) => (
                <button key={k} type="button" onClick={() => setKind(k)}
                  className={`rounded-full border px-3 py-1 ${kind === k ? 'border-brand bg-brand/10 font-semibold text-brand' : 'border-ink/15'}`}>
                  {k === 'all' ? '전체' : FILE_KIND_LABEL[k]}
                </button>
              ))}
            </div>
          </section>

          <section className={`mt-5 ${card}`}>
            <div className="flex items-baseline justify-between">
              <h2 className="font-bold">{scopeTitle}</h2>
              <span className="text-sm opacity-60">{list.length}개</span>
            </div>
            {list.length === 0 ? (
              <p className="mt-4 text-sm opacity-70">
                {live.length + trashed.length === 0 ? '아직 올린 파일이 없습니다. 위의 ① 파일 보관에서 파일을 선택해 올려 보세요.' : '조건에 맞는 파일이 없습니다.'}
              </p>
            ) : (
              <ul className="mt-2 divide-y divide-ink/10 text-sm">
                {list.map((f) => (
                  <li key={f.id} className="flex flex-wrap items-center gap-3 py-3">
                    <span className={`rounded px-1.5 py-0.5 text-xs ${FILE_KIND_CLS[f.kind]}`}>{FILE_KIND_LABEL[f.kind]}</span>
                    <div className="min-w-0 flex-1">
                      <p className="flex items-center gap-2">
                        {f.important && <span className="rounded bg-danger/15 px-1.5 text-xs text-danger">중요</span>}
                        <button type="button" onClick={() => openPreview(f)} disabled={Boolean(f.deletedAt)}
                          className="min-w-0 truncate text-left font-medium hover:underline disabled:no-underline">{f.name}</button>
                      </p>
                      <p className="mt-0.5 text-xs opacity-60 tabular-nums">
                        {fmtBytes(f.size)} · {kstDate(f.createdAt)} · {locationOf(f)}
                        {f.lastOpened && ` · 열어본 ${kstDate(f.lastOpened)}`}
                        {f.deletedAt && ` · 삭제 ${kstDate(f.deletedAt)}`}
                      </p>
                    </div>
                    {f.deletedAt ? (
                      <div className="flex gap-3">
                        <button type="button" onClick={() => patch(f.id, { deleted_at: null })} className="text-brand hover:underline">복구</button>
                        <button type="button" onClick={() => purge(f)} className="text-danger hover:underline">영구 삭제</button>
                      </div>
                    ) : (
                      <div className="flex flex-wrap items-center gap-3">
                        <button type="button" onClick={() => patch(f.id, { is_favorite: !f.fav })}
                          className={f.fav ? 'text-amber-500' : 'hover:text-amber-500'}>{f.fav ? '★ 즐겨찾기' : '☆ 즐겨찾기'}</button>
                        <button type="button" onClick={() => patch(f.id, { is_important: !f.important })}
                          className="hover:underline">{f.important ? '중요 해제' : '중요 표시'}</button>
                        {!f.projectId && (
                          <select value={f.folderId} onChange={(e) => patch(f.id, { folder_id: e.target.value || null })}
                            className="rounded border border-ink/15 bg-bg px-1 py-0.5 text-xs">
                            <option value="">미분류</option>
                            {folders.map((x) => <option key={x.id} value={x.id}>{folderLabel(x)}</option>)}
                          </select>
                        )}
                        <button type="button" onClick={() => download(f)} className="text-brand hover:underline">다운로드</button>
                        <button type="button" onClick={() => patch(f.id, { deleted_at: new Date().toISOString() })} className="text-danger hover:underline">휴지통</button>
                      </div>
                    )}
                  </li>
                ))}
              </ul>
            )}
          </section>
        </div>
      </div>

      {preview && (
        <div className="fixed inset-0 z-20 flex flex-col gap-2 bg-ink/60 p-4" role="dialog" aria-modal="true">
          <div className="mx-auto flex w-full max-w-4xl items-center justify-between gap-3 rounded-[14px] bg-bg px-4 py-3">
            <b className="min-w-0 truncate">{preview.file.name}</b>
            <div className="flex shrink-0 gap-4 text-sm">
              <button type="button" onClick={() => download(preview.file)} className="text-brand hover:underline">다운로드</button>
              <button type="button" onClick={() => setPreview(null)} className="hover:underline">닫기</button>
            </div>
          </div>
          <div className="mx-auto flex w-full max-w-4xl flex-1 items-center justify-center overflow-auto rounded-[14px] bg-bg">
            {preview.file.kind === 'image' ? (
              <img src={preview.url} alt={preview.file.name} className="max-h-full max-w-full object-contain" />
            ) : preview.file.kind === 'pdf' ? (
              <iframe src={preview.url} title={preview.file.name} className="h-[75vh] w-full" />
            ) : (
              <div className="p-6 text-center text-sm">
                <p>{FILE_KIND_LABEL[preview.file.kind]} 파일은 브라우저에서 바로 미리 볼 수 없습니다.</p>
                <p className="mt-1 opacity-70">다운로드해서 프로그램으로 열어 주세요.</p>
              </div>
            )}
          </div>
        </div>
      )}
    </>
  )
}

/* ================= 생활비 (수입·지출, 소비 분석, 월 예산, 저축 목표, Supabase 연결 시 사용) ================= */

type TxKind = 'income' | 'expense'
type Tx = { id: string; kind: TxKind; amount: number; category: string; memo: string; date: string }
type TxValues = { kind: TxKind; amount: number; category: string; memo: string; date: string }
type SavingEntry = { id: string; amount: number; date: string; memo: string }
type SavingGoal = { id: string; name: string; target: number; entries: SavingEntry[] }

const EXPENSE_CATS = ['식비', '교통비', '쇼핑', '여가', '생활용품', '통신', '기타']
const INCOME_CATS = ['용돈', '아르바이트', '장학금', '기타']
const won = (n: number) => `${Math.round(n).toLocaleString('ko-KR')}원`
const sumTx = (xs: Tx[]) => xs.reduce((a, t) => a + t.amount, 0)
const shiftYm = (ym: string, d: number) => {
  const [y, m] = ym.split('-').map(Number)
  const dt = new Date(Date.UTC(y, m - 1 + d, 1))
  return `${dt.getUTCFullYear()}-${pad(dt.getUTCMonth() + 1)}`
}
const ymLabel = (ym: string) => { const [y, m] = ym.split('-'); return `${y}년 ${Number(m)}월` }

async function loadMoney(sb: SupabaseClient, meId: string) {
  const [tx, st, gl, en] = await Promise.all([
    sb.from('expenses').select('id, kind, amount, category, memo, spent_on').order('spent_on', { ascending: false }).limit(2000),
    sb.from('user_settings').select('monthly_budget').eq('user_id', meId).maybeSingle(),
    sb.from('savings_goals').select('id, name, target_amount').order('created_at'),
    sb.from('savings_entries').select('id, goal_id, amount, saved_on, memo').order('saved_on', { ascending: false }),
  ])
  check(tx.error); check(st.error); check(gl.error); check(en.error)
  const entries = (en.data ?? []) as Row[]
  return {
    txs: ((tx.data ?? []) as Row[]).map((r): Tx => ({
      id: r.id, kind: r.kind, amount: Number(r.amount), category: r.category, memo: r.memo ?? '', date: r.spent_on,
    })),
    budget: Number((st.data as Row | null)?.monthly_budget ?? 0),
    goals: ((gl.data ?? []) as Row[]).map((g): SavingGoal => ({
      id: g.id, name: g.name, target: Number(g.target_amount),
      entries: entries.filter((e) => e.goal_id === g.id).map((e): SavingEntry => ({
        id: e.id, amount: Number(e.amount), date: e.saved_on, memo: e.memo ?? '',
      })),
    })),
  }
}

function ExpensesPage() {
  const { user } = useAuth()
  if (!supabase) {
    return (
      <>
        <h1 className="text-2xl font-bold">생활비</h1>
        <p className="mt-4 text-sm opacity-70">생활비 기록은 Supabase에 연결된 상태에서만 저장됩니다. 로컬 모드에서는 사용할 수 없습니다.</p>
      </>
    )
  }
  if (!user) return null
  return <ExpensesView sb={supabase} meId={user.id} />
}

function TxForm({ initial, onSave, onCancel }: { initial?: Tx; onSave: (v: TxValues) => void; onCancel?: () => void }) {
  const [kind, setKind] = useState<TxKind>(initial?.kind ?? 'expense')
  const [amount, setAmount] = useState(initial ? String(initial.amount) : '')
  const [category, setCategory] = useState(initial?.category ?? '')
  const [memo, setMemo] = useState(initial?.memo ?? '')
  const [date, setDate] = useState(initial?.date ?? todayKey(new Date()))
  const [err, setErr] = useState('')
  const cats = kind === 'income' ? INCOME_CATS : EXPENSE_CATS
  const cat = cats.includes(category) ? category : cats[0]

  const submit = (e: FormEvent) => {
    e.preventDefault()
    const n = Number(amount.replace(/,/g, ''))
    if (!Number.isInteger(n) || n <= 0) { setErr('금액은 1원 이상의 숫자로 입력해 주세요.'); return }
    if (!date) { setErr('날짜를 선택해 주세요.'); return }
    setErr('')
    onSave({ kind, amount: n, category: cat, memo: memo.trim(), date })
    if (!initial) { setAmount(''); setMemo('') }
  }

  return (
    <form onSubmit={submit} noValidate className="grid gap-3 text-sm sm:grid-cols-2 md:grid-cols-[8rem_9rem_1fr_9rem_1fr_auto] md:items-end">
      <div className="flex gap-1">
        {(['expense', 'income'] as TxKind[]).map((k) => (
          <button key={k} type="button" onClick={() => setKind(k)}
            className={`flex-1 rounded-lg border px-2 py-2 ${kind === k ? (k === 'income' ? 'border-ok bg-ok/10 font-semibold text-ok' : 'border-danger bg-danger/10 font-semibold text-danger') : 'border-ink/15'}`}>
            {k === 'expense' ? '지출' : '수입'}
          </button>
        ))}
      </div>
      <label><span className="mb-1 block font-medium">금액</span>
        <input inputMode="numeric" value={amount} onChange={(e) => setAmount(e.target.value)} placeholder="예: 12000" className={inputCls} /></label>
      <label><span className="mb-1 block font-medium">항목</span>
        <select value={cat} onChange={(e) => setCategory(e.target.value)} className={inputCls}>
          {cats.map((c) => <option key={c} value={c}>{c}</option>)}
        </select></label>
      <label><span className="mb-1 block font-medium">날짜</span>
        <input type="date" value={date} onChange={(e) => setDate(e.target.value)} className={inputCls} /></label>
      <label><span className="mb-1 block font-medium">메모 (선택)</span>
        <input value={memo} onChange={(e) => setMemo(e.target.value)} placeholder="예: 학식, 버스" className={inputCls} /></label>
      <div className="flex gap-2">
        {onCancel && <button type="button" onClick={onCancel} className="rounded-lg border border-ink/15 px-3 py-2 font-semibold">취소</button>}
        <button type="submit" className="rounded-lg bg-brand px-4 py-2 font-semibold text-white">{initial ? '저장' : '기록'}</button>
      </div>
      {err && <p role="alert" className="text-danger sm:col-span-2 md:col-span-6">{err}</p>}
    </form>
  )
}

function TxRow({ t, onSave, onDelete }: { t: Tx; onSave: (v: TxValues) => void; onDelete: () => void }) {
  const [editing, setEditing] = useState(false)
  if (editing) {
    return (
      <li className="py-3">
        <TxForm initial={t} onSave={(v) => { onSave(v); setEditing(false) }} onCancel={() => setEditing(false)} />
      </li>
    )
  }
  const income = t.kind === 'income'
  return (
    <li className="flex flex-wrap items-center gap-3 py-2.5 text-sm">
      <span className="w-12 shrink-0 tabular-nums opacity-70">{t.date.slice(5).replace('-', '/')}</span>
      <span className={`rounded px-1.5 py-0.5 text-xs ${income ? 'bg-ok/15 text-ok' : 'bg-danger/10 text-danger'}`}>{income ? '수입' : '지출'}</span>
      <span className="w-20 shrink-0 opacity-70">{t.category}</span>
      <span className="min-w-0 flex-1 truncate">{t.memo || '-'}</span>
      <b className={`tabular-nums ${income ? 'text-ok' : ''}`}>{income ? '+' : '-'}{won(t.amount)}</b>
      <button type="button" onClick={() => setEditing(true)} className="hover:underline">수정</button>
      <button type="button" onClick={onDelete} className="text-danger hover:underline">삭제</button>
    </li>
  )
}

function BudgetCard({ budget, spent, onSave }: { budget: number; spent: number; onSave: (n: number) => void }) {
  const [text, setText] = useState(budget ? String(budget) : '')
  const remain = budget - spent
  const over = budget > 0 && spent > budget
  const near = budget > 0 && !over && spent >= budget * 0.8
  const pct = budget ? Math.min(100, Math.round((spent / budget) * 100)) : 0
  const submit = (e: FormEvent) => {
    e.preventDefault()
    const n = Number(text.replace(/,/g, ''))
    if (!Number.isInteger(n) || n < 0) return
    onSave(n)
  }
  return (
    <>
      <form onSubmit={submit} className="mt-3 flex flex-wrap items-end gap-2 text-sm">
        <label className="min-w-48 flex-1"><span className="mb-1 block font-medium">이번 달 예산 (원)</span>
          <input inputMode="numeric" value={text} onChange={(e) => setText(e.target.value)} placeholder="예: 400000" className={inputCls} /></label>
        <button type="submit" className="rounded-lg bg-brand px-4 py-2 font-semibold text-white">예산 저장</button>
      </form>
      <p className="mt-1 text-xs opacity-60">예산은 매달 같은 금액으로 적용됩니다.</p>
      {budget > 0 ? (
        <>
          <ul className="mt-4 grid grid-cols-3 gap-3">
            <li className="rounded-xl bg-surface p-3"><p className="text-xs opacity-70">현재까지 사용</p><p className="mt-1 font-bold tabular-nums">{won(spent)}</p></li>
            <li className="rounded-xl bg-surface p-3"><p className="text-xs opacity-70">남은 예산</p>
              <p className={`mt-1 font-bold tabular-nums ${over ? 'text-danger' : ''}`}>{over ? `-${won(-remain)}` : won(remain)}</p></li>
            <li className="rounded-xl bg-surface p-3"><p className="text-xs opacity-70">사용 비율</p><p className="mt-1 font-bold tabular-nums">{Math.round((spent / budget) * 100)}%</p></li>
          </ul>
          <div className="mt-3 h-2.5 overflow-hidden rounded-full bg-surface">
            <div className={`h-full ${over ? 'bg-danger' : near ? 'bg-amber-500' : 'bg-brand'}`} style={{ width: `${pct}%` }} />
          </div>
          {over && <p role="alert" className="mt-3 rounded-lg bg-danger/10 p-3 text-sm font-semibold text-danger">예산을 {won(-remain)} 초과했습니다.</p>}
          {near && <p role="status" className="mt-3 rounded-lg bg-amber-100 p-3 text-sm text-amber-800">예산의 80%를 넘게 사용했습니다. 남은 예산은 {won(remain)}입니다.</p>}
        </>
      ) : (
        <p className="mt-4 text-sm opacity-70">예산을 정하면 사용 금액과 남은 예산, 초과 알림이 보입니다.</p>
      )}
    </>
  )
}

function SavingCard({ goal, onAddEntry, onDeleteEntry, onDeleteGoal }: {
  goal: SavingGoal
  onAddEntry: (v: { amount: number; date: string; memo: string }) => void
  onDeleteEntry: (id: string) => void
  onDeleteGoal: () => void
}) {
  const saved = goal.entries.reduce((a, e) => a + e.amount, 0)
  const pct = goal.target ? Math.min(100, Math.round((saved / goal.target) * 100)) : 0
  const [amount, setAmount] = useState('')
  const [date, setDate] = useState(todayKey(new Date()))
  const [memo, setMemo] = useState('')
  const [err, setErr] = useState('')
  const add = (e: FormEvent) => {
    e.preventDefault()
    const n = Number(amount.replace(/,/g, ''))
    if (!Number.isInteger(n) || n <= 0) { setErr('저축 금액을 1원 이상으로 입력해 주세요.'); return }
    setErr('')
    onAddEntry({ amount: n, date, memo: memo.trim() })
    setAmount(''); setMemo('')
  }
  return (
    <article className="rounded-xl border border-ink/10 p-4">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div>
          <h3 className="font-bold">{goal.name}</h3>
          <p className="mt-0.5 text-xs opacity-70 tabular-nums">{won(saved)} / {won(goal.target)}</p>
        </div>
        <div className="flex items-center gap-3 text-sm">
          <span className="font-semibold tabular-nums text-brand">{pct}%{pct >= 100 ? ' 달성!' : ''}</span>
          <button type="button" onClick={onDeleteGoal} className="text-danger hover:underline">목표 삭제</button>
        </div>
      </div>
      <div className="mt-2 h-2.5 overflow-hidden rounded-full bg-surface">
        <div className="h-full bg-ok" style={{ width: `${pct}%` }} />
      </div>
      <form onSubmit={add} noValidate className="mt-3 grid gap-2 text-sm sm:grid-cols-[9rem_9rem_1fr_auto] sm:items-end">
        <label><span className="mb-1 block text-xs font-medium">저축 금액</span>
          <input inputMode="numeric" value={amount} onChange={(e) => setAmount(e.target.value)} placeholder="예: 50000" className={inputCls} /></label>
        <label><span className="mb-1 block text-xs font-medium">날짜</span>
          <input type="date" value={date} onChange={(e) => setDate(e.target.value)} className={inputCls} /></label>
        <label><span className="mb-1 block text-xs font-medium">메모 (선택)</span>
          <input value={memo} onChange={(e) => setMemo(e.target.value)} className={inputCls} /></label>
        <button type="submit" className="rounded-lg border border-ink/15 px-3 py-2 font-semibold hover:border-brand">저축 기록</button>
      </form>
      {err && <p role="alert" className="mt-2 text-xs text-danger">{err}</p>}
      {goal.entries.length > 0 && (
        <ul className="mt-3 divide-y divide-ink/10 text-sm">
          {goal.entries.map((e) => (
            <li key={e.id} className="flex items-center gap-3 py-1.5">
              <span className="w-20 shrink-0 tabular-nums opacity-70">{e.date}</span>
              <span className="min-w-0 flex-1 truncate">{e.memo || '저축'}</span>
              <b className="tabular-nums">{won(e.amount)}</b>
              <button type="button" onClick={() => onDeleteEntry(e.id)} className="text-danger hover:underline">삭제</button>
            </li>
          ))}
        </ul>
      )}
    </article>
  )
}

function ExpensesView({ sb, meId }: { sb: SupabaseClient; meId: string }) {
  const [data, setData] = useState<{ txs: Tx[]; budget: number; goals: SavingGoal[] }>({ txs: [], budget: 0, goals: [] })
  const [ready, setReady] = useState(false)
  const [ym, setYm] = useState(() => todayKey(new Date()).slice(0, 7))
  const [goalName, setGoalName] = useState('')
  const [goalTarget, setGoalTarget] = useState('')
  const [goalErr, setGoalErr] = useState('')

  const refresh = useCallback(async () => {
    try { setData(await loadMoney(sb, meId)) } catch (e) { alert(`불러오지 못했습니다.\n${(e as Error).message}`) }
    setReady(true)
  }, [sb, meId])
  useEffect(() => { refresh() }, [refresh])

  const act = async (fn: () => Promise<unknown>) => {
    try { await fn(); await refresh() } catch (e) { alert((e as Error).message) }
  }

  if (!ready) return <p className="text-sm opacity-70">불러오는 중…</p>

  const { txs, budget, goals } = data
  const monthTx = txs.filter((t) => t.date.startsWith(ym))
  const expenses = monthTx.filter((t) => t.kind === 'expense')
  const incomes = monthTx.filter((t) => t.kind === 'income')
  const spent = sumTx(expenses)
  const earned = sumTx(incomes)
  const byCat = Array.from(
    expenses.reduce((m, t) => m.set(t.category, (m.get(t.category) ?? 0) + t.amount), new Map<string, number>()),
  ).sort((a, b) => b[1] - a[1])
  const catSum = (names: string[]) => expenses.filter((t) => names.includes(t.category)).reduce((a, t) => a + t.amount, 0)

  // ① 기록
  const saveTx = (v: TxValues, id?: string) => act(async () => {
    const row = { kind: v.kind, amount: v.amount, category: v.category, memo: v.memo || null, spent_on: v.date }
    const r = id ? await sb.from('expenses').update(row).eq('id', id) : await sb.from('expenses').insert(row)
    check(r.error)
  })
  const removeTx = (id: string) => {
    if (!confirm('이 내역을 삭제할까요?')) return
    act(async () => { check((await sb.from('expenses').delete().eq('id', id)).error) })
  }

  // ③ 예산
  const saveBudget = (n: number) => act(async () => {
    check((await sb.from('user_settings').upsert({ user_id: meId, monthly_budget: n }, { onConflict: 'user_id' })).error)
  })

  // ④ 저축 목표
  const addGoal = (e: FormEvent) => {
    e.preventDefault()
    const n = Number(goalTarget.replace(/,/g, ''))
    if (!goalName.trim()) { setGoalErr('목표 이름을 입력해 주세요.'); return }
    if (!Number.isInteger(n) || n <= 0) { setGoalErr('목표 금액을 1원 이상으로 입력해 주세요.'); return }
    setGoalErr('')
    act(async () => {
      check((await sb.from('savings_goals').insert({ name: goalName.trim(), target_amount: n })).error)
      setGoalName(''); setGoalTarget('')
    })
  }
  const deleteGoal = (g: SavingGoal) => {
    if (!confirm(`'${g.name}' 목표를 삭제할까요? 저축 기록도 함께 삭제됩니다.`)) return
    act(async () => { check((await sb.from('savings_goals').delete().eq('id', g.id)).error) })
  }
  const addEntry = (g: SavingGoal, v: { amount: number; date: string; memo: string }) => act(async () => {
    check((await sb.from('savings_entries').insert({ goal_id: g.id, amount: v.amount, saved_on: v.date, memo: v.memo || null })).error)
  })
  const deleteEntry = (id: string) => act(async () => { check((await sb.from('savings_entries').delete().eq('id', id)).error) })

  return (
    <>
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h1 className="text-2xl font-bold">생활비</h1>
        <div className="flex items-center gap-2 text-sm">
          <button type="button" onClick={() => setYm(shiftYm(ym, -1))} className="rounded-lg border border-ink/15 px-3 py-1.5 hover:border-brand">‹</button>
          <span className="w-28 text-center font-semibold tabular-nums">{ymLabel(ym)}</span>
          <button type="button" onClick={() => setYm(shiftYm(ym, 1))} className="rounded-lg border border-ink/15 px-3 py-1.5 hover:border-brand">›</button>
          <button type="button" onClick={() => setYm(todayKey(new Date()).slice(0, 7))} className="ml-1 rounded-lg border border-ink/15 px-3 py-1.5 hover:border-brand">이번 달</button>
        </div>
      </div>

      <ul className="mt-5 grid grid-cols-3 gap-3">
        <li className="rounded-[14px] border border-ink/10 bg-bg p-4"><p className="text-xs opacity-70">이번 달 수입</p><p className="mt-1 text-xl font-bold tabular-nums text-ok">{won(earned)}</p></li>
        <li className="rounded-[14px] border border-ink/10 bg-bg p-4"><p className="text-xs opacity-70">이번 달 지출</p><p className="mt-1 text-xl font-bold tabular-nums text-danger">{won(spent)}</p></li>
        <li className="rounded-[14px] border border-ink/10 bg-bg p-4"><p className="text-xs opacity-70">수입 - 지출</p><p className="mt-1 text-xl font-bold tabular-nums">{won(earned - spent)}</p></li>
      </ul>

      <section className={`mt-5 ${card}`}>
        <h2 className="font-bold">① 수입 및 지출 관리</h2>
        <div className="mt-3">
          <TxForm onSave={(v) => saveTx(v)} />
        </div>
        <p className="mt-2 text-xs opacity-60">수입은 용돈과 아르바이트 등을, 지출은 식비·교통비·쇼핑 등을 기록합니다.</p>
      </section>

      <div className="mt-5 grid gap-5 lg:grid-cols-2">
        <section className={card}>
          <h2 className="font-bold">② 소비 분석</h2>
          {spent === 0 ? (
            <p className="mt-3 text-sm opacity-70">{ymLabel(ym)}에 기록된 지출이 없습니다.</p>
          ) : (
            <>
              <ul className="mt-3 grid grid-cols-2 gap-3 text-sm">
                <li className="rounded-xl bg-surface p-3"><p className="text-xs opacity-70">식비</p><p className="mt-1 font-bold tabular-nums">{won(catSum(['식비']))}</p></li>
                <li className="rounded-xl bg-surface p-3"><p className="text-xs opacity-70">교통비</p><p className="mt-1 font-bold tabular-nums">{won(catSum(['교통비']))}</p></li>
                <li className="col-span-2 rounded-xl bg-surface p-3"><p className="text-xs opacity-70">쇼핑 및 여가</p>
                  <p className="mt-1 font-bold tabular-nums">{won(catSum(['쇼핑', '여가']))}</p></li>
              </ul>
              <h3 className="mt-5 text-sm font-semibold">항목별 소비 비율</h3>
              <ul className="mt-2 space-y-2 text-sm">
                {byCat.map(([cat, amt]) => {
                  const share = Math.round((amt / spent) * 100)
                  return (
                    <li key={cat}>
                      <div className="flex justify-between"><span>{cat}</span><span className="tabular-nums">{won(amt)} · {share}%</span></div>
                      <div className="mt-1 h-2 overflow-hidden rounded-full bg-surface"><div className="h-full bg-brand" style={{ width: `${share}%` }} /></div>
                    </li>
                  )
                })}
              </ul>
            </>
          )}
        </section>

        <section className={card}>
          <h2 className="font-bold">③ 월간 예산 설정</h2>
          <BudgetCard budget={budget} spent={spent} onSave={saveBudget} />
        </section>
      </div>

      <section className={`mt-5 ${card}`}>
        <h2 className="font-bold">④ 저축 목표</h2>
        <form onSubmit={addGoal} noValidate className="mt-3 flex flex-wrap items-end gap-2 text-sm">
          <label className="min-w-48 flex-1"><span className="mb-1 block font-medium">목표 이름</span>
            <input value={goalName} onChange={(e) => setGoalName(e.target.value)} placeholder="예: 노트북 구매" className={inputCls} /></label>
          <label><span className="mb-1 block font-medium">목표 금액 (원)</span>
            <input inputMode="numeric" value={goalTarget} onChange={(e) => setGoalTarget(e.target.value)} placeholder="예: 1000000" className={inputCls} /></label>
          <button type="submit" className="rounded-lg bg-brand px-4 py-2 font-semibold text-white">목표 추가</button>
        </form>
        {goalErr && <p role="alert" className="mt-2 text-sm text-danger">{goalErr}</p>}
        {goals.length === 0 ? (
          <p className="mt-4 text-sm opacity-70">아직 저축 목표가 없습니다. 목표 금액을 정하고 저축할 때마다 기록해 보세요.</p>
        ) : (
          <div className="mt-4 grid gap-3 lg:grid-cols-2">
            {goals.map((g) => (
              <SavingCard key={g.id} goal={g}
                onAddEntry={(v) => addEntry(g, v)}
                onDeleteEntry={deleteEntry}
                onDeleteGoal={() => deleteGoal(g)} />
            ))}
          </div>
        )}
      </section>

      <section className={`mt-5 ${card}`}>
        <div className="flex flex-wrap items-baseline justify-between gap-2">
          <h2 className="font-bold">⑤ 소비 내역</h2>
          <span className="text-sm opacity-60">{ymLabel(ym)} · {monthTx.length}건</span>
        </div>
        {monthTx.length === 0 ? (
          <p className="mt-4 text-sm opacity-70">이 달에 기록된 내역이 없습니다. 위의 ① 입력 칸에서 추가해 보세요.</p>
        ) : (
          <ul className="mt-2 divide-y divide-ink/10">
            {monthTx.map((t) => (
              <TxRow key={t.id} t={t}
                onSave={(v) => saveTx(v, t.id)}
                onDelete={() => removeTx(t.id)} />
            ))}
          </ul>
        )}
      </section>
    </>
  )
}

/* ================= 진로 및 성장 관리 (① 진로 목표 · ② 자격증 준비 · ③ 포트폴리오 · ④ 학기별 성장 기록, Supabase 연결 시 사용) ================= */

/** 진로 분야별 추천 자격증 (시작점입니다. 응시 조건과 최신 정보는 큐넷 등 해당 기관에서 꼭 확인하세요) */
const CAREER_FIELDS: { key: string; label: string; certs: string[] }[] = [
  { key: 'it', label: 'IT·소프트웨어 개발', certs: ['정보처리기사', 'SQLD', '컴퓨터활용능력 1급'] },
  { key: 'data', label: '데이터 분석', certs: ['ADsP', 'SQLD', '빅데이터분석기사'] },
  { key: 'office', label: '사무·회계·행정', certs: ['컴퓨터활용능력 1급', '전산회계 1급', 'ITQ 한글·엑셀'] },
  { key: 'design', label: '디자인·콘텐츠', certs: ['GTQ 포토샵', '컴퓨터그래픽스운용기능사', '웹디자인기능사'] },
  { key: 'electric', label: '전기·전자·기계', certs: ['전기기능사', '전자기능사', '기계설계산업기사'] },
  { key: 'architecture', label: '건축·인테리어', certs: ['실내건축기능사', '컴퓨터활용능력 1급'] },
  { key: 'social', label: '사회복지·보육', certs: ['사회복지사 2급', '보육교사 2급'] },
  { key: 'health', label: '간호·보건', certs: ['간호조무사', '응급처치 교육 이수'] },
  { key: 'tourism', label: '관광·조리·외식', certs: ['조리기능사', '관광통역안내사', 'TOEIC 등 어학 성적'] },
  { key: 'public', label: '공무원·공기업', certs: ['한국사능력검정시험', '컴퓨터활용능력 1급', 'TOEIC 등 어학 성적'] },
  { key: 'business', label: '경영·마케팅', certs: ['전산회계 1급', 'ADsP', 'TOEIC 등 어학 성적'] },
]
const CERT_STATUS: Record<CertStatus, { label: string; cls: string }> = {
  planned: { label: '준비 예정', cls: 'bg-surface text-ink' },
  studying: { label: '준비 중', cls: 'bg-brand/15 text-brand' },
  passed: { label: '취득', cls: 'bg-ok/15 text-ok' },
}
const PORTFOLIO_CATS = ['프로젝트', '공모전', '대외활동', '수상', '자격증', '기타']
const nextCert = (s: CertStatus): CertStatus => (s === 'planned' ? 'studying' : s === 'studying' ? 'passed' : 'planned')
const isHttpUrl = (s: string) => /^https?:\/\/\S+$/i.test(s)

type CertStatus = 'planned' | 'studying' | 'passed'
type CareerGoal = { id: string; title: string; field: string; isMain: boolean; memo: string }
type Cert = { id: string; goalId: string; name: string; status: CertStatus; targetDate: string }
type Portfolio = { id: string; title: string; category: string; date: string; description: string; link: string }
type GrowthRec = { id: string; term: string; title: string; content: string }
type CareerData = { goals: CareerGoal[]; certs: Cert[]; portfolio: Portfolio[]; growth: GrowthRec[] }
type CareerAct = (fn: () => Promise<unknown>) => Promise<void>

async function loadCareer(sb: SupabaseClient): Promise<CareerData> {
  const [g, c, p, r] = await Promise.all([
    sb.from('career_goals').select('id, title, field, is_main, memo').order('created_at'),
    sb.from('certificates').select('id, career_goal_id, name, status, target_date').order('created_at'),
    sb.from('portfolio_items').select('id, title, category, item_date, description, link').order('item_date', { ascending: false, nullsFirst: false }),
    sb.from('growth_records').select('id, term, title, content').order('term', { ascending: false }),
  ])
  check(g.error); check(c.error); check(p.error); check(r.error)
  return {
    goals: ((g.data ?? []) as Row[]).map((x): CareerGoal => ({ id: x.id, title: x.title, field: x.field ?? '', isMain: x.is_main, memo: x.memo ?? '' })),
    certs: ((c.data ?? []) as Row[]).map((x): Cert => ({ id: x.id, goalId: x.career_goal_id ?? '', name: x.name, status: x.status, targetDate: x.target_date ?? '' })),
    portfolio: ((p.data ?? []) as Row[]).map((x): Portfolio => ({
      id: x.id, title: x.title, category: x.category, date: x.item_date ?? '', description: x.description ?? '', link: x.link ?? '',
    })),
    growth: ((r.data ?? []) as Row[]).map((x): GrowthRec => ({ id: x.id, term: x.term, title: x.title, content: x.content ?? '' })),
  }
}

function CareerPage() {
  const { user } = useAuth()
  if (!supabase) {
    return (
      <>
        <h1 className="text-2xl font-bold">진로 및 성장 관리</h1>
        <p className="mt-4 text-sm opacity-70">진로 기록은 Supabase에 연결된 상태에서만 저장됩니다. 로컬 모드에서는 사용할 수 없습니다.</p>
      </>
    )
  }
  if (!user) return null
  return <CareerView sb={supabase} meId={user.id} />
}

function CareerView({ sb, meId }: { sb: SupabaseClient; meId: string }) {
  const [data, setData] = useState<CareerData>({ goals: [], certs: [], portfolio: [], growth: [] })
  const [ready, setReady] = useState(false)

  const refresh = useCallback(async () => {
    try { setData(await loadCareer(sb)) } catch (e) { alert(`불러오지 못했습니다.\n${(e as Error).message}`) }
    setReady(true)
  }, [sb])
  useEffect(() => { refresh() }, [refresh])

  const act: CareerAct = async (fn) => {
    try { await fn(); await refresh() } catch (e) { alert((e as Error).message) }
  }

  if (!ready) return <p className="text-sm opacity-70">불러오는 중…</p>

  const main = data.goals.find((g) => g.isMain)
  const field = CAREER_FIELDS.find((f) => f.key === main?.field)
  const passed = data.certs.filter((c) => c.status === 'passed').length

  return (
    <>
      <h1 className="text-2xl font-bold">진로 및 성장 관리</h1>
      <p className="mt-1 text-sm opacity-70">진로를 정하면 필요한 자격증을 확인하고, 포트폴리오와 학기별 성장을 함께 쌓아 보세요.</p>

      <GoalSection sb={sb} act={act} goals={data.goals} />

      <div className="mt-5 grid gap-5 lg:grid-cols-2">
        <CertSection sb={sb} act={act} main={main} field={field} certs={data.certs} passed={passed} />
        <PortfolioSection sb={sb} act={act} items={data.portfolio} />
      </div>

      <GrowthSection sb={sb} act={act} records={data.growth} meId={meId} />
    </>
  )
}

function GoalSection({ sb, act, goals }: { sb: SupabaseClient; act: CareerAct; goals: CareerGoal[] }) {
  const [title, setTitle] = useState('')
  const [field, setField] = useState('')
  const [memo, setMemo] = useState('')
  const [err, setErr] = useState('')

  const add = (e: FormEvent) => {
    e.preventDefault()
    const name = title.trim() || CAREER_FIELDS.find((f) => f.key === field)?.label || ''
    if (!name) { setErr('진로 이름을 입력하거나 분야를 골라 주세요.'); return }
    setErr('')
    act(async () => {
      check((await sb.from('career_goals').insert({
        title: name, field: field || null, memo: memo.trim() || null, is_main: goals.length === 0,
      })).error)
      setTitle(''); setField(''); setMemo('')
    })
  }
  const setMain = (g: CareerGoal) => act(async () => {
    check((await sb.from('career_goals').update({ is_main: false }).eq('is_main', true)).error)
    check((await sb.from('career_goals').update({ is_main: true }).eq('id', g.id)).error)
  })
  const remove = (g: CareerGoal) => {
    if (!confirm(`'${g.title}' 진로를 삭제할까요? 연결된 자격증은 목록에 남습니다.`)) return
    act(async () => { check((await sb.from('career_goals').delete().eq('id', g.id)).error) })
  }

  return (
    <section className={`mt-5 ${card}`}>
      <h2 className="font-bold">① 진로 목표 설정</h2>
      <form onSubmit={add} noValidate className="mt-3 grid gap-2 text-sm sm:grid-cols-2 md:grid-cols-[1fr_12rem_1fr_auto] md:items-end">
        <label><span className="mb-1 block font-medium">진로 이름</span>
          <input value={title} onChange={(e) => setTitle(e.target.value)} placeholder="예: 웹 프론트엔드 개발자" className={inputCls} /></label>
        <label><span className="mb-1 block font-medium">분야</span>
          <select value={field} onChange={(e) => setField(e.target.value)} className={inputCls}>
            <option value="">선택 안 함</option>
            {CAREER_FIELDS.map((f) => <option key={f.key} value={f.key}>{f.label}</option>)}
          </select></label>
        <label><span className="mb-1 block font-medium">메모 (선택)</span>
          <input value={memo} onChange={(e) => setMemo(e.target.value)} className={inputCls} /></label>
        <button type="submit" className="rounded-lg bg-brand px-4 py-2 font-semibold text-white">진로 추가</button>
      </form>
      {err && <p role="alert" className="mt-2 text-sm text-danger">{err}</p>}
      <p className="mt-2 text-xs opacity-60">분야를 고르면 ② 자격증 준비에 그 분야에서 필요한 자격증이 추천됩니다. 메인 진로는 하나만 정할 수 있습니다.</p>

      {goals.length === 0 ? (
        <p className="mt-4 text-sm opacity-70">아직 정한 진로가 없습니다. 원하는 진로를 적어 보세요.</p>
      ) : (
        <ul className="mt-4 divide-y divide-ink/10 text-sm">
          {goals.map((g) => (
            <li key={g.id} className="flex flex-wrap items-center gap-3 py-2.5">
              {g.isMain ? <span className="rounded bg-brand/15 px-1.5 py-0.5 text-xs font-semibold text-brand">메인 진로</span>
                : <button type="button" onClick={() => setMain(g)} className="rounded border border-ink/15 px-1.5 py-0.5 text-xs hover:border-brand">메인으로 지정</button>}
              <b>{g.title}</b>
              {g.field && <span className="opacity-70">· {CAREER_FIELDS.find((f) => f.key === g.field)?.label}</span>}
              {g.memo && <span className="min-w-0 truncate opacity-60">· {g.memo}</span>}
              <span className="flex-1" />
              <button type="button" onClick={() => remove(g)} className="text-danger hover:underline">삭제</button>
            </li>
          ))}
        </ul>
      )}
    </section>
  )
}

function CertSection({ sb, act, main, field, certs, passed }: {
  sb: SupabaseClient; act: CareerAct; main?: CareerGoal; field?: typeof CAREER_FIELDS[number]; certs: Cert[]; passed: number
}) {
  const [name, setName] = useState('')
  const [target, setTarget] = useState('')
  const [err, setErr] = useState('')

  const addCert = (n: string, goalId: string | null, date: string) => act(async () => {
    check((await sb.from('certificates').insert({ name: n, status: 'planned', target_date: date || null, career_goal_id: goalId })).error)
  })
  const addManual = (e: FormEvent) => {
    e.preventDefault()
    if (!name.trim()) { setErr('자격증 이름을 입력해 주세요.'); return }
    setErr('')
    addCert(name.trim(), main?.id ?? null, target).then(() => { setName(''); setTarget('') })
  }
  const setStatus = (c: Cert) => act(async () => { check((await sb.from('certificates').update({ status: nextCert(c.status) }).eq('id', c.id)).error) })
  const setDate = (c: Cert, date: string) => act(async () => { check((await sb.from('certificates').update({ target_date: date || null }).eq('id', c.id)).error) })
  const remove = (c: Cert) => act(async () => { check((await sb.from('certificates').delete().eq('id', c.id)).error) })

  const owned = new Set(certs.map((c) => c.name))

  return (
    <section className={card}>
      <h2 className="font-bold">② 자격증 준비</h2>

      <div className="mt-3 rounded-xl bg-surface p-3 text-sm">
        <p className="font-semibold">
          {main ? `${main.title}에 필요한 자격증` : '추천 자격증'}
        </p>
        {!main ? (
          <p className="mt-1 opacity-70">① 에서 메인 진로를 정하면 필요한 자격증이 여기에 나타납니다.</p>
        ) : !field ? (
          <p className="mt-1 opacity-70">진로에 분야가 없어서 추천할 수 없습니다. 분야를 고른 진로를 메인으로 정해 보세요.</p>
        ) : (
          <ul className="mt-2 space-y-1.5">
            {field.certs.map((n) => (
              <li key={n} className="flex items-center gap-2">
                <span className="flex-1">{n}</span>
                {owned.has(n) ? (
                  <span className="text-xs opacity-60">담김</span>
                ) : (
                  <button type="button" onClick={() => addCert(n, main.id, '')} className="rounded border border-ink/15 px-2 py-0.5 text-xs hover:border-brand">준비 목록에 담기</button>
                )}
              </li>
            ))}
          </ul>
        )}
      </div>

      <form onSubmit={addManual} noValidate className="mt-4 flex flex-wrap items-end gap-2 text-sm">
        <label className="min-w-40 flex-1"><span className="mb-1 block font-medium">직접 추가</span>
          <input value={name} onChange={(e) => setName(e.target.value)} placeholder="예: 토익 800점" className={inputCls} /></label>
        <label><span className="mb-1 block font-medium">목표일</span>
          <input type="date" value={target} onChange={(e) => setTarget(e.target.value)} className={inputCls} /></label>
        <button type="submit" className="rounded-lg border border-ink/15 px-3 py-2 font-semibold hover:border-brand">추가</button>
      </form>
      {err && <p role="alert" className="mt-2 text-sm text-danger">{err}</p>}

      <p className="mt-4 text-sm">취득 <b className="tabular-nums">{passed}</b> / 전체 <b className="tabular-nums">{certs.length}</b></p>
      {certs.length === 0 ? (
        <p className="mt-2 text-sm opacity-70">준비 중인 자격증이 없습니다.</p>
      ) : (
        <ul className="mt-2 divide-y divide-ink/10 text-sm">
          {certs.map((c) => (
            <li key={c.id} className="flex flex-wrap items-center gap-3 py-2.5">
              <button type="button" onClick={() => setStatus(c)} className={`rounded px-2 py-0.5 text-xs font-semibold ${CERT_STATUS[c.status].cls}`}>
                {CERT_STATUS[c.status].label}
              </button>
              <span className={`min-w-0 flex-1 truncate ${c.status === 'passed' ? 'line-through opacity-60' : ''}`}>{c.name}</span>
              <input type="date" value={c.targetDate} onChange={(e) => setDate(c, e.target.value)}
                className="rounded border border-ink/15 bg-bg px-1 py-0.5 text-xs" aria-label="목표일" />
              <button type="button" onClick={() => remove(c)} className="text-danger hover:underline">삭제</button>
            </li>
          ))}
        </ul>
      )}
      <p className="mt-3 text-xs opacity-60">상태 버튼을 누르면 준비 예정 → 준비 중 → 취득 순으로 바뀝니다.</p>
    </section>
  )
}

function PortfolioSection({ sb, act, items }: { sb: SupabaseClient; act: CareerAct; items: Portfolio[] }) {
  const [title, setTitle] = useState('')
  const [category, setCategory] = useState(PORTFOLIO_CATS[0])
  const [date, setDate] = useState('')
  const [desc, setDesc] = useState('')
  const [link, setLink] = useState('')
  const [err, setErr] = useState('')

  const add = (e: FormEvent) => {
    e.preventDefault()
    if (!title.trim()) { setErr('제목을 입력해 주세요.'); return }
    if (link.trim() && !isHttpUrl(link.trim())) { setErr('링크는 http:// 또는 https://로 시작해야 합니다.'); return }
    setErr('')
    act(async () => {
      check((await sb.from('portfolio_items').insert({
        title: title.trim(), category, item_date: date || null, description: desc.trim() || null, link: link.trim() || null,
      })).error)
      setTitle(''); setDesc(''); setLink(''); setDate('')
    })
  }
  const remove = (p: Portfolio) => {
    if (!confirm(`'${p.title}' 항목을 삭제할까요?`)) return
    act(async () => { check((await sb.from('portfolio_items').delete().eq('id', p.id)).error) })
  }

  return (
    <section className={card}>
      <h2 className="font-bold">③ 포트폴리오 관리</h2>
      <form onSubmit={add} noValidate className="mt-3 grid gap-2 text-sm sm:grid-cols-2">
        <label className="sm:col-span-2"><span className="mb-1 block font-medium">제목</span>
          <input value={title} onChange={(e) => setTitle(e.target.value)} placeholder="예: 학과 축제 웹사이트 제작" className={inputCls} /></label>
        <label><span className="mb-1 block font-medium">분류</span>
          <select value={category} onChange={(e) => setCategory(e.target.value)} className={inputCls}>
            {PORTFOLIO_CATS.map((c) => <option key={c} value={c}>{c}</option>)}
          </select></label>
        <label><span className="mb-1 block font-medium">날짜</span>
          <input type="date" value={date} onChange={(e) => setDate(e.target.value)} className={inputCls} /></label>
        <label className="sm:col-span-2"><span className="mb-1 block font-medium">설명 (선택)</span>
          <input value={desc} onChange={(e) => setDesc(e.target.value)} className={inputCls} /></label>
        <label className="sm:col-span-2"><span className="mb-1 block font-medium">링크 (선택)</span>
          <input value={link} onChange={(e) => setLink(e.target.value)} placeholder="https://" className={inputCls} /></label>
        <button type="submit" className="rounded-lg bg-brand py-2 font-semibold text-white sm:col-span-2">포트폴리오 추가</button>
      </form>
      {err && <p role="alert" className="mt-2 text-sm text-danger">{err}</p>}

      {items.length > 0 && (
        <ul className="mt-3 flex flex-wrap gap-2 text-xs">
          {PORTFOLIO_CATS.map((c) => {
            const n = items.filter((i) => i.category === c).length
            return n ? <li key={c} className="rounded-full bg-surface px-2.5 py-1">{c} {n}</li> : null
          })}
        </ul>
      )}
      {items.length === 0 ? (
        <p className="mt-4 text-sm opacity-70">아직 포트폴리오 항목이 없습니다. 프로젝트, 공모전, 대외활동을 기록해 보세요.</p>
      ) : (
        <ul className="mt-3 divide-y divide-ink/10 text-sm">
          {items.map((p) => (
            <li key={p.id} className="py-2.5">
              <div className="flex flex-wrap items-center gap-2">
                <span className="rounded bg-ink/10 px-1.5 py-0.5 text-xs">{p.category}</span>
                <b className="min-w-0 truncate">{p.title}</b>
                <span className="text-xs opacity-60 tabular-nums">{p.date}</span>
                <span className="flex-1" />
                <button type="button" onClick={() => remove(p)} className="text-danger hover:underline">삭제</button>
              </div>
              {p.description && <p className="mt-1 opacity-80">{p.description}</p>}
              {p.link && <a href={p.link} target="_blank" rel="noopener noreferrer" className="mt-1 block truncate text-xs text-brand hover:underline">{p.link}</a>}
            </li>
          ))}
        </ul>
      )}
    </section>
  )
}

function GrowthSection({ sb, act, records }: { sb: SupabaseClient; act: CareerAct; records: GrowthRec[]; meId: string }) {
  const [term, setTerm] = useState('')
  const [title, setTitle] = useState('')
  const [content, setContent] = useState('')
  const [err, setErr] = useState('')

  const add = (e: FormEvent) => {
    e.preventDefault()
    if (!TERM_RE.test(term)) { setErr('학기는 2026-1 형식으로 입력해 주세요.'); return }
    if (!title.trim()) { setErr('이번 학기 성장 한 줄 제목을 입력해 주세요.'); return }
    setErr('')
    act(async () => {
      check((await sb.from('growth_records').insert({ term, title: title.trim(), content: content.trim() || null })).error)
      setTitle(''); setContent('')
    })
  }
  const remove = (r: GrowthRec) => {
    if (!confirm(`'${r.title}' 기록을 삭제할까요?`)) return
    act(async () => { check((await sb.from('growth_records').delete().eq('id', r.id)).error) })
  }

  const terms = Array.from(new Set(records.map((r) => r.term)))

  return (
    <section className={`mt-5 ${card}`}>
      <h2 className="font-bold">④ 학기별 성장 기록</h2>
      <form onSubmit={add} noValidate className="mt-3 grid gap-2 text-sm sm:grid-cols-[9rem_1fr] md:grid-cols-[9rem_1fr_1.4fr_auto] md:items-end">
        <label><span className="mb-1 block font-medium">학기</span>
          <input value={term} onChange={(e) => setTerm(e.target.value)} placeholder="2026-1" className={inputCls} /></label>
        <label><span className="mb-1 block font-medium">한 줄 제목</span>
          <input value={title} onChange={(e) => setTitle(e.target.value)} placeholder="예: 프로그래밍 기초 A+, 첫 공모전 참가" className={inputCls} /></label>
        <label><span className="mb-1 block font-medium">내용 (선택)</span>
          <input value={content} onChange={(e) => setContent(e.target.value)} placeholder="배운 점, 아쉬웠던 점, 다음 목표" className={inputCls} /></label>
        <button type="submit" className="rounded-lg bg-brand px-4 py-2 font-semibold text-white">기록</button>
      </form>
      {err && <p role="alert" className="mt-2 text-sm text-danger">{err}</p>}

      {records.length === 0 ? (
        <p className="mt-4 text-sm opacity-70">아직 기록이 없습니다. 학기가 끝날 때마다 한 줄씩 남겨 보세요.</p>
      ) : (
        <div className="mt-4 space-y-4">
          {terms.map((t) => (
            <div key={t}>
              <h3 className="text-sm font-bold text-brand">{termLabel(t)}</h3>
              <ul className="mt-2 divide-y divide-ink/10 text-sm">
                {records.filter((r) => r.term === t).map((r) => (
                  <li key={r.id} className="flex items-start gap-3 py-2.5">
                    <div className="min-w-0 flex-1">
                      <p className="font-medium">{r.title}</p>
                      {r.content && <p className="mt-0.5 whitespace-pre-wrap opacity-80">{r.content}</p>}
                    </div>
                    <button type="button" onClick={() => remove(r)} className="shrink-0 text-danger hover:underline">삭제</button>
                  </li>
                ))}
              </ul>
            </div>
          ))}
        </div>
      )}
    </section>
  )
}

/* ================= 앱 ================= */

function Shell() {
  const { user } = useAuth()
  const { ready, events, assignments, readIds } = useData()
  const unread = upcomingNotifs(allNotifEvents(events, assignments), new Date()).filter((x) => !readIds.includes(x.e.id)).length
  return (
    <div className="min-h-screen md:flex">
      <nav className="flex gap-1 overflow-x-auto bg-surface p-3 md:w-52 md:flex-col">
        <strong className="hidden px-3 py-2 md:block">CAMPUS FLOW</strong>
        {menus.map(([path, name]) => (
          <NavLink key={path} to={path} end={path === '/'}
            className={({ isActive }) => `flex items-center whitespace-nowrap rounded-lg px-3 py-2 ${isActive ? 'bg-bg font-semibold text-brand' : ''}`}>
            {name}
            {path === '/notifications' && unread > 0 && (
              <span className="ml-1.5 inline-flex min-w-5 justify-center rounded-full bg-danger px-1.5 text-xs font-semibold tabular-nums text-white">{unread}</span>
            )}
          </NavLink>
        ))}
        <div className="flex items-center gap-2 md:mt-auto md:flex-col md:items-stretch md:border-t md:border-ink/10 md:pt-3">
          <span className="hidden truncate px-3 text-sm md:block" title={user?.email}>{user?.displayName || user?.email}</span>
          <button type="button" onClick={() => auth.signOut()}
            className="whitespace-nowrap rounded-lg px-3 py-2 text-left text-sm hover:bg-bg">로그아웃</button>
        </div>
      </nav>
      <main className="flex-1 p-6">
        <p className="mb-4 text-sm">{formatDate(new Date())}</p>
        {auth.mode === 'local' && <p className="mb-4 rounded-lg bg-surface p-3 text-sm">로컬 모드 — Supabase가 연결되지 않아 계정과 데이터는 이 브라우저에만 저장되고, 메일 발송 등 서버 기능은 꺼져 있습니다.</p>}
        {!ready ? <p className="text-sm opacity-70">데이터를 불러오는 중…</p> : <Outlet />}
      </main>
    </div>
  )
}

function App() {
  return (
    <Routes>
      <Route element={<GuestOnly />}>
        <Route path="/login" element={<LoginPage />} />
        <Route path="/signup" element={<SignupPage />} />
      </Route>
      <Route path="/reset-password" element={<ResetPasswordPage />} />
      <Route element={<RequireAuth />}>
        <Route element={<DataProvider><FocusTimerProvider><Shell /></FocusTimerProvider></DataProvider>}>
          {menus.map(([path, name, stage]) => (
            <Route key={path} path={path} element={
              path === '/' ? <HomePage /> :
              path === '/settings' ? <SettingsPage /> :
              path === '/campus' ? <CampusPage /> :
              path === '/timetable' ? <TimetablePage /> :
              path === '/calendar' ? <CalendarPage /> :
              path === '/notifications' ? <NotificationsPage /> : path === '/focus' ? <FocusPage /> : path === '/analytics' ? <AnalyticsPage /> : path === '/projects' ? <ProjectsPage /> : path === '/files' ? <FilesPage /> : path === '/expenses' ? <ExpensesPage /> : path === '/career' ? <CareerPage /> :
              path === '/assignments' ? <AssignmentsPage /> :
              <><h1 className="text-2xl font-bold">{name}</h1><p className="mt-2">{stage}단계에서 구현합니다.</p></>
            } />
          ))}
          <Route path="*" element={<p>페이지를 찾을 수 없습니다. 메뉴에서 다시 선택해 주세요.</p>} />
        </Route>
      </Route>
    </Routes>
  )
}

// GitHub Pages처럼 하위 경로(/저장소이름/)에 배포될 때도 주소가 맞도록 빌드 때의 base를 따른다
const basename = import.meta.env.BASE_URL.replace(/\/$/, '')
createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <BrowserRouter basename={basename}>
      <AuthProvider>
        <App />
      </AuthProvider>
    </BrowserRouter>
  </StrictMode>,
)
