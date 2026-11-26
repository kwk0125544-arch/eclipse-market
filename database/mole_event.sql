-- Run once in Supabase SQL Editor. One entry per account per Korean calendar day.
create table if not exists public.mole_event_entries (
  user_id uuid not null references auth.users(id) on delete cascade,
  play_date date not null,
  started_at timestamptz not null default now(),
  primary key (user_id, play_date)
);
alter table public.mole_event_entries enable row level security;
revoke all on public.mole_event_entries from anon, authenticated;

create or replace function public.mole_event_status()
returns boolean language sql security definer set search_path = '' as $$
  select exists (
    select 1 from public.mole_event_entries
    where user_id = auth.uid() and play_date = (now() at time zone 'Asia/Seoul')::date
  );
$$;

create or replace function public.mole_event_start()
returns boolean language plpgsql security definer set search_path = '' as $$
begin
  if auth.uid() is null then return false; end if;
  insert into public.mole_event_entries (user_id, play_date)
  values (auth.uid(), (now() at time zone 'Asia/Seoul')::date)
  on conflict do nothing;
  return found;
end;
$$;
revoke all on function public.mole_event_status() from public, anon;
revoke all on function public.mole_event_start() from public, anon;
grant execute on function public.mole_event_status() to authenticated;
grant execute on function public.mole_event_start() to authenticated;
