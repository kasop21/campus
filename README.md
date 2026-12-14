# CAMPUS FLOW
Your Campus, Your Flow.

## 실행 (Node 20+)
    npm install
    cp .env.example .env.local   # 비워두면 미연결 상태로 실행
    npm run dev
빌드 확인: `npm run build`

## Supabase
새 프로젝트의 SQL Editor에서 `supabase/migrations/0001_init.sql` 실행 후, URL과 anon 키를 `.env.local`에 입력.
비밀번호 재설정 메일이 앱으로 돌아오도록 Authentication → URL Configuration의 Redirect URLs에 `http://localhost:5173/reset-password`(배포 시 배포 주소도)를 추가.

## 로그인
- `.env.local`이 비어 있으면 **로컬 모드**: 계정이 브라우저 localStorage에만 저장된다(개발용, 재설정 메일 없음).
- 키를 넣으면 Supabase Auth(이메일+비밀번호)를 사용한다.
- 로그인하지 않으면 모든 화면이 `/login`으로 이동하고, 로그인 후 원래 화면으로 돌아간다.

설계: `docs/DESIGN.md`
