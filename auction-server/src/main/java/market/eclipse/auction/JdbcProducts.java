package market.eclipse.auction;

import java.sql.Connection;
import java.sql.PreparedStatement;
import java.sql.ResultSet;
import java.sql.SQLException;
import java.util.HashMap;
import java.util.Map;
import java.util.Set;
import java.util.UUID;

// 상품 수정, 내리기, 새 상품 알리기
// 상품 등록 자체는 웹 서버가 Supabase에 바로 저장하고, 여기서는 다른 사람 화면에 알리는 일만 한다.
final class JdbcProducts {
    private static final String REJECTED = "PRODUCT_REJECTED";
    private static final long MAX_PRICE = 10000000000L; // 100억 원
    private static final Set<String> CONDITIONS = Set.of("LIKE_NEW", "GOOD", "USED");

    private final EventSender events;

    JdbcProducts(EventSender events) {
        this.events = events;
    }

    private static class Locked {
        String saleType;

        Locked(String saleType) {
            this.saleType = saleType;
        }
    }

    // 상품 행을 잠그고 고칠 수 있는지 검사한다.
    // 고칠 수 있으면 Locked, 안 되면 거절 이유(String)를 돌려준다.
    private static Object lockEditable(Connection connection, long productId, UUID user) throws SQLException {
        String saleType;
        try (PreparedStatement product = connection.prepareStatement(
                "select seller_id, status, sale_type from public.products where id = ? for update")) {
            product.setLong(1, productId);
            try (ResultSet row = product.executeQuery()) {
                if (!row.next()) {
                    return "Product not found";
                }
                if (!user.equals(row.getObject(1, UUID.class))) {
                    return "Not your product";
                }
                if (!"OPEN".equals(row.getString(2))) {
                    return "Product closed";
                }
                saleType = row.getString(3);
            }
        }
        if ("AUCTION".equals(saleType)) {
            try (PreparedStatement auction = connection.prepareStatement(
                    "select status, version, exists(select 1 from public.bids b where b.auction_id = a.product_id) "
                    + "from public.auctions a where a.product_id = ? for update of a")) {
                auction.setLong(1, productId);
                try (ResultSet row = auction.executeQuery()) {
                    if (!row.next() || !"OPEN".equals(row.getString(1))) {
                        return "Product closed";
                    }
                    if (row.getLong(2) > 0 || row.getBoolean(3)) {
                        return "Has bids"; // 입찰이 들어온 경매는 사기 방지를 위해 수정 불가
                    }
                }
            }
        }
        return new Locked(saleType);
    }

    // 상품 정보 고치기
    Map<String, Object> update(String userText, long productId, String title, String description, String category,
                               String condition, long price, Long buyNow, String imagePath, String requestId) {
        UUID user;
        try {
            user = UUID.fromString(userText);
        } catch (IllegalArgumentException | NullPointerException invalid) {
            return Reply.fail(REJECTED, requestId, "Invalid user");
        }
        title = title == null ? "" : title.strip();
        description = description == null ? "" : description.strip();
        category = category == null ? "" : category.strip();
        if (title.length() < 2 || title.length() > 150 || description.isEmpty() || description.length() > 2000
                || category.isEmpty() || category.length() > 50 || !CONDITIONS.contains(condition)
                || price < 1000 || price > MAX_PRICE) {
            return Reply.fail(REJECTED, requestId, "Invalid product");
        }
        if (imagePath != null && !imagePath.startsWith(user + "/")) {
            return Reply.fail(REJECTED, requestId, "Invalid image");
        }

        Connection connection = null;
        try {
            connection = Db.connect();
            connection.setAutoCommit(false);
            try {
                Object locked = lockEditable(connection, productId, user);
                if (locked instanceof String) {
                    connection.rollback();
                    return Reply.fail(REJECTED, requestId, (String) locked);
                }
                boolean auction = "AUCTION".equals(((Locked) locked).saleType);
                if (auction && (buyNow == null || buyNow <= price || buyNow > MAX_PRICE)) {
                    connection.rollback();
                    return Reply.fail(REJECTED, requestId, "Invalid auction prices");
                }
                try (PreparedStatement update = connection.prepareStatement(
                        "update public.products set title = ?, description = ?, category = ?, condition_grade = ?, "
                        + "price = ?, image_path = coalesce(?, image_path), updated_at = now() where id = ?")) {
                    update.setString(1, title);
                    update.setString(2, description);
                    update.setString(3, category);
                    update.setString(4, condition);
                    update.setLong(5, price);
                    update.setString(6, imagePath);
                    update.setLong(7, productId);
                    update.executeUpdate();
                }
                if (auction) {
                    try (PreparedStatement update = connection.prepareStatement(
                            "update public.auctions set start_price = ?, current_price = ?, buy_now_price = ? where product_id = ?")) {
                        update.setLong(1, price);
                        update.setLong(2, price);
                        update.setLong(3, buyNow);
                        update.setLong(4, productId);
                        update.executeUpdate();
                    }
                }
                connection.commit();
            } catch (SQLException failure) {
                connection.rollback();
                return Reply.fail(REJECTED, requestId, "Product could not be saved");
            }
        } catch (SQLException unavailable) {
            return Reply.fail(REJECTED, requestId, "Database unavailable");
        } finally {
            Db.release(connection);
        }
        announce("PRODUCT_UPDATED", productId);
        Map<String, Object> result = Reply.ok("PRODUCT_UPDATED", requestId);
        result.put("productId", productId);
        return result;
    }

