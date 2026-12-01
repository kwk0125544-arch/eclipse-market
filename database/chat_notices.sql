-- 채팅방 거래 알림을 구매자용과 판매자용으로 나눕니다. Run once in the Supabase SQL Editor (after shipping.sql).
-- content is what the buyer sees; seller_content, when set, is what the seller of the product sees instead.
-- The Java server sends each person only their own text. Ordinary messages never use seller_content.
alter table public.messages add column if not exists seller_content varchar(2000);

-- Notices written before this change held both people's instructions. Their first line stays as it was.
-- Only SYSTEM notices with these exact wordings change, so running this again changes nothing.
update public.messages set
  content = split_part(content, E'\n', 1) || E'\n위쪽에서 배송지를 입력하고, 물건을 받은 뒤 ''거래 완료''를 눌러 주세요.',
  seller_content = split_part(content, E'\n', 1) || E'\n구매자가 배송지를 입력하면 확인하고 상품을 보내 주세요.'
where kind = 'SYSTEM' and seller_content is null and content like '💳 %' and (
  content like E'%\n구매자는 위쪽에서 배송지를 입력하고, 상품을 받은 뒤 ''거래 완료''를 눌러 주세요.\n판매자는 배송지를 확인하고 상품을 보내 주세요.'
  or content like E'%\n판매자는 상품을 보내 주시고, 구매자는 상품을 받은 뒤 ''거래 완료''를 눌러 주세요.');

update public.messages set
  content = replace(split_part(content, E'\n', 1), '구매자가 ', '') || E'\n물건을 받은 뒤 위쪽의 ''거래 완료''를 눌러 주세요.',
  seller_content = split_part(content, E'\n', 1) || E'\n위쪽의 ''배송지 보기''에서 확인하고 상품을 보내 주세요.'
where kind = 'SYSTEM' and seller_content is null and content like '📦 %'
  and content like E'%\n판매자는 위쪽의 ''배송지 보기''에서 확인해 주세요.';
