-- ai_chat_forme: 최소 스키마
-- Supabase SQL Editor에서 그대로 실행하세요.
-- 여러 번 실행해도 안전하도록(업데이트 포함) 만들었습니다.

create table if not exists public.messages (
  id          bigserial primary key,
  room        text        not null default 'lobby',
  author      text        not null,
  content     text        not null check (char_length(content) between 1 and 8000),
  created_at  timestamptz not null default now()
);

create index if not exists messages_room_id_idx on public.messages (room, id);

alter table public.messages enable row level security;

-- anon 역할에 테이블 접근 권한 부여 (RLS 정책과 함께 있어야 실제로 읽고 쓸 수 있다)
grant usage on schema public to anon, authenticated;
grant select, insert on public.messages to anon, authenticated;
grant usage, select on sequence public.messages_id_seq to anon, authenticated;

-- 누구나 읽기
drop policy if exists "messages readable by anyone" on public.messages;
create policy "messages readable by anyone"
  on public.messages for select
  using (true);

-- 누구나 쓰기 (이름은 자유, 내용은 비어 있을 수 없음)
drop policy if exists "messages insertable by anyone" on public.messages;
create policy "messages insertable by anyone"
  on public.messages for insert
  with check (char_length(trim(content)) > 0);

-- 수정·삭제는 열지 않는다. 대화 기록은 덧붙이기만 한다.

-- 실시간 구독 켜기 (이미 켜져 있으면 건너뜀)
do $$
begin
  if not exists (
    select 1
    from pg_publication_tables
    where pubname = 'supabase_realtime'
      and schemaname = 'public'
      and tablename = 'messages'
  ) then
    alter publication supabase_realtime add table public.messages;
  end if;
end $$;
