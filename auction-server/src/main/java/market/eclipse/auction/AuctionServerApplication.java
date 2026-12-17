package market.eclipse.auction;

import java.io.IOException;
import java.net.InetAddress;
import java.net.ServerSocket;
import java.net.Socket;
import java.util.ArrayList;
import java.util.Map;
import java.util.Vector;

// 경매 서버의 시작점
// 웹 서버(Node)가 TCP로 접속하면 접속마다 스레드를 하나 만들어 요청을 처리한다.
// 메시지는 JSON 한 줄이 요청 하나이고, 답도 JSON 한 줄로 보낸다.
public final class AuctionServerApplication {
    // SUBSCRIBE를 보낸 연결 목록 (새 입찰, 채팅 같은 이벤트를 받을 곳)
    // 여러 스레드가 함께 쓰므로 동기화되는 Vector를 쓴다.
    private static final Vector<Link> SUBSCRIBERS = new Vector<>();

    // 이벤트를 보내는 곳. 기능 객체(Commands)들이 함께 쓴다.
    static final EventSender EVENTS = new ServerEvents();
    private static final EventBus BUS = new EventBus(new LocalDelivery());

    private static int clientCount = 0;

    public static void main(String[] args) throws IOException {
        int port = 9100;
        String portText = System.getenv("AUCTION_SERVER_PORT");
        if (portText != null) {
            port = Integer.parseInt(portText);
        }

        // DB 설정이 있을 때만 알림 저장, 이벤트 채널, 타이머를 켠다.
        JdbcAuctionCloser closer = new JdbcAuctionCloser(EVENTS);
        if (Db.configured()) {
            JdbcNotifications.init(EVENTS);
            BUS.start();
            TimerThread timer = new TimerThread(closer);
            timer.start();
            System.out.println("Auction closer checks for ended auctions every second");
        } else {
            System.err.println("DATABASE_* not set: auctions will not close automatically");
        }

        ServerSocket listener = new ServerSocket(port, 50, InetAddress.getLoopbackAddress()); // 서버 소켓 생성 (같은 컴퓨터에서만 접속 가능)
        System.out.printf("Eclipse Market auction server listening on %d%n", port);
        try {
            while (true) {
                Socket socket = listener.accept(); // 클라이언트 접속 대기
                clientCount++;
                ClientThread client = new ClientThread(socket, "client-" + clientCount);
                client.start(); // 접속마다 스레드 하나
            }
        } finally {
            listener.close();
        }
    }

    private static class ServerEvents implements EventSender {
        public void send(Map<String, Object> event) {
            publish(event);
        }
    }

    private static class LocalDelivery implements EventSender {
        public void send(Map<String, Object> event) {
            deliverLocally(event);
        }
    }

    // 이벤트를 DB 채널(EventBus)로 보낸다.
    // 서버가 여러 대여도 모든 서버의 구독자에게 전달된다.
    static void publish(Map<String, Object> event) {
        DemoLog.event(event);
        BUS.publish(event);
    }

    // 이 서버에 연결된 구독자 모두에게 이벤트 보내기 (브로드캐스트)
    private static void deliverLocally(Map<String, Object> event) {
        ArrayList<Link> links = new ArrayList<>(SUBSCRIBERS); // 보내는 동안 목록이 바뀌어도 되도록 복사본 사용
        for (int i = 0; i < links.size(); i++) {
            Link link = links.get(i);
            try {
                link.send(event);
            } catch (IOException broken) { // 끊긴 연결은 목록에서 제거
                SUBSCRIBERS.remove(link);
            }
        }
    }

    static void addSubscriber(Link link) {
        synchronized (SUBSCRIBERS) {
            if (!SUBSCRIBERS.contains(link)) {
                SUBSCRIBERS.add(link);
            }
        }
    }

    static void removeSubscriber(Link link) {
        SUBSCRIBERS.remove(link);
    }
}
