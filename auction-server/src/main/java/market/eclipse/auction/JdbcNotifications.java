package market.eclipse.auction;

import java.sql.Connection;
import java.sql.PreparedStatement;
import java.sql.ResultSet;
import java.sql.SQLException;
import java.text.NumberFormat;
import java.util.ArrayList;
import java.util.HashMap;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.UUID;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.function.Consumer;

/**
 * 알림함. Outbid, ending soon, won, sold, trade confirmed and new review messages are saved
 * so a person who was away still sees them later, and pushed live to whoever is online.
 *
 * Saving happens on one background thread: the bid, close or trade code that raises a
 * notification usually still holds a pooled connection, and waiting for a second one there
 * could stall every request when many arrive at once (see EventBus).
 */
final class JdbcNotifications {
    private static final ExecutorService WRITER = Executors.newSingleThreadExecutor(task -> {
        Thread thread = new Thread(task, "notifications");
        thread.setDaemon(true);
        return thread;
    });
    private static volatile Consumer<Map<String, Object>> events = event -> {};

    private JdbcNotifications() {}

    static void init(Consumer<Map<String, Object>> publisher) {
        events = publisher;
    }

    static String won(long amount) {
        return NumberFormat.getNumberInstance(Locale.KOREA).format(amount) + "원";
    }

    /** Saves a notification for one person and tells their open screens. Returns at once. */
    static void add(Object user, String kind, String message, String link) {
        if (user == null) return;
        String userId = user.toString();
        WRITER.submit(() -> save(userId, kind, message, link));
    }

    /** Like add, but the message needs the product title, which is read on the background thread. */
    static void aboutProduct(Object user, String kind, long productId, String template, String link) {
        if (user == null) return;
        String userId = user.toString();
        WRITER.submit(() -> {
            String title = "상품";
            try (Connection connection = Db.connect();
                 PreparedStatement query = connection.prepareStatement("select title from public.products where id = ?")) {
                query.setLong(1, productId);
                try (ResultSet row = query.executeQuery()) { if (row.next()) title = row.getString(1); }
            } catch (SQLException ignored) { /* Saved with the generic word. */ }
            save(userId, kind, template.replace("{title}", "\"" + title + "\""), link);
        });
    }

    private static void save(String userId, String kind, String message, String link) {
        try (Connection connection = Db.connect();
             PreparedStatement insert = connection.prepareStatement(
                     "insert into public.notifications(user_id, kind, message, link) values (?, ?, ?, ?) "
                     + "returning id, created_at")) {
            insert.setObject(1, UUID.fromString(userId));
            insert.setString(2, kind);
            insert.setString(3, message.length() > 300 ? message.substring(0, 300) : message);
            insert.setString(4, link);
            try (ResultSet row = insert.executeQuery()) {
                row.next();
                Map<String, Object> notification = new HashMap<>();
                notification.put("id", row.getLong(1));
                notification.put("kind", kind);
                notification.put("message", message);
                notification.put("link", link);
                notification.put("at", row.getTimestamp(2).toInstant().toString());
                notification.put("read", false);
                Map<String, Object> event = new HashMap<>();
                event.put("type", "NOTIFICATION");
                event.put("notification", notification);
                event.put("memberIds", List.of(userId));
                events.accept(event);
            }
        } catch (SQLException | IllegalArgumentException failure) {
            System.err.println("Notification not saved: " + failure.getMessage());
        }
    }

    private static Map<String, Object> reply(String type, String requestId) {
        Map<String, Object> result = new HashMap<>();
        result.put("type", type);
        result.put("requestId", requestId);
        return result;
    }

    /** The newest 30 notifications and how many are unread. */
    static Map<String, Object> list(String userText, String requestId) {
        UUID user;
        try { user = UUID.fromString(userText); } catch (IllegalArgumentException | NullPointerException invalid) {
            Map<String, Object> rejected = reply("NOTIFICATIONS_REJECTED", requestId);
            rejected.put("message", "Invalid user");
            return rejected;
        }
        try (Connection connection = Db.connect()) {
            List<Map<String, Object>> items = new ArrayList<>();
            try (PreparedStatement query = connection.prepareStatement(
                    "select id, kind, message, link, read_at is not null, created_at from public.notifications "
                    + "where user_id = ? order by created_at desc, id desc limit 30")) {
                query.setObject(1, user);
                try (ResultSet row = query.executeQuery()) {
                    while (row.next()) {
                        Map<String, Object> item = new HashMap<>();
                        item.put("id", row.getLong(1));
                        item.put("kind", row.getString(2));
                        item.put("message", row.getString(3));
                        item.put("link", row.getString(4));
                        item.put("read", row.getBoolean(5));
                        item.put("at", row.getTimestamp(6).toInstant().toString());
                        items.add(item);
                    }
                }
            }
            long unread;
            try (PreparedStatement count = connection.prepareStatement(
                    "select count(*) from public.notifications where user_id = ? and read_at is null")) {
                count.setObject(1, user);
                try (ResultSet row = count.executeQuery()) { row.next(); unread = row.getLong(1); }
            }
            Map<String, Object> result = reply("NOTIFICATIONS", requestId);
            result.put("items", items);
            result.put("unread", unread);
            return result;
        } catch (SQLException unavailable) {
            Map<String, Object> rejected = reply("NOTIFICATIONS_REJECTED", requestId);
            rejected.put("message", "Database unavailable");
            return rejected;
        }
    }

    /** Marks every notification of this person as read. */
    static Map<String, Object> readAll(String userText, String requestId) {
        try (Connection connection = Db.connect();
             PreparedStatement update = connection.prepareStatement(
                     "update public.notifications set read_at = now() where user_id = ? and read_at is null")) {
            update.setObject(1, UUID.fromString(userText));
            update.executeUpdate();
            return reply("NOTIFICATIONS_READ", requestId);
        } catch (SQLException | IllegalArgumentException | NullPointerException failure) {
            Map<String, Object> rejected = reply("NOTIFICATIONS_REJECTED", requestId);
            rejected.put("message", "Could not save");
            return rejected;
        }
    }
}
