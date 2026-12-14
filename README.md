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

## GitHub Pages 배포
원본(src)은 브라우저가 바로 실행하지 못하므로 **빌드 결과(dist)를 `gh-pages` 브랜치에 올려서** 배포한다.
1. `npm run build -- --base=/저장소이름/` (예: `--base=/campus/`)
2. `dist/index.html`을 `dist/404.html`로 복사 (주소로 바로 들어오거나 새로고침해도 앱이 뜨도록)
3. `dist` 안의 내용을 `gh-pages` 브랜치에 올림
4. 처음 한 번만 저장소 Settings → Pages → Source를 **Deploy from a branch**, 브랜치 `gh-pages` / `(root)`로 설정
Supabase를 쓰려면 빌드 전에 `.env.local`에 키를 넣는다(없으면 로컬 모드).

설계: `docs/DESIGN.md`
