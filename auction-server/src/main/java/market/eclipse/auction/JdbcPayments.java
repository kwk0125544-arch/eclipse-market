package market.eclipse.auction;

import java.sql.Connection;
import java.sql.PreparedStatement;
import java.sql.ResultSet;
import java.sql.SQLException;
import java.time.Instant;
import java.util.ArrayList;
import java.util.HashMap;
import java.util.List;
import java.util.Map;
import java.util.UUID;
import java.util.function.Consumer;

/**
 * 바로구매 (fixed price), 즉시구매 (auction) and 낙찰 결제 (an auction won by bidding) with a mock
 * payment. No money moves and no card or account number is ever received.
 *
 * The payment, the trade, the sold product, the chat room and its "판매가 완료됐어요" notice are
 * one transaction: all of them are saved or none, so nobody can pay for a product they did not
 * get. A fixed-price product locks its product row (like 판매 확정, 수정 and 내리기) and an auction
 * locks its auction row (like bids and the timer), so when several people pay at once exactly
 * one succeeds and the others are not charged. A won auction is already sold, so its winner pays
 * later for the saved trade, whose row is locked (like 거래 완료).
 */
final class JdbcPayments {
    private static final Map<String, String> METHODS =
            Map.of("CARD", "카드", "TRANSFER", "계좌이체", "EASY_PAY", "간편결제");

    private final Consumer<Map<String, Object>> events;

    JdbcPayments(Consumer<Map<String, Object>> events) {
        this.events = events;
    }

    private static Map<String, Object> reply(String type, String requestId) {
        Map<String, Object> result = new HashMap<>();
        result.put("type", type);
        result.put("requestId", requestId);
        return result;
    }

    private static Map<String, Object> reject(String requestId, String message) {
        Map<String, Object> result = reply("PURCHASE_REJECTED", requestId);
        result.put("message", message);
        return result;
    }

    private static Map<String, Object> accepted(String requestId, long productId, long amount, long roomId) {
        Map<String, Object> result = reply("PURCHASE_ACCEPTED", requestId);
        result.put("productId", productId);
        result.put("amount", amount);
        result.put("roomId", roomId);
        return result;
    }

    /**
     * Pays for a product and finishes the sale.
     *
     * @param expected the price the buyer saw; if the seller changed it meanwhile, nothing is paid
     * @param orderText one id per checkout; the same one again returns the first result
     */
    Map<String, Object> purchase(long productId, String buyerText, long expected, String method,
                                 String orderText, String requestId) {
        UUID buyer, order;
        try {
            buyer = UUID.fromString(buyerText);
            order = UUID.fromString(orderText);
        } catch (IllegalArgumentException | NullPointerException invalid) { return reject(requestId, "Invalid order"); }
        if (!METHODS.containsKey(method)) return reject(requestId, "Invalid method");
        if (productId <= 0) return reject(requestId, "Product not found");

        try (Connection connection = Db.connect()) {
            connection.setAutoCommit(false);
            try {
                String saleType;
                try (PreparedStatement query = connection.prepareStatement(
                        "select sale_type from public.products where id = ?")) { // Never changes after listing.
                    query.setLong(1, productId);
                    try (ResultSet row = query.executeQuery()) {
                        if (!row.next()) { connection.rollback(); return reject(requestId, "Product not found"); }
                        saleType = row.getString(1);
                    }
                }
                boolean auction = "AUCTION".equals(saleType);
                if (!auction) {
                    // CHAT_OPEN takes the same lock, so the buyer never ends up with two rooms.
                    try (PreparedStatement lock = connection.prepareStatement("select pg_advisory_xact_lock(?)")) {
                        lock.setLong(1, productId);
                        lock.execute();
                    }
                }

                UUID seller;
                boolean open;
                Long price;
                String sql = auction
                        ? "select p.seller_id, a.status = 'OPEN' and a.ends_at > ?, a.buy_now_price from public.auctions a "
                          + "join public.products p on p.id = a.product_id where a.product_id = ? for update of a"
                        : "select seller_id, status = 'OPEN', price from public.products where id = ? for update";
                try (PreparedStatement lock = connection.prepareStatement(sql)) {
                    if (auction) lock.setTimestamp(1, java.sql.Timestamp.from(Instant.now()));
                    lock.setLong(auction ? 2 : 1, productId);
                    try (ResultSet row = lock.executeQuery()) {
                        if (!row.next()) { connection.rollback(); return reject(requestId, "Product not found"); }
                        seller = row.getObject(1, UUID.class);
                        open = row.getBoolean(2);
                        long value = row.getLong(3);
                        price = row.wasNull() ? null : value;
                    }
                }

                // Checked after the lock, so a retry waits for the first attempt to finish.
                Map<String, Object> earlier = alreadyPaid(connection, order, productId, buyer, requestId);
                if (earlier != null) { connection.rollback(); return earlier; }
                String problem = buyer.equals(seller) ? "Seller cannot buy"
                        : !open ? "Product closed"
                        : price == null ? "Buy-now unavailable"
                        : price != expected ? "Price changed" : null;
                if (problem != null) { connection.rollback(); return reject(requestId, problem); }

                List<Map<String, Object>> after = new ArrayList<>();
                long roomId;
                if (auction) {
                    try (PreparedStatement finish = connection.prepareStatement(
                            "update public.auctions set ends_at = greatest(now(), starts_at + interval '1 millisecond'), "
                            + "version = version + 1 where product_id = ?")) {
                        finish.setLong(1, productId);
                        finish.executeUpdate();
                    }
                    JdbcAuctionCloser.Sale sale = JdbcAuctionCloser.completeSale(connection, productId, seller, buyer, price);
                    roomId = sale.roomId();
                    after.addAll(sale.events());
                } else {
                    roomId = sellFixedPrice(connection, productId, seller, buyer, price);
                    after.add(event("PRODUCT_UPDATED", productId)); // The product leaves everyone's list.
                }
                after.addAll(savePayment(connection, order, productId, seller, buyer, price, method, roomId,
                        "결제가 완료되어 판매가 완료됐어요"));
                connection.commit();
                return paid(after, requestId, productId, seller, buyer, price, roomId,
                        "결제가 완료되어 판매가 완료됐어요.");
            } catch (SQLException failure) {
                connection.rollback();
                System.err.println("Purchase not saved: " + failure.getMessage());
                return reject(requestId, "Purchase could not be saved");
            }
        } catch (SQLException unavailable) {
            return reject(requestId, "Database unavailable");
        }
    }

