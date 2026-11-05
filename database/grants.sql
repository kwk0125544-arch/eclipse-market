-- Run once after schema.sql when automatic table exposure is disabled.
-- Grants allow an operation to reach the RLS policies; they do not bypass RLS.

revoke all on table public.profiles, public.products, public.auctions, public.bids,
  public.transactions, public.chat_rooms, public.chat_room_members, public.messages,
  public.favorites from anon, authenticated;

grant select on table public.profiles, public.products, public.auctions to anon, authenticated;
grant insert, update on table public.profiles, public.products to authenticated;
grant select on table public.bids, public.transactions, public.favorites to authenticated;
grant insert, delete on table public.favorites to authenticated;
grant usage, select on all sequences in schema public to authenticated;
