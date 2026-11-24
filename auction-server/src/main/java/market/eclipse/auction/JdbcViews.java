package market.eclipse.auction;

import java.sql.Connection;
import java.sql.PreparedStatement;
import java.sql.ResultSet;
import java.sql.SQLException;
import java.util.HashMap;
import java.util.Map;
import java.util.UUID;
import java.util.concurrent.ConcurrentHashMap;
import java.util.function.Consumer;

/**
 * 조회수 (view counts) in public.products.view_count.
 * One person counts once per product every 30 minutes, so refreshing the page does not
 * raise the number, and sellers looking at their own product are not counted.
 */
final class JdbcViews {
    private static final long COUNT_AGAIN_AFTER_MS = 30 * 60 * 1000;
    private static final int MAX_REMEMBERED = 50_000;

    private final Consumer<Map<String, Object>> events;
    /** "productId:viewer" -> when that viewer was last counted. */
    private final Map<String, Long> lastCounted = new ConcurrentHashMap<>();

    JdbcViews(Consumer<Map<String, Object>> events) {
        this.events = events;
    }

    private static Map<String, Object> reject(String requestId, String message) {
        Map<String, Object> result = new HashMap<>();
        result.put("type", "VIEW_REJECTED");
        result.put("requestId", requestId);
        result.put("message", message);
        return result;
    }

    /**
     * Counts a view of the product. viewer is the account id when signed in, otherwise
     * the browser's random visitor id; userText is the account id or blank.
     */
    Map<String, Object> view(long productId, String viewer, String userText, String requestId) {
        if (productId <= 0) return reject(requestId, "Invalid product");
        if (viewer == null || viewer.isBlank() || viewer.length() > 80) return reject(requestId, "Invalid viewer");
        UUID user = null;
        if (userText != null && !userText.isBlank()) {
            try { user = UUID.fromString(userText); }
            catch (IllegalArgumentException invalid) { return reject(requestId, "Invalid user"); }
        }

        long now = System.currentTimeMillis();
        String key = productId + ":" + viewer;
        // compute() runs one caller at a time per key, so two quick taps count once.
        boolean[] counts = { false };
        lastCounted.compute(key, (ignored, last) -> {
            if (last != null && now - last < COUNT_AGAIN_AFTER_MS) return last;
            counts[0] = true;
            return now;
        });
        if (lastCounted.size() > MAX_REMEMBERED) lastCounted.values().removeIf(last -> now - last >= COUNT_AGAIN_AFTER_MS);

        try (Connection connection = Db.connect()) {
            Long count = null;
            if (counts[0]) {
                // "view_count + 1" inside the database: views arriving at the same moment are all kept.
                try (PreparedStatement update = connection.prepareStatement(
                        "update public.products set view_count = view_count + 1 "
                        + "where id = ? and seller_id is distinct from ? returning view_count")) {
                    update.setLong(1, productId);
                    update.setObject(2, user);
                    try (ResultSet row = update.executeQuery()) { if (row.next()) count = row.getLong(1); }
                }
            }
            boolean raised = count != null;
            if (!raised) {
                try (PreparedStatement query = connection.prepareStatement(
                        "select view_count from public.products where id = ?")) {
                    query.setLong(1, productId);
                    try (ResultSet row = query.executeQuery()) {
                        if (!row.next()) {
                            lastCounted.remove(key);
                            return reject(requestId, "Product not found");
                        }
                        count = row.getLong(1);
                    }
                }
            }

            if (raised) {
                Map<String, Object> changed = new HashMap<>();
                changed.put("type", "VIEW_COUNT");
                changed.put("productId", productId);
                changed.put("count", count);
                events.accept(changed); // Everyone looking at this product sees the new number.
            }

            Map<String, Object> result = new HashMap<>();
            result.put("type", "VIEW_COUNTED");
            result.put("requestId", requestId);
            result.put("productId", productId);
            result.put("count", count);
            result.put("counted", raised);
            return result;
        } catch (SQLException unavailable) {
            if (counts[0]) lastCounted.remove(key); // Not saved, so the next visit may try again.
            return reject(requestId, "Database unavailable");
        }
    }
}