    /**
     * 낙찰 결제: the winner of an auction pays for the trade the timer made. The transaction row is
     * locked, so paying twice at once, or paying and pressing 거래 완료 at once, happens in order.
     */
    Map<String, Object> payWon(long productId, String buyerText, long expected, String method,
                               String orderText, String requestId) {
        UUID buyer, order;
        try {
            buyer = UUID.fromString(buyerText);
            order = UUID.fromString(orderText);
        } catch (IllegalArgumentException | NullPointerException invalid) { return reject(requestId, "Invalid order"); }
        if (!METHODS.containsKey(method)) return reject(requestId, "Invalid method");

        try (Connection connection = Db.connect()) {
            connection.setAutoCommit(false);
            try {
                long transactionId, price;
                UUID seller;
                String status;
                boolean auction;
                try (PreparedStatement lock = connection.prepareStatement(
                        "select t.id, t.buyer_id, t.seller_id, t.final_price, t.status, p.sale_type = 'AUCTION' "
                        + "from public.transactions t join public.products p on p.id = t.product_id "
                        + "where t.product_id = ? for update of t")) {
                    lock.setLong(1, productId);
                    try (ResultSet row = lock.executeQuery()) {
                        if (!row.next()) { connection.rollback(); return reject(requestId, "No trade"); }
                        if (!buyer.equals(row.getObject(2, UUID.class))) { connection.rollback(); return reject(requestId, "Not the buyer"); }
                        transactionId = row.getLong(1);
                        seller = row.getObject(3, UUID.class);
                        price = row.getLong(4);
                        status = row.getString(5);
                        auction = row.getBoolean(6);
                    }
                }
                Map<String, Object> earlier = alreadyPaid(connection, order, productId, buyer, requestId);
                if (earlier != null) { connection.rollback(); return earlier; }
                boolean hasPayment;
                long roomId;
                // A new statement after the lock, so it sees a payment committed while this one waited.
                try (PreparedStatement query = connection.prepareStatement(
                        "select exists(select 1 from public.payments where transaction_id = ?), "
                        + "(select id from public.chat_rooms where transaction_id = ? order by id limit 1)")) {
                    query.setLong(1, transactionId); query.setLong(2, transactionId);
                    try (ResultSet row = query.executeQuery()) {
                        row.next();
                        hasPayment = row.getBoolean(1);
                        roomId = row.getLong(2);
                        if (row.wasNull()) throw new SQLException("Trade room missing");
                    }
                }
                String problem = !auction ? "Not an auction"
                        : hasPayment ? "Already paid"
                        : !"MATCHED".equals(status) && !"IN_PROGRESS".equals(status) ? "Trade closed"
                        : price != expected ? "Price changed" : null;
                if (problem != null) { connection.rollback(); return reject(requestId, problem); }

                List<Map<String, Object>> after = savePayment(connection, order, productId, seller, buyer, price,
                        method, roomId, "낙찰 상품의 결제가 완료됐어요");
                connection.commit();
                return paid(after, requestId, productId, seller, buyer, price, roomId, "결제가 완료됐어요.");
            } catch (SQLException failure) {
                connection.rollback();
                System.err.println("Winner payment not saved: " + failure.getMessage());
                return reject(requestId, "Purchase could not be saved");
            }
        } catch (SQLException unavailable) {
            return reject(requestId, "Database unavailable");
        }
    }

