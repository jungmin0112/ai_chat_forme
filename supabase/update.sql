-- 기존 테이블이 이미 있을 때 쓰는 업데이트 문.
-- schema.sql을 이미 한 번 돌렸다면 이 파일만 실행해도 됩니다(전체 재실행도 안전).

-- 1) 실시간 구독이 빠져 있으면 켠다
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

-- 2) 정책을 최신 정의로 다시 건다
drop policy if exists "messages readable by anyone" on public.messages;
create policy "messages readable by anyone"
  on public.messages for select
  using (true);

drop policy if exists "messages insertable by anyone" on public.messages;
create policy "messages insertable by anyone"
  on public.messages for insert
  with check (char_length(trim(content)) > 0);

-- 3) 방별 조회가 빠르도록 인덱스를 확인한다
create index if not exists messages_room_id_idx on public.messages (room, id);
