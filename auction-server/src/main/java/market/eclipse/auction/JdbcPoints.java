package market.eclipse.auction;

import java.sql.Connection;
import java.sql.PreparedStatement;
import java.sql.ResultSet;
import java.sql.SQLException;
import java.time.Instant;
import java.util.ArrayList;
import java.util.HashMap;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.UUID;
import java.util.function.Consumer;

/**
 * 포인트와 상품 홍보권. Points come from clearing the mole event (from the second clear on)
 * and buy tickets: 끌어올리기권 lists a product as new again, 경매 강조 표시권 gives an auction
 * a HOT frame for a day. The balance row is locked (FOR UPDATE) while points are spent, so two
 * tabs buying at the same moment cannot spend the same points twice or go below zero.
 */
final class JdbcPoints {
    record Item(String id, String label, long price, String description) {}
    static final Map<String, Item> SHOP = new LinkedHashMap<>();
    static {
        for (Item item : List.of(
                new Item("bump", "⬆️ 끌어올리기권", 100, "내 상품을 목록 맨 위로 올려요."),
                new Item("highlight", "🔥 경매 강조 표시권", 200, "내 경매에 24시간 동안 HOT 표시를 달고 먼저 보여 줘요.")))
            SHOP.put(item.id(), item);
    }
    /** Not sold: unlocked by the first mole event clear. */
    static final String MOLE_EMOTICONS = "mole-emoticons";
    private static final long HIGHLIGHT_HOURS = 24;

    private final Consumer<Map<String, Object>> events;

    JdbcPoints(Consumer<Map<String, Object>> events) {
        this.events = events;
    }

    private static Map<String, Object> reply(String type, String requestId) {
        Map<String, Object> result = new HashMap<>();
        result.put("type", type);
        result.put("requestId", requestId);
        return result;
    }

    private static Map<String, Object> reject(String requestId, String message) {
        Map<String, Object> result = reply("POINTS_REJECTED", requestId);
        result.put("message", message);
        return result;
    }

    private static UUID user(String text) {
        try { return UUID.fromString(text); } catch (IllegalArgumentException | NullPointerException invalid) { return null; }
    }

    /**
     * Adds points once for (reason, ref), inside the caller's transaction. Returns false if this
     * reward was already paid (for example the same day's mole reward).
     */
    static boolean grant(Connection connection, UUID user, long amount, String reason, String ref) throws SQLException {
        try (PreparedStatement ledger = connection.prepareStatement(
                "insert into public.point_ledger(user_id, amount, reason, ref) values (?,?,?,?) "
                + "on conflict (user_id, reason, ref) do nothing")) {
            ledger.setObject(1, user); ledger.setLong(2, amount); ledger.setString(3, reason); ledger.setString(4, ref);
            if (ledger.executeUpdate() == 0) return false;
        }
        try (PreparedStatement add = connection.prepareStatement(
                "insert into public.point_accounts(user_id, balance) values (?, ?) "
                + "on conflict (user_id) do update set balance = point_accounts.balance + excluded.balance, updated_at = now()")) {
            add.setObject(1, user); add.setLong(2, amount);
            add.executeUpdate();
        }
        return true;
    }

    /** Gives an item once (used for the mole emoticons). Returns false if the account already had it. */
    static boolean unlock(Connection connection, UUID user, String itemId) throws SQLException {
        try (PreparedStatement insert = connection.prepareStatement(
                "insert into public.user_items(user_id, item_id, quantity) values (?, ?, 1) on conflict do nothing")) {
            insert.setObject(1, user); insert.setString(2, itemId);
            return insert.executeUpdate() == 1;
        }
    }

