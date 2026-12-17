package market.eclipse.auction;

import com.fasterxml.jackson.databind.ObjectMapper;
import java.nio.charset.StandardCharsets;
import java.sql.Connection;
import java.sql.PreparedStatement;
import java.sql.SQLException;
import java.sql.Statement;
import java.util.Map;
import java.util.concurrent.BlockingQueue;
import java.util.concurrent.LinkedBlockingQueue;
import org.postgresql.PGConnection;
import org.postgresql.PGNotification;

// 서버끼리 이벤트를 나누는 통로
// PostgreSQL의 LISTEN/NOTIFY를 써서, 한 서버에서 생긴 이벤트를 같은 DB를 쓰는 모든 서버가 받는다.
// (두 팀원이 각자 서버를 켜도 서로의 입찰, 채팅이 실시간으로 보인다.)
final class EventBus {
    private static final String CHANNEL = "eclipse_events";
    private static final int MAX_PAYLOAD_BYTES = 7900; // NOTIFY 한 번에 보낼 수 있는 크기 제한(8000바이트)보다 조금 작게
    private static final ObjectMapper JSON = new ObjectMapper();

    private final EventSender deliverLocally;
    private final BlockingQueue<Map<String, Object>> outbox = new LinkedBlockingQueue<>(); // 보낼 이벤트를 모아 두는 큐
    private volatile boolean listening; // DB 채널에 연결되어 있는지 (여러 스레드가 읽으므로 volatile)

    EventBus(EventSender deliverLocally) {
        this.deliverLocally = deliverLocally;
    }

    // 받는 스레드와 보내는 스레드를 따로 둔다. 서버가 꺼질 때 같이 꺼지도록 데몬 스레드로 만든다.
    void start() {
        ListenThread listener = new ListenThread();
        listener.setDaemon(true);
        listener.start();
        SendThread sender = new SendThread();
        sender.setDaemon(true);
        sender.start();
    }

    private class ListenThread extends Thread {
        ListenThread() {
            super("event-bus");
        }

        @Override
        public void run() {
            listenForever();
        }
    }

    private class SendThread extends Thread {
        SendThread() {
            super("event-bus-sender");
        }

        @Override
        public void run() {
            sendForever();
        }
    }

    // 채널이 끊겨 있으면 적어도 이 서버의 구독자에게는 바로 보낸다.
    void publish(Map<String, Object> event) {
        if (listening) {
            outbox.add(event);
        } else {
            deliverLocally.send(event);
        }
    }

    private void sendForever() {
        Connection connection = null;
        while (true) {
            Map<String, Object> event;
            try {
                event = outbox.take(); // 큐에 이벤트가 올 때까지 기다림
            } catch (InterruptedException stop) {
                return;
            }
            try {
                String json = JSON.writeValueAsString(event);
                // 너무 큰 이벤트는 다른 서버로 못 보내므로 이 서버에서만 전달
                if (json.getBytes(StandardCharsets.UTF_8).length > MAX_PAYLOAD_BYTES) {
                    deliverLocally.send(event);
                    continue;
                }
                if (connection == null || connection.isClosed()) {
                    connection = Db.openDedicated();
                }
                try (PreparedStatement notify = connection.prepareStatement("select pg_notify(?, ?)")) {
                    notify.setString(1, CHANNEL);
                    notify.setString(2, json);
                    notify.execute();
                }
            } catch (Exception failure) {
                // DB로 못 보냈으면 연결을 버리고(다음에 새로 연결) 이 서버에서라도 전달
                System.err.println("Event channel unavailable, delivering locally: " + failure.getMessage());
                if (connection != null) {
                    try {
                        connection.close();
                    } catch (SQLException ignored) {
                    }
                    connection = null;
                }
                deliverLocally.send(event);
            }
        }
    }

    // DB 채널을 계속 듣다가 이벤트가 오면 이 서버의 구독자에게 전달한다.
    // 연결이 끊기면 3초 뒤 다시 연결한다.
    private void listenForever() {
        while (true) {
            try (Connection connection = Db.openDedicated()) {
                try (Statement listen = connection.createStatement()) {
                    listen.execute("LISTEN " + CHANNEL);
                }
                PGConnection postgres = connection.unwrap(PGConnection.class);
                listening = true;
                System.out.println("Listening for events from other auction servers");
                long lastCheck = System.currentTimeMillis();
                while (true) {
                    PGNotification[] notifications = postgres.getNotifications(1000); // 최대 1초 기다림
                    if (notifications != null) {
                        for (PGNotification notification : notifications) {
                            try {
                                Map<String, Object> event = JSON.readValue(notification.getParameter(), Map.class);
                                deliverLocally.send(event);
                            } catch (Exception bad) {
                                System.err.println("Ignored a malformed event: " + bad.getMessage());
                            }
                        }
                    }
                    // 30초마다 간단한 쿼리로 연결이 살아 있는지 확인
                    if (System.currentTimeMillis() - lastCheck > 30000) {
                        try (Statement ping = connection.createStatement()) {
                            ping.execute("select 1");
                        }
                        lastCheck = System.currentTimeMillis();
                    }
                }
            } catch (SQLException lost) {
                if (listening) {
                    System.err.println("Event channel lost, reconnecting: " + lost.getMessage());
                }
                listening = false;
                try {
                    Thread.sleep(3000);
                } catch (InterruptedException stop) {
                    return;
                }
            }
        }
    }
}
