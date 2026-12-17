create table if not exists public.shipping_addresses (
  transaction_id bigint primary key references public.transactions(id) on delete cascade,
  recipient varchar(40) not null,
  phone varchar(12) not null check (phone ~ '^0[0-9]{8,11}$'),
  postcode varchar(5) not null check (postcode ~ '^[0-9]{5}$'),
  address varchar(200) not null,
  detail varchar(100) not null default '',
  request varchar(100) not null default '',
  updated_at timestamptz not null default now()
);

alter table public.shipping_addresses enable row level security;
revoke all on table public.shipping_addresses from anon, authenticated;