    /** Balance, tickets held, whether the mole emoticons are unlocked, the shop and recent history. */
    Map<String, Object> summary(String userText, String requestId) {
        UUID user = user(userText);
        if (user == null) return reject(requestId, "Invalid user");
        try (Connection connection = Db.connect()) {
            long balance = 0;
            try (PreparedStatement query = connection.prepareStatement(
                    "select balance from public.point_accounts where user_id = ?")) {
                query.setObject(1, user);
                try (ResultSet row = query.executeQuery()) { if (row.next()) balance = row.getLong(1); }
            }
            Map<String, Integer> items = new HashMap<>();
            for (String id : SHOP.keySet()) items.put(id, 0);
            boolean moleEmoticons = false;
            try (PreparedStatement query = connection.prepareStatement(
                    "select item_id, quantity from public.user_items where user_id = ?")) {
                query.setObject(1, user);
                try (ResultSet row = query.executeQuery()) {
                    while (row.next()) {
                        if (MOLE_EMOTICONS.equals(row.getString(1))) moleEmoticons = row.getInt(2) > 0;
                        else items.put(row.getString(1), row.getInt(2));
                    }
                }
            }
            List<Map<String, Object>> history = new ArrayList<>();
            try (PreparedStatement query = connection.prepareStatement(
                    "select amount, reason, ref, created_at from public.point_ledger where user_id = ? "
                    + "order by created_at desc, id desc limit 10")) {
                query.setObject(1, user);
                try (ResultSet row = query.executeQuery()) {
                    while (row.next()) {
                        Map<String, Object> entry = new HashMap<>();
                        entry.put("amount", row.getLong(1));
                        entry.put("reason", row.getString(2));
                        entry.put("ref", row.getString(3));
                        entry.put("at", row.getTimestamp(4).toInstant().toString());
                        history.add(entry);
                    }
                }
            }
            List<Map<String, Object>> shop = new ArrayList<>();
            for (Item item : SHOP.values())
                shop.add(Map.of("id", item.id(), "label", item.label(), "price", item.price(), "description", item.description()));
            Map<String, Object> result = reply("POINTS", requestId);
            result.put("balance", balance);
            result.put("items", items);
            result.put("moleEmoticons", moleEmoticons);
            result.put("shop", shop);
            result.put("history", history);
            return result;
        } catch (SQLException unavailable) {
            return reject(requestId, "Database unavailable");
        }
    }

    /** Spends points on one ticket. Concurrent buys wait for the locked balance row, so points are spent once. */
    Map<String, Object> buy(String userText, String itemId, String requestId) {
        UUID user = user(userText);
        if (user == null) return reject(requestId, "Invalid user");
        Item item = SHOP.get(itemId);
        if (item == null) return reject(requestId, "Unknown item");
        try (Connection connection = Db.connect()) {
            connection.setAutoCommit(false);
            try {
                try (PreparedStatement ensure = connection.prepareStatement(
                        "insert into public.point_accounts(user_id) values (?) on conflict do nothing")) {
                    ensure.setObject(1, user); ensure.executeUpdate();
                }
                long balance;
                try (PreparedStatement lock = connection.prepareStatement(
                        "select balance from public.point_accounts where user_id = ? for update")) {
                    lock.setObject(1, user);
                    try (ResultSet row = lock.executeQuery()) { row.next(); balance = row.getLong(1); }
                }
                if (balance < item.price()) { connection.rollback(); return reject(requestId, "Not enough points"); }
                try (PreparedStatement spend = connection.prepareStatement(
                        "update public.point_accounts set balance = balance - ?, updated_at = now() where user_id = ?")) {
                    spend.setLong(1, item.price()); spend.setObject(2, user); spend.executeUpdate();
                }
                int quantity;
                try (PreparedStatement add = connection.prepareStatement(
                        "insert into public.user_items(user_id, item_id, quantity) values (?, ?, 1) "
                        + "on conflict (user_id, item_id) do update set quantity = user_items.quantity + 1 returning quantity")) {
                    add.setObject(1, user); add.setString(2, item.id());
                    try (ResultSet row = add.executeQuery()) { row.next(); quantity = row.getInt(1); }
                }
                try (PreparedStatement ledger = connection.prepareStatement(
                        "insert into public.point_ledger(user_id, amount, reason, ref) values (?, ?, 'ITEM', ?)")) {
                    ledger.setObject(1, user); ledger.setLong(2, -item.price());
                    ledger.setString(3, item.id() + ":" + UUID.randomUUID()); // Each purchase is its own entry.
                    ledger.executeUpdate();
                }
                connection.commit();
                Map<String, Object> result = reply("ITEM_BOUGHT", requestId);
                result.put("itemId", item.id());
                result.put("quantity", quantity);
                result.put("balance", balance - item.price());
                return result;
            } catch (SQLException failure) {
                connection.rollback();
                return reject(requestId, "Purchase could not be saved");
            }
        } catch (SQLException unavailable) {
            return reject(requestId, "Database unavailable");
        }
    }

