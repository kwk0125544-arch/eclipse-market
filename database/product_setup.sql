-- Secure, atomic product and auction creation for signed-in users.

grant insert on table public.auctions to authenticated;

drop policy if exists "sellers create own auctions" on public.auctions;
create policy "sellers create own auctions" on public.auctions
for insert to authenticated
with check (
  exists (
    select 1 from public.products
    where products.id = auctions.product_id
      and products.seller_id = (select auth.uid())
  )
  and current_price = start_price
  and winner_id is null
  and version = 0
  and status in ('SCHEDULED', 'OPEN')
);

create or replace function public.create_listing(
  p_sale_type text,
  p_title text,
  p_description text,
  p_category text,
  p_condition_grade text,
  p_price numeric,
  p_buy_now_price numeric,
  p_duration_seconds integer
)
returns bigint
language plpgsql
security invoker
set search_path = ''
as $$
declare
  listing_id bigint;
begin
  if auth.uid() is null then
    raise exception 'Authentication required' using errcode = '42501';
  end if;

  if p_sale_type not in ('FIXED_PRICE', 'AUCTION') then
    raise exception 'Invalid sale type' using errcode = '22023';
  end if;

  if length(trim(p_title)) < 2 or length(trim(p_title)) > 150 then
    raise exception 'Invalid title' using errcode = '22023';
  end if;

  if p_price < 1000 or p_price > 100000000 then
    raise exception 'Invalid price' using errcode = '22023';
  end if;

  if p_sale_type = 'AUCTION' and (
    p_buy_now_price is null or p_buy_now_price <= p_price
    or p_duration_seconds < 60 or p_duration_seconds > 604800
  ) then
    raise exception 'Invalid auction settings' using errcode = '22023';
  end if;

  insert into public.products (
    seller_id, sale_type, title, description, category,
    condition_grade, price, image_path, status
  ) values (
    auth.uid(), p_sale_type, trim(p_title), trim(p_description), trim(p_category),
    p_condition_grade, p_price, null, 'OPEN'
  ) returning id into listing_id;

  if p_sale_type = 'AUCTION' then
    insert into public.auctions (
      product_id, start_price, current_price, buy_now_price,
      bid_increment, starts_at, ends_at, status
    ) values (
      listing_id, p_price, p_price, p_buy_now_price,
      5000, now(), now() + make_interval(secs => p_duration_seconds), 'OPEN'
    );
  end if;

  return listing_id;
end;
$$;

revoke all on function public.create_listing(text, text, text, text, text, numeric, numeric, integer) from public;
grant execute on function public.create_listing(text, text, text, text, text, numeric, numeric, integer) to authenticated;
