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

// 마감 시간이 지난 경매를 끝내는 곳 (타이머 스레드가 1초마다 부른다)
// - 입찰이 없으면 유찰(EXPIRED)
// - 입찰이 있으면 최고가 입찰자에게 낙찰(SOLD)하고 1:1 거래 채팅방을 만든다.
final class JdbcAuctionCloser {
    private final EventSender events;
    private boolean lastRunFailed; // 같은 오류 로그가 1초마다 쌓이지 않게 기억

    JdbcAuctionCloser(EventSender events) {
        this.events = events;
    }

    void closeDue() {
        Connection connection = null;
        try {
            connection = Db.connect();
            List<Long> due = new ArrayList<>();
            try (PreparedStatement query = connection.prepareStatement(
                    "select product_id from public.auctions where status='OPEN' and ends_at<=? "
                    + "order by ends_at limit 50")) {
                query.setTimestamp(1, Timestamp.from(Instant.now()));
                try (ResultSet row = query.executeQuery()) {
                    while (row.next()) {
                        due.add(row.getLong(1));
                    }
                }
            }
            for (long auctionId : due) {
                List<Map<String, Object>> closed = closeOne(connection, auctionId);
                for (Map<String, Object> event : closed) {
                    events.send(event);
                }
            }
            if (lastRunFailed) {
                System.out.println("Auction closer recovered");
            }
            lastRunFailed = false;
        } catch (Exception failure) {
            if (!lastRunFailed) {
                System.err.println("Auction closer failed: " + failure.getMessage());
            }
            lastRunFailed = true;
        } finally {
            Db.release(connection);
        }
    }

    // 경매 하나를 트랜잭션으로 마감한다.
    // for update로 행을 잠가, 마감 순간에 들어온 입찰과 겹치지 않게 한다.
    private List<Map<String, Object>> closeOne(Connection connection, long auctionId) throws SQLException {
        connection.setAutoCommit(false);
        try {
            UUID seller;
            try (PreparedStatement lock = connection.prepareStatement(
                    "select a.status,a.ends_at,p.seller_id from public.auctions a "
                    + "join public.products p on p.id=a.product_id where a.product_id=? for update of a")) {
                lock.setLong(1, auctionId);
                try (ResultSet row = lock.executeQuery()) {
                    // | !"OPEN".equals(row.getString("status"))|이미 다른 서버가 마감했거나 아직 시간이 남았으면 아무것도 안 함
                    if (!row.next() || !"OPEN".equals(row.getString("status"))
                            || row.getTimestamp("ends_at").toInstant().isAfter(Instant.now())) {
                        connection.rollback();
                        return List.of();
                    }
                    seller = row.getObject("seller_id", UUID.class);
                }
            }

            UUID winner = null;
            long finalPrice = 0;
            try (PreparedStatement top = connection.prepareStatement(
                    // 최고가 입찰 찾기 (금액이 같으면 먼저 입찰한 사람)
                    "select bidder_id,amount from public.bids where auction_id=? order by amount desc,id asc limit 1")) {
                top.setLong(1, auctionId);
                try (ResultSet row = top.executeQuery()) {
                    if (row.next()) {
                        winner = row.getObject("bidder_id", UUID.class);
                        finalPrice = row.getLong("amount");
                    }
                }
            }

            if (winner == null) {
                try (PreparedStatement expire = connection.prepareStatement(
                        "update public.auctions set status='EXPIRED' where product_id=?")) {
                    expire.setLong(1, auctionId);
                    expire.executeUpdate();
                }
                connection.commit();
                System.out.printf("Auction %d expired without bids%n", auctionId);
                JdbcNotifications.aboutProduct(seller, "EXPIRED", auctionId, "{title} 경매가 입찰 없이 끝났어요.", "#/product/db-" + auctionId);
                return List.of(closedEvent(auctionId, "EXPIRED", null, null, null));
            }

            Sale sale = completeSale(connection, auctionId, seller, winner, finalPrice);
            connection.commit();
            System.out.printf("Auction %d sold for %d, private room %d%n", auctionId, finalPrice, sale.roomId);
            notifySale(auctionId, seller, winner, finalPrice, sale.roomId);
            return sale.events;
        } catch (SQLException failure) {
            connection.rollback();
            throw failure;
        } finally {
            connection.setAutoCommit(true); // 풀에 돌려주기 전에 원래 상태로
        }
    }

