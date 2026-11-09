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

현재 이 상태는 프로토콜과 동시성 엔진을 검증하기 위한 메모리 구현입니다. 서버 재시작 시 초기화되며, 웹 API와 DB 저장 및 사용자 인증 연결 전에는 실제 거래에 사용하면 안 됩니다.

## 예정된 메시지

- AUCTION_EXTENDED
- AUCTION_CLOSED
- PRIVATE_CHAT_CREATED

