# TCP 메시지 프로토콜

웹 서버와 Java 경매 서버는 UTF-8 JSON Lines 형식으로 통신합니다. 한 줄이 하나의 완전한 메시지이며 각 메시지는 줄바꿈 문자로 끝납니다.

## 공통 필드

- type: 이벤트 또는 명령 이름
- requestId: 요청과 응답을 연결하는 고유 값
- sentAt: ISO 8601 형식 전송 시각

## 초기 연결 확인

요청:

    {"type":"PING","requestId":"ping-1","sentAt":"2026-11-06T00:00:00+09:00"}

응답:

    {"type":"PONG","requestId":"ping-1","service":"auction-server"}

## 현재 구현된 입찰 명령

`AUCTION_REGISTER`는 `auctionId`, `sellerId`, `startPrice`, `bidIncrement`, `buyNowPrice`, `endsAtEpochMs`를 전달합니다. 같은 경매 ID를 다시 등록하면 거절합니다.

`BID_PLACE`는 `auctionId`, `bidderId`, `amount`, `requestId`를 전달합니다. 서버는 경매별 동기화 구역에서 마감 시각, 판매자 본인 여부, 최소 입찰가와 즉시구매가를 검사합니다. 응답은 `BID_ACCEPTED` 또는 `BID_REJECTED`이며, 승인 시 `currentPrice`, `version`, `endsAt`, `extended`가 포함됩니다.

`AUCTION_GET`은 `auctionId`로 현재 메모리 상태를 조회합니다.

메모리 명령은 프로토콜과 동시성 엔진을 검증하기 위한 시안입니다. 서버 재시작 시 초기화되므로 실제 웹 입찰은 아래 DB 명령을 사용합니다.

## DB 입찰 명령

웹 서버가 로그인 쿠키를 Supabase Auth로 검증한 뒤 `BID_PLACE_DB`를 Java 서버에 보냅니다. 필드는 `requestId`, `auctionId`, `bidderId`, `amount`입니다. Java 서버는 PostgreSQL에서 해당 경매 행을 `FOR UPDATE`로 잠그고 최저가·판매자·마감 시각을 검사한 후 `bids` 삽입과 `auctions` 최고가 및 버전 갱신을 한 트랜잭션으로 커밋합니다. 성공 응답 `BID_ACCEPTED`는 웹 서버가 WebSocket으로 브라우저에 전달합니다.

같은 잠금 안에서 직전 최고 입찰자를 찾아 두고, 커밋 후 다른 사람이 더 높게 불렀으면 그 사람에게만 `OUTBID`를 보냅니다(자기 입찰을 스스로 올린 경우는 보내지 않습니다). 즉시구매 가격이 없는 경매는 입찰가 상한이 없습니다.

최소 입찰가는 `현재가 + 입찰 단위`이고, 입찰 단위는 가격대에 따라 커집니다(판매자가 정한 `bid_increment`가 더 크면 그 값). 100만 원 미만 1,000원, 1,000만 원 미만 1만 원, 1억 미만 10만 원, 10억 미만 100만 원, 그 이상 1,000만 원입니다(`JdbcBidding.minimumStep`, 화면의 `bidStep`). 시작가, 즉시구매가, 입찰 금액의 상한은 100억 원입니다(`database/price_limits.sql`, 웹 서버 `MAX_PRICE`).

`BID_ACCEPTED`에는 `bidId`, `bidder`(가린 닉네임, 예: `울*라`), `at`(입찰 시각)도 들어 있어 화면이 입찰 기록에 한 줄을 바로 추가합니다. 채널 이벤트에는 `bidderId`도 들어 있지만, 웹 서버가 이것으로 입찰한 본인 화면에만 `mine: true`를 붙이고 브라우저로 보내기 전에 지웁니다.

입찰 기록 조회 `BID_HISTORY`: `requestId`, `auctionId`, `userId`(로그아웃 상태면 빈 문자열). 응답 `BID_HISTORY`는 `bids`(금액 높은 순 최대 50개, 각 항목 `id`, `bidder`, `mine`, `amount`, `at`)와 참여자 수 `bidderCount`입니다. 닉네임은 Java 서버에서 첫 글자와 마지막 글자만 남기고 가리므로 실제 닉네임은 브라우저로 가지 않습니다. 웹 서버 API: `GET /api/auctions/:id/bids`.

DB 경로는 `DATABASE_URL`, `DATABASE_USER`, `DATABASE_PASSWORD`가 로컬 `.env`에 설정되어야 합니다. Java 서버는 루프백 주소에서만 TCP를 수신합니다. 메모리 명령은 시안 테스트용이며 DB 입찰과 상태를 공유하지 않습니다.

