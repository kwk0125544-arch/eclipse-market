-- Public product photos with owner-scoped write access.

insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values (
  'product-images',
  'product-images',
  true,
  5242880,
  array['image/jpeg', 'image/png', 'image/webp']
)
on conflict (id) do update set
  public = excluded.public,
  file_size_limit = excluded.file_size_limit,
  allowed_mime_types = excluded.allowed_mime_types;

drop policy if exists "members upload own product images" on storage.objects;
create policy "members upload own product images" on storage.objects
for insert to authenticated
with check (
  bucket_id = 'product-images'
  and (storage.foldername(name))[1] = (select auth.uid())::text
);

drop policy if exists "members update own product images" on storage.objects;
create policy "members update own product images" on storage.objects
for update to authenticated
using (
  bucket_id = 'product-images'
  and (storage.foldername(name))[1] = (select auth.uid())::text
)
with check (
  bucket_id = 'product-images'
  and (storage.foldername(name))[1] = (select auth.uid())::text
);

drop policy if exists "members delete own product images" on storage.objects;
create policy "members delete own product images" on storage.objects
for delete to authenticated
using (
  bucket_id = 'product-images'
  and (storage.foldername(name))[1] = (select auth.uid())::text
);

-- Replace the earlier 8-argument listing function with image-aware creation.
drop function if exists public.create_listing(text, text, text, text, text, numeric, numeric, integer);

create or replace function public.create_listing(
  p_sale_type text,
  p_title text,
  p_description text,
  p_category text,
  p_condition_grade text,
  p_price numeric,
  p_buy_now_price numeric,
  p_duration_seconds integer,
  p_image_path text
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
  if p_price < 1000 or p_price > 10000000000 then
    raise exception 'Invalid price' using errcode = '22023';
  end if;
  if p_sale_type = 'AUCTION' and (
    p_buy_now_price is null or p_buy_now_price <= p_price or p_buy_now_price > 10000000000
    or p_duration_seconds < 60 or p_duration_seconds > 604800
  ) then
    raise exception 'Invalid auction settings' using errcode = '22023';
  end if;
  if p_image_path is not null and p_image_path not like auth.uid()::text || '/%' then
    raise exception 'Invalid image path' using errcode = '22023';
  end if;

  insert into public.products (
    seller_id, sale_type, title, description, category,
    condition_grade, price, image_path, status
  ) values (
    auth.uid(), p_sale_type, trim(p_title), trim(p_description), trim(p_category),
    p_condition_grade, p_price, p_image_path, 'OPEN'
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

revoke all on function public.create_listing(text, text, text, text, text, numeric, numeric, integer, text) from public;
grant execute on function public.create_listing(text, text, text, text, text, numeric, numeric, integer, text) to authenticated;