    /** Saves the payment of this product's trade and its chat notice; returns the events to send after commit. */
    private static List<Map<String, Object>> savePayment(Connection connection, UUID order, long productId, UUID seller,
                                                         UUID buyer, long price, String method, long roomId, String notice)
            throws SQLException {
        try (PreparedStatement pay = connection.prepareStatement(
                "insert into public.payments(order_id, product_id, transaction_id, buyer_id, amount, method) "
                + "select ?, t.product_id, t.id, t.buyer_id, t.final_price, ? from public.transactions t "
                + "where t.product_id = ?")) {
            pay.setObject(1, order); pay.setString(2, method); pay.setLong(3, productId);
            if (pay.executeUpdate() != 1) throw new SQLException("Trade missing");
        }
        List<String> members = List.of(seller.toString(), buyer.toString());
        Map<String, Object> message = event("CHAT_MESSAGE", productId);
        message.put("message", JdbcChat.systemMessage(connection, roomId, buyer,
                "💳 " + JdbcNotifications.won(price) + " " + notice + "! (" + METHODS.get(method) + ")\n"
                + "구매자는 위쪽에서 배송지를 입력하고, 상품을 받은 뒤 '거래 완료'를 눌러 주세요.\n"
                + "판매자는 배송지를 확인하고 상품을 보내 주세요."));
        message.put("memberIds", members);
        Map<String, Object> trade = event("TRADE_UPDATED", productId);
        trade.put("memberIds", members);
        return List.of(message, trade);
    }

    /** After the commit: sends the live events, saves both notifications and returns the reply. */
    private Map<String, Object> paid(List<Map<String, Object>> after, String requestId, long productId, UUID seller,
                                     UUID buyer, long price, long roomId, String sellerNotice) {
        System.out.printf("Product %d paid for %d, room %d%n", productId, price, roomId);
        after.forEach(events);
        String chat = "#/chat/server-room-" + roomId;
        JdbcNotifications.aboutProduct(seller, "SALE_PAID", productId, "{title} 상품의 "
                + JdbcNotifications.won(price) + " " + sellerNotice + " 채팅방을 확인해 주세요.", chat);
        JdbcNotifications.aboutProduct(buyer, "PAID", productId, "{title} 상품의 "
                + JdbcNotifications.won(price) + " 결제를 완료했어요. 채팅방에서 배송지를 입력해 주세요.", chat);
        return accepted(requestId, productId, price, roomId);
    }

    /** The first result of this checkout, a rejection if its id belongs to something else, or null if it is new. */
    private static Map<String, Object> alreadyPaid(Connection connection, UUID order, long productId, UUID buyer,
                                                   String requestId) throws SQLException {
        try (PreparedStatement query = connection.prepareStatement(
                "select p.product_id, p.buyer_id, p.amount, (select r.id from public.chat_rooms r "
                + "where r.transaction_id = p.transaction_id order by r.id limit 1) "
                + "from public.payments p where p.order_id = ?")) {
            query.setObject(1, order);
            try (ResultSet row = query.executeQuery()) {
                if (!row.next()) return null;
                if (row.getLong(1) != productId || !buyer.equals(row.getObject(2, UUID.class)))
                    return reject(requestId, "Invalid order");
                return accepted(requestId, productId, row.getLong(3), row.getLong(4));
            }
        }
    }

    /** Saves the trade and returns its chat room: the buyer's inquiry room if they already talked, or a new one. */
    private static long sellFixedPrice(Connection connection, long productId, UUID seller, UUID buyer, long price)
            throws SQLException {
        long transactionId;
        try (PreparedStatement trade = connection.prepareStatement(
                "insert into public.transactions(product_id, seller_id, buyer_id, final_price) values (?, ?, ?, ?) returning id")) {
            trade.setLong(1, productId); trade.setObject(2, seller); trade.setObject(3, buyer); trade.setLong(4, price);
            try (ResultSet row = trade.executeQuery()) { row.next(); transactionId = row.getLong(1); }
        }
        try (PreparedStatement sold = connection.prepareStatement(
                "update public.products set status = 'SOLD', updated_at = now() where id = ?")) {
            sold.setLong(1, productId);
            sold.executeUpdate();
        }
        long roomId = JdbcChat.inquiryRoom(connection, productId, seller, buyer);
        try (PreparedStatement link = connection.prepareStatement(
                "update public.chat_rooms set transaction_id = ? where id = ?")) {
            link.setLong(1, transactionId); link.setLong(2, roomId);
            link.executeUpdate();
        }
        return roomId;
    }

    private static Map<String, Object> event(String type, long productId) {
        Map<String, Object> event = new HashMap<>();
        event.put("type", type);
        event.put("productId", productId);
        return event;
    }
}
