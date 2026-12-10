-- 거래 완료 때 배송지를 지우기 전에 이미 완료된 거래의 배송지를 지운다. Supabase SQL Editor에서 한 번 실행한다.
-- 이제 Java 서버는 거래 완료를 저장할 때 같은 트랜잭션에서 배송지를 지운다(JdbcReviews.complete).
delete from public.shipping_addresses a
using public.transactions t
where a.transaction_id = t.id and t.status = 'COMPLETED';
