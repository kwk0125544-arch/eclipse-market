package market.eclipse.auction;

import java.sql.*;
import java.time.Instant;
import java.util.HashMap;
import java.util.List;
import java.util.Map;
import java.util.UUID;

/** Database row locking makes bids safe across Java threads and server restarts. */
final class JdbcBidding {
    private final java.util.function.Consumer<Map<String, Object>> events;

    JdbcBidding(java.util.function.Consumer<Map<String, Object>> events) {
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

        try (Connection connection = Db.connect()) {
            connection.setAutoCommit(false);
            try {
                Map<String, Object> result = placeLocked(connection, auctionId, bidder, amount, requestId);
                if ("BID_ACCEPTED".equals(result.get("type"))) {
                    connection.commit();
                    Map<String, Object> event = new HashMap<>();
                    event.put("type", "BID_ACCEPTED");
                    for (String key : List.of("auctionId", "currentPrice", "version", "endsAt", "extended"))
                        event.put(key, result.get(key));
                    events.accept(event); // Every server's browsers update the price.

                    // The person who was winning until now hears that someone bid higher.
                    Object previousLeader = result.remove("previousLeaderId");
                    Object title = result.remove("title");
                    if (previousLeader != null) {
                        Map<String, Object> outbid = new HashMap<>();
                        outbid.put("type", "OUTBID");
                        outbid.put("auctionId", result.get("auctionId"));
                        outbid.put("title", title);
                        outbid.put("currentPrice", result.get("currentPrice"));
                        outbid.put("memberIds", List.of(previousLeader));
                        events.accept(outbid);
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
                long minimum = version == 0 ? row.getLong("start_price")
                        : Math.addExact(row.getLong("current_price"), row.getLong("bid_increment"));
                long buyNow = row.getLong("buy_now_price");
                boolean hasBuyNow = !row.wasNull(); // Without a buy-now price there is no upper limit.
                if (amount < minimum || (hasBuyNow && amount >= buyNow)) {
                    Map<String, Object> rejected = reject(requestId, "Bid below minimum or at buy-now price");
                    rejected.put("minimum", minimum);
                    return rejected;
                }
                String title = row.getString("title");
                Instant end = row.getTimestamp("ends_at").toInstant();
                // Read while the auction row is locked, so no other bid can slip in between.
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
                try (PreparedStatement insert = connection.prepareStatement(
                        "insert into public.bids(auction_id,bidder_id,amount) values (?,?,?)")) {
                    insert.setLong(1, id); insert.setObject(2, bidder); insert.setLong(3, amount);
                    insert.executeUpdate();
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
                // Raising your own top bid does not count as being outbid.
                if (previousLeader != null && !previousLeader.equals(bidder)) {
                    accepted.put("previousLeaderId", previousLeader.toString());
                    accepted.put("title", title);
                }
                return accepted;
            }
        }
    }

    private static Map<String, Object> reject(String requestId, String message) {
        Map<String, Object> result = new HashMap<>();
        result.put("type", "BID_REJECTED"); result.put("requestId", requestId); result.put("message", message);
        return result;
    }
}