## 1:1 일반 거래 채팅

웹 서버는 HTTP 요청의 로그인 쿠키를 Supabase Auth로 확인한 다음 아래 명령에 검증된 `userId`를 넣어 Java 서버에 전달합니다.

- `CHAT_OPEN`: `productId`, `userId`. Java 서버가 판매자 본인 여부를 확인하고 상품별·구매자별 1:1 방을 생성하거나 기존 방을 반환합니다.
- `CHAT_LIST`: `userId`. 해당 사용자가 참여한 방만 반환합니다. 상품 상태 `product_status`와 거래가 있는 방인지(`has_trade`), 마지막 메시지 번호(`last_message_id`), 상대가 보낸 안 읽은 메시지 수(`unread`)도 함께 줍니다.
- `CHAT_HISTORY`: `roomId`, `userId`. 방 멤버에게만 최근 메시지 200개를 오래된 순서로 반환합니다. 메시지의 `kind`는 사용자가 보낸 `TEXT` 또는 서버가 남긴 거래 알림 `SYSTEM`입니다.
- `CHAT_READ`: `roomId`, `userId`, `messageId`. 방 멤버가 어디까지 읽었는지 `chat_room_members.last_read_id`(`database/chat_read.sql`)에 저장합니다. 값은 뒤로 가지 않고 그 방의 마지막 메시지를 넘지 않습니다. 응답 `CHAT_READ_SAVED`. 같은 계정의 다른 화면에도 빨간 점이 꺼지도록 `CHAT_READ`를 본인에게만 보냅니다. 방이 실제로 화면에 보일 때만 읽은 것으로 처리합니다. 웹 서버 API: `POST /api/chat/rooms/:id/read`.
- `CHAT_SEND`: `roomId`, `userId`, `content`. 멤버만 메시지를 DB에 저장할 수 있습니다. 이모티콘은 `content`에 `[EMOTICON:win]` 같은 코드로 보내고, 브라우저가 이 코드를 그림으로 표시합니다.

메시지 저장 성공 후 웹 서버는 `CHAT_MESSAGE`를 방의 두 멤버가 연결한 WebSocket에만 보냅니다. 채팅방 생성은 판매자에게 `CHAT_ROOM_CREATED`로 알립니다. 일반 상품 채팅은 `PRODUCT_INQUIRY` 방을 사용하고, 낙찰 후에는 아래 자동 마감 과정에서 `PRIVATE_TRADE` 방이 만들어집니다.

## 이벤트 구독과 경매 자동 마감

웹 서버는 시작할 때 Java 서버와 TCP 연결 하나를 계속 열어 두고 `SUBSCRIBE`를 보냅니다. Java 서버는 `SUBSCRIBED`로 응답하고, 이후 요청이 없어도 이 연결로 이벤트를 먼저 보냅니다(서버 푸시). 연결이 끊기면 웹 서버가 3초 후 다시 연결합니다.

    {"type":"SUBSCRIBE","requestId":"...","source":"web-server"}
    {"type":"SUBSCRIBED","requestId":"..."}

Java 서버의 `ScheduledExecutorService`가 1초마다 `status='OPEN'`이고 `ends_at`이 지난 경매를 찾습니다. 경매마다 하나의 트랜잭션에서 입찰과 같은 `auctions` 행을 `FOR UPDATE`로 잠근 뒤 상태와 마감 시각을 다시 확인합니다. 그래서 마감 직전 입찰로 시간이 연장되었거나 이미 마감된 경매는 건너뜁니다.

- 입찰이 없으면 `auctions.status`를 `EXPIRED`로 바꿉니다.
- 입찰이 있으면 최고가(같은 금액이면 먼저 들어온 입찰) 입찰자를 낙찰자로 정하고, 한 트랜잭션 안에서 `auctions`(`SOLD`, `winner_id`), `products`(`SOLD`), `transactions` 행, `PRIVATE_TRADE` 채팅방과 판매자·낙찰자 멤버를 저장합니다.

커밋 후 Java 서버가 구독 연결로 보내는 이벤트:

    {"type":"AUCTION_CLOSED","auctionId":12,"status":"SOLD","finalPrice":210000,"winnerId":"...","sellerId":"...","closedAt":"..."}
    {"type":"PRIVATE_CHAT_CREATED","auctionId":12,"roomId":7,"sellerId":"...","memberIds":["...","..."]}

웹 서버는 `AUCTION_CLOSED`를 모든 브라우저에 보내되 사용자 ID는 빼고 `youWon`/`youSold`만 붙입니다. `PRIVATE_CHAT_CREATED`는 두 멤버의 브라우저에만 `roomId`와 `role`(`buyer`/`seller`)로 보냅니다. 서버가 꺼져 있던 동안 마감 시간이 지난 경매는 다시 켜졌을 때 바로 마감됩니다.

