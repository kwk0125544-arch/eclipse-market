package market.eclipse.auction;

import java.sql.*;
import java.time.Instant;
import java.util.*;
import java.util.function.Consumer;

/**
 * Closes auctions whose end time has passed. A scheduler calls {@link #closeDue()} every second.
 * Each auction is closed in its own transaction that locks the same auctions row as bidding
 * (SELECT ... FOR UPDATE), so a bid and the close can never interleave: either the bid commits
 * first (and may extend ends_at, which the closer then re-checks) or the close commits first
 * (and the bid sees status SOLD/EXPIRED and is rejected).
 */
final class JdbcAuctionCloser {
    private final String url = System.getenv("DATABASE_URL");
    private final String user = System.getenv("DATABASE_USER");
    private final String password = System.getenv("DATABASE_PASSWORD");
    private final Consumer<Map<String, Object>> events;
    private boolean lastRunFailed;

    JdbcAuctionCloser(Consumer<Map<String, Object>> events) {
        this.events = events;
    }

    boolean configured() {
        return url != null && !url.isBlank() && user != null && !user.isBlank()
                && password != null && !password.isBlank();
    }

    /** Runs on the scheduler thread; must never throw or the scheduler stops repeating it. */
    void closeDue() {
        try (Connection connection = Db.connect()) {
            List<Long> due = new ArrayList<>();
            try (PreparedStatement query = connection.prepareStatement(
                    "select product_id from public.auctions where status='OPEN' and ends_at<=? "
                    + "order by ends_at limit 50")) {
                query.setTimestamp(1, Timestamp.from(Instant.now()));
                try (ResultSet row = query.executeQuery()) {
                    while (row.next()) due.add(row.getLong(1));
                }
            }
            for (long auctionId : due) {
                List<Map<String, Object>> closed = closeOne(connection, auctionId);
                closed.forEach(events);
            }
            if (lastRunFailed) System.out.println("Auction closer recovered");
            lastRunFailed = false;
        } catch (Exception failure) {
            if (!lastRunFailed) System.err.println("Auction closer failed: " + failure.getMessage());
            lastRunFailed = true;
        }
    }

    /** Returns the events to publish after the transaction commits (empty if nothing changed). */
    private List<Map<String, Object>> closeOne(Connection connection, long auctionId) throws SQLException {
        connection.setAutoCommit(false);
        try {
            UUID seller;
            try (PreparedStatement lock = connection.prepareStatement(
                    "select a.status,a.ends_at,p.seller_id from public.auctions a "
                    + "join public.products p on p.id=a.product_id where a.product_id=? for update of a")) {
                lock.setLong(1, auctionId);
                try (ResultSet row = lock.executeQuery()) {
                    // A bid may have extended the auction, or another close may have won the race.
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
            System.out.printf("Auction %d sold for %d, private room %d%n", auctionId, finalPrice, sale.roomId());
            notifySale(auctionId, seller, winner, finalPrice, sale.roomId(), false);
            return sale.events();
        } catch (SQLException failure) {
            connection.rollback();
            throw failure;
        } finally {
            connection.setAutoCommit(true);
        }
    }

    /** Saves 낙찰/판매 notifications for both people after the sale is committed. */
    static void notifySale(long auctionId, UUID seller, UUID buyer, long price, long roomId, boolean buyNow) {
        String chat = "#/chat/server-room-" + roomId;
        JdbcNotifications.aboutProduct(buyer, "WON", auctionId, "{title}을(를) " + JdbcNotifications.won(price)
                + (buyNow ? "에 즉시구매했어요." : "에 낙찰받았어요!") + " 판매자와 거래 채팅방이 열렸어요.", chat);
        JdbcNotifications.aboutProduct(seller, "SOLD", auctionId, "{title}이(가) " + JdbcNotifications.won(price)
                + (buyNow ? "에 즉시구매됐어요." : "에 낙찰됐어요.") + " 구매자와 거래 채팅방이 열렸어요.", chat);
    }

    /** What a finished sale created: its private chat room and the events to publish after commit. */
    record Sale(long roomId, List<Map<String, Object>> events) {}

    /**
     * Records a sale inside the caller's transaction, which must already hold the auction row lock.
     * Used by both the timer close and buy-now, so the two always finish a sale the same way.
     */
    static Sale completeSale(Connection connection, long auctionId, UUID seller, UUID winner, long finalPrice)
            throws SQLException {
        try (PreparedStatement sold = connection.prepareStatement(
                "update public.auctions set status='SOLD',winner_id=?,current_price=? where product_id=?")) {
            sold.setObject(1, winner); sold.setLong(2, finalPrice); sold.setLong(3, auctionId);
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
            trade.setLong(1, auctionId); trade.setObject(2, seller);
            trade.setObject(3, winner); trade.setLong(4, finalPrice);
            try (ResultSet row = trade.executeQuery()) { row.next(); transactionId = row.getLong(1); }
        }
        long roomId;
        try (PreparedStatement room = connection.prepareStatement(
                "insert into public.chat_rooms(product_id,transaction_id,room_type) "
                + "values(?,?,'PRIVATE_TRADE') returning id")) {
            room.setLong(1, auctionId); room.setLong(2, transactionId);
            try (ResultSet row = room.executeQuery()) { row.next(); roomId = row.getLong(1); }
        }
        try (PreparedStatement members = connection.prepareStatement(
                "insert into public.chat_room_members(room_id,user_id) values(?,?),(?,?)")) {
            members.setLong(1, roomId); members.setObject(2, seller);
            members.setLong(3, roomId); members.setObject(4, winner);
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
        if (price != null) event.put("finalPrice", price);
        if (winner != null) event.put("winnerId", winner.toString());
        if (seller != null) event.put("sellerId", seller.toString());
        event.put("closedAt", Instant.now().toString());
        return event;
    }
}
