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

## 예정된 메시지

- BID_PLACE
- BID_ACCEPTED
- BID_REJECTED
- AUCTION_EXTENDED
- AUCTION_CLOSED
- PRIVATE_CHAT_CREATED