    private static void notifySale(long auctionId, UUID seller, UUID buyer, long price, long roomId) {
        String chat = "#/chat/server-room-" + roomId;
        JdbcNotifications.aboutProduct(buyer, "WON", auctionId, "{title}을(를) " + JdbcNotifications.won(price)
                + "에 낙찰받았어요! 거래 채팅방에서 결제해 주세요.", chat);
        JdbcNotifications.aboutProduct(seller, "SOLD", auctionId, "{title}이(가) " + JdbcNotifications.won(price)
                + "에 낙찰됐어요. 구매자가 결제하면 채팅방에 알려 드려요.", chat);
    }

    static class Sale {
        long roomId;
        List<Map<String, Object>> events;

        Sale(long roomId, List<Map<String, Object>> events) {
            this.roomId = roomId;
            this.events = events;
        }
    }

    // 낙찰 처리: 경매/상품 상태 변경 → 거래 기록 → 판매자와 낙찰자만 있는 채팅방 생성
    // 즉시구매(JdbcPayments)에서도 같은 순서를 쓰므로 함께 쓴다.
    static Sale completeSale(Connection connection, long auctionId, UUID seller, UUID winner, long finalPrice)
            throws SQLException {
        try (PreparedStatement sold = connection.prepareStatement(
                "update public.auctions set status='SOLD',winner_id=?,current_price=? where product_id=?")) {
            sold.setObject(1, winner);
            sold.setLong(2, finalPrice);
            sold.setLong(3, auctionId);
            sold.executeUpdate();
        }
        try (PreparedStatement product = connection.prepareStatement(
                "update public.products set status='SOLD' where id=?")) {
            product.setLong(1, auctionId);
            product.executeUpdate();
        }
        long transactionId;
        try (PreparedStatement trade = connection.prepareStatement(
                "insert into public.transactions(product_id,seller_id,buyer_id,final_price) "
                + "values(?,?,?,?) returning id")) {
            trade.setLong(1, auctionId);
            trade.setObject(2, seller);
            trade.setObject(3, winner);
            trade.setLong(4, finalPrice);
            try (ResultSet row = trade.executeQuery()) {
                row.next();
                transactionId = row.getLong(1);
            }
        }
        long roomId;
        try (PreparedStatement room = connection.prepareStatement(
                "insert into public.chat_rooms(product_id,transaction_id,room_type) "
                + "values(?,?,'PRIVATE_TRADE') returning id")) {
            room.setLong(1, auctionId);
            room.setLong(2, transactionId);
            try (ResultSet row = room.executeQuery()) {
                row.next();
                roomId = row.getLong(1);
            }
        }
        try (PreparedStatement members = connection.prepareStatement(
                "insert into public.chat_room_members(room_id,user_id) values(?,?),(?,?)")) {
            members.setLong(1, roomId);
            members.setObject(2, seller);
            members.setLong(3, roomId);
            members.setObject(4, winner);
            members.executeUpdate();
        }
        Map<String, Object> chat = new HashMap<>();
        chat.put("type", "PRIVATE_CHAT_CREATED");
        chat.put("auctionId", auctionId);
        chat.put("roomId", roomId);
        chat.put("sellerId", seller.toString());
        chat.put("memberIds", List.of(seller.toString(), winner.toString()));
        return new Sale(roomId, List.of(closedEvent(auctionId, "SOLD", finalPrice, winner, seller), chat));
    }

    private static Map<String, Object> closedEvent(long auctionId, String status, Long price, UUID winner, UUID seller) {
        Map<String, Object> event = new HashMap<>();
        event.put("type", "AUCTION_CLOSED");
        event.put("auctionId", auctionId);
        event.put("status", status);
        if (price != null) {
            event.put("finalPrice", price);
        }
        if (winner != null) {
            event.put("winnerId", winner.toString());
        }
        if (seller != null) {
            event.put("sellerId", seller.toString());
        }
        event.put("closedAt", Instant.now().toString());
        return event;
    }
}
