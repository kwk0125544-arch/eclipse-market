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

-- Who was last counted for which product. One row per person per product; the Java
-- server counts that person again only when their row is 24 hours old.
-- viewer is 'user:<account id>' when signed in, otherwise 'visitor:<browser id>'.
create table if not exists public.product_views (
  product_id bigint not null references public.products(id) on delete cascade,
  viewer varchar(80) not null,
  counted_at timestamptz not null default now(),
  primary key (product_id, viewer)
);
alter table public.product_views enable row level security;
-- Only the Java server reads or writes it; browsers never see who viewed what.
revoke all on table public.product_views from anon, authenticated;
