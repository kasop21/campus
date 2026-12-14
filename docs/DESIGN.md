# CAMPUS FLOW 설계

## 아키텍처
React SPA → `features/*/api.ts`(데이터 접근) → Supabase(Auth, PostgreSQL+RLS, Storage).
보안 경계는 RLS. 프론트에는 anon(publishable) 키만 둔다. 회원 탈퇴·팀 초대는 서버 함수로 처리.
로컬 개발 모드: 같은 api 인터페이스의 브라우저 저장 구현(3단계~). 화면에 "로컬 모드"를 표시하고 서버 기능은 비활성화.

## 폴더 구조 (목표)
    src/
      app/          라우터, 레이아웃, 인증 가드
      components/   공통 UI
      features/     auth dashboard assignments timetable calendar projects
                    focus campus expenses files analytics notifications settings
      lib/          supabase, date, validation
    supabase/       migrations, functions
    docs/

## 데이터베이스
컬럼·타입·기본값·FK·인덱스의 기준 문서는 `supabase/migrations/0001_init.sql`.
- 개인: profiles, user_settings, subjects, assignments, schedules, focus_sessions, expenses, folders, campus_places, notifications
- 개인+팀 겸용: events, files (project_id가 있으면 팀 소유)
- 팀: projects 1─N project_members, project_tasks
- 공용: universities
- '지연'은 저장하지 않고 `status != done && due_at < now`로 계산

## 화면
/login /signup /reset-password · / /assignments /timetable /calendar /projects /projects/:id
/focus /campus /expenses /files /analytics /notifications /settings
PC: 좌측 사이드바 + 상단 검색·알림 + 본문 + (선택) 우측 패널.
모바일: 하단 탭(홈, 과제, 시간표, 캘린더, 더보기).

## 디자인 시스템
- 색: 배경 #FFFFFF, 옅은 면 #F3F6FB, 글자 네이비 #14213D, 포인트 #2F5BEA, 위험 #D64545, 완료 #16845B
- 글꼴: Pretendard. 숫자는 tabular-nums
- 간격 4px 배수, 모서리: 입력 8px / 카드 14px
- 특징 요소: 홈의 "오늘 흐름" 타임라인(수업·공강·마감을 한 줄에). 나머지는 절제

## 단계
1 초기 설정 · 2 공통 컴포넌트 · 3 인증 화면 · 4 대시보드 · 5 과제 · 6 시간표 · 7 캘린더 · 8 집중/통계
9 생활비/자료 · 10 팀 · 11 캠퍼스/알림 · 12 Supabase 연동 · 13 반응형 · 14 보안/테스트 · 15 배포
(3~11단계는 로컬 모드로 먼저 만들고 12단계에서 Supabase 구현을 연결)
