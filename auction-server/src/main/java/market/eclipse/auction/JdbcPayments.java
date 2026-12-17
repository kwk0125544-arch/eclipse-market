package market.eclipse.auction;

import java.sql.Connection;
import java.sql.PreparedStatement;
import java.sql.ResultSet;
import java.sql.SQLException;
import java.sql.Timestamp;
import java.time.Instant;
import java.util.ArrayList;
import java.util.HashMap;
import java.util.List;
import java.util.Map;
import java.util.UUID;

// 결제 처리 (실제 돈은 오가지 않는 모의 결제)
// - purchase: 일반 상품 바로 구매, 경매 즉시구매
// - payWon: 낙찰받은 경매 결제
final class JdbcPayments {
    private static final String REJECTED = "PURCHASE_REJECTED";
    private static final Map<String, String> METHODS =
            Map.of("CARD", "카드", "TRANSFER", "계좌이체", "EASY_PAY", "간편결제"); // 화면에서 고를 수 있는 결제 수단

    private final EventSender events;

    JdbcPayments(EventSender events) {
        this.events = events;
    }

    private static Map<String, Object> accepted(String requestId, long productId, long amount, long roomId) {
        Map<String, Object> result = Reply.ok("PURCHASE_ACCEPTED", requestId);
        result.put("productId", productId);
        result.put("amount", amount);
        result.put("roomId", roomId);
        return result;
    }

