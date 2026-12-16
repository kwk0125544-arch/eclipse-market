package market.eclipse.auction;

import java.sql.Connection;
import java.sql.PreparedStatement;
import java.sql.ResultSet;
import java.sql.SQLException;
import java.util.HashMap;
import java.util.Map;
import java.util.Set;
import java.util.UUID;
import java.util.function.Consumer;

/**
 * 상품 수정과 내리기. The seller can change a fixed-price product while it is on sale. An auction
 * can be changed or taken down only while nobody has bid: once a bid exists, everything (title,
 * photo, description, category, condition and prices) stays as the bidders saw it, so a seller
 * cannot swap the item after people have bid on it.
 *
 * The product and its auction row are locked together (FOR UPDATE), the same auction row a bid
 * locks, so an edit and a bid arriving at the same moment cannot both win.
 */
final class JdbcProducts {
    private static final long MAX_PRICE = 10_000_000_000L;
    private static final Set<String> CONDITIONS = Set.of("LIKE_NEW", "GOOD", "USED");

    private final Consumer<Map<String, Object>> events;

    JdbcProducts(Consumer<Map<String, Object>> events) {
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

    private record Locked(String saleType) {}

    /** Locks the product (and its auction) and checks it may still be changed. Returns an error message or null. */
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
            // The same row a bid locks: an edit and a bid cannot pass these checks at the same time.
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

    /** Changes title, description, category, condition, price (and buy-now), and the photo when one is given. */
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

        try (Connection connection = Db.connect()) {
            connection.setAutoCommit(false);
            try {
                Object locked = lockEditable(connection, productId, user);
                if (locked instanceof String problem) { connection.rollback(); return reject(requestId, problem); }
                boolean auction = "AUCTION".equals(((Locked) locked).saleType());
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
        }
        announce("PRODUCT_UPDATED", productId);
        Map<String, Object> result = reply("PRODUCT_UPDATED", requestId);
        result.put("productId", productId);
        return result;
    }

    /** Takes the product off sale (status CANCELLED). An auction can be taken down only before any bid. */
    Map<String, Object> cancel(String userText, long productId, String requestId) {
        UUID user;
        try { user = UUID.fromString(userText); } catch (IllegalArgumentException | NullPointerException invalid) { return reject(requestId, "Invalid user"); }
        try (Connection connection = Db.connect()) {
            connection.setAutoCommit(false);
            try {
                Object locked = lockEditable(connection, productId, user);
                if (locked instanceof String problem) { connection.rollback(); return reject(requestId, problem); }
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
        }
        announce("PRODUCT_REMOVED", productId);
        Map<String, Object> result = reply("PRODUCT_REMOVED", requestId);
        result.put("productId", productId);
        return result;
    }

    /**
     * 새 상품 알림. The web server saves a new listing itself (Supabase create_listing), then asks here
     * so the news goes through the event channel to every team member's server. Only the seller's own
     * listing, still on sale and made in the last two minutes, is announced, so it cannot be replayed.
     */
    Map<String, Object> created(String userText, long productId, String requestId) {
        UUID user;
        try { user = UUID.fromString(userText); } catch (IllegalArgumentException | NullPointerException invalid) { return reject(requestId, "Invalid user"); }
        Map<String, Object> event = new HashMap<>();
        try (Connection connection = Db.connect();
             PreparedStatement query = connection.prepareStatement(
                     "select seller_id, status, sale_type, title, created_at > now() - interval '2 minutes' "
                     + "from public.products where id = ?")) {
            query.setLong(1, productId);
            try (ResultSet row = query.executeQuery()) {
                if (!row.next()) return reject(requestId, "Product not found");
                if (!user.equals(row.getObject(1, UUID.class))) return reject(requestId, "Not your product");
                if (!"OPEN".equals(row.getString(2))) return reject(requestId, "Product closed");
                if (!row.getBoolean(5)) return reject(requestId, "Too late to announce");
                event.put("saleType", row.getString(3));
                event.put("title", row.getString(4));
            }
        } catch (SQLException unavailable) {
            return reject(requestId, "Database unavailable");
        }
        event.put("type", "PRODUCT_CREATED");
        event.put("productId", productId);
        event.put("sellerId", user.toString()); // The web server keeps it; browsers only learn whether it is theirs.
        events.accept(event);
        Map<String, Object> result = reply("PRODUCT_ANNOUNCED", requestId);
        result.put("productId", productId);
        return result;
    }

    /** Every screen reloads the product list (and leaves the page of a removed product). */
    private void announce(String type, long productId) {
        Map<String, Object> event = new HashMap<>();
        event.put("type", type);
        event.put("productId", productId);
        events.accept(event);
    }
}