    /**
     * Uses one ticket on the seller's own open product. The product row is locked first, and the
     * ticket count only goes down while it is above zero, so a ticket is never used twice.
     */
    Map<String, Object> use(String userText, String itemId, long productId, String requestId) {
        UUID user = user(userText);
        if (user == null) return reject(requestId, "Invalid user");
        if (!SHOP.containsKey(itemId)) return reject(requestId, "Unknown item");
        boolean highlight = itemId.equals("highlight");
        try (Connection connection = Db.connect()) {
            connection.setAutoCommit(false);
            try {
                try (PreparedStatement product = connection.prepareStatement(
                        "select p.seller_id, p.status, p.sale_type, a.status from public.products p "
                        + "left join public.auctions a on a.product_id = p.id where p.id = ? for update of p")) {
                    product.setLong(1, productId);
                    try (ResultSet row = product.executeQuery()) {
                        String problem = null;
                        if (!row.next()) problem = "Product not found";
                        else if (!user.equals(row.getObject(1, UUID.class))) problem = "Not your product";
                        else if (!"OPEN".equals(row.getString(2)) || (row.getString(4) != null && !"OPEN".equals(row.getString(4))))
                            problem = "Product closed";
                        else if (highlight && !"AUCTION".equals(row.getString(3))) problem = "Auctions only";
                        if (problem != null) { connection.rollback(); return reject(requestId, problem); }
                    }
                }
                int left;
                try (PreparedStatement spend = connection.prepareStatement(
                        "update public.user_items set quantity = quantity - 1 "
                        + "where user_id = ? and item_id = ? and quantity > 0 returning quantity")) {
                    spend.setObject(1, user); spend.setString(2, itemId);
                    try (ResultSet row = spend.executeQuery()) {
                        if (!row.next()) { connection.rollback(); return reject(requestId, "No ticket"); }
                        left = row.getInt(1);
                    }
                }
                Instant bumpedAt = null, highlightUntil = null;
                try (PreparedStatement apply = connection.prepareStatement(highlight
                        ? "update public.products set highlight_until = greatest(coalesce(highlight_until, now()), now()) + make_interval(hours => "
                          + HIGHLIGHT_HOURS + ") where id = ? returning bumped_at, highlight_until"
                        : "update public.products set bumped_at = now() where id = ? returning bumped_at, highlight_until")) {
                    apply.setLong(1, productId);
                    try (ResultSet row = apply.executeQuery()) {
                        row.next();
                        if (row.getTimestamp(1) != null) bumpedAt = row.getTimestamp(1).toInstant();
                        if (row.getTimestamp(2) != null) highlightUntil = row.getTimestamp(2).toInstant();
                    }
                }
                connection.commit();

                // Every screen re-orders its list (bump) or shows the HOT frame (highlight) right away.
                Map<String, Object> event = new HashMap<>();
                event.put("type", "PRODUCT_PROMOTED");
                event.put("productId", productId);
                event.put("bumpedAt", bumpedAt == null ? null : bumpedAt.toString());
                event.put("highlightUntil", highlightUntil == null ? null : highlightUntil.toString());
                events.accept(event);

                Map<String, Object> result = reply("ITEM_USED", requestId);
                result.putAll(event);
                result.put("type", "ITEM_USED");
                result.put("left", left);
                return result;
            } catch (SQLException failure) {
                connection.rollback();
                return reject(requestId, "Ticket could not be used");
            }
        } catch (SQLException unavailable) {
            return reject(requestId, "Database unavailable");
        }
    }

    /** Whether this account may send the mole emoticons. */
    boolean hasMoleEmoticons(String userText) {
        UUID user = user(userText);
        if (user == null) return false;
        try (Connection connection = Db.connect();
             PreparedStatement query = connection.prepareStatement(
                     "select 1 from public.user_items where user_id = ? and item_id = ? and quantity > 0")) {
            query.setObject(1, user); query.setString(2, MOLE_EMOTICONS);
            try (ResultSet row = query.executeQuery()) { return row.next(); }
        } catch (SQLException unavailable) {
            return false;
        }
    }
}
