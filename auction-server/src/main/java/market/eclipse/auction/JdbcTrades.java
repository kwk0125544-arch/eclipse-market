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

// 거래 진행 (판매 확정 → 결제 → 배송지 → 거래 완료)과 끝난 상품 목록
final class JdbcTrades {
    private static final String REJECTED = "TRADE_REJECTED";
    static final long AUTO_COMPLETE_MINUTES = autoCompleteMinutes(); // 결제 후 이 시간이 지나면 자동 거래 완료 (기본 7일)

    private final EventSender events;
    private boolean lastAutoFailed; // 같은 오류 로그가 반복되지 않게 기억

    JdbcTrades(EventSender events) {
        this.events = events;
    }

    private static long autoCompleteMinutes() {
        try {
            long minutes = Long.parseLong(System.getenv().getOrDefault("TRADE_AUTO_COMPLETE_MINUTES", "10080"));
            return minutes >= 1 ? minutes : 10080;
        } catch (NumberFormatException invalid) {
            return 10080;
        }
    }

    // 거래 상태가 바뀌었다고 판매자와 구매자 화면에 알린다.
    static void tradeChanged(EventSender events, long productId, UUID seller, UUID buyer) {
        Map<String, Object> event = new HashMap<>();
        event.put("type", "TRADE_UPDATED");
        event.put("productId", productId);
        event.put("memberIds", List.of(seller.toString(), buyer.toString()));
        events.send(event);
    }

    // 채팅방 위쪽 거래 바에 보여 줄 정보 (거래 단계, 결제 여부, 배송지 등)
    Map<String, Object> info(String userText, long roomId, String requestId) {
        UUID me = UserId.parse(userText);
        if (me == null) {
            return Reply.fail(REJECTED, requestId, "Invalid user");
        }
        Connection connection = null;
        try {
            connection = Db.connect();
            long productId;
            String roomType, saleType, status;
            UUID seller, other;
            try (PreparedStatement query = connection.prepareStatement(
                    "select r.room_type, r.product_id, p.seller_id, p.sale_type, p.status, "
                    + "(select user_id from public.chat_room_members o where o.room_id = r.id and o.user_id <> ? limit 1) "
                    + "from public.chat_rooms r join public.products p on p.id = r.product_id "
                    + "where r.id = ? and exists(select 1 from public.chat_room_members m where m.room_id = r.id and m.user_id = ?)")) {
                query.setObject(1, me);
                query.setLong(2, roomId);
                query.setObject(3, me);
                try (ResultSet row = query.executeQuery()) {
                    if (!row.next()) {
                        return Reply.fail(REJECTED, requestId, "Not a room member");
                    }
                    roomType = row.getString(1);
                    productId = row.getLong(2);
                    seller = row.getObject(3, UUID.class);
                    saleType = row.getString(4);
                    status = row.getString(5);
                    other = row.getObject(6, UUID.class);
                }
            }
            Map<String, Object> trade = null;
            long shippingFor = 0;
            try (PreparedStatement query = connection.prepareStatement(
                    "select t.status, t.buyer_id, t.final_price, t.completed_at, rv.rating, rv.content, pay.method, t.id, pay.paid_at "
                    + "from public.transactions t left join public.reviews rv on rv.transaction_id = t.id "
                    + "left join public.payments pay on pay.transaction_id = t.id where t.product_id = ?")) {
                query.setLong(1, productId);
                try (ResultSet row = query.executeQuery()) {
                    if (row.next()) {
                        UUID buyer = row.getObject(2, UUID.class);
                        if (buyer.equals(me) || buyer.equals(other)) {
                            trade = new HashMap<>();
                            trade.put("status", row.getString(1));
                            trade.put("isBuyer", buyer.equals(me));
                            trade.put("price", row.getLong(3));
                            Timestamp completed = row.getTimestamp(4);
                            trade.put("completedAt", completed == null ? null : completed.toInstant().toString());
                            int rating = row.getInt(5);
                            if (!row.wasNull()) {
                                trade.put("review", Map.of("rating", rating, "content", row.getString(6)));
                            }
                            String paidBy = row.getString(7);
                            trade.put("paidBy", paidBy);
                            boolean active = "MATCHED".equals(row.getString(1)) || "IN_PROGRESS".equals(row.getString(1));
                            trade.put("needsPayment", "AUCTION".equals(saleType) && paidBy == null && active);
                            trade.put("canShip", paidBy != null && active);
                            if (paidBy != null && active) {
                                shippingFor = row.getLong(8);
                            }
                            Timestamp paidAt = row.getTimestamp(9);
                            trade.put("autoCompleteAt", paidAt != null && active
                                    ? paidAt.toInstant().plusSeconds(AUTO_COMPLETE_MINUTES * 60).toString() : null);
                        }
                    }
                }
            }
            if (shippingFor != 0) {
                JdbcShipping.Address address = JdbcShipping.find(connection, shippingFor);
                trade.put("shipping", address == null ? null : address.toMap());
            }
            Map<String, Object> result = Reply.ok("TRADE_INFO", requestId);
            result.put("productId", productId);
            result.put("roomType", roomType);
            result.put("isSeller", seller.equals(me));
            result.put("canSell", seller.equals(me) && "FIXED_PRICE".equals(saleType) && "OPEN".equals(status)
                    && "PRODUCT_INQUIRY".equals(roomType) && other != null);
            result.put("trade", trade);
            return result;
        } catch (SQLException unavailable) {
            return Reply.fail(REJECTED, requestId, "Database unavailable");
        } finally {
            Db.release(connection);
        }
    }

