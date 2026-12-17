package market.eclipse.auction;

import java.sql.*;
import java.time.Instant;
import java.util.HashMap;
import java.util.List;
import java.util.Map;
import java.util.UUID;

final class JdbcBidding {
    private final EventSender events;

    JdbcBidding(EventSender events) {
        this.events = events;
    }

    private final String url = System.getenv("DATABASE_URL");
    private final String user = System.getenv("DATABASE_USER");
    private final String password = System.getenv("DATABASE_PASSWORD");

    boolean configured() {
        return url != null && !url.isBlank() && user != null && !user.isBlank()
                && password != null && !password.isBlank();
    }

    Map<String, Object> place(long auctionId, String bidderText, long amount, String requestId) {
        if (!configured()) return reject(requestId, "Database connection is not configured");
        UUID bidder;
        try { bidder = UUID.fromString(bidderText); }
        catch (IllegalArgumentException invalid) { return reject(requestId, "Invalid bidder"); }
        if (auctionId <= 0 || amount < 1000) return reject(requestId, "Invalid bid");

        Connection connection = null;
        try {
            connection = Db.connect();
            connection.setAutoCommit(false);
            try {
                Map<String, Object> result = placeLocked(connection, auctionId, bidder, amount, requestId);
                if ("BID_ACCEPTED".equals(result.get("type"))) {
                    connection.commit();
                    Map<String, Object> event = new HashMap<>();
                    event.put("type", "BID_ACCEPTED");
                    for (String key : List.of("auctionId", "currentPrice", "version", "endsAt", "extended",
                            "bidId", "bidder", "at"))
                        event.put(key, result.get(key));
                    event.put("bidderId", bidder.toString());
                    events.send(event);

                    Object previousLeader = result.remove("previousLeaderId");
                    Object title = result.remove("title");
                    if (previousLeader != null) {
                        Map<String, Object> outbid = new HashMap<>();
                        outbid.put("type", "OUTBID");
                        outbid.put("auctionId", result.get("auctionId"));
                        outbid.put("title", title);
                        outbid.put("currentPrice", result.get("currentPrice"));
                        outbid.put("memberIds", List.of(previousLeader));
                        events.send(outbid);
                        JdbcNotifications.add(previousLeader, "OUTBID", "\"" + title + "\" 경매에서 입찰가가 밀렸어요. 지금 "
                                + JdbcNotifications.won((Long) result.get("currentPrice")) + "이에요.", "#/product/db-" + auctionId);
                    }
                }
                else connection.rollback();
                return result;
            } catch (Exception error) {
                connection.rollback();
                return reject(requestId, "Bid could not be saved");
            }
        } catch (SQLException unavailable) {
            return reject(requestId, "Database unavailable");
        } finally {
            Db.release(connection);
        }
    }

    private Map<String, Object> placeLocked(Connection connection, long id, UUID bidder, long amount, String requestId)
            throws SQLException {
        String query = "select a.current_price,a.start_price,a.bid_increment,a.buy_now_price,a.ends_at,a.version,a.status,p.seller_id,p.title "
                + "from public.auctions a join public.products p on p.id=a.product_id where a.product_id=? for update of a";
        try (PreparedStatement statement = connection.prepareStatement(query)) {
            statement.setLong(1, id);
            try (ResultSet row = statement.executeQuery()) {
                if (!row.next()) return reject(requestId, "Auction not found");
                Instant now = Instant.now();
                if (!"OPEN".equals(row.getString("status")) || !row.getTimestamp("ends_at").toInstant().isAfter(now))
                    return reject(requestId, "Auction closed");
                if (bidder.equals(row.getObject("seller_id", UUID.class))) return reject(requestId, "Seller cannot bid");
                long version = row.getLong("version");
                long current = row.getLong("current_price");
                long minimum = version == 0 ? row.getLong("start_price")
                        : Math.addExact(current, Math.max(row.getLong("bid_increment"), minimumStep(current)));
                long buyNow = row.getLong("buy_now_price");
                boolean hasBuyNow = !row.wasNull();
                if (amount < minimum || (hasBuyNow && amount >= buyNow)) {
                    Map<String, Object> rejected = reject(requestId, "Bid below minimum or at buy-now price");
                    rejected.put("minimum", minimum);
                    return rejected;
                }
                String title = row.getString("title");
                Instant end = row.getTimestamp("ends_at").toInstant();
                UUID previousLeader = null;
                try (PreparedStatement leader = connection.prepareStatement(
                        "select bidder_id from public.bids where auction_id=? order by amount desc, id desc limit 1")) {
                    leader.setLong(1, id);
                    try (ResultSet top = leader.executeQuery()) {
                        if (top.next()) previousLeader = top.getObject(1, UUID.class);
                    }
                }
                boolean extended = end.toEpochMilli() - now.toEpochMilli() <= 3000;
                if (extended) end = now.plusSeconds(10);
                long bidId;
                Instant bidAt;
                try (PreparedStatement insert = connection.prepareStatement(
                        "insert into public.bids(auction_id,bidder_id,amount) values (?,?,?) returning id, created_at")) {
                    insert.setLong(1, id); insert.setObject(2, bidder); insert.setLong(3, amount);
                    try (ResultSet saved = insert.executeQuery()) {
                        saved.next();
                        bidId = saved.getLong(1);
                        bidAt = saved.getTimestamp(2).toInstant();
                    }
                }
                String nickname = null;
                try (PreparedStatement profile = connection.prepareStatement(
                        "select nickname from public.profiles where id=?")) {
                    profile.setObject(1, bidder);
                    try (ResultSet found = profile.executeQuery()) { if (found.next()) nickname = found.getString(1); }
                }
                try (PreparedStatement update = connection.prepareStatement(
                        "update public.auctions set current_price=?,ends_at=?,version=version+1 where product_id=?")) {
                    update.setLong(1, amount); update.setTimestamp(2, Timestamp.from(end)); update.setLong(3, id);
                    update.executeUpdate();
                }
                Map<String, Object> accepted = new HashMap<>();
                accepted.put("type", "BID_ACCEPTED"); accepted.put("requestId", requestId);
                accepted.put("auctionId", id); accepted.put("currentPrice", amount);
                accepted.put("version", version + 1); accepted.put("endsAt", end.toString());
                accepted.put("extended", extended); accepted.put("leaderId", bidder.toString());
                accepted.put("bidId", bidId); accepted.put("bidder", mask(nickname));
                accepted.put("at", bidAt.toString());
                if (previousLeader != null && !previousLeader.equals(bidder)) {
                    accepted.put("previousLeaderId", previousLeader.toString());
                    accepted.put("title", title);
                }
                return accepted;
            }
        }
    }