## 서버끼리 이벤트 공유 (DB 알림 채널)

팀원마다 자기 컴퓨터에서 Java 서버와 웹 서버를 따로 실행하므로, 한 서버에서 생긴 이벤트는 그 서버에 붙은 브라우저에만 갔습니다. 이제 Java 서버는 이벤트를 바로 구독 연결로 보내지 않고 PostgreSQL 채널 `eclipse_events`에 `pg_notify`로 보냅니다. 모든 Java 서버가 시작할 때 이 채널을 `LISTEN`하고(`EventBus`), 들은 이벤트를 자기 구독 연결(웹 서버)로 넘깁니다. 그래서 어느 컴퓨터에서 처리했든 모든 브라우저가 받습니다. 채널 연결이 끊기면 3초 뒤 다시 연결하고, 그동안은 자기 웹 서버에만 보냅니다.

채널로 공유하는 이벤트:

    {"type":"BID_ACCEPTED","auctionId":12,"currentPrice":215000,"version":4,"endsAt":"...","extended":false}
    {"type":"CHAT_MESSAGE","message":{"id":31,"room_id":7,"sender_id":"...","content":"...","created_at":"..."},"memberIds":["...","..."]}
    {"type":"CHAT_ROOM_CREATED","roomId":7,"memberIds":["판매자 ID"]}
    {"type":"FAVORITE_COUNT","productId":12,"count":3}
    {"type":"VIEW_COUNT","productId":12,"count":41}
    {"type":"MOLE_CLEARED","player":"방**이"}
    {"type":"PRODUCT_PROMOTED","productId":12,"bumpedAt":"...","highlightUntil":"..."}
    {"type":"OUTBID","auctionId":12,"title":"...","currentPrice":220000,"memberIds":["직전 최고 입찰자 ID"]}
    {"type":"LIKED_AUCTION_ENDING","auctionId":12,"title":"...","endsAt":"...","memberIds":["..."]}

웹 서버는 `BID_ACCEPTED`, `FAVORITE_COUNT`, `VIEW_COUNT`, `MOLE_CLEARED`, `PRODUCT_PROMOTED`, `PRODUCT_CREATED`, `PRODUCT_UPDATED`, `PRODUCT_REMOVED`는 모든 브라우저에, `VIEWERS`는 합산해서 그 경매를 보는 브라우저에만, 나머지는 `memberIds`에 있는 계정의 브라우저에만 보냅니다(사용자 ID 목록은 브라우저로 보내지 않습니다). DB 연결은 서버 하나당 최대 4개를 재사용하고(`Db`), 채널용 연결 2개(듣기 1개, 보내기 1개)를 따로 씁니다. Supabase 무료 DB의 동시 연결 한도(15개)를 두 서버가 나눠 쓰기 위해서입니다. 이벤트는 바로 보내지 않고 대기 줄에 넣어 보내기 전용 스레드가 순서대로 보냅니다. 입찰·채팅·찜 처리 중에 연결을 하나 더 빌리면, 요청이 몰릴 때 모든 요청이 서로의 연결을 기다리며 멈출 수 있기 때문입니다.

## 찜

- `FAVORITE_TOGGLE`: `requestId`, `productId`, `userId`. 찜이 없으면 추가하고 있으면 지웁니다. 응답 `FAVORITE_UPDATED`: `productId`, `liked`, `count`. 커밋 후 `FAVORITE_COUNT`를 모든 서버로 보냅니다.
- `FAVORITE_SUMMARY`: `requestId`, `userId`(로그아웃 상태면 빈 문자열). 응답 `FAVORITES`: 상품별 찜 수 `counts`와 내가 찜한 상품 번호 `mine`.
- 브라우저는 RLS 때문에 자기 찜만 읽을 수 있으므로, 전체 찜 수는 Java 서버가 셉니다. 웹 서버 API: `GET /api/favorites`, `POST /api/favorites/:productId`.
- Java 타이머가 5초마다 1분 안에 끝나는 `OPEN` 경매 중 찜한 사람이 있는 경매를 찾아 `LIKED_AUCTION_ENDING`을 한 번 보냅니다.

## 조회수