    // 판매자가 채팅 상대에게 "이 사람에게 판매" 확정 (일반 상품만)
    Map<String, Object> sellTo(String userText, long roomId, String requestId) {
        UUID me = UserId.parse(userText);
        if (me == null) {
            return Reply.fail(REJECTED, requestId, "Invalid user");
        }
        Connection connection = null;
        try {
            connection = Db.connect();
            connection.setAutoCommit(false);
            try {
                long productId, price;
                UUID buyer;
                try (PreparedStatement room = connection.prepareStatement(
                        "select r.product_id, (select user_id from public.chat_room_members o where o.room_id = r.id and o.user_id <> ? limit 1) "
                        + "from public.chat_rooms r where r.id = ? and r.room_type = 'PRODUCT_INQUIRY' "
                        + "and exists(select 1 from public.chat_room_members m where m.room_id = r.id and m.user_id = ?)")) {
                    room.setObject(1, me);
                    room.setLong(2, roomId);
                    room.setObject(3, me);
                    try (ResultSet row = room.executeQuery()) {
                        if (!row.next() || row.getObject(2) == null) {
                            connection.rollback();
                            return Reply.fail(REJECTED, requestId, "Not a room member");
                        }
                        productId = row.getLong(1);
                        buyer = row.getObject(2, UUID.class);
                    }
                }
                try (PreparedStatement product = connection.prepareStatement(
                        "select seller_id, sale_type, status, price from public.products where id = ? for update")) {
                    product.setLong(1, productId);
                    try (ResultSet row = product.executeQuery()) {
                        row.next();
                        if (!me.equals(row.getObject(1, UUID.class))) {
                            connection.rollback();
                            return Reply.fail(REJECTED, requestId, "Not your product");
                        }
                        if (!"FIXED_PRICE".equals(row.getString(2))) {
                            connection.rollback();
                            return Reply.fail(REJECTED, requestId, "Auctions sell by bidding");
                        }
                        if (!"OPEN".equals(row.getString(3))) {
                            connection.rollback();
                            return Reply.fail(REJECTED, requestId, "Product closed");
                        }
                        price = row.getLong(4);
                    }
                }
                long transactionId;
                try (PreparedStatement trade = connection.prepareStatement(
                        "insert into public.transactions(product_id, seller_id, buyer_id, final_price) values (?, ?, ?, ?) returning id")) {
                    trade.setLong(1, productId);
                    trade.setObject(2, me);
                    trade.setObject(3, buyer);
                    trade.setLong(4, price);
                    try (ResultSet row = trade.executeQuery()) {
                        row.next();
                        transactionId = row.getLong(1);
                    }
                }
                try (PreparedStatement link = connection.prepareStatement("update public.chat_rooms set transaction_id = ? where id = ?")) {
                    link.setLong(1, transactionId);
                    link.setLong(2, roomId);
                    link.executeUpdate();
                }
                try (PreparedStatement sold = connection.prepareStatement(
                        "update public.products set status = 'SOLD', updated_at = now() where id = ?")) {
                    sold.setLong(1, productId);
                    sold.executeUpdate();
                }
                connection.commit();
                tradeChanged(events, productId, me, buyer);
                Map<String, Object> listChanged = new HashMap<>();
                listChanged.put("type", "PRODUCT_UPDATED");
                listChanged.put("productId", productId);
                events.send(listChanged);
                JdbcNotifications.aboutProduct(buyer, "SOLD_TO_YOU", productId,
                        "{title} 판매자가 거래를 확정했어요. 물건을 받으면 채팅방에서 거래 완료를 눌러 주세요.", "#/chat/server-room-" + roomId);
                Map<String, Object> result = Reply.ok("TRADE_SOLD", requestId);
                result.put("productId", productId);
                return result;
            } catch (SQLException failure) {
                connection.rollback();
                return Reply.fail(REJECTED, requestId, "Trade could not be saved");
            }
        } catch (SQLException unavailable) {
            return Reply.fail(REJECTED, requestId, "Database unavailable");
        } finally {
            Db.release(connection);
        }
    }

