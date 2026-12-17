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

final class EventBus {
    private static final String CHANNEL = "eclipse_events";
    private static final int MAX_PAYLOAD_BYTES = 7_900;
    private static final ObjectMapper JSON = new ObjectMapper();

    private final EventSender deliverLocally;
    private final BlockingQueue<Map<String, Object>> outbox = new LinkedBlockingQueue<>();
    private volatile boolean listening;

    EventBus(EventSender deliverLocally) {
        this.deliverLocally = deliverLocally;
    }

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
            try { event = outbox.take(); } catch (InterruptedException stop) { return; }
            try {
                String json = JSON.writeValueAsString(event);
                if (json.getBytes(StandardCharsets.UTF_8).length > MAX_PAYLOAD_BYTES) {
                    deliverLocally.send(event);
                    continue;
                }
                if (connection == null || connection.isClosed()) connection = Db.openDedicated();
                try (PreparedStatement notify = connection.prepareStatement("select pg_notify(?, ?)")) {
                    notify.setString(1, CHANNEL);
                    notify.setString(2, json);
                    notify.execute();
                }
            } catch (Exception failure) {
                System.err.println("Event channel unavailable, delivering locally: " + failure.getMessage());
                if (connection != null) {
                    try { connection.close(); } catch (SQLException ignored) { }
                    connection = null;
                }
                deliverLocally.send(event);
            }
        }
    }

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
                    PGNotification[] notifications = postgres.getNotifications(1_000);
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
                    if (System.currentTimeMillis() - lastCheck > 30_000) {
                        try (Statement ping = connection.createStatement()) { ping.execute("select 1"); }
                        lastCheck = System.currentTimeMillis();
                    }
                }
            } catch (SQLException lost) {
                if (listening) System.err.println("Event channel lost, reconnecting: " + lost.getMessage());
                listening = false;
                try { Thread.sleep(3_000); } catch (InterruptedException stop) { return; }
            }
        }
    }
}
