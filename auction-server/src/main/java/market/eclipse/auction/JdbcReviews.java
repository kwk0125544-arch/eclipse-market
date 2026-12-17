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

// 거래 후기와 판매자 별점
final class JdbcReviews {
    private static final String REJECTED = "TRADE_REJECTED";

    private final EventSender events;

    JdbcReviews(EventSender events) {
        this.events = events;
    }

    // 후기 쓰기: 거래를 완료한 구매자만, 거래 하나에 한 번만
    Map<String, Object> review(String userText, long productId, int rating, String content, String requestId) {
        UUID me = UserId.parse(userText);
        if (me == null) {
            return Reply.fail(REJECTED, requestId, "Invalid user");
        }
        if (rating < 1 || rating > 5) {
            return Reply.fail(REJECTED, requestId, "Invalid rating");
        }
        String text = content == null ? "" : content.strip();
        if (text.length() > 500) {
            return Reply.fail(REJECTED, requestId, "Review too long");
        }
        Connection connection = null;
        try {
            connection = Db.connect();
            long transactionId;
            UUID seller;
            try (PreparedStatement query = connection.prepareStatement(
                    "select id, buyer_id, seller_id, status from public.transactions where product_id = ?")) {
                query.setLong(1, productId);
                try (ResultSet row = query.executeQuery()) {
                    if (!row.next()) {
                        return Reply.fail(REJECTED, requestId, "No trade");
                    }
                    if (!me.equals(row.getObject(2, UUID.class))) {
                        return Reply.fail(REJECTED, requestId, "Not the buyer");
                    }
                    if (!"COMPLETED".equals(row.getString(4))) {
                        return Reply.fail(REJECTED, requestId, "Not completed");
                    }
                    transactionId = row.getLong(1);
                    seller = row.getObject(3, UUID.class);
                }
            }
            try (PreparedStatement insert = connection.prepareStatement(
                    "insert into public.reviews(transaction_id, product_id, seller_id, buyer_id, rating, content) "
                    + "values (?, ?, ?, ?, ?, ?) on conflict (transaction_id) do nothing")) {
                insert.setLong(1, transactionId);
                insert.setLong(2, productId);
                insert.setObject(3, seller);
                insert.setObject(4, me);
                insert.setInt(5, rating);
                insert.setString(6, text);
                if (insert.executeUpdate() == 0) {
                    return Reply.fail(REJECTED, requestId, "Already reviewed");
                }
            }
            JdbcTrades.tradeChanged(events, productId, seller, me);
            JdbcNotifications.aboutProduct(seller, "REVIEW", productId,
                    "{title} 거래에 ★" + rating + " 후기가 달렸어요.", "#/product/db-" + productId);
            return Reply.ok("REVIEW_SAVED", requestId);
        } catch (SQLException unavailable) {
            return Reply.fail(REJECTED, requestId, "Database unavailable");
        } finally {
            Db.release(connection);
        }
    }

    // 여러 판매자의 평균 별점을 한 번에 (상품 목록 화면용, 최대 200명)
    Map<String, Object> ratings(List<String> sellerTexts, String requestId) {
        List<UUID> sellers = new ArrayList<>();
        for (String text : sellerTexts) {
            UUID seller = UserId.parse(text);
            if (seller != null && sellers.size() < 200) {
                sellers.add(seller);
            }
        }
        Map<String, Object> ratings = new HashMap<>();
        if (!sellers.isEmpty()) {
            Connection connection = null;
            try {
                connection = Db.connect();
                try (PreparedStatement query = connection.prepareStatement(
                        "select seller_id, round(avg(rating)::numeric, 1), count(*) from public.reviews "
                        + "where seller_id = any(?) group by seller_id")) {
                    query.setArray(1, connection.createArrayOf("uuid", sellers.toArray()));
                    try (ResultSet row = query.executeQuery()) {
                        while (row.next()) {
                            ratings.put(row.getString(1), Map.of("average", row.getDouble(2), "count", row.getLong(3)));
                        }
                    }
                }
            } catch (SQLException unavailable) {
                return Reply.fail(REJECTED, requestId, "Database unavailable");
            } finally {
                Db.release(connection);
            }
        }
        Map<String, Object> result = Reply.ok("SELLER_RATINGS", requestId);
        result.put("ratings", ratings);
        return result;
    }

    // 판매자가 받은 최근 후기 5개
    Map<String, Object> reviewsOf(String sellerText, String requestId) {
        UUID seller = UserId.parse(sellerText);
        if (seller == null) {
            return Reply.fail(REJECTED, requestId, "Invalid user");
        }
        Connection connection = null;
        try {
            connection = Db.connect();
            try (PreparedStatement query = connection.prepareStatement(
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
                Map<String, Object> result = Reply.ok("SELLER_REVIEWS", requestId);
                result.put("reviews", reviews);
                return result;
            }
        } catch (SQLException unavailable) {
            return Reply.fail(REJECTED, requestId, "Database unavailable");
        } finally {
            Db.release(connection);
        }
    }
}
