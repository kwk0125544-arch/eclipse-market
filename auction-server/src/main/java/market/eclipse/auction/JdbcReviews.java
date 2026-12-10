package market.eclipse.auction;

import java.sql.Connection;
import java.sql.PreparedStatement;
import java.sql.ResultSet;
import java.sql.SQLException;
import java.sql.Timestamp;
import java.util.ArrayList;
import java.util.HashMap;
import java.util.List;
import java.util.Map;
import java.util.UUID;
import java.util.function.Consumer;

/**
 * 거래 완료와 후기·별점.
 *
 * A trade starts when an auction is won, when a product is paid for (JdbcPayments), or when the
 * seller of a fixed-price product picks a buyer in their inquiry chat (판매 확정). The buyer presses 거래 완료 after
 * receiving the item, and only then may write one review (1-5 stars) about the seller.
 * Every step locks the product or the trade row, so pressing a button twice, or from two tabs,
 * changes it once.
 */
final class JdbcReviews {
    private final Consumer<Map<String, Object>> events;

    JdbcReviews(Consumer<Map<String, Object>> events) {
        this.events = events;
    }

    private static Map<String, Object> reply(String type, String requestId) {
        Map<String, Object> result = new HashMap<>();
        result.put("type", type);
        result.put("requestId", requestId);
        return result;
    }

    private static Map<String, Object> reject(String requestId, String message) {
        Map<String, Object> result = reply("TRADE_REJECTED", requestId);
        result.put("message", message);
        return result;
    }

    private static UUID user(String text) {
        try { return UUID.fromString(text); } catch (IllegalArgumentException | NullPointerException invalid) { return null; }
    }

    private void tradeChanged(long productId, UUID seller, UUID buyer) {
        Map<String, Object> event = new HashMap<>();
        event.put("type", "TRADE_UPDATED");
        event.put("productId", productId);
        event.put("memberIds", List.of(seller.toString(), buyer.toString()));
        events.accept(event);
    }

    /** What the chat room should show: the trade (if any), and whether this person may sell or confirm. */
    Map<String, Object> info(String userText, long roomId, String requestId) {
        UUID me = user(userText);
        if (me == null) return reject(requestId, "Invalid user");
        try (Connection connection = Db.connect()) {
            long productId;
            String roomType, saleType, status;
            UUID seller, other;
            try (PreparedStatement query = connection.prepareStatement(
                    "select r.room_type, r.product_id, p.seller_id, p.sale_type, p.status, "
                    + "(select user_id from public.chat_room_members o where o.room_id = r.id and o.user_id <> ? limit 1) "
                    + "from public.chat_rooms r join public.products p on p.id = r.product_id "
                    + "where r.id = ? and exists(select 1 from public.chat_room_members m where m.room_id = r.id and m.user_id = ?)")) {
                query.setObject(1, me); query.setLong(2, roomId); query.setObject(3, me);
                try (ResultSet row = query.executeQuery()) {
                    if (!row.next()) return reject(requestId, "Not a room member");
                    roomType = row.getString(1); productId = row.getLong(2); seller = row.getObject(3, UUID.class);
                    saleType = row.getString(4); status = row.getString(5); other = row.getObject(6, UUID.class);
                }
            }
            Map<String, Object> trade = null;
            long shippingFor = 0;
            try (PreparedStatement query = connection.prepareStatement(
                    "select t.status, t.buyer_id, t.final_price, t.completed_at, rv.rating, rv.content, pay.method, t.id "
                    + "from public.transactions t left join public.reviews rv on rv.transaction_id = t.id "
                    + "left join public.payments pay on pay.transaction_id = t.id where t.product_id = ?")) {
                query.setLong(1, productId);
                try (ResultSet row = query.executeQuery()) {
                    if (row.next()) {
                        UUID buyer = row.getObject(2, UUID.class);
                        // Show the trade only in the chat between its seller and its buyer.
                        if (buyer.equals(me) || buyer.equals(other)) {
                            trade = new HashMap<>();
                            trade.put("status", row.getString(1));
                            trade.put("isBuyer", buyer.equals(me));
                            trade.put("price", row.getLong(3));
                            Timestamp completed = row.getTimestamp(4);
                            trade.put("completedAt", completed == null ? null : completed.toInstant().toString());
                            int rating = row.getInt(5);
                            if (!row.wasNull()) trade.put("review", Map.of("rating", rating, "content", row.getString(6)));
                            String paidBy = row.getString(7);
                            trade.put("paidBy", paidBy); // Payment method, or null if not paid here.
                            boolean active = "MATCHED".equals(row.getString(1)) || "IN_PROGRESS".equals(row.getString(1));
                            trade.put("needsPayment", "AUCTION".equals(saleType) && paidBy == null && active);
                            trade.put("canShip", paidBy != null && active);
                            if (paidBy != null && active) shippingFor = row.getLong(8);
                        }
                    }
                }
            }
            if (shippingFor != 0) { // Only this trade's buyer and seller get here, and only until 거래 완료.
                JdbcShipping.Address address = JdbcShipping.find(connection, shippingFor);
                trade.put("shipping", address == null ? null : address.toMap());
            }
            Map<String, Object> result = reply("TRADE_INFO", requestId);
            result.put("productId", productId);
            result.put("roomType", roomType);
            result.put("isSeller", seller.equals(me));
            result.put("canSell", seller.equals(me) && "FIXED_PRICE".equals(saleType) && "OPEN".equals(status)
                    && "PRODUCT_INQUIRY".equals(roomType) && other != null);
            result.put("trade", trade);
            return result;
        } catch (SQLException unavailable) {
            return reject(requestId, "Database unavailable");
        }
    }

