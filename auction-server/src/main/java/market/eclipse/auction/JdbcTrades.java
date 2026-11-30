package market.eclipse.auction;

import java.sql.*;
import java.util.*;

/** The finished auctions and sold products a user took part in (buying is in JdbcPayments). */
final class JdbcTrades {
    private final String url = System.getenv("DATABASE_URL");
    private final String user = System.getenv("DATABASE_USER");
    private final String password = System.getenv("DATABASE_PASSWORD");

    private boolean configured() {
        return url != null && !url.isBlank() && user != null && !user.isBlank()
                && password != null && !password.isBlank();
    }

    /** Finished auctions the user sold, won, or bid on, in the same shape as the product list API. */
    Map<String, Object> closedProducts(String userText, String requestId) {
        Map<String, Object> result = new HashMap<>();
        result.put("requestId", requestId);
        if (!configured()) return failed(result, "Database connection is not configured");
        UUID member;
        try { member = UUID.fromString(userText); }
        catch (IllegalArgumentException invalid) { return failed(result, "Invalid user"); }
        String sql = "select p.id,p.seller_id,p.sale_type,p.title,p.description,p.category,p.condition_grade,"
                + "p.price,p.image_path,p.status,p.view_count,p.created_at,s.nickname,a.start_price,a.current_price,"
                + "a.buy_now_price,a.bid_increment,a.ends_at,a.status as auction_status,a.version,"
                + "coalesce(a.winner_id=?,false) or coalesce(t.buyer_id=?,false) as is_buyer "
                + "from public.products p left join public.auctions a on a.product_id=p.id "
                + "left join public.transactions t on t.product_id=p.id "
                + "left join public.profiles s on s.id=p.seller_id "
                // Finished auctions the person sold, won or bid on ...
                + "where (a.product_id is not null and a.status<>'OPEN' and a.status<>'SCHEDULED' and (p.seller_id=? or a.winner_id=? "
                + "or exists(select 1 from public.bids b where b.auction_id=p.id and b.bidder_id=?))) "
                // ... and fixed-price products they sold or bought (판매 확정).
                + "or (a.product_id is null and p.status='SOLD' and (t.seller_id=? or t.buyer_id=?)) "
                + "order by coalesce(a.ends_at, t.created_at) desc limit 50";
        try (Connection connection = Db.connect();
             PreparedStatement query = connection.prepareStatement(sql)) {
            for (int index = 1; index <= 7; index++) query.setObject(index, member);
            List<Map<String, Object>> products = new ArrayList<>();
            try (ResultSet row = query.executeQuery()) {
                while (row.next()) products.add(product(row));
            }
            result.put("type", "CLOSED_PRODUCTS");
            result.put("products", products);
            return result;
        } catch (SQLException unavailable) {
            return failed(result, "Database unavailable");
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

    private static Map<String, Object> failed(Map<String, Object> result, String message) {
        result.put("type", "ERROR");
        result.put("message", message);
        return result;
    }
}
