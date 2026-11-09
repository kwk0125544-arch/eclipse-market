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

DB 경로는 `DATABASE_URL`, `DATABASE_USER`, `DATABASE_PASSWORD`가 로컬 `.env`에 설정되어야 합니다. Java 서버는 루프백 주소에서만 TCP를 수신합니다. 메모리 명령은 시안 테스트용이며 DB 입찰과 상태를 공유하지 않습니다.

## 예정된 메시지

- AUCTION_EXTENDED
- AUCTION_CLOSED
- PRIVATE_CHAT_CREATED

