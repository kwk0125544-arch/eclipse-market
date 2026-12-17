package market.eclipse.auction;

import java.sql.Connection;
import java.sql.PreparedStatement;
import java.sql.ResultSet;
import java.sql.SQLException;
import java.util.HashMap;
import java.util.Map;
import java.util.UUID;

final class JdbcViews {
    private static final String COUNT_VIEW = "with counted as ("
            + " insert into public.product_views(product_id, viewer, counted_at)"
            + " select id, ?, now() from public.products where id = ? and seller_id is distinct from ?"
            + " on conflict (product_id, viewer) do update set counted_at = now()"
            + " where product_views.counted_at <= now() - interval '24 hours'"
            + " returning product_id)"
            + " update public.products set view_count = view_count + 1"
            + " where id = (select product_id from counted) returning view_count";

    private final EventSender events;

    JdbcViews(EventSender events) {
        this.events = events;
    }

    private static Map<String, Object> reject(String requestId, String message) {
        Map<String, Object> result = new HashMap<>();
        result.put("type", "VIEW_REJECTED");
        result.put("requestId", requestId);
        result.put("message", message);
        return result;
    }

    Map<String, Object> view(long productId, String viewer, String userText, String requestId) {
        if (productId <= 0) return reject(requestId, "Invalid product");
        if (viewer == null || viewer.isBlank() || viewer.length() > 80) return reject(requestId, "Invalid viewer");
        UUID user = null;
        if (userText != null && !userText.isBlank()) {
            try { user = UUID.fromString(userText); }
            catch (IllegalArgumentException invalid) { return reject(requestId, "Invalid user"); }
        }

        Long count = null;
        boolean counted;
        Connection connection = null;
        try {
            connection = Db.connect();
            try (PreparedStatement update = connection.prepareStatement(COUNT_VIEW)) {
                update.setString(1, viewer);
                update.setLong(2, productId);
                update.setObject(3, user);
                try (ResultSet row = update.executeQuery()) { if (row.next()) count = row.getLong(1); }
            }
            counted = count != null;
            if (!counted) {
                try (PreparedStatement query = connection.prepareStatement(
                        "select view_count from public.products where id = ?")) {
                    query.setLong(1, productId);
                    try (ResultSet row = query.executeQuery()) {
                        if (!row.next()) return reject(requestId, "Product not found");
                        count = row.getLong(1);
                    }
                }
            }
        } catch (SQLException unavailable) {
            return reject(requestId, "Database unavailable");
        } finally {
            Db.release(connection);
        }

        if (counted) {
            Map<String, Object> changed = new HashMap<>();
            changed.put("type", "VIEW_COUNT");
            changed.put("productId", productId);
            changed.put("count", count);
            events.send(changed);
        }

        Map<String, Object> result = new HashMap<>();
        result.put("type", "VIEW_COUNTED");
        result.put("requestId", requestId);
        result.put("productId", productId);
        result.put("count", count);
        result.put("counted", counted);
        return result;
    }
}
