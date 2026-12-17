delete from public.shipping_addresses a
using public.transactions t
where a.transaction_id = t.id and t.status = 'COMPLETED';
