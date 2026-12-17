# Eclipse Market

전국 중고거래와 실시간 경매를 결합한 네트워크 프로그래밍 프로젝트입니다.

## 팀

- 김원광
- 유성민

## 시스템 구조

    Browser <-- HTTP/WebSocket --> Node.js Web Server <-- TCP Socket --> Java Auction Server
                                    |                               |
                                    +------ Supabase PostgreSQL -----+

Java 경매 서버가 입찰 검증, 경매별 동시성 제어, 타이머와 낙찰 확정을 담당합니다. Node.js 웹 서버는 브라우저 요청과 세션을 관리하고 Java 서버의 TCP 이벤트를 WebSocket으로 전달합니다.

## 디렉터리

- frontend: 반응형 웹 화면
  - js/common.js: 화면 상태, 저장, 모달 같은 공통 코드
  - js/products.js, auction.js, chat.js, trade.js, account.js: 기능별 화면 코드
  - js/live.js: WebSocket 실시간 연결
  - js/main.js: 화면 그리기(render)와 클릭 처리, 시작 코드
- web-server: Express, WebSocket, Java TCP 클라이언트
  - src/server.js: 서버 시작, src/routes: 기능별 API, src/live.js: WebSocket
  - test: 자동 테스트 (`npm test`)
- auction-server: Java TCP 서버
  - AuctionServerApplication(시작, 이벤트 전달), ClientThread(접속 하나), TimerThread(경매 마감), Commands(요청 처리), Jdbc...(기능별 DB 작업)
- database: Supabase PostgreSQL 스키마와 RLS 정책
- docs: TCP 메시지 프로토콜

## 빠른 시작

1. Supabase 프로젝트를 만들고 `database/schema.sql`, `database/view_count.sql`, `database/mole_event.sql`, `database/points.sql`, `database/price_limits.sql`, `database/reviews.sql`, `database/payments.sql`, `database/shipping.sql`, `database/chat_notices.sql`, `database/chat_read.sql`, `database/shipping_cleanup.sql`을 SQL Editor에서 차례로 실행합니다.
2. `.env.example`을 `.env`로 복사하고 Supabase 연결 값을 로컬에서 입력합니다.
3. Java 17 이상으로 `auction-server`에서 Windows는 `gradlew.bat run`, macOS/Linux는 `./gradlew run`을 실행합니다.
4. `web-server`에서 `npm install` 후 `npm run dev`를 실행합니다.
5. 브라우저에서 `http://localhost:3000`을 엽니다.

자동 테스트: `auction-server`에서 `./gradlew installDist`로 Java 서버를 만든 뒤 `web-server`에서 `npm test`를 실행합니다. 실제 Supabase나 DB 없이 웹 서버 API, WebSocket 이벤트 전달, Java TCP 프로토콜을 확인합니다.

Supabase publishable key는 RLS와 함께 브라우저에서 사용할 수 있지만, secret/service-role key와 DB 비밀번호는 서버의 `.env`에만 보관합니다. 입찰 승인, 최고가 변경, 낙찰 확정은 Java 경매 서버만 수행합니다.

회원, 상품과 상품 사진은 Supabase에 저장됩니다. 실제 경매 상품의 입찰과 일반 거래 상품의 1:1 문의 채팅은 로그인 확인 후 Node에서 Java TCP 서버로 전달합니다. Java는 입찰을 PostgreSQL 행 잠금 트랜잭션으로 저장하고, 채팅방·메시지·멤버를 DB에 저장합니다. Node는 채팅 이벤트를 해당 두 계정의 브라우저에만 WebSocket으로 전달합니다. Java 서버가 DB에 연결하도록 `.env`에 `DATABASE_URL`(JDBC 형식), `DATABASE_USER`, `DATABASE_PASSWORD`를 입력해야 합니다. 채팅 이모티콘은 `frontend/js/emoticons.js`에 있으며, 메시지에는 짧은 코드만 저장합니다. Java 서버의 타이머가 1초마다 마감된 경매를 찾아 낙찰자를 확정하고 판매자·낙찰자 전용 채팅방을 만들며, 그 결과를 웹 서버를 거쳐 WebSocket으로 알립니다. 일반 상품과 경매 상품의 즉시구매는 모의 결제로 진행합니다(실제 돈은 나가지 않고 카드·계좌 번호도 받지 않습니다). Java 서버가 상품이나 경매 행을 잠그고 결제, 거래, 판매완료, 채팅방 알림을 한 트랜잭션으로 저장하므로 여러 명이 동시에 결제해도 한 명만 성공합니다. 입찰로 낙찰받은 사람은 거래 채팅방에서 낙찰가를 모의 결제하며, 결제한 뒤에 거래 완료를 누를 수 있습니다. 결제한 구매자는 배송지를 저장해야 거래 완료를 누를 수 있으며, 배송지는 그 거래의 구매자와 판매자만 거래 완료 전까지 볼 수 있습니다. 끝난 경매는 전체 목록에서 빠지고 판매자·낙찰자·입찰자의 내 상점에 남습니다.

## 개발 원칙

- main에는 실행 가능한 코드만 병합합니다.
- 기능별로 feature/... 브랜치를 만들고 Pull Request로 병합합니다.
- .env, DB 비밀번호, 업로드 파일과 실행 로그는 커밋하지 않습니다.
- 입찰 가격과 경매 마감 시각은 Java 경매 서버 값을 최종 기준으로 사용합니다.

