# Eclipse Market

전국 중고거래와 실시간 경매를 결합한 네트워크 프로그래밍 프로젝트입니다.

## 팀

- 김원광
- 유성민

## 시스템 구조

    Browser <-- HTTP/WebSocket --> Node.js Web Server <-- TCP Socket --> Java Auction Server
                                    |                               |
                                    +------------ MariaDB ----------+

Java 경매 서버가 입찰 검증, 경매별 동시성 제어, 타이머와 낙찰 확정을 담당합니다. Node.js 웹 서버는 브라우저 요청과 세션을 관리하고 Java 서버의 TCP 이벤트를 WebSocket으로 전달합니다.

## 디렉터리

- frontend: 클릭 가능한 반응형 UI 시안
- web-server: Express, WebSocket, Java TCP 클라이언트
- auction-server: Java TCP 서버와 경매 엔진
- database: MariaDB 스키마와 샘플 데이터
- docs: TCP 메시지 프로토콜과 프로젝트 문서

## 빠른 시작

1. .env.example을 .env로 복사하고 비밀번호를 변경합니다.
2. MariaDB를 실행합니다: docker compose up -d mariadb
3. Java 17과 Gradle로 auction-server에서 gradle run을 실행합니다.
4. web-server에서 npm install 후 npm run dev를 실행합니다.
5. 브라우저에서 http://localhost:3000을 엽니다.

현재 프론트엔드의 거래 데이터는 시안 체험을 위해 localStorage를 사용합니다. 다음 단계에서 상품 API, 로그인, 입찰 TCP 명령과 채팅 저장을 실제 서버에 연결합니다.

## 개발 원칙

- main에는 실행 가능한 코드만 병합합니다.
- 기능별로 feature/... 브랜치를 만들고 Pull Request로 병합합니다.
- .env, DB 비밀번호, 업로드 파일과 실행 로그는 커밋하지 않습니다.
- 입찰 가격과 경매 마감 시각은 Java 경매 서버 값을 최종 기준으로 사용합니다.

