-- 안 읽은 채팅: how far each person has read in each chat room. Run once in the Supabase SQL Editor (after chat_notices.sql).
-- Messages that already exist count as read. Running this again does not mark newer messages as read.
do $$
begin
  if not exists (select 1 from information_schema.columns
                 where table_schema = 'public' and table_name = 'chat_room_members' and column_name = 'last_read_id') then
    alter table public.chat_room_members add column last_read_id bigint not null default 0;
    update public.chat_room_members m set last_read_id =
      coalesce((select max(id) from public.messages where room_id = m.room_id), 0);
  end if;
end $$;
create index if not exists idx_messages_room_id on public.messages(room_id, id);
