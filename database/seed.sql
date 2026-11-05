USE eclipse_market;

INSERT INTO users (login_id, password_hash, nickname)
VALUES
  ('seller_demo', 'demo-not-for-production', '소리수집가'),
  ('buyer_demo', 'demo-not-for-production', '취향탐험가')
ON DUPLICATE KEY UPDATE nickname = VALUES(nickname);

