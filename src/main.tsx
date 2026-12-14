import { StrictMode, createContext, useContext, useEffect, useState, type FormEvent, type ReactNode } from 'react'
import { createRoot } from 'react-dom/client'
import { BrowserRouter, Link, Navigate, NavLink, Outlet, Route, Routes, useLocation } from 'react-router-dom'
import { auth, checkPassword, isEmail, PASSWORD_MIN, type AuthUser } from './lib/supabase'
import { formatDate } from './lib/date'
import './index.css'

const menus: [path: string, name: string, stage: number][] = [
  ['/', '홈', 4], ['/assignments', '과제', 5], ['/timetable', '시간표', 6], ['/calendar', '캘린더', 7],
  ['/projects', '팀 프로젝트', 10], ['/focus', '집중', 8], ['/campus', '캠퍼스', 11], ['/expenses', '생활비', 9],
  ['/files', '자료 보관함', 9], ['/analytics', '학업 분석', 8], ['/notifications', '알림', 11], ['/settings', '설정', 3],
]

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

/* ================= 로그인 ================= */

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
      // 성공하면 GuestOnly가 원래 가려던 화면으로 보낸다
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

/* ================= 회원가입 ================= */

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

/* ================= 비밀번호 재설정 ================= */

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
      <section className="mt-6 max-w-md rounded-[14px] border border-ink/10 p-5">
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
      <section className="mt-6 rounded-[14px] border border-ink/10 bg-bg p-4">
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

/* ================= 앱 ================= */

function Shell() {
  const { user } = useAuth()
  return (
    <div className="min-h-screen md:flex">
      <nav className="flex gap-1 overflow-x-auto bg-surface p-3 md:w-52 md:flex-col">
        <strong className="hidden px-3 py-2 md:block">CAMPUS FLOW</strong>
        {menus.map(([path, name]) => (
          <NavLink key={path} to={path} end={path === '/'}
            className={({ isActive }) => `whitespace-nowrap rounded-lg px-3 py-2 ${isActive ? 'bg-bg font-semibold text-brand' : ''}`}>{name}</NavLink>
        ))}
        <div className="flex items-center gap-2 md:mt-auto md:flex-col md:items-stretch md:border-t md:border-ink/10 md:pt-3">
          <span className="hidden truncate px-3 text-sm md:block" title={user?.email}>{user?.displayName || user?.email}</span>
          <button type="button" onClick={() => auth.signOut()}
            className="whitespace-nowrap rounded-lg px-3 py-2 text-left text-sm hover:bg-bg">로그아웃</button>
        </div>
      </nav>
      <main className="flex-1 p-6">
        <p className="mb-4 text-sm">{formatDate(new Date())}</p>
        {auth.mode === 'local' && <p className="mb-4 rounded-lg bg-surface p-3 text-sm">로컬 모드 — Supabase가 연결되지 않아 계정은 이 브라우저에만 저장되고, 메일 발송 등 서버 기능은 꺼져 있습니다.</p>}
        <Outlet />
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
        <Route element={<Shell />}>
          {menus.map(([path, name, stage]) => (
            <Route key={path} path={path} element={path === '/settings' ? <SettingsPage /> : path === '/campus' ? <CampusPage /> : <><h1 className="text-2xl font-bold">{name}</h1><p className="mt-2">{stage}단계에서 구현합니다.</p></>} />
          ))}
          <Route path="*" element={<p>페이지를 찾을 수 없습니다. 메뉴에서 다시 선택해 주세요.</p>} />
        </Route>
      </Route>
    </Routes>
  )
}
// GitHub Pages처럼 하위 경로(/저장소이름/)에 배포될 때도 주소가 맞도록 빌드 때의 base를 따른다
const basename = import.meta.env.BASE_URL.replace(/\/$/, '')
createRoot(document.getElementById('root')!).render(<StrictMode><BrowserRouter basename={basename}><AuthProvider><App /></AuthProvider></BrowserRouter></StrictMode>)
