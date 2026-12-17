alter table public.messages add column if not exists seller_content varchar(2000);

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
