package market.eclipse.auction;

import java.sql.Connection;
import java.sql.PreparedStatement;
import java.sql.ResultSet;
import java.sql.SQLException;
import java.util.HashMap;
import java.util.Map;
import java.util.Set;
import java.util.UUID;

final class JdbcProducts {
    private static final long MAX_PRICE = 10_000_000_000L;
    private static final Set<String> CONDITIONS = Set.of("LIKE_NEW", "GOOD", "USED");

    private final EventSender events;

    JdbcProducts(EventSender events) {
        this.events = events;
    }

    private static Map<String, Object> reply(String type, String requestId) {
        Map<String, Object> result = new HashMap<>();
        result.put("type", type);
        result.put("requestId", requestId);
        return result;
    }

    private static Map<String, Object> reject(String requestId, String message) {
        Map<String, Object> result = reply("PRODUCT_REJECTED", requestId);
        result.put("message", message);
        return result;
    }

    private static class Locked {
        String saleType;

        Locked(String saleType) {
            this.saleType = saleType;
        }
    }

    private static Object lockEditable(Connection connection, long productId, UUID user) throws SQLException {
        String saleType;
        try (PreparedStatement product = connection.prepareStatement(
                "select seller_id, status, sale_type from public.products where id = ? for update")) {
            product.setLong(1, productId);
            try (ResultSet row = product.executeQuery()) {
                if (!row.next()) return "Product not found";
                if (!user.equals(row.getObject(1, UUID.class))) return "Not your product";
                if (!"OPEN".equals(row.getString(2))) return "Product closed";
                saleType = row.getString(3);
            }
        }
        if ("AUCTION".equals(saleType)) {
            try (PreparedStatement auction = connection.prepareStatement(
                    "select status, version, exists(select 1 from public.bids b where b.auction_id = a.product_id) "
                    + "from public.auctions a where a.product_id = ? for update of a")) {
                auction.setLong(1, productId);
                try (ResultSet row = auction.executeQuery()) {
                    if (!row.next() || !"OPEN".equals(row.getString(1))) return "Product closed";
                    if (row.getLong(2) > 0 || row.getBoolean(3)) return "Has bids";
                }
            }
        }
        return new Locked(saleType);
    }

    Map<String, Object> update(String userText, long productId, String title, String description, String category,
                               String condition, long price, Long buyNow, String imagePath, String requestId) {
        UUID user;
        try { user = UUID.fromString(userText); } catch (IllegalArgumentException | NullPointerException invalid) { return reject(requestId, "Invalid user"); }
        title = title == null ? "" : title.strip();
        description = description == null ? "" : description.strip();
        category = category == null ? "" : category.strip();
        if (title.length() < 2 || title.length() > 150 || description.isEmpty() || description.length() > 2000
                || category.isEmpty() || category.length() > 50 || !CONDITIONS.contains(condition)
                || price < 1000 || price > MAX_PRICE)
            return reject(requestId, "Invalid product");
        if (imagePath != null && !imagePath.startsWith(user + "/")) return reject(requestId, "Invalid image");

        Connection connection = null;
        try {
            connection = Db.connect();
            connection.setAutoCommit(false);
            try {
                Object locked = lockEditable(connection, productId, user);
                if (locked instanceof String) {
                    connection.rollback();
                    return reject(requestId, (String) locked);
                }
                boolean auction = "AUCTION".equals(((Locked) locked).saleType);
                if (auction && (buyNow == null || buyNow <= price || buyNow > MAX_PRICE)) {
                    connection.rollback();
                    return reject(requestId, "Invalid auction prices");
                }
                try (PreparedStatement update = connection.prepareStatement(
                        "update public.products set title = ?, description = ?, category = ?, condition_grade = ?, "
                        + "price = ?, image_path = coalesce(?, image_path), updated_at = now() where id = ?")) {
                    update.setString(1, title); update.setString(2, description); update.setString(3, category);
                    update.setString(4, condition); update.setLong(5, price); update.setString(6, imagePath);
                    update.setLong(7, productId);
                    update.executeUpdate();
                }
                if (auction) {
                    try (PreparedStatement update = connection.prepareStatement(
                            "update public.auctions set start_price = ?, current_price = ?, buy_now_price = ? where product_id = ?")) {
                        update.setLong(1, price); update.setLong(2, price); update.setLong(3, buyNow); update.setLong(4, productId);
                        update.executeUpdate();
                    }
                }
                connection.commit();
            } catch (SQLException failure) {
                connection.rollback();
                return reject(requestId, "Product could not be saved");
            }
        } catch (SQLException unavailable) {
            return reject(requestId, "Database unavailable");
        } finally {
            Db.release(connection);
        }
        announce("PRODUCT_UPDATED", productId);
        Map<String, Object> result = reply("PRODUCT_UPDATED", requestId);
        result.put("productId", productId);
        return result;
    }

    Map<String, Object> cancel(String userText, long productId, String requestId) {
        UUID user;
        try { user = UUID.fromString(userText); } catch (IllegalArgumentException | NullPointerException invalid) { return reject(requestId, "Invalid user"); }
        Connection connection = null;
        try {
            connection = Db.connect();
            connection.setAutoCommit(false);
            try {
                Object locked = lockEditable(connection, productId, user);
                if (locked instanceof String) {
                    connection.rollback();
                    return reject(requestId, (String) locked);
                }
                try (PreparedStatement product = connection.prepareStatement(
                        "update public.products set status = 'CANCELLED', updated_at = now() where id = ?")) {
                    product.setLong(1, productId); product.executeUpdate();
                }
                try (PreparedStatement auction = connection.prepareStatement(
                        "update public.auctions set status = 'CANCELLED' where product_id = ?")) {
                    auction.setLong(1, productId); auction.executeUpdate();
                }
                connection.commit();
            } catch (SQLException failure) {
                connection.rollback();
                return reject(requestId, "Product could not be saved");
            }
        } catch (SQLException unavailable) {
            return reject(requestId, "Database unavailable");
        } finally {
            Db.release(connection);
        }
        announce("PRODUCT_REMOVED", productId);
        Map<String, Object> result = reply("PRODUCT_REMOVED", requestId);
        result.put("productId", productId);
        return result;
    }

    Map<String, Object> created(String userText, long productId, String requestId) {
        UUID user;
        try { user = UUID.fromString(userText); } catch (IllegalArgumentException | NullPointerException invalid) { return reject(requestId, "Invalid user"); }
        Map<String, Object> event = new HashMap<>();
        Connection connection = null;
        try {
            connection = Db.connect();
            try (PreparedStatement query = connection.prepareStatement( "select seller_id, status, sale_type, title, created_at > now() - interval '2 minutes' " + "from public.products where id = ?")) {
                query.setLong(1, productId);
                try (ResultSet row = query.executeQuery()) {
                    if (!row.next()) return reject(requestId, "Product not found");
                    if (!user.equals(row.getObject(1, UUID.class))) return reject(requestId, "Not your product");
                    if (!"OPEN".equals(row.getString(2))) return reject(requestId, "Product closed");
                    if (!row.getBoolean(5)) return reject(requestId, "Too late to announce");
                    event.put("saleType", row.getString(3));
                    event.put("title", row.getString(4));
                }
            }
        } catch (SQLException unavailable) {
            return reject(requestId, "Database unavailable");
        } finally {
            Db.release(connection);
        }
        event.put("type", "PRODUCT_CREATED");
        event.put("productId", productId);
        event.put("sellerId", user.toString());
        events.send(event);
        Map<String, Object> result = reply("PRODUCT_ANNOUNCED", requestId);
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