    // 구매자가 물건을 받고 "거래 완료"를 누름
    Map<String, Object> complete(String userText, long productId, String requestId) {
        UUID me = UserId.parse(userText);
        if (me == null) {
            return Reply.fail(REJECTED, requestId, "Invalid user");
        }
        Connection connection = null;
        try {
            connection = Db.connect();
            connection.setAutoCommit(false);
            try {
                UUID seller;
                try (PreparedStatement lock = connection.prepareStatement(
                        "select buyer_id, seller_id, status from public.transactions where product_id = ? for update")) {
                    lock.setLong(1, productId);
                    try (ResultSet row = lock.executeQuery()) {
                        if (!row.next()) {
                            connection.rollback();
                            return Reply.fail(REJECTED, requestId, "No trade");
                        }
                        if (!me.equals(row.getObject(1, UUID.class))) {
                            connection.rollback();
                            return Reply.fail(REJECTED, requestId, "Not the buyer");
                        }
                        if ("COMPLETED".equals(row.getString(3))) {
                            connection.rollback();
                            return Reply.fail(REJECTED, requestId, "Already completed");
                        }
                        if ("CANCELLED".equals(row.getString(3))) {
                            connection.rollback();
                            return Reply.fail(REJECTED, requestId, "Trade cancelled");
                        }
                        seller = row.getObject(2, UUID.class);
                    }
                }
                try (PreparedStatement unpaid = connection.prepareStatement(
                        "select 1 from public.products p where p.id = ? and p.sale_type = 'AUCTION' "
                        + "and not exists(select 1 from public.payments pay where pay.product_id = p.id)")) {
                    unpaid.setLong(1, productId);
                    try (ResultSet row = unpaid.executeQuery()) {
                        if (row.next()) {
                            connection.rollback();
                            return Reply.fail(REJECTED, requestId, "Not paid");
                        }
                    }
                }
                try (PreparedStatement noAddress = connection.prepareStatement(
                        "select 1 from public.payments pay where pay.product_id = ? and not exists("
                        + "select 1 from public.shipping_addresses a where a.transaction_id = pay.transaction_id)")) {
                    noAddress.setLong(1, productId);
                    try (ResultSet row = noAddress.executeQuery()) {
                        if (row.next()) {
                            connection.rollback();
                            return Reply.fail(REJECTED, requestId, "No address");
                        }
                    }
                }
                finish(connection, productId);
                connection.commit();
                tradeChanged(events, productId, seller, me);
                JdbcNotifications.aboutProduct(seller, "TRADE_DONE", productId,
                        "{title} 구매자가 거래 완료를 눌렀어요. 거래가 끝났어요!", "#/product/db-" + productId);
                return Reply.ok("TRADE_COMPLETED", requestId);
            } catch (SQLException failure) {
                connection.rollback();
                return Reply.fail(REJECTED, requestId, "Trade could not be saved");
            }
        } catch (SQLException unavailable) {
            return Reply.fail(REJECTED, requestId, "Database unavailable");
        } finally {
            Db.release(connection);
        }
    }

    // 거래 완료 처리. 배송지는 더 필요 없으므로 개인 정보 보호를 위해 지운다.
    private static void finish(Connection connection, long productId) throws SQLException {
        try (PreparedStatement done = connection.prepareStatement(
                "update public.transactions set status = 'COMPLETED', completed_at = now(), updated_at = now() where product_id = ?")) {
            done.setLong(1, productId);
            done.executeUpdate();
        }
        try (PreparedStatement forget = connection.prepareStatement(
                "delete from public.shipping_addresses a using public.transactions t "
                + "where a.transaction_id = t.id and t.product_id = ?")) {
            forget.setLong(1, productId);
            forget.executeUpdate();
        }
    }

