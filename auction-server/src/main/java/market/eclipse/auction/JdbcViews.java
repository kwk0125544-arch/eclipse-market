package market.eclipse.auction;

import java.sql.Connection;
import java.sql.PreparedStatement;
import java.sql.ResultSet;
import java.sql.SQLException;
import java.util.HashMap;
import java.util.Map;
import java.util.UUID;

// 상품 조회수 세기
final class JdbcViews {
    private static final String REJECTED = "VIEW_REJECTED";
    // 같은 사람(viewer)은 24시간에 한 번만 센다. 판매자 본인이 본 것은 세지 않는다.
    // 기록 저장과 조회수 증가를 쿼리 하나로 해서, 동시에 여러 번 열어도 한 번만 오른다.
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

    Map<String, Object> view(long productId, String viewer, String userText, String requestId) {
        if (productId <= 0) {
            return Reply.fail(REJECTED, requestId, "Invalid product");
        }
        if (viewer == null || viewer.isBlank() || viewer.length() > 80) {
            return Reply.fail(REJECTED, requestId, "Invalid viewer");
        }
        UUID user = null;
        if (userText != null && !userText.isBlank()) {
            try {
                user = UUID.fromString(userText);
            } catch (IllegalArgumentException invalid) {
                return Reply.fail(REJECTED, requestId, "Invalid user");
            }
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
                try (ResultSet row = update.executeQuery()) {
                    if (row.next()) {
                        count = row.getLong(1);
                    }
                }
            }
            counted = count != null;
            if (!counted) {
                try (PreparedStatement query = connection.prepareStatement(
                        "select view_count from public.products where id = ?")) {
                    query.setLong(1, productId);
                    try (ResultSet row = query.executeQuery()) {
                        if (!row.next()) {
                            return Reply.fail(REJECTED, requestId, "Product not found");
                        }
                        count = row.getLong(1);
                    }
                }
            }
        } catch (SQLException unavailable) {
            return Reply.fail(REJECTED, requestId, "Database unavailable");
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