    /** 판매 확정: the seller of a fixed-price product sells it to the person in this inquiry chat. */
    Map<String, Object> sellTo(String userText, long roomId, String requestId) {
        UUID me = user(userText);
        if (me == null) return reject(requestId, "Invalid user");
        try (Connection connection = Db.connect()) {
            connection.setAutoCommit(false);
            try {
                long productId, price;
                UUID buyer;
                try (PreparedStatement room = connection.prepareStatement(
                        "select r.product_id, (select user_id from public.chat_room_members o where o.room_id = r.id and o.user_id <> ? limit 1) "
                        + "from public.chat_rooms r where r.id = ? and r.room_type = 'PRODUCT_INQUIRY' "
                        + "and exists(select 1 from public.chat_room_members m where m.room_id = r.id and m.user_id = ?)")) {
                    room.setObject(1, me); room.setLong(2, roomId); room.setObject(3, me);
                    try (ResultSet row = room.executeQuery()) {
                        if (!row.next() || row.getObject(2) == null) { connection.rollback(); return reject(requestId, "Not a room member"); }
                        productId = row.getLong(1); buyer = row.getObject(2, UUID.class);
                    }
                }
                try (PreparedStatement product = connection.prepareStatement(
                        "select seller_id, sale_type, status, price from public.products where id = ? for update")) {
                    product.setLong(1, productId);
                    try (ResultSet row = product.executeQuery()) {
                        row.next();
                        if (!me.equals(row.getObject(1, UUID.class))) { connection.rollback(); return reject(requestId, "Not your product"); }
                        if (!"FIXED_PRICE".equals(row.getString(2))) { connection.rollback(); return reject(requestId, "Auctions sell by bidding"); }
                        if (!"OPEN".equals(row.getString(3))) { connection.rollback(); return reject(requestId, "Product closed"); }
                        price = row.getLong(4);
                    }
                }
                long transactionId;
                try (PreparedStatement trade = connection.prepareStatement(
                        "insert into public.transactions(product_id, seller_id, buyer_id, final_price) values (?, ?, ?, ?) returning id")) {
                    trade.setLong(1, productId); trade.setObject(2, me); trade.setObject(3, buyer); trade.setLong(4, price);
                    try (ResultSet row = trade.executeQuery()) { row.next(); transactionId = row.getLong(1); }
                }
                try (PreparedStatement link = connection.prepareStatement("update public.chat_rooms set transaction_id = ? where id = ?")) {
                    link.setLong(1, transactionId); link.setLong(2, roomId); link.executeUpdate();
                }
                try (PreparedStatement sold = connection.prepareStatement(
                        "update public.products set status = 'SOLD', updated_at = now() where id = ?")) {
                    sold.setLong(1, productId); sold.executeUpdate();
                }
                connection.commit();
                tradeChanged(productId, me, buyer);
                Map<String, Object> listChanged = new HashMap<>();
                listChanged.put("type", "PRODUCT_UPDATED");
                listChanged.put("productId", productId);
                events.accept(listChanged); // The product leaves everyone's list.
                JdbcNotifications.aboutProduct(buyer, "SOLD_TO_YOU", productId,
                        "{title} 판매자가 거래를 확정했어요. 물건을 받으면 채팅방에서 거래 완료를 눌러 주세요.", "#/chat/server-room-" + roomId);
                Map<String, Object> result = reply("TRADE_SOLD", requestId);
                result.put("productId", productId);
                return result;
            } catch (SQLException failure) {
                connection.rollback();
                return reject(requestId, "Trade could not be saved");
            }
        } catch (SQLException unavailable) {
            return reject(requestId, "Database unavailable");
        }
    }