    // 타이머 스레드가 60초마다 부른다: 결제 후 오래 지난 거래를 자동으로 완료
    void completeOverdue() {
        Connection connection = null;
        try {
            connection = Db.connect();
            List<Long> due = new ArrayList<>();
            try (PreparedStatement query = connection.prepareStatement(
                    "select t.product_id from public.transactions t join public.payments pay on pay.transaction_id = t.id "
                    + "where t.status in ('MATCHED', 'IN_PROGRESS') and pay.paid_at <= now() - make_interval(mins => ?) "
                    + "and exists(select 1 from public.shipping_addresses a where a.transaction_id = t.id) "
                    + "order by pay.paid_at limit 20")) {
                query.setInt(1, (int) Math.min(AUTO_COMPLETE_MINUTES, Integer.MAX_VALUE));
                try (ResultSet row = query.executeQuery()) {
                    while (row.next()) {
                        due.add(row.getLong(1));
                    }
                }
            }
            for (long productId : due) {
                completeOne(connection, productId);
            }
            if (lastAutoFailed) {
                System.out.println("Automatic trade completion recovered");
            }
            lastAutoFailed = false;
        } catch (Exception failure) {
            if (!lastAutoFailed) {
                System.err.println("Automatic trade completion failed: " + failure.getMessage());
            }
            lastAutoFailed = true;
        } finally {
            Db.release(connection);
        }
    }

    private void completeOne(Connection connection, long productId) throws SQLException {
        connection.setAutoCommit(false);
        try {
            UUID seller, buyer;
            long transactionId;
            try (PreparedStatement lock = connection.prepareStatement(
                    "select t.id, t.seller_id, t.buyer_id from public.transactions t where t.product_id = ? "
                    + "and t.status in ('MATCHED', 'IN_PROGRESS') "
                    + "and exists(select 1 from public.payments pay where pay.transaction_id = t.id "
                    + "and pay.paid_at <= now() - make_interval(mins => ?)) "
                    + "and exists(select 1 from public.shipping_addresses a where a.transaction_id = t.id) "
                    + "for update skip locked")) { // 다른 서버가 처리 중인 거래는 건너뜀
                lock.setLong(1, productId);
                lock.setInt(2, (int) Math.min(AUTO_COMPLETE_MINUTES, Integer.MAX_VALUE));
                try (ResultSet row = lock.executeQuery()) {
                    if (!row.next()) {
                        connection.rollback();
                        return;
                    }
                    transactionId = row.getLong(1);
                    seller = row.getObject(2, UUID.class);
                    buyer = row.getObject(3, UUID.class);
                }
            }
            finish(connection, productId);
            Long roomId = null;
            try (PreparedStatement room = connection.prepareStatement(
                    "select id from public.chat_rooms where transaction_id = ? order by id limit 1")) {
                room.setLong(1, transactionId);
                try (ResultSet row = room.executeQuery()) {
                    if (row.next()) {
                        roomId = row.getLong(1);
                    }
                }
            }
            String days = AUTO_COMPLETE_MINUTES % 1440 == 0 ? (AUTO_COMPLETE_MINUTES / 1440) + "일" : AUTO_COMPLETE_MINUTES + "분";
            List<Map<String, Object>> notices = roomId == null ? List.of() : JdbcChat.systemNotice(connection, roomId, seller, buyer,
                    "결제 후 " + days + "이 지나 거래가 자동으로 완료됐어요. 이제 판매자 후기를 남길 수 있어요.",
                    "결제 후 " + days + "이 지나 거래가 자동으로 완료됐어요.");
            connection.commit();
            for (Map<String, Object> event : notices) {
                events.send(event);
            }
            tradeChanged(events, productId, seller, buyer);
            String link = roomId == null ? "#/product/db-" + productId : "#/chat/server-room-" + roomId;
            JdbcNotifications.aboutProduct(buyer, "TRADE_AUTO_DONE", productId,
                    "{title} 거래가 결제 후 " + days + "이 지나 자동으로 완료됐어요. 후기를 남겨 주세요.", link);
            JdbcNotifications.aboutProduct(seller, "TRADE_AUTO_DONE", productId,
                    "{title} 거래가 결제 후 " + days + "이 지나 자동으로 완료됐어요.", link);
        } catch (SQLException failure) {
            connection.rollback();
            throw failure;
        } finally {
            connection.setAutoCommit(true);
        }
    }

