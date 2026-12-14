-- CAMPUS FLOW 초기 스키마 (PostgreSQL 15+ / Supabase). 시각은 timestamptz(UTC) 저장, 표시는 Asia/Seoul.
create table universities(id uuid primary key default gen_random_uuid(), name text not null, created_by uuid references auth.users on delete set null default auth.uid(), created_at timestamptz not null default now());
create table profiles(id uuid primary key references auth.users on delete cascade, display_name text not null default '', university_id uuid references universities on delete set null, university_name text, department text, grade smallint check(grade between 1 and 6), created_at timestamptz not null default now());
create table user_settings(user_id uuid primary key references auth.users on delete cascade, theme text not null default 'light' check(theme in('light','dark')), notify_assignments boolean not null default true, notify_events boolean not null default true, notify_projects boolean not null default true, daily_focus_goal_min int not null default 120 check(daily_focus_goal_min>=0), monthly_budget bigint not null default 0 check(monthly_budget>=0), profile_visible boolean not null default true);
create table subjects(id uuid primary key default gen_random_uuid(), user_id uuid not null default auth.uid() references auth.users on delete cascade, name text not null, professor text, color text not null default '#2F5BEA', unique(id,user_id));
create table assignments(id uuid primary key default gen_random_uuid(), user_id uuid not null default auth.uid() references auth.users on delete cascade, subject_id uuid, title text not null check(length(trim(title))>0), description text, memo text, priority smallint not null default 2 check(priority between 1 and 3), status text not null default 'todo' check(status in('todo','doing','done')), progress smallint not null default 0 check(progress between 0 and 100), due_at timestamptz not null, estimated_min int check(estimated_min>=0), actual_min int check(actual_min>=0), created_at timestamptz not null default now(), unique(id,user_id), foreign key(subject_id,user_id) references subjects(id,user_id) on delete set null(subject_id));
create table schedules(id uuid primary key default gen_random_uuid(), user_id uuid not null default auth.uid() references auth.users on delete cascade, subject_id uuid, title text not null, professor text, room text, day_of_week smallint not null check(day_of_week between 1 and 7), start_time time not null, end_time time not null, color text not null default '#2F5BEA', check(end_time>start_time), foreign key(subject_id,user_id) references subjects(id,user_id) on delete set null(subject_id));
create table projects(id uuid primary key default gen_random_uuid(), owner_id uuid not null default auth.uid() references auth.users on delete cascade, name text not null, description text, due_at timestamptz, created_at timestamptz not null default now());
create table project_members(project_id uuid references projects on delete cascade, user_id uuid references auth.users on delete cascade, role text not null default 'member' check(role in('owner','member')), duty text, primary key(project_id,user_id));
create table project_tasks(id uuid primary key default gen_random_uuid(), project_id uuid not null references projects on delete cascade, assignee_id uuid, title text not null, status text not null default 'todo' check(status in('todo','doing','done')), due_at timestamptz, foreign key(project_id,assignee_id) references project_members(project_id,user_id) on delete set null(assignee_id));
create table events(id uuid primary key default gen_random_uuid(), user_id uuid not null default auth.uid() references auth.users on delete cascade, project_id uuid references projects on delete cascade, title text not null, memo text, starts_at timestamptz not null, ends_at timestamptz not null, check(ends_at>=starts_at));
create table focus_sessions(id uuid primary key default gen_random_uuid(), user_id uuid not null default auth.uid() references auth.users on delete cascade, subject_id uuid, assignment_id uuid, mode text not null default 'pomodoro' check(mode in('pomodoro','free')), started_at timestamptz not null default now(), duration_sec int not null check(duration_sec>0), foreign key(subject_id,user_id) references subjects(id,user_id) on delete set null(subject_id), foreign key(assignment_id,user_id) references assignments(id,user_id) on delete set null(assignment_id));
create table expenses(id uuid primary key default gen_random_uuid(), user_id uuid not null default auth.uid() references auth.users on delete cascade, kind text not null check(kind in('income','expense')), amount bigint not null check(amount>0), category text not null default '기타', memo text, spent_on date not null default (now() at time zone 'Asia/Seoul')::date);
create table folders(id uuid primary key default gen_random_uuid(), user_id uuid not null default auth.uid() references auth.users on delete cascade, subject_id uuid, name text not null, unique(id,user_id), foreign key(subject_id,user_id) references subjects(id,user_id) on delete set null(subject_id));
create table files(id uuid primary key default gen_random_uuid(), user_id uuid not null default auth.uid() references auth.users on delete cascade, project_id uuid references projects on delete cascade, folder_id uuid, assignment_id uuid, name text not null, storage_path text not null unique, size_bytes bigint not null default 0, tags text[] not null default '{}', created_at timestamptz not null default now(), foreign key(folder_id,user_id) references folders(id,user_id) on delete set null(folder_id), foreign key(assignment_id,user_id) references assignments(id,user_id) on delete set null(assignment_id));
create table campus_places(id uuid primary key default gen_random_uuid(), user_id uuid not null default auth.uid() references auth.users on delete cascade, university_id uuid references universities on delete set null, category text not null default 'building' check(category in('building','room','facility','printer','lounge')), name text not null, location text, memo text, is_favorite boolean not null default false);
create table notifications(id uuid primary key default gen_random_uuid(), user_id uuid not null default auth.uid() references auth.users on delete cascade, type text not null check(type in('assignment','event','project')), title text not null, ref_id uuid, is_read boolean not null default false, created_at timestamptz not null default now());