    /** 거래 완료 (구매 확정): only the buyer, only once. An auction must be paid first, and
     *  a trade paid here needs its shipping address. 판매 확정 may be paid and handed over in person. */
    Map<String, Object> complete(String userText, long productId, String requestId) {
        UUID me = user(userText);
        if (me == null) return reject(requestId, "Invalid user");
        try (Connection connection = Db.connect()) {
            connection.setAutoCommit(false);
            try {
                UUID seller;
                try (PreparedStatement lock = connection.prepareStatement(
                        "select buyer_id, seller_id, status from public.transactions where product_id = ? for update")) {
                    lock.setLong(1, productId);
                    try (ResultSet row = lock.executeQuery()) {
                        if (!row.next()) { connection.rollback(); return reject(requestId, "No trade"); }
                        if (!me.equals(row.getObject(1, UUID.class))) { connection.rollback(); return reject(requestId, "Not the buyer"); }
                        if ("COMPLETED".equals(row.getString(3))) { connection.rollback(); return reject(requestId, "Already completed"); }
                        if ("CANCELLED".equals(row.getString(3))) { connection.rollback(); return reject(requestId, "Trade cancelled"); }
                        seller = row.getObject(2, UUID.class);
                    }
                }
                // Read after the lock, so a payment that just finished counts.
                try (PreparedStatement unpaid = connection.prepareStatement(
                        "select 1 from public.products p where p.id = ? and p.sale_type = 'AUCTION' "
                        + "and not exists(select 1 from public.payments pay where pay.product_id = p.id)")) {
                    unpaid.setLong(1, productId);
                    try (ResultSet row = unpaid.executeQuery()) {
                        if (row.next()) { connection.rollback(); return reject(requestId, "Not paid"); }
                    }
                }
                // Saving the address locks the same row, so an address saved just before this counts too.
                try (PreparedStatement noAddress = connection.prepareStatement(
                        "select 1 from public.payments pay where pay.product_id = ? and not exists("
                        + "select 1 from public.shipping_addresses a where a.transaction_id = pay.transaction_id)")) {
                    noAddress.setLong(1, productId);
                    try (ResultSet row = noAddress.executeQuery()) {
                        if (row.next()) { connection.rollback(); return reject(requestId, "No address"); }
                    }
                }
                try (PreparedStatement done = connection.prepareStatement(
                        "update public.transactions set status = 'COMPLETED', completed_at = now(), updated_at = now() where product_id = ?")) {
                    done.setLong(1, productId); done.executeUpdate();
                }
                // Nobody may see the address after 거래 완료, so it is deleted in the same transaction.
                try (PreparedStatement forget = connection.prepareStatement(
                        "delete from public.shipping_addresses a using public.transactions t "
                        + "where a.transaction_id = t.id and t.product_id = ?")) {
                    forget.setLong(1, productId); forget.executeUpdate();
                }
                connection.commit();
                tradeChanged(productId, seller, me);
                JdbcNotifications.aboutProduct(seller, "TRADE_DONE", productId,
                        "{title} 구매자가 거래 완료를 눌렀어요. 거래가 끝났어요!", "#/product/db-" + productId);
                return reply("TRADE_COMPLETED", requestId);
            } catch (SQLException failure) {
                connection.rollback();
                return reject(requestId, "Trade could not be saved");
            }
        } catch (SQLException unavailable) {
            return reject(requestId, "Database unavailable");
        }
    }