- `PRODUCT_VIEW`: `requestId`, `productId`, `viewer`(로그인했으면 `user:계정ID`, 아니면 `visitor:브라우저ID`), `userId`(로그아웃 상태면 빈 문자열).
- 응답 `VIEW_COUNTED`: `productId`, `count`, `counted`(이번 요청으로 올랐는지). 실패하면 `VIEW_REJECTED`와 `message`(`Product not found` 등)를 돌려줍니다.
- 같은 사람은 같은 상품에 24시간에 한 번만 셉니다. 판매자가 자기 상품을 보는 건 세지 않습니다.
- 누가 언제 세어졌는지는 `product_views` 표(상품 번호 + 보는 사람이 기본 키)에 남깁니다. 서버 메모리가 아니라 DB에 있으므로 서버를 다시 켜도, 두 팀원의 서버가 나뉘어 있어도 같은 기준으로 셉니다.
- 기록 남기기와 조회수 올리기를 SQL 한 문장으로 처리합니다. 같은 사람이 동시에 두 번 요청해도 기본 키 때문에 두 번째 요청은 첫 번째가 끝날 때까지 기다렸다가 기록이 이미 있는 걸 보고 세지 않습니다. 조회수는 `view_count = view_count + 1`로 올리므로 여러 명이 동시에 봐도 빠지지 않습니다.
- 조회수가 오르면 `VIEW_COUNT`를 모든 서버로 보냅니다. 웹 서버 API: `POST /api/products/:productId/view` (본문 `{"visitorId":"..."}`).
- `products.view_count` 칸과 `product_views` 표는 `database/view_count.sql`로 추가합니다. 브라우저는 `product_views`를 읽을 수 없습니다. 사용자가 Supabase로 직접 상품을 수정해도 조회수는 바뀌지 않게 막았습니다.

## 즉시구매·낙찰 결제와 종료된 상품 조회

결제는 **모의 결제**입니다. 실제 돈은 나가지 않으며, 결제 수단만 고르고 카드번호나 계좌번호는 받지도 저장하지도 않습니다. `database/payments.sql`의 `payments`와 `messages.kind`를 씁니다.

- `PURCHASE`: `requestId`, `productId`, `buyerId`, `amount`(구매자가 본 가격), `method`(`CARD`, `TRANSFER`, `EASY_PAY`), `orderId`(결제창마다 만드는 UUID). 일반 상품과 경매 상품 모두 화면에서는 즉시구매라고 부릅니다. 웹 서버 API: `POST /api/products/:id/purchase`. 결제 없이 사던 `BUY_NOW`는 없앴습니다.
- 일반 상품은 판매 확정·수정·내리기와 같은 상품 행을, 경매는 입찰·자동 마감과 같은 경매 행을 `FOR UPDATE`로 잠급니다. 여러 명이 동시에 결제해도 한 명만 성공하고 나머지는 결제되지 않습니다. 일반 상품은 문의방 만들기(`CHAT_OPEN`)와 같은 잠금도 먼저 잡으므로 같은 구매자의 방이 두 개 생기지 않습니다.
- 결제 기록, 거래, 상품 `SOLD`, 채팅방, 채팅방 알림을 한 트랜잭션으로 저장합니다. 하나라도 실패하면 모두 취소됩니다. 일반 상품은 기존 문의방이 있으면 그 방을 쓰고, 경매는 전용 거래 채팅방을 만듭니다.
- 응답을 받지 못해 같은 `orderId`로 다시 보내면 새로 결제하지 않고 처음 결과를 돌려줍니다. 다른 사람이나 다른 상품이 쓴 `orderId`는 거절합니다.
- `TRADE_PAY`(낙찰 결제): 필드는 `PURCHASE`와 같고, `amount`는 낙찰가입니다. 입찰로 낙찰받은 경매는 마감 때 이미 `SOLD`가 되고 거래가 만들어지므로, 낙찰자가 거래 채팅방에서 나중에 결제합니다. Java 서버가 거래 행을 `FOR UPDATE`로 잠그고 낙찰자 본인인지, 아직 결제하지 않았는지, 금액이 낙찰가와 같은지 확인한 뒤 결제 기록과 채팅방 알림을 한 트랜잭션으로 저장합니다. 같은 `orderId`로 다시 보내면 처음 결과를 돌려줍니다. 성공 응답은 `PURCHASE_ACCEPTED`이고, 실패 응답 `PURCHASE_REJECTED`에는 `No trade`, `Not the buyer`, `Already paid`, `Trade closed`, `Not an auction`, `Price changed`가 있습니다. 웹 서버 API: `POST /api/trades/:id/pay`(`:id`는 상품 번호).
- 성공 응답 `PURCHASE_ACCEPTED`: `productId`, `amount`, `roomId`. 실패 응답 `PURCHASE_REJECTED`: `Product closed`, `Price changed`(결제하는 사이 가격이 바뀜), `Seller cannot buy`, `Buy-now unavailable`, `Product not found`, `Invalid order`, `Invalid method`.
- 채팅방 알림은 `kind`가 `SYSTEM`인 메시지입니다. 결제·배송지 알림은 한 행에 구매자용 문구(`content`)와 판매자용 문구(`seller_content`, `database/chat_notices.sql`)를 따로 저장합니다. `CHAT_HISTORY`와 `CHAT_LIST`는 보는 사람에게 맞는 문구만 `content`로 돌려주고, 실시간 `CHAT_MESSAGE`도 사람마다 따로 보냅니다. 예를 들어 "물건을 받은 뒤 '거래 완료'를 눌러 주세요"는 구매자에게만 갑니다. 사용자가 보내는 메시지는 항상 `TEXT`라서 가짜 결제 알림을 만들 수 없습니다. 커밋 후 판매자와 구매자에게만 `CHAT_MESSAGE`와 `TRADE_UPDATED`를 보냅니다. `PURCHASE`는 상품도 팔리므로, 일반 상품은 모든 화면에 `PRODUCT_UPDATED`를, 경매는 `AUCTION_CLOSED`와 `PRIVATE_CHAT_CREATED`를 보냅니다. 알림함에는 판매자에게 `SALE_PAID`, 구매자에게 `PAID`를 저장합니다.
- `CLOSED_PRODUCTS`: `requestId`, `userId`. 이 사용자가 판매했거나 낙찰받았거나 입찰한 종료 경매를 최근 순으로 최대 50개 돌려줍니다. 웹 서버의 `GET /api/me/products`가 내 상점 화면에 사용합니다.