create index on assignments(user_id,due_at);
create index on schedules(user_id,day_of_week);
create index on events(user_id,starts_at);
create index on events(project_id);
create index on focus_sessions(user_id,started_at);
create index on expenses(user_id,spent_on);
create index on files(user_id);
create index on files(project_id);
create index on project_members(user_id);
create index on project_tasks(project_id);
create index on notifications(user_id,is_read,created_at);
create index on subjects(user_id);
create index on folders(user_id);
create index on campus_places(user_id);

-- 권한 함수 (RLS 재귀 방지)
create function is_member(p uuid) returns boolean language sql stable security definer set search_path=public as $$ select exists(select 1 from project_members where project_id=p and user_id=auth.uid()) $$;
create function is_owner(p uuid) returns boolean language sql stable security definer set search_path=public as $$ select exists(select 1 from projects where id=p and owner_id=auth.uid()) $$;
create function shares_project(u uuid) returns boolean language sql stable security definer set search_path=public as $$ select exists(select 1 from project_members a join project_members b using(project_id) where a.user_id=auth.uid() and b.user_id=u) $$;

-- 회원가입 때 받은 이름(user_metadata.display_name)을 profiles.display_name에 채운다
create or replace function on_new_user() returns trigger language plpgsql security definer set search_path=public as $$ begin insert into profiles(id,display_name) values(new.id,coalesce(trim(new.raw_user_meta_data->>'display_name'),'')); insert into user_settings(user_id) values(new.id); return new; end $$;
create trigger t_new_user after insert on auth.users for each row execute function on_new_user();
create function on_new_project() returns trigger language plpgsql security definer set search_path=public as $$ begin insert into project_members(project_id,user_id,role) values(new.id,new.owner_id,'owner'); return new; end $$;
create trigger t_new_project after insert on projects for each row execute function on_new_project();

grant usage on schema public to authenticated;
grant select,insert,update,delete on all tables in schema public to authenticated;
revoke update on project_members from authenticated;
grant update(role,duty) on project_members to authenticated;

do $$ declare t text; begin
  foreach t in array array['universities','profiles','user_settings','subjects','assignments','schedules','projects','project_members','project_tasks','events','focus_sessions','expenses','folders','files','campus_places','notifications'] loop
    execute format('alter table %I enable row level security',t); end loop;
  foreach t in array array['user_settings','subjects','assignments','schedules','focus_sessions','expenses','folders','campus_places','notifications'] loop
    execute format('create policy own on %I for all to authenticated using(user_id=auth.uid()) with check(user_id=auth.uid())',t); end loop;
end $$;
create policy uni_read on universities for select to authenticated using(created_by is null or created_by=auth.uid());
create policy uni_add on universities for insert to authenticated with check(created_by=auth.uid());
create policy prof_read on profiles for select to authenticated using(id=auth.uid() or shares_project(id));
create policy prof_edit on profiles for update to authenticated using(id=auth.uid()) with check(id=auth.uid());
create policy p_read on projects for select to authenticated using(owner_id=auth.uid() or is_member(id));
create policy p_add on projects for insert to authenticated with check(owner_id=auth.uid());
create policy p_edit on projects for update to authenticated using(owner_id=auth.uid()) with check(owner_id=auth.uid());
create policy p_del on projects for delete to authenticated using(owner_id=auth.uid());
-- 멤버 추가 정책은 일부러 없음: 10단계의 초대 수락 함수로만 추가
create policy m_read on project_members for select to authenticated using(is_member(project_id));
create policy m_edit on project_members for update to authenticated using(is_owner(project_id) and role<>'owner') with check(is_owner(project_id) and role='member');
create policy m_del on project_members for delete to authenticated using(role<>'owner' and (is_owner(project_id) or user_id=auth.uid()));
create policy task_all on project_tasks for all to authenticated using(is_member(project_id)) with check(is_member(project_id));
do $$ declare t text; begin foreach t in array array['events','files'] loop
  execute format('create policy shared on %I for all to authenticated using((project_id is null and user_id=auth.uid()) or is_member(project_id)) with check((project_id is null and user_id=auth.uid()) or is_member(project_id))',t);
end loop; end $$;

-- Storage 경로: users/{user_id}/파일  또는  projects/{project_id}/파일
insert into storage.buckets(id,name,public) values('files','files',false);
create policy files_access on storage.objects for all to authenticated
using(bucket_id='files' and (((storage.foldername(name))[1]='users' and (storage.foldername(name))[2]=auth.uid()::text) or ((storage.foldername(name))[1]='projects' and exists(select 1 from public.project_members m where m.user_id=auth.uid() and m.project_id::text=(storage.foldername(name))[2]))))
with check(bucket_id='files' and (((storage.foldername(name))[1]='users' and (storage.foldername(name))[2]=auth.uid()::text) or ((storage.foldername(name))[1]='projects' and exists(select 1 from public.project_members m where m.user_id=auth.uid() and m.project_id::text=(storage.foldername(name))[2]))));
