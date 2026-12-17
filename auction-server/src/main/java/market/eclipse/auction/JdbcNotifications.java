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
import java.util.concurrent.LinkedBlockingQueue;

// 알림(종 모양) 저장과 조회
// 알림 저장은 큐에 넣어 두고 전용 스레드가 하나씩 처리한다.
// 그래서 입찰, 결제 같은 요청은 알림 저장을 기다리지 않고 바로 답할 수 있다.
final class JdbcNotifications {
    private static LinkedBlockingQueue<NotificationJob> jobs = new LinkedBlockingQueue<>(); // 저장할 알림이 쌓이는 큐
    private static NotificationThread writer = startWriter();
    private static EventSender events = new NoEvents();

    private JdbcNotifications() {
    }

    static void init(EventSender publisher) {
        events = publisher;
    }

    private static NotificationThread startWriter() {
        NotificationThread thread = new NotificationThread();
        thread.setDaemon(true);
        thread.start();
        return thread;
    }

    // init 전에는 이벤트를 보내지 않는다.
    private static class NoEvents implements EventSender {
        public void send(Map<String, Object> event) {
        }
    }

    // 큐에 넣는 알림 한 건
    private static class NotificationJob {
        String userId;
        String kind;
        String message;
        String link;
        long productId;
        String template;
    }

    private static class NotificationThread extends Thread {
        NotificationThread() {
            super("notifications");
        }

        @Override
        public void run() {
            while (true) {
                NotificationJob job;
                try {
                    job = jobs.take(); // 큐에 알림이 들어올 때까지 기다림
                } catch (InterruptedException stop) {
                    return;
                }
                try {
                    if (job.template == null) {
                        save(job.userId, job.kind, job.message, job.link);
                    } else {
                        String title = findTitle(job.productId);
                        save(job.userId, job.kind, job.template.replace("{title}", "\"" + title + "\""), job.link);
                    }
                } catch (RuntimeException failure) {
                    System.err.println("Notification not saved: " + failure.getMessage());
                }
            }
        }
    }

    // 금액을 "15,000원" 모양으로
    static String won(long amount) {
        return NumberFormat.getNumberInstance(Locale.KOREA).format(amount) + "원";
    }

    static void add(Object user, String kind, String message, String link) {
        if (user == null) {
            return;
        }
        NotificationJob job = new NotificationJob();
        job.userId = user.toString();
        job.kind = kind;
        job.message = message;
        job.link = link;
        jobs.add(job);
    }

    // 상품 이름이 들어가는 알림. {title} 자리는 저장할 때 상품 이름으로 바꾼다.
    static void aboutProduct(Object user, String kind, long productId, String template, String link) {
        if (user == null) {
            return;
        }
        NotificationJob job = new NotificationJob();
        job.userId = user.toString();
        job.kind = kind;
        job.productId = productId;
        job.template = template;
        job.link = link;
        jobs.add(job);
    }

    private static String findTitle(long productId) {
        String title = "상품";
        Connection connection = null;
        try {
            connection = Db.connect();
            try (PreparedStatement query = connection.prepareStatement("select title from public.products where id = ?")) {
                query.setLong(1, productId);
                try (ResultSet row = query.executeQuery()) {
                    if (row.next()) {
                        title = row.getString(1);
                    }
                }
            }
        } catch (SQLException failure) {
            System.err.println("Product title not found: " + failure.getMessage());
        } finally {
            Db.release(connection);
        }
        return title;
    }

    private static void save(String userId, String kind, String message, String link) {
        Connection connection = null;
        try {
            connection = Db.connect();
            try (PreparedStatement insert = connection.prepareStatement(
                    "insert into public.notifications(user_id, kind, message, link) values (?, ?, ?, ?) "
                    + "returning id, created_at")) {
                insert.setObject(1, UUID.fromString(userId));
                insert.setString(2, kind);
                insert.setString(3, message.length() > 300 ? message.substring(0, 300) : message); // 너무 긴 알림은 300자로 자름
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
                    event.put("memberIds", List.of(userId)); // 알림 받을 사람 화면에만 바로 표시
                    events.send(event);
                }
            }
        } catch (SQLException | IllegalArgumentException failure) {
            System.err.println("Notification not saved: " + failure.getMessage());
        } finally {
            Db.release(connection);
        }
    }

    // 최근 알림 목록과 안 읽은 수
    static Map<String, Object> list(String userText, String requestId) {
        UUID user;
        try {
            user = UUID.fromString(userText);
        } catch (IllegalArgumentException | NullPointerException invalid) {
            Map<String, Object> rejected = Reply.ok("NOTIFICATIONS_REJECTED", requestId);
            rejected.put("message", "Invalid user");
            return rejected;
        }
        Connection connection = null;
        try {
            connection = Db.connect();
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
                try (ResultSet row = count.executeQuery()) {
                    row.next();
                    unread = row.getLong(1);
                }
            }
            Map<String, Object> result = Reply.ok("NOTIFICATIONS", requestId);
            result.put("items", items);
            result.put("unread", unread);
            return result;
        } catch (SQLException unavailable) {
            Map<String, Object> rejected = Reply.ok("NOTIFICATIONS_REJECTED", requestId);
            rejected.put("message", "Database unavailable");
            return rejected;
        } finally {
            Db.release(connection);
        }
    }

    // 알림 모두 읽음 처리
    static Map<String, Object> readAll(String userText, String requestId) {
        Connection connection = null;
        try {
            connection = Db.connect();
            try (PreparedStatement update = connection.prepareStatement(
                    "update public.notifications set read_at = now() where user_id = ? and read_at is null")) {
                update.setObject(1, UUID.fromString(userText));
                update.executeUpdate();
                return Reply.ok("NOTIFICATIONS_READ", requestId);
            }
        } catch (SQLException | IllegalArgumentException | NullPointerException failure) {
            Map<String, Object> rejected = Reply.ok("NOTIFICATIONS_REJECTED", requestId);
            rejected.put("message", "Could not save");
            return rejected;
        } finally {
            Db.release(connection);
        }
    }
}