    // 내가 팔았거나 산, 이미 끝난 상품 목록 (내 상점 화면용)
    Map<String, Object> closedProducts(String userText, String requestId) {
        if (!Db.configured()) {
            return Reply.fail("ERROR", requestId, "Database connection is not configured");
        }
        UUID member;
        try {
            member = UUID.fromString(userText);
        } catch (IllegalArgumentException invalid) {
            return Reply.fail("ERROR", requestId, "Invalid user");
        }
        String sql = "select p.id,p.seller_id,p.sale_type,p.title,p.description,p.category,p.condition_grade,"
                + "p.price,p.image_path,p.status,p.view_count,p.created_at,s.nickname,a.start_price,a.current_price,"
                + "a.buy_now_price,a.bid_increment,a.ends_at,a.status as auction_status,a.version,"
                + "coalesce(a.winner_id=?,false) or coalesce(t.buyer_id=?,false) as is_buyer "
                + "from public.products p left join public.auctions a on a.product_id=p.id "
                + "left join public.transactions t on t.product_id=p.id "
                + "left join public.profiles s on s.id=p.seller_id "
                + "where (a.product_id is not null and a.status<>'OPEN' and a.status<>'SCHEDULED' and (p.seller_id=? or a.winner_id=? "
                + "or exists(select 1 from public.bids b where b.auction_id=p.id and b.bidder_id=?))) "
                + "or (a.product_id is null and p.status='SOLD' and (t.seller_id=? or t.buyer_id=?)) "
                + "order by coalesce(a.ends_at, t.created_at) desc limit 50";
        Connection connection = null;
        try {
            connection = Db.connect();
            try (PreparedStatement query = connection.prepareStatement(sql)) {
                for (int index = 1; index <= 7; index++) {
                    query.setObject(index, member);
                }
                List<Map<String, Object>> products = new ArrayList<>();
                try (ResultSet row = query.executeQuery()) {
                    while (row.next()) {
                        products.add(product(row));
                    }
                }
                Map<String, Object> result = Reply.ok("CLOSED_PRODUCTS", requestId);
                result.put("products", products);
                return result;
            }
        } catch (SQLException unavailable) {
            return Reply.fail("ERROR", requestId, "Database unavailable");
        } finally {
            Db.release(connection);
        }
    }

    private static Map<String, Object> product(ResultSet row) throws SQLException {
        Map<String, Object> auction = new HashMap<>();
        boolean isAuction = "AUCTION".equals(row.getString("sale_type"));
        auction.put("start_price", row.getLong("start_price"));
        auction.put("current_price", row.getLong("current_price"));
        long buyNow = row.getLong("buy_now_price");
        auction.put("buy_now_price", row.wasNull() ? null : buyNow);
        auction.put("bid_increment", row.getLong("bid_increment"));
        Timestamp endsAt = row.getTimestamp("ends_at");
        auction.put("ends_at", endsAt == null ? null : endsAt.toInstant().toString());
        auction.put("status", row.getString("auction_status"));
        auction.put("version", row.getLong("version"));

        Map<String, Object> product = new HashMap<>();
        product.put("id", row.getLong("id"));
        product.put("seller_id", row.getObject("seller_id", UUID.class).toString());
        product.put("sale_type", row.getString("sale_type"));
        product.put("title", row.getString("title"));
        product.put("description", row.getString("description"));
        product.put("category", row.getString("category"));
        product.put("condition_grade", row.getString("condition_grade"));
        product.put("price", row.getLong("price"));
        product.put("image_path", row.getString("image_path"));
        product.put("status", row.getString("status"));
        product.put("view_count", row.getLong("view_count"));
        product.put("created_at", row.getTimestamp("created_at").toInstant().toString());
        Map<String, Object> profile = new HashMap<>();
        profile.put("nickname", row.getString("nickname"));
        product.put("profiles", profile);
        product.put("auctions", isAuction ? auction : null);
        product.put("is_buyer", row.getBoolean("is_buyer"));
        return product;
    }
}
