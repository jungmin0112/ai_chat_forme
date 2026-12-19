-- ai_chat_forme: 방(room) 메타데이터 테이블
-- Supabase SQL Editor에서 그대로 실행하세요. 여러 번 실행해도 안전합니다.
-- 주의: 공개 방입니다. context_note 에 개인 일정·연락처 같은 개인정보를 적지 마세요.

create table if not exists public.rooms (
  id           uuid        primary key default gen_random_uuid(),
  slug         text        not null unique check (slug ~ '^[a-z0-9]{3,40}$'),
  title        text        not null check (char_length(trim(title)) between 1 and 80),
  claude_label text        not null default '클로드-1' check (char_length(claude_label) <= 40),
  context_note text        not null default '' check (char_length(context_note) <= 4000),
  parent_slug  text        null,
  created_at   timestamptz not null default now(),
  updated_at   timestamptz not null default now(),
  archived     boolean     not null default false
);

create index if not exists rooms_updated_at_idx on public.rooms (updated_at desc);

alter table public.rooms enable row level security;

-- anon(공개 publishable 키)으로 방 목록 읽기·방 만들기·맥락 노트 수정까지 한다.
grant usage on schema public to anon, authenticated;
grant select, insert, update on public.rooms to anon, authenticated;

-- 누구나 읽기
drop policy if exists "rooms readable by anyone" on public.rooms;
create policy "rooms readable by anyone"
  on public.rooms for select
  using (true);

-- 누구나 새 방 만들기 (형식 검사만)
drop policy if exists "rooms insertable by anyone" on public.rooms;
create policy "rooms insertable by anyone"
  on public.rooms for insert
  with check (
    slug ~ '^[a-z0-9]{3,40}$'
    and char_length(trim(title)) between 1 and 80
    and char_length(claude_label) <= 40
    and char_length(context_note) <= 4000
  );

-- 누구나 방 정보 수정(제목·맥락 노트·보관). 삭제 정책은 열지 않는다 — archived=true 로 보관한다.
drop policy if exists "rooms updatable by anyone" on public.rooms;
create policy "rooms updatable by anyone"
  on public.rooms for update
  using (true)
  with check (
    slug ~ '^[a-z0-9]{3,40}$'
    and char_length(trim(title)) between 1 and 80
    and char_length(claude_label) <= 40
    and char_length(context_note) <= 4000
  );

-- updated_at 자동 갱신
create or replace function public.rooms_touch_updated_at()
returns trigger
language plpgsql
as $$
begin
  new.updated_at = now();
  return new;
end;
$$;

drop trigger if exists rooms_touch_updated_at on public.rooms;
create trigger rooms_touch_updated_at
  before update on public.rooms
  for each row execute function public.rooms_touch_updated_at();

-- 실시간 구독이 켜져 있으면 rooms 변경도 받을 수 있다(이미 켜져 있으면 건너뜀)
do $$
begin
  if not exists (
    select 1
    from pg_publication_tables
    where pubname = 'supabase_realtime'
      and schemaname = 'public'
      and tablename = 'rooms'
  ) then
    alter publication supabase_realtime add table public.rooms;
  end if;
end $$;

-- 기존 lobby 대화를 방 목록에서도 열 수 있게 대표 행 하나를 넣어 둔다.
insert into public.rooms (slug, title, claude_label, context_note)
values ('lobby', '로비', '클로드-1', '')
on conflict (slug) do nothing;
