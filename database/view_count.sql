-- 조회수: products.view_count is raised only by the Java auction server.
alter table public.products add column if not exists view_count bigint not null default 0;

-- Signed-in users may update their own products through Supabase, but not the view count.
create or replace function public.keep_view_count()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if current_user in ('anon', 'authenticated') then
    new.view_count := old.view_count;
  end if;
  return new;
end;
$$;

drop trigger if exists products_keep_view_count on public.products;
create trigger products_keep_view_count before update on public.products
for each row execute function public.keep_view_count();