    static long minimumStep(long price) {
        if (price < 1_000_000) return 1_000;
        if (price < 10_000_000) return 10_000;
        if (price < 100_000_000) return 100_000;
        if (price < 1_000_000_000) return 1_000_000;
        return 10_000_000;
    }

    Map<String, Object> history(long auctionId, String userText, String requestId) {
        if (auctionId <= 0) return reject(requestId, "Invalid auction");
        UUID viewer = null;
        if (userText != null && !userText.isBlank()) {
            try { viewer = UUID.fromString(userText); }
            catch (IllegalArgumentException invalid) { return reject(requestId, "Invalid user"); }
        }
        String sql = "select b.id, b.bidder_id, b.amount, b.created_at, p.nickname "
                + "from public.bids b left join public.profiles p on p.id = b.bidder_id "
                + "where b.auction_id = ? order by b.amount desc, b.id desc limit 50";
        Connection connection = null;
        try {
            connection = Db.connect();
            List<Map<String, Object>> bids = new java.util.ArrayList<>();
            try (PreparedStatement query = connection.prepareStatement(sql)) {
                query.setLong(1, auctionId);
                try (ResultSet row = query.executeQuery()) {
                    while (row.next()) {
                        Map<String, Object> bid = new HashMap<>();
                        bid.put("id", row.getLong("id"));
                        bid.put("bidder", mask(row.getString("nickname")));
                        bid.put("mine", viewer != null && viewer.equals(row.getObject("bidder_id", UUID.class)));
                        bid.put("amount", row.getLong("amount"));
                        bid.put("at", row.getTimestamp("created_at").toInstant().toString());
                        bids.add(bid);
                    }
                }
            }
            long bidders;
            try (PreparedStatement count = connection.prepareStatement(
                    "select count(distinct bidder_id) from public.bids where auction_id = ?")) {
                count.setLong(1, auctionId);
                try (ResultSet row = count.executeQuery()) { row.next(); bidders = row.getLong(1); }
            }
            Map<String, Object> result = new HashMap<>();
            result.put("type", "BID_HISTORY");
            result.put("requestId", requestId);
            result.put("auctionId", auctionId);
            result.put("bids", bids);
            result.put("bidderCount", bidders);
            return result;
        } catch (SQLException unavailable) {
            return reject(requestId, "Database unavailable");
        } finally {
            Db.release(connection);
        }
    }

    static String mask(String nickname) {
        if (nickname == null || nickname.isBlank()) {
            return "익명";
        }
        String name = nickname.strip();
        int count = name.codePointCount(0, name.length());
        if (count == 1) {
            return "*";
        }
        StringBuilder masked = new StringBuilder();
        masked.appendCodePoint(name.codePointAt(0));
        if (count == 2) {
            masked.append('*');
            return masked.toString();
        }
        for (int i = 0; i < count - 2; i++) {
            masked.append('*');
        }
        masked.appendCodePoint(name.codePointBefore(name.length()));
        return masked.toString();
    }

    private static Map<String, Object> reject(String requestId, String message) {
        Map<String, Object> result = new HashMap<>();
        result.put("type", "BID_REJECTED"); result.put("requestId", requestId); result.put("message", message);
        return result;
    }
}