    // orderId는 화면이 결제 버튼을 누를 때 만든 번호다.
    // 같은 번호로 다시 오면 이미 처리된 결과를 돌려주므로, 버튼을 두 번 눌러도 두 번 결제되지 않는다.
    Map<String, Object> purchase(long productId, String buyerText, long expected, String method,
                                 String orderText, String requestId) {
        UUID buyer, order;
        try {
            buyer = UUID.fromString(buyerText);
            order = UUID.fromString(orderText);
        } catch (IllegalArgumentException | NullPointerException invalid) {
            return Reply.fail(REJECTED, requestId, "Invalid order");
        }
        if (!METHODS.containsKey(method)) {
            return Reply.fail(REJECTED, requestId, "Invalid method");
        }
        if (productId <= 0) {
            return Reply.fail(REJECTED, requestId, "Product not found");
        }

        Connection connection = null;
        try {
            connection = Db.connect();
            connection.setAutoCommit(false);
            try {
                String saleType;
                try (PreparedStatement query = connection.prepareStatement(
                        "select sale_type from public.products where id = ?")) {
                    query.setLong(1, productId);
                    try (ResultSet row = query.executeQuery()) {
                        if (!row.next()) {
                            connection.rollback();
                            return Reply.fail(REJECTED, requestId, "Product not found");
                        }
                        saleType = row.getString(1);
                    }
                }
                boolean auction = "AUCTION".equals(saleType);
                if (!auction) {
                    // 일반 상품은 두 사람이 동시에 사도 한 명만 성공하게 상품 번호로 잠근다.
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
                    if (auction) {
                        lock.setTimestamp(1, Timestamp.from(Instant.now()));
                    }
                    lock.setLong(auction ? 2 : 1, productId);
                    try (ResultSet row = lock.executeQuery()) {
                        if (!row.next()) {
                            connection.rollback();
                            return Reply.fail(REJECTED, requestId, "Product not found");
                        }
                        seller = row.getObject(1, UUID.class);
                        open = row.getBoolean(2);
                        long value = row.getLong(3);
                        price = row.wasNull() ? null : value;
                    }
                }

                Map<String, Object> earlier = alreadyPaid(connection, order, productId, buyer, requestId);
                if (earlier != null) {
                    connection.rollback();
                    return earlier;
                }
                String problem = buyer.equals(seller) ? "Seller cannot buy"
                        : !open ? "Product closed"
                        : price == null ? "Buy-now unavailable"
                        : price != expected ? "Price changed" : null;
                if (problem != null) {
                    connection.rollback();
                    return Reply.fail(REJECTED, requestId, problem);
                }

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
                    roomId = sale.roomId;
                    after.addAll(sale.events);
                } else {
                    roomId = sellFixedPrice(connection, productId, seller, buyer, price);
                    after.add(event("PRODUCT_UPDATED", productId));
                }
                after.addAll(savePayment(connection, order, productId, seller, buyer, price, method, roomId,
                        "결제가 완료되어 판매가 완료됐어요"));
                connection.commit();
                return paid(after, requestId, productId, seller, buyer, price, roomId,
                        "결제가 완료되어 판매가 완료됐어요.");
            } catch (SQLException failure) {
                connection.rollback();
                System.err.println("Purchase not saved: " + failure.getMessage());
                return Reply.fail(REJECTED, requestId, "Purchase could not be saved");
            }
        } catch (SQLException unavailable) {
            return Reply.fail(REJECTED, requestId, "Database unavailable");
        } finally {
            Db.release(connection);
        }
    }

    // 낙찰자 결제: 거래 행을 잠그고 낙찰자 본인인지, 아직 결제 전인지 확인
    Map<String, Object> payWon(long productId, String buyerText, long expected, String method,
                               String orderText, String requestId) {
        UUID buyer, order;
        try {
            buyer = UUID.fromString(buyerText);
            order = UUID.fromString(orderText);
        } catch (IllegalArgumentException | NullPointerException invalid) {
            return Reply.fail(REJECTED, requestId, "Invalid order");
        }
        if (!METHODS.containsKey(method)) {
            return Reply.fail(REJECTED, requestId, "Invalid method");
        }

        Connection connection = null;
        try {
            connection = Db.connect();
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
                        if (!row.next()) {
                            connection.rollback();
                            return Reply.fail(REJECTED, requestId, "No trade");
                        }
                        if (!buyer.equals(row.getObject(2, UUID.class))) {
                            connection.rollback();
                            return Reply.fail(REJECTED, requestId, "Not the buyer");
                        }
                        transactionId = row.getLong(1);
                        seller = row.getObject(3, UUID.class);
                        price = row.getLong(4);
                        status = row.getString(5);
                        auction = row.getBoolean(6);
                    }
                }
                Map<String, Object> earlier = alreadyPaid(connection, order, productId, buyer, requestId);
                if (earlier != null) {
                    connection.rollback();
                    return earlier;
                }
                boolean hasPayment;
                long roomId;
                try (PreparedStatement query = connection.prepareStatement(
                        "select exists(select 1 from public.payments where transaction_id = ?), "
                        + "(select id from public.chat_rooms where transaction_id = ? order by id limit 1)")) {
                    query.setLong(1, transactionId);
                    query.setLong(2, transactionId);
                    try (ResultSet row = query.executeQuery()) {
                        row.next();
                        hasPayment = row.getBoolean(1);
                        roomId = row.getLong(2);
                        if (row.wasNull()) {
                            throw new SQLException("Trade room missing");
                        }
                    }
                }
                String problem = !auction ? "Not an auction"
                        : hasPayment ? "Already paid"
                        : !"MATCHED".equals(status) && !"IN_PROGRESS".equals(status) ? "Trade closed"
                        : price != expected ? "Price changed" : null;
                if (problem != null) {
                    connection.rollback();
                    return Reply.fail(REJECTED, requestId, problem);
                }

                List<Map<String, Object>> after = savePayment(connection, order, productId, seller, buyer, price,
                        method, roomId, "낙찰 상품의 결제가 완료됐어요");
                connection.commit();
                return paid(after, requestId, productId, seller, buyer, price, roomId, "결제가 완료됐어요.");
            } catch (SQLException failure) {
                connection.rollback();
                System.err.println("Winner payment not saved: " + failure.getMessage());
                return Reply.fail(REJECTED, requestId, "Purchase could not be saved");
            }
        } catch (SQLException unavailable) {
            return Reply.fail(REJECTED, requestId, "Database unavailable");
        } finally {
            Db.release(connection);
        }
    }

    // 결제 기록을 남기고 채팅방에 결제 완료 안내를 보낸다.
    private static List<Map<String, Object>> savePayment(Connection connection, UUID order, long productId, UUID seller,
                                                         UUID buyer, long price, String method, long roomId, String notice)
            throws SQLException {
        try (PreparedStatement pay = connection.prepareStatement(
                "insert into public.payments(order_id, product_id, transaction_id, buyer_id, amount, method) "
                + "select ?, t.product_id, t.id, t.buyer_id, t.final_price, ? from public.transactions t "
                + "where t.product_id = ?")) {
            pay.setObject(1, order);
            pay.setString(2, method);
            pay.setLong(3, productId);
            if (pay.executeUpdate() != 1) {
                throw new SQLException("Trade missing");
            }
        }
        List<String> members = List.of(seller.toString(), buyer.toString());
        String first = "💳 " + JdbcNotifications.won(price) + " " + notice + "! (" + METHODS.get(method) + ")\n";
        List<Map<String, Object>> after = new ArrayList<>(JdbcChat.systemNotice(connection, roomId, seller, buyer,
                first + "위쪽에서 배송지를 입력하고, 물건을 받은 뒤 '거래 완료'를 눌러 주세요.",
                first + "구매자가 배송지를 입력하면 확인하고 상품을 보내 주세요."));
        Map<String, Object> trade = event("TRADE_UPDATED", productId);
        trade.put("memberIds", members);
        after.add(trade);
        return after;
    }

    // commit이 끝난 뒤에 이벤트와 알림을 보낸다.
    private Map<String, Object> paid(List<Map<String, Object>> after, String requestId, long productId, UUID seller,
                                     UUID buyer, long price, long roomId, String sellerNotice) {
        System.out.printf("Product %d paid for %d, room %d%n", productId, price, roomId);
        for (Map<String, Object> event : after) {
            events.send(event);
        }
        String chat = "#/chat/server-room-" + roomId;
        JdbcNotifications.aboutProduct(seller, "SALE_PAID", productId, "{title} 상품의 "
                + JdbcNotifications.won(price) + " " + sellerNotice + " 채팅방을 확인해 주세요.", chat);
        JdbcNotifications.aboutProduct(buyer, "PAID", productId, "{title} 상품의 "
                + JdbcNotifications.won(price) + " 결제를 완료했어요. 채팅방에서 배송지를 입력해 주세요.", chat);
        return accepted(requestId, productId, price, roomId);
    }

    // 같은 주문 번호로 이미 결제했는지 확인 (없으면 null)
    private static Map<String, Object> alreadyPaid(Connection connection, UUID order, long productId, UUID buyer,
                                                   String requestId) throws SQLException {
        try (PreparedStatement query = connection.prepareStatement(
                "select p.product_id, p.buyer_id, p.amount, (select r.id from public.chat_rooms r "
                + "where r.transaction_id = p.transaction_id order by r.id limit 1) "
                + "from public.payments p where p.order_id = ?")) {
            query.setObject(1, order);
            try (ResultSet row = query.executeQuery()) {
                if (!row.next()) {
                    return null;
                }
                if (row.getLong(1) != productId || !buyer.equals(row.getObject(2, UUID.class))) {
                    return Reply.fail(REJECTED, requestId, "Invalid order");
                }
                return accepted(requestId, productId, row.getLong(3), row.getLong(4));
            }
        }
    }

    // 일반 상품 판매: 거래 기록과 채팅방을 만든다.
    private static long sellFixedPrice(Connection connection, long productId, UUID seller, UUID buyer, long price)
            throws SQLException {
        long transactionId;
        try (PreparedStatement trade = connection.prepareStatement(
                "insert into public.transactions(product_id, seller_id, buyer_id, final_price) values (?, ?, ?, ?) returning id")) {
            trade.setLong(1, productId);
            trade.setObject(2, seller);
            trade.setObject(3, buyer);
            trade.setLong(4, price);
            try (ResultSet row = trade.executeQuery()) {
                row.next();
                transactionId = row.getLong(1);
            }
        }
        try (PreparedStatement sold = connection.prepareStatement(
                "update public.products set status = 'SOLD', updated_at = now() where id = ?")) {
            sold.setLong(1, productId);
            sold.executeUpdate();
        }
        long roomId = JdbcChat.inquiryRoom(connection, productId, seller, buyer);
        try (PreparedStatement link = connection.prepareStatement(
                "update public.chat_rooms set transaction_id = ? where id = ?")) {
            link.setLong(1, transactionId);
            link.setLong(2, roomId);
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
