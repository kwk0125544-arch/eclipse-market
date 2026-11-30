package market.eclipse.auction;

import java.sql.*;
import java.time.Instant;
import java.util.*;
import java.util.concurrent.ConcurrentHashMap;
import java.util.function.Consumer;

/**
 * Favorites (찜) saved per account in public.favorites.
 * The Java server can count everyone's favorites (the browser may only see its own rows),
 * and it tells people when an auction they saved is about to end.
 */
final class JdbcFavorites {
    private static final long ENDING_SOON_SECONDS = 60;

    private final Consumer<Map<String, Object>> events;
    /** Auctions already announced as ending soon, with the end time we announced. */
    private final Map<Long, Instant> announced = new ConcurrentHashMap<>();

    JdbcFavorites(Consumer<Map<String, Object>> events) {
        this.events = events;
    }

    private static Map<String, Object> reply(String type, String requestId) {
        Map<String, Object> result = new HashMap<>();
        result.put("type", type);
        result.put("requestId", requestId);
        return result;
    }

    private static Map<String, Object> reject(String requestId, String message) {
        Map<String, Object> result = reply("FAVORITE_REJECTED", requestId);
        result.put("message", message);
        return result;
    }

    /** Adds the product to the user's favorites, or removes it if it is already there. */
    Map<String, Object> toggle(long productId, String userText, String requestId) {
        UUID user;
        try { user = UUID.fromString(userText); }
        catch (IllegalArgumentException invalid) { return reject(requestId, "Invalid user"); }
        if (productId <= 0) return reject(requestId, "Invalid product");
        try (Connection connection = Db.connect()) {
            connection.setAutoCommit(false);
            try {
                boolean liked;
                try (PreparedStatement delete = connection.prepareStatement(
                        "delete from public.favorites where user_id=? and product_id=?")) {
                    delete.setObject(1, user); delete.setLong(2, productId);
                    liked = delete.executeUpdate() == 0;
                }
                if (liked) {
                    try (PreparedStatement insert = connection.prepareStatement(
                            "insert into public.favorites(user_id,product_id) "
                            + "select ?, id from public.products where id=? on conflict do nothing")) {
                        insert.setObject(1, user); insert.setLong(2, productId);
                        if (insert.executeUpdate() == 0) {
                            connection.rollback();
                            return reject(requestId, "Product not found");
                        }
                    }
                }
                long count;
                try (PreparedStatement query = connection.prepareStatement(
                        "select count(*) from public.favorites where product_id=?")) {
                    query.setLong(1, productId);
                    try (ResultSet row = query.executeQuery()) { row.next(); count = row.getLong(1); }
                }
                connection.commit();

                Map<String, Object> changed = new HashMap<>();
                changed.put("type", "FAVORITE_COUNT");
                changed.put("productId", productId);
                changed.put("count", count);
                events.accept(changed); // Everyone's screen shows the new number.

                Map<String, Object> result = reply("FAVORITE_UPDATED", requestId);
                result.put("productId", productId);
                result.put("liked", liked);
                result.put("count", count);
                return result;
            } catch (SQLException failure) {
                connection.rollback();
                return reject(requestId, "Favorite could not be saved");
            }
        } catch (SQLException unavailable) {
            return reject(requestId, "Database unavailable");
        }
    }

    /** Favorite counts for every product, plus which products this user saved (none when signed out). */
    Map<String, Object> summary(String userText, String requestId) {
        UUID user = null;
        if (userText != null && !userText.isBlank()) {
            try { user = UUID.fromString(userText); }
            catch (IllegalArgumentException invalid) { return reject(requestId, "Invalid user"); }
        }
        try (Connection connection = Db.connect()) {
            Map<String, Long> counts = new HashMap<>();
            try (Statement query = connection.createStatement();
                 ResultSet row = query.executeQuery(
                         "select product_id, count(*) from public.favorites group by product_id")) {
                while (row.next()) counts.put(String.valueOf(row.getLong(1)), row.getLong(2));
            }
            List<Long> mine = new ArrayList<>();
            if (user != null) {
                try (PreparedStatement query = connection.prepareStatement(
                        "select product_id from public.favorites where user_id=? order by created_at desc")) {
                    query.setObject(1, user);
                    try (ResultSet row = query.executeQuery()) { while (row.next()) mine.add(row.getLong(1)); }
                }
            }
            Map<String, Object> result = reply("FAVORITES", requestId);
            result.put("counts", counts);
            result.put("mine", mine);
            return result;
        } catch (SQLException unavailable) {
            return reject(requestId, "Database unavailable");
        }
    }

    /** Runs on the timer: tells people who saved an auction that it ends within a minute. */
    void announceEndingSoon() {
        String sql = "select a.product_id, p.title, a.ends_at, array_agg(f.user_id::text) as members "
                + "from public.auctions a "
                + "join public.products p on p.id = a.product_id "
                + "join public.favorites f on f.product_id = a.product_id "
                + "where a.status = 'OPEN' and a.ends_at > now() "
                + "and a.ends_at <= now() + make_interval(secs => ?) "
                + "group by a.product_id, p.title, a.ends_at";
        try (Connection connection = Db.connect(); PreparedStatement query = connection.prepareStatement(sql)) {
            query.setLong(1, ENDING_SOON_SECONDS);
            try (ResultSet row = query.executeQuery()) {
                while (row.next()) {
                    long auctionId = row.getLong("product_id");
                    Instant endsAt = row.getTimestamp("ends_at").toInstant();
                    // Announce once per auction; an anti-sniping extension does not repeat it.
                    if (announced.putIfAbsent(auctionId, endsAt) != null) continue;
                    Map<String, Object> event = new HashMap<>();
                    event.put("type", "LIKED_AUCTION_ENDING");
                    event.put("auctionId", auctionId);
                    event.put("title", row.getString("title"));
                    event.put("endsAt", endsAt.toString());
                    List<String> members = List.of((String[]) row.getArray("members").getArray());
                    event.put("memberIds", members);
                    events.accept(event);
                    for (String member : members)
                        JdbcNotifications.add(member, "ENDING", "찜한 경매 \"" + row.getString("title") + "\"이(가) 1분 안에 끝나요.",
                                "#/product/db-" + auctionId);
                }
            }
            Instant forgetBefore = Instant.now().minusSeconds(3_600);
            announced.values().removeIf(end -> end.isBefore(forgetBefore));
        } catch (SQLException unavailable) {
            // The next timer tick tries again.
        }
    }
}