## 배송지

결제한 거래(즉시구매, 낙찰 결제)의 구매자는 결제 직후 또는 나중에 채팅방에서 배송지를 입력하고, 거래 완료 전까지 수정할 수 있습니다. 거래 완료를 저장할 때 같은 트랜잭션에서 배송지를 지웁니다. 거래 완료 뒤에는 아무도 볼 수 없기 때문입니다. 사이트에서 결제하지 않는 판매 확정 거래에는 쓰지 않습니다. `database/shipping.sql`의 `shipping_addresses`(거래당 1개)를 씁니다.

- `SHIPPING_SAVE`: `requestId`, `userId`, `productId`, `recipient`(40자 이하), `phone`(0으로 시작하는 숫자 9~12자리, 공백과 `-`는 빼고 저장), `postcode`(숫자 5자리), `address`(200자 이하), `detail`, `request`(선택, 각각 100자 이하). 응답 `SHIPPING_SAVED`의 `result`는 `ENTERED`(처음 입력), `EDITED`(수정), `SAME`(바뀐 내용 없음, 알림도 없음)입니다. 웹 서버 API: `PUT /api/trades/:productId/shipping`.
- Java 서버가 거래 행을 `FOR UPDATE`로 잠그고 구매자 본인인지, 결제했는지, 거래가 진행 중인지 확인합니다. 결제와 거래 완료도 같은 행을 잠그므로 거래 완료 후에는 배송지를 바꿀 수 없습니다. 같은 내용을 다시 저장하면 알림을 또 보내지 않습니다.
- 처음 입력하면 판매자에게 📦 채팅 메시지와 `SHIPPING` 알림을, 내용을 바꾸면 바뀐 배송지를 다시 확인하라는 ✏️ 채팅 메시지와 `SHIPPING_EDITED` 알림을 따로 보냅니다. 구매자에게는 구매자용 채팅 메시지만 보냅니다.
- 거절 `SHIPPING_REJECTED`: `Invalid address`, `Address before payment`, `Not the buyer`, `Trade closed`, `No trade`.
- **우편번호 검색:** 배송지 입력창에서 [카카오 우편번호 서비스](https://postcode.map.kakao.com/guide)를 씁니다(무료, API 키 없음, 인터넷 필요). 검색 버튼을 누를 때만 스크립트를 불러오고, 고른 주소는 입력칸에만 넣습니다. 검색어는 카카오로 가지만 이름과 연락처는 보내지 않습니다. 불러오지 못하면 직접 입력할 수 있습니다. Java 서버와 DB는 검색에 쓰지 않습니다.
- **개인정보 보호:** 배송지는 `TRADE_INFO`로만, 그 거래의 구매자와 판매자에게만, 거래 완료 전까지만 돌려줍니다(웹 응답은 `Cache-Control: no-store`). 채팅방 알림(`SYSTEM`), 알림함(`SHIPPING`, `SHIPPING_EDITED`, 판매자에게만), 이벤트에는 입력하거나 변경했다는 사실만 있고 주소는 없습니다. 브라우저 저장소와 서버 로그에도 남기지 않습니다. 거래가 완료되면 화면에서만 숨기며, DB에는 남아 있습니다. 브라우저는 이 표를 직접 읽을 수 없습니다(RLS, 권한 없음).


## 포인트와 상품 홍보권

`database/points.sql`의 `point_accounts`(잔액), `point_ledger`(포인트 내역), `user_items`(가진 이용권, 두더지 이모티콘 해금)를 Java 서버만 읽고 씁니다. 포인트는 두더지 이벤트를 두 번째 클리어할 때부터 받고, 이용권을 사는 데 씁니다.

- `POINT_BALANCE`: `requestId`, `userId`. 응답 `POINTS`: `balance`, `items`(`bump`, `highlight` 보유 수), `moleEmoticons`(해금 여부), `shop`(`id`, `label`, `price`, `description`), `history`(최근 10개). 웹 서버 API: `GET /api/points`.
- `ITEM_BUY`: `requestId`, `userId`, `itemId`(`bump` 끌어올리기권 100P, `highlight` 경매 강조 표시권 200P). 잔액 행을 `FOR UPDATE`로 잠근 뒤 잔액 확인, 차감, 이용권 추가, 내역 기록을 한 트랜잭션으로 처리합니다. 두 탭에서 동시에 사도 포인트가 두 번 빠지거나 0 아래로 내려가지 않습니다. 응답 `ITEM_BOUGHT`(`itemId`, `quantity`, `balance`) 또는 `POINTS_REJECTED`(`Not enough points`, `Unknown item`). 웹 서버 API: `POST /api/items/:itemId/buy`.
- `ITEM_USE`: `requestId`, `userId`, `itemId`, `productId`. 상품 행을 잠그고 판매자 본인의 판매 중인 상품인지 확인한 뒤, 이용권 수가 0보다 클 때만 1 줄입니다. `bump`는 `products.bumped_at`을 지금으로 바꿔 목록 맨 위에 오게 하고, `highlight`는 경매에만 쓸 수 있으며 `highlight_until`을 24시간 늘려 HOT 표시를 답니다. 성공하면 `PRODUCT_PROMOTED`(`productId`, `bumpedAt`, `highlightUntil`)를 모든 서버에 보냅니다. 거절: `No ticket`, `Not your product`, `Product closed`, `Auctions only`. 웹 서버 API: `POST /api/items/:itemId/use`.
- 두더지 이모티콘(`[EMOTICON:mole-...]`)은 해금한 계정만 보낼 수 있습니다. Java 서버가 `CHAT_SEND`를 처리하기 전에 확인하고, 아니면 `CHAT_REJECTED`(`Mole emoticons locked`)를 돌려줍니다.
- 포인트 지급은 `point_ledger`의 (계정, 이유, 참조) 조합이 유일하므로 같은 보상이 두 번 지급되지 않습니다.

## 두더지 이벤트 기록 확인

브라우저가 게임을 그리지만, 단계 시작과 클리어는 모두 Java 서버가 `mole_runs` 표로 확인합니다. 두더지는 정해진 간격으로만 나오므로 단계마다 최소 시간 `(잡아야 할 수 - 1) × 간격 × 0.9`가 있고(5단계 합계 약 42초), 이보다 빠른 클리어는 거절합니다. 단계 수와 간격은 `frontend/mole-game.js`의 `STAGE_CONFIG`와 같아야 합니다.

- `MOLE_START`: `requestId`, `userId`. 웹 서버가 오늘의 참여(`mole_event_entries`)를 기록한 뒤 보냅니다. 1단계 타이머를 시작합니다. 거절: `No entry today`, `Already played today`.
- `MOLE_STAGE_START`: `requestId`, `userId`, `stage`(2~5). 앞 단계가 인정된 뒤에만 시작됩니다. 거절: `Stage not ready`.
- `MOLE_STAGE_CLEAR`: `requestId`, `userId`, `stage`(1~5). 응답 `MOLE_STAGE_CLEARED`(`nextStage`) 또는 5단계면 `MOLE_EVENT_CLEARED`(`unlockedEmoticons`, `points`, `balance`). 계정의 첫 클리어에는 두더지 이모티콘을 해금하고, 그다음 클리어부터 하루 한 번 300포인트를 지급합니다. 클리어하면 `MOLE_CLEARED`(가린 닉네임 `player`)를 모든 서버에 보냅니다. 거절: `Too fast`(`shortestMs` 포함), `Stage not ready`.
- 웹 서버 API: `POST /api/event/mole/start`, `POST /api/event/mole/stage/:stage/start`, `POST /api/event/mole/stage/:stage/clear`.


## 상품 수정과 내리기

판매자는 판매 중인 일반 상품을 언제든 수정하거나 내릴 수 있습니다. 경매는 **입찰이 한 건도 없을 때만** 제목, 설명, 사진, 카테고리, 상품 상태, 시작가, 즉시구매가를 수정하거나 내릴 수 있습니다. 입찰이 들어온 뒤에 물건을 바꿔치기하는 사기를 막기 위해서입니다. 판매 방식과 경매 시간은 바꿀 수 없습니다.

Java 서버는 상품 행과 경매 행을 `FOR UPDATE`로 잠근 뒤 입찰이 없는지 확인합니다. 입찰도 같은 경매 행을 잠그므로, 입찰과 수정이 동시에 와도 둘 중 하나만 성공합니다(입찰이 먼저면 수정은 `Has bids`로 거절).

- `PRODUCT_UPDATE`: `requestId`, `userId`, `productId`, `title`, `description`, `category`, `condition`, `price`, `buyNow`(경매만), `imagePath`(새 사진이 있을 때만). 응답 `PRODUCT_UPDATED`. 웹 서버 API: `PUT /api/products/:id` (등록과 같은 폼, 사진은 선택).
- `PRODUCT_CANCEL`: `requestId`, `userId`, `productId`. 상품과 경매를 `CANCELLED`로 바꿉니다. 응답 `PRODUCT_REMOVED`. 웹 서버 API: `DELETE /api/products/:id`.
- 거절 `PRODUCT_REJECTED`: `Has bids`, `Not your product`, `Product closed`, `Product not found`, `Invalid auction prices`, `Invalid product`.
- 성공하면 `PRODUCT_UPDATED` 또는 `PRODUCT_REMOVED`(`productId`)를 모든 서버에 보내고, 화면은 상품 목록을 다시 불러옵니다.

## 새 상품 실시간 표시

상품 등록은 웹 서버가 Supabase(`create_listing`)에 저장합니다. 저장이 끝나면 웹 서버가 Java 서버에 알리고, Java 서버가 DB 알림 채널로 모든 팀원의 서버에 퍼뜨립니다. 그래서 다른 컴퓨터에서 올린 경매도 새로고침 없이 목록에 나타납니다.

- `PRODUCT_ANNOUNCE`: `requestId`, `userId`, `productId`. 판매자 본인의 판매 중인 상품이고 2분 안에 등록된 것만 알립니다(같은 알림을 나중에 다시 보낼 수 없게). 응답 `PRODUCT_ANNOUNCED`, 거절 `PRODUCT_REJECTED`(`Not your product`, `Product closed`, `Too late to announce`, `Product not found`).
- 이벤트 `PRODUCT_CREATED`: `productId`, `saleType`, `title`, `sellerId`. 웹 서버는 `sellerId`를 빼고, 판매자 본인 화면에만 `mine: true`를 붙여 모든 브라우저에 보냅니다. 화면은 목록을 다시 불러오고, 다른 사람이 올린 상품에는 1분 동안 NEW 표시를, 경매면 "새 경매가 올라왔어요" 안내를 띄웁니다.

## 경매를 보는 사람 수

브라우저와 웹 서버 사이(WebSocket):

- 브라우저 → 웹 서버 `WATCH`: `productId`(보고 있는 진행 중인 경매, 페이지를 떠나면 `null`), `viewer`(브라우저마다 정해진 방문자 ID). 같은 브라우저의 탭 여러 개는 한 명으로 셉니다.
- 웹 서버 → 브라우저 `VIEWER_COUNT`: `productId`, `count`. 그 경매를 보고 있는 브라우저에만, 숫자가 바뀔 때 보냅니다.

웹 서버와 Java 서버 사이(TCP):

- `VIEWERS_REPORT`: `requestId`, `serverId`(웹 서버를 켤 때 만든 UUID), `counts`(`{"경매번호": 사람 수}`, 보는 사람이 있는 경매만, 200개까지). 변화가 생기면 0.3초 안에, 그리고 10초마다 다시 보냅니다. 응답 `VIEWERS_SHARED`.
- Java 서버는 받은 숫자를 검사한 뒤 이벤트 `VIEWERS`(`serverId`, `counts`)로 DB 알림 채널에 보냅니다. 각 웹 서버는 자기 서버의 숫자와 다른 서버들의 최근 보고를 더해서 보여 줍니다. 25초 동안 보고가 없는 서버의 숫자는 빼서, 꺼진 서버의 사람이 계속 남지 않게 합니다.

## 자동 거래 완료

사이트에서 결제하고 배송지를 저장한 거래는 구매자가 거래 완료를 누르지 않아도 결제 후 7일이 지나면 Java 서버가 완료합니다. 배송지가 없는 거래는 판매자가 보낼 곳이 없으므로 자동으로 완료하지 않습니다.

- Java 서버의 타이머가 1분마다 대상 거래를 찾고, 거래마다 `FOR UPDATE SKIP LOCKED`로 잠근 뒤 상태와 기간을 다시 확인합니다. 두 팀원의 서버가 동시에 타이머를 돌려도, 구매자가 그 순간 거래 완료를 눌러도 한 번만 완료됩니다.
- 완료할 때는 `TRADE_COMPLETE`와 같이 배송지를 지우고, 채팅방에 구매자용·판매자용 안내를 남기고, 두 사람에게 `TRADE_AUTO_DONE` 알림과 `TRADE_UPDATED`를 보냅니다.
- `TRADE_INFO`의 `trade.autoCompleteAt`은 자동 완료 예정 시각입니다(결제한 진행 중인 거래만). 화면은 배송지를 저장한 뒤 그 시각을 안내합니다.
- 시험할 때는 Java 서버 환경 변수 `TRADE_AUTO_COMPLETE_MINUTES`로 기간을 분 단위로 줄일 수 있습니다(기본 10080분 = 7일).


## 거래 완료, 후기·별점, 알림함

`database/reviews.sql`의 `reviews`(거래당 후기 1개), `notifications`(알림함), `transactions.completed_at`을 씁니다.

- 거래는 경매 낙찰이나 결제(`PURCHASE`) 때 만들어지고, 일반 상품은 판매자가 문의 채팅방에서 **판매 확정**을 누르면 만들어질 수도 있습니다(`TRADE_SELL`: `requestId`, `userId`, `roomId`). 상품 행을 잠그고 판매자 본인의 판매 중인 일반 상품인지 확인한 뒤 거래를 만들고 상품을 `SOLD`로 바꿉니다.
- `TRADE_INFO`: `requestId`, `userId`, `roomId`. 채팅방 위의 거래 막대에 보여 줄 내용(`canSell`, `trade`의 `status`, `isBuyer`, `review`, 결제 수단 `paidBy`, 낙찰자의 결제가 필요한지 나타내는 `needsPayment`, 배송지를 입력할 수 있는 거래인지 나타내는 `canShip`, 저장된 배송지 `shipping`, 자동 완료 예정 시각 `autoCompleteAt`)을 돌려줍니다. 웹 서버 API: `GET /api/chat/rooms/:id/trade`, `POST /api/chat/rooms/:id/sell`.
- `TRADE_COMPLETE`: `requestId`, `userId`, `productId`. 구매자만 한 번 누를 수 있습니다(거래 행 `FOR UPDATE`). 경매 상품은 결제한 뒤에만 누를 수 있습니다(`Not paid`). 사이트에서 결제한 거래(즉시구매, 낙찰 결제)는 배송지를 저장해야 합니다(`No address`). 배송지 저장도 같은 거래 행을 잠그므로 동시에 요청해도 순서대로 처리합니다. 판매 확정한 일반 상품은 직접 만나 거래할 수 있으므로 결제와 배송지가 없어도 됩니다. 웹 서버 API: `POST /api/trades/:productId/complete`.
- `REVIEW_WRITE`: `requestId`, `userId`, `productId`, `rating`(1~5), `content`(500자 이하). 거래 완료 후 구매자만, 거래당 한 번(`transaction_id` 유일). 웹 서버 API: `POST /api/trades/:productId/review`.
- `SELLER_RATINGS`(`sellerIds`)는 판매자별 평균 별점과 후기 수를, `SELLER_REVIEWS`(`sellerId`)는 최근 후기 5개(구매자 닉네임은 가림)를 돌려줍니다. 웹 서버는 상품 목록에 `seller_rating`을 붙이고, `GET /api/sellers/:id/reviews`로 후기를 보여 줍니다.
- 거래 상태가 바뀌면 두 사람에게 `TRADE_UPDATED`(`productId`, `memberIds`)를 보냅니다.
- 알림: 입찰 밀림(`OUTBID`), 찜한 경매 마감 1분 전(`ENDING`), 낙찰(`WON`, `SOLD`), 결제(`PAID`, `SALE_PAID`), 배송지 입력(`SHIPPING`), 배송지 수정(`SHIPPING_EDITED`), 유찰(`EXPIRED`), 판매 확정(`SOLD_TO_YOU`), 거래 완료(`TRADE_DONE`), 자동 거래 완료(`TRADE_AUTO_DONE`), 후기(`REVIEW`)를 `notifications`에 저장하고 `NOTIFICATION`(`notification`, `memberIds`)으로 받는 사람에게만 보냅니다. 저장은 알림 전용 스레드가 따로 해서, 입찰이나 마감 처리가 연결을 붙잡은 채 기다리지 않습니다. `NOTIFICATIONS`(최근 30개와 안 읽은 수), `NOTIFICATIONS_READ`(모두 읽음). 웹 서버 API: `GET /api/notifications`, `POST /api/notifications/read`.