    // 상품 내리기 (판매 중지)
    Map<String, Object> cancel(String userText, long productId, String requestId) {
        UUID user;
        try {
            user = UUID.fromString(userText);
        } catch (IllegalArgumentException | NullPointerException invalid) {
            return Reply.fail(REJECTED, requestId, "Invalid user");
        }
        Connection connection = null;
        try {
            connection = Db.connect();
            connection.setAutoCommit(false);
            try {
                Object locked = lockEditable(connection, productId, user);
                if (locked instanceof String) {
                    connection.rollback();
                    return Reply.fail(REJECTED, requestId, (String) locked);
                }
                try (PreparedStatement product = connection.prepareStatement(
                        "update public.products set status = 'CANCELLED', updated_at = now() where id = ?")) {
                    product.setLong(1, productId);
                    product.executeUpdate();
                }
                try (PreparedStatement auction = connection.prepareStatement(
                        "update public.auctions set status = 'CANCELLED' where product_id = ?")) {
                    auction.setLong(1, productId);
                    auction.executeUpdate();
                }
                connection.commit();
            } catch (SQLException failure) {
                connection.rollback();
                return Reply.fail(REJECTED, requestId, "Product could not be saved");
            }
        } catch (SQLException unavailable) {
            return Reply.fail(REJECTED, requestId, "Database unavailable");
        } finally {
            Db.release(connection);
        }
        announce("PRODUCT_REMOVED", productId);
        Map<String, Object> result = Reply.ok("PRODUCT_REMOVED", requestId);
        result.put("productId", productId);
        return result;
    }

    // 새 상품이 올라왔다고 모든 화면에 알린다. (새로고침 없이 목록에 나타나게)
    // 오래된 상품을 다시 알리는 장난을 막으려고 2분 안에 만든 상품만 받는다.
    Map<String, Object> created(String userText, long productId, String requestId) {
        UUID user;
        try {
            user = UUID.fromString(userText);
        } catch (IllegalArgumentException | NullPointerException invalid) {
            return Reply.fail(REJECTED, requestId, "Invalid user");
        }
        Map<String, Object> event = new HashMap<>();
        Connection connection = null;
        try {
            connection = Db.connect();
            try (PreparedStatement query = connection.prepareStatement(
                    "select seller_id, status, sale_type, title, created_at > now() - interval '2 minutes' "
                    + "from public.products where id = ?")) {
                query.setLong(1, productId);
                try (ResultSet row = query.executeQuery()) {
                    if (!row.next()) {
                        return Reply.fail(REJECTED, requestId, "Product not found");
                    }
                    if (!user.equals(row.getObject(1, UUID.class))) {
                        return Reply.fail(REJECTED, requestId, "Not your product");
                    }
                    if (!"OPEN".equals(row.getString(2))) {
                        return Reply.fail(REJECTED, requestId, "Product closed");
                    }
                    if (!row.getBoolean(5)) {
                        return Reply.fail(REJECTED, requestId, "Too late to announce");
                    }
                    event.put("saleType", row.getString(3));
                    event.put("title", row.getString(4));
                }
            }
        } catch (SQLException unavailable) {
            return Reply.fail(REJECTED, requestId, "Database unavailable");
        } finally {
            Db.release(connection);
        }
        event.put("type", "PRODUCT_CREATED");
        event.put("productId", productId);
        event.put("sellerId", user.toString());
        events.send(event);
        Map<String, Object> result = Reply.ok("PRODUCT_ANNOUNCED", requestId);
        result.put("productId", productId);
        return result;
    }

    private void announce(String type, long productId) {
        Map<String, Object> event = new HashMap<>();
        event.put("type", type);
        event.put("productId", productId);
        events.send(event);
    }
}
