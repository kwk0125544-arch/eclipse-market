package market.eclipse.auction;

import java.sql.Connection;
import java.sql.PreparedStatement;
import java.sql.ResultSet;
import java.sql.SQLException;
import java.sql.Statement;
import java.time.Instant;
import java.util.ArrayList;
import java.util.HashMap;
import java.util.Iterator;
import java.util.List;
import java.util.Map;
import java.util.UUID;

// 찜(하트)을 저장하고, 찜한 경매가 곧 끝나면 알려 주는 곳
final class JdbcFavorites {
    private static final String REJECTED = "FAVORITE_REJECTED";
    private static final long ENDING_SOON_SECONDS = 60; // 마감 1분 전에 알림

    private final EventSender events;
    private final Map<Long, Instant> announced = new HashMap<>(); // 이미 알린 경매 (같은 알림을 여러 번 보내지 않게)

    JdbcFavorites(EventSender events) {
        this.events = events;
    }

    // 찜 누르기: 이미 찜했으면 취소, 아니면 찜
    Map<String, Object> toggle(long productId, String userText, String requestId) {
        UUID user;
        try {
            user = UUID.fromString(userText);
        } catch (IllegalArgumentException invalid) {
            return Reply.fail(REJECTED, requestId, "Invalid user");
        }
        if (productId <= 0) {
            return Reply.fail(REJECTED, requestId, "Invalid product");
        }
        Connection connection = null;
        try {
            connection = Db.connect();
            connection.setAutoCommit(false);
            try {
                boolean liked;
                try (PreparedStatement delete = connection.prepareStatement(
                        "delete from public.favorites where user_id=? and product_id=?")) {
                    delete.setObject(1, user);
                    delete.setLong(2, productId);
                    liked = delete.executeUpdate() == 0;
                }
                if (liked) {
                    try (PreparedStatement insert = connection.prepareStatement(
                            "insert into public.favorites(user_id,product_id) "
                            + "select ?, id from public.products where id=? on conflict do nothing")) {
                        insert.setObject(1, user);
                        insert.setLong(2, productId);
                        if (insert.executeUpdate() == 0) {
                            connection.rollback();
                            return Reply.fail(REJECTED, requestId, "Product not found");
                        }
                    }
                }
                long count;
                try (PreparedStatement query = connection.prepareStatement(
                        "select count(*) from public.favorites where product_id=?")) {
                    query.setLong(1, productId);
                    try (ResultSet row = query.executeQuery()) {
                        row.next();
                        count = row.getLong(1);
                    }
                }
                connection.commit();

                Map<String, Object> changed = new HashMap<>();
                changed.put("type", "FAVORITE_COUNT");
                changed.put("productId", productId);
                changed.put("count", count);
                events.send(changed);

                Map<String, Object> result = Reply.ok("FAVORITE_UPDATED", requestId);
                result.put("productId", productId);
                result.put("liked", liked);
                result.put("count", count);
                return result;
            } catch (SQLException failure) {
                connection.rollback();
                return Reply.fail(REJECTED, requestId, "Favorite could not be saved");
            }
        } catch (SQLException unavailable) {
            return Reply.fail(REJECTED, requestId, "Database unavailable");
        } finally {
            Db.release(connection);
        }
    }

    // 상품별 찜 수와 내가 찜한 상품 목록
    Map<String, Object> summary(String userText, String requestId) {
        UUID user = null;
        if (userText != null && !userText.isBlank()) {
            try {
                user = UUID.fromString(userText);
            } catch (IllegalArgumentException invalid) {
                return Reply.fail(REJECTED, requestId, "Invalid user");
            }
        }
        Connection connection = null;
        try {
            connection = Db.connect();
            Map<String, Long> counts = new HashMap<>();
            try (Statement query = connection.createStatement();
                 ResultSet row = query.executeQuery(
                         "select product_id, count(*) from public.favorites group by product_id")) {
                while (row.next()) {
                    counts.put(String.valueOf(row.getLong(1)), row.getLong(2));
                }
            }
            List<Long> mine = new ArrayList<>();
            if (user != null) {
                try (PreparedStatement query = connection.prepareStatement(
                        "select product_id from public.favorites where user_id=? order by created_at desc")) {
                    query.setObject(1, user);
                    try (ResultSet row = query.executeQuery()) {
                        while (row.next()) {
                            mine.add(row.getLong(1));
                        }
                    }
                }
            }
            Map<String, Object> result = Reply.ok("FAVORITES", requestId);
            result.put("counts", counts);
            result.put("mine", mine);
            return result;
        } catch (SQLException unavailable) {
            return Reply.fail(REJECTED, requestId, "Database unavailable");
        } finally {
            Db.release(connection);
        }
    }

    // 타이머 스레드가 5초마다 부른다: 1분 안에 끝나는 경매를 찜한 사람들에게 알림
    void announceEndingSoon() {
        String sql = "select a.product_id, p.title, a.ends_at, array_agg(f.user_id::text) as members "
                + "from public.auctions a "
                + "join public.products p on p.id = a.product_id "
                + "join public.favorites f on f.product_id = a.product_id "
                + "where a.status = 'OPEN' and a.ends_at > now() "
                + "and a.ends_at <= now() + make_interval(secs => ?) "
                + "group by a.product_id, p.title, a.ends_at";
        Connection connection = null;
        try {
            connection = Db.connect();
            try (PreparedStatement query = connection.prepareStatement(sql)) {
                query.setLong(1, ENDING_SOON_SECONDS);
                try (ResultSet row = query.executeQuery()) {
                    while (row.next()) {
                        long auctionId = row.getLong("product_id");
                        Instant endsAt = row.getTimestamp("ends_at").toInstant();
                        if (announced.containsKey(auctionId)) {
                            continue;
                        }
                        announced.put(auctionId, endsAt);
                        Map<String, Object> event = new HashMap<>();
                        event.put("type", "LIKED_AUCTION_ENDING");
                        event.put("auctionId", auctionId);
                        event.put("title", row.getString("title"));
                        event.put("endsAt", endsAt.toString());
                        List<String> members = List.of((String[]) row.getArray("members").getArray());
                        event.put("memberIds", members);
                        events.send(event);
                        for (String member : members) {
                            JdbcNotifications.add(member, "ENDING", "찜한 경매 \"" + row.getString("title") + "\"이(가) 1분 안에 끝나요.",
                                    "#/product/db-" + auctionId);
                        }
                    }
                }
                // 1시간 지난 기록은 지워서 목록이 계속 커지지 않게 한다.
                Instant forgetBefore = Instant.now().minusSeconds(3600);
                Iterator<Long> keys = announced.keySet().iterator();
                while (keys.hasNext()) {
                    Long key = keys.next();
                    if (announced.get(key).isBefore(forgetBefore)) {
                        keys.remove();
                    }
                }
            }
        } catch (SQLException unavailable) {
        } finally {
            Db.release(connection);
        }
    }
}
