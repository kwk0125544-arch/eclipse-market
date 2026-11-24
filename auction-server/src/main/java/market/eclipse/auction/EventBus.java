package market.eclipse.auction;

import com.fasterxml.jackson.core.type.TypeReference;
import com.fasterxml.jackson.databind.ObjectMapper;
import java.nio.charset.StandardCharsets;
import java.sql.Connection;
import java.sql.PreparedStatement;
import java.sql.SQLException;
import java.sql.Statement;
import java.util.Map;
import java.util.concurrent.BlockingQueue;
import java.util.concurrent.LinkedBlockingQueue;
import java.util.function.Consumer;
import org.postgresql.PGConnection;
import org.postgresql.PGNotification;

/**
 * Shares events between every auction server that uses the same database.
 *
 * Each team member runs their own Java + Node servers. Without this, a chat
 * message or bid handled by one computer's server only reached the browsers
 * connected to that same server. Now every event is sent to a PostgreSQL
 * channel (NOTIFY); every server LISTENs on it and passes what it hears to its
 * own web server, so all browsers get it no matter which server handled it.
 *
 * Events are sent by one background thread on its own connection. The code that
 * publishes (a bid, a chat message, a 찜) often still holds a pooled connection,
 * so asking the pool for a second one there could leave every request waiting
 * on each other when many arrive at once.
 */
final class EventBus {
    private static final String CHANNEL = "eclipse_events";
    private static final int MAX_PAYLOAD_BYTES = 7_900; // PostgreSQL limit is 8000 bytes
    private static final ObjectMapper JSON = new ObjectMapper();

    private final Consumer<Map<String, Object>> deliverLocally;
    private final BlockingQueue<Map<String, Object>> outbox = new LinkedBlockingQueue<>();
    private volatile boolean listening;

    EventBus(Consumer<Map<String, Object>> deliverLocally) {
        this.deliverLocally = deliverLocally;
    }

    void start() {
        Thread listener = new Thread(this::listenForever, "event-bus");
        listener.setDaemon(true);
        listener.start();
        Thread sender = new Thread(this::sendForever, "event-bus-sender");
        sender.setDaemon(true);
        sender.start();
    }

    /** Sends the event to all servers. If the channel is down, at least this server's browsers get it. */
    void publish(Map<String, Object> event) {
        if (listening) outbox.add(event); // Returns at once; the sender thread does the rest in order.
        else deliverLocally.accept(event);
    }

    private void sendForever() {
        Connection connection = null;
        while (true) {
            Map<String, Object> event;
            try { event = outbox.take(); } catch (InterruptedException stop) { return; }
            try {
                String json = JSON.writeValueAsString(event);
                if (json.getBytes(StandardCharsets.UTF_8).length > MAX_PAYLOAD_BYTES) {
                    deliverLocally.accept(event);
                    continue;
                }
                if (connection == null || connection.isClosed()) connection = Db.openDedicated();
                try (PreparedStatement notify = connection.prepareStatement("select pg_notify(?, ?)")) {
                    notify.setString(1, CHANNEL);
                    notify.setString(2, json);
                    notify.execute(); // Our own listener hears it too and delivers it locally.
                }
            } catch (Exception failure) {
                System.err.println("Event channel unavailable, delivering locally: " + failure.getMessage());
                if (connection != null) {
                    try { connection.close(); } catch (SQLException ignored) { /* Reopened next time. */ }
                    connection = null;
                }
                deliverLocally.accept(event);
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
                                deliverLocally.accept(JSON.readValue(notification.getParameter(),
                                        new TypeReference<Map<String, Object>>() {}));
                            } catch (Exception bad) {
                                System.err.println("Ignored a malformed event: " + bad.getMessage());
                            }
                        }
                    }
                    if (System.currentTimeMillis() - lastCheck > 30_000) {
                        // A quiet connection can be dropped by the network; a tiny query notices that.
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