    /** One review per finished trade, by its buyer. The unique transaction_id stops a second one. */
    Map<String, Object> review(String userText, long productId, int rating, String content, String requestId) {
        UUID me = user(userText);
        if (me == null) return reject(requestId, "Invalid user");
        if (rating < 1 || rating > 5) return reject(requestId, "Invalid rating");
        String text = content == null ? "" : content.strip();
        if (text.length() > 500) return reject(requestId, "Review too long");
        try (Connection connection = Db.connect()) {
            long transactionId;
            UUID seller;
            try (PreparedStatement query = connection.prepareStatement(
                    "select id, buyer_id, seller_id, status from public.transactions where product_id = ?")) {
                query.setLong(1, productId);
                try (ResultSet row = query.executeQuery()) {
                    if (!row.next()) return reject(requestId, "No trade");
                    if (!me.equals(row.getObject(2, UUID.class))) return reject(requestId, "Not the buyer");
                    if (!"COMPLETED".equals(row.getString(4))) return reject(requestId, "Not completed");
                    transactionId = row.getLong(1); seller = row.getObject(3, UUID.class);
                }
            }
            try (PreparedStatement insert = connection.prepareStatement(
                    "insert into public.reviews(transaction_id, product_id, seller_id, buyer_id, rating, content) "
                    + "values (?, ?, ?, ?, ?, ?) on conflict (transaction_id) do nothing")) {
                insert.setLong(1, transactionId); insert.setLong(2, productId); insert.setObject(3, seller);
                insert.setObject(4, me); insert.setInt(5, rating); insert.setString(6, text);
                if (insert.executeUpdate() == 0) return reject(requestId, "Already reviewed");
            }
            tradeChanged(productId, seller, me);
            JdbcNotifications.aboutProduct(seller, "REVIEW", productId,
                    "{title} 거래에 ★" + rating + " 후기가 달렸어요.", "#/product/db-" + productId);
            return reply("REVIEW_SAVED", requestId);
        } catch (SQLException unavailable) {
            return reject(requestId, "Database unavailable");
        }
    }

    /** Average stars and review count for several sellers (product list and detail). */
    Map<String, Object> ratings(List<String> sellerTexts, String requestId) {
        List<UUID> sellers = new ArrayList<>();
        for (String text : sellerTexts) { UUID seller = user(text); if (seller != null && sellers.size() < 200) sellers.add(seller); }
        Map<String, Object> ratings = new HashMap<>();
        if (!sellers.isEmpty()) {
            try (Connection connection = Db.connect();
                 PreparedStatement query = connection.prepareStatement(
                         "select seller_id, round(avg(rating)::numeric, 1), count(*) from public.reviews "
                         + "where seller_id = any(?) group by seller_id")) {
                query.setArray(1, connection.createArrayOf("uuid", sellers.toArray()));
                try (ResultSet row = query.executeQuery()) {
                    while (row.next()) ratings.put(row.getString(1), Map.of("average", row.getDouble(2), "count", row.getLong(3)));
                }
            } catch (SQLException unavailable) {
                return reject(requestId, "Database unavailable");
            }
        }
        Map<String, Object> result = reply("SELLER_RATINGS", requestId);
        result.put("ratings", ratings);
        return result;
    }

    /** The seller's newest reviews (buyer nicknames masked like in bid history). */
    Map<String, Object> reviewsOf(String sellerText, String requestId) {
        UUID seller = user(sellerText);
        if (seller == null) return reject(requestId, "Invalid user");
        try (Connection connection = Db.connect();
             PreparedStatement query = connection.prepareStatement(
                     "select rv.rating, rv.content, rv.created_at, b.nickname, p.title from public.reviews rv "
                     + "left join public.profiles b on b.id = rv.buyer_id join public.products p on p.id = rv.product_id "
                     + "where rv.seller_id = ? order by rv.created_at desc limit 5")) {
            query.setObject(1, seller);
            List<Map<String, Object>> reviews = new ArrayList<>();
            try (ResultSet row = query.executeQuery()) {
                while (row.next()) {
                    Map<String, Object> review = new HashMap<>();
                    review.put("rating", row.getInt(1));
                    review.put("content", row.getString(2));
                    review.put("at", row.getTimestamp(3).toInstant().toString());
                    review.put("buyer", JdbcBidding.mask(row.getString(4)));
                    review.put("product", row.getString(5));
                    reviews.add(review);
                }
            }
            Map<String, Object> result = reply("SELLER_REVIEWS", requestId);
            result.put("reviews", reviews);
            return result;
        } catch (SQLException unavailable) {
            return reject(requestId, "Database unavailable");
        }
    }
}
