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

// 포인트와 포인트 상점 (끌어올리기권, 경매 강조 표시권)
final class JdbcPoints {
    private static final String REJECTED = "POINTS_REJECTED";

    // 상점에서 파는 물건 하나
    static class Item {
        String id;
        String label;
        long price;
        String description;

        Item(String id, String label, long price, String description) {
            this.id = id;
            this.label = label;
            this.price = price;
            this.description = description;
        }
    }

    static final Map<String, Item> SHOP = new LinkedHashMap<>();

    static {
        for (Item item : List.of(
                new Item("bump", "⬆️ 끌어올리기권", 100, "내 상품을 목록 맨 위로 올려요."),
                new Item("highlight", "🔥 경매 강조 표시권", 200, "내 경매에 24시간 동안 HOT 표시를 달고 먼저 보여 줘요."))) {
            SHOP.put(item.id, item);
        }
    }

    static final String MOLE_EMOTICONS = "mole-emoticons";
    private static final long HIGHLIGHT_HOURS = 24;

    private final EventSender events;

    JdbcPoints(EventSender events) {
        this.events = events;
    }

    // 포인트 지급
    // 같은 이유(reason, ref)로는 한 번만 들어가므로, 요청이 두 번 와도 두 번 지급되지 않는다.
    static boolean grant(Connection connection, UUID user, long amount, String reason, String ref) throws SQLException {
        try (PreparedStatement ledger = connection.prepareStatement(
                "insert into public.point_ledger(user_id, amount, reason, ref) values (?,?,?,?) "
                + "on conflict (user_id, reason, ref) do nothing")) {
            ledger.setObject(1, user);
            ledger.setLong(2, amount);
            ledger.setString(3, reason);
            ledger.setString(4, ref);
            if (ledger.executeUpdate() == 0) {
                return false;
            }
        }
        try (PreparedStatement add = connection.prepareStatement(
                "insert into public.point_accounts(user_id, balance) values (?, ?) "
                + "on conflict (user_id) do update set balance = point_accounts.balance + excluded.balance, updated_at = now()")) {
            add.setObject(1, user);
            add.setLong(2, amount);
            add.executeUpdate();
        }
        return true;
    }

    // 두더지 이모티콘처럼 한 번 얻으면 계속 쓰는 아이템 열기
    static boolean unlock(Connection connection, UUID user, String itemId) throws SQLException {
        try (PreparedStatement insert = connection.prepareStatement(
                "insert into public.user_items(user_id, item_id, quantity) values (?, ?, 1) on conflict do nothing")) {
            insert.setObject(1, user);
            insert.setString(2, itemId);
            return insert.executeUpdate() == 1;
        }
    }

    // 내 포인트, 가진 아이템, 상점 목록, 포인트 내역
    Map<String, Object> summary(String userText, String requestId) {
        UUID user = UserId.parse(userText);
        if (user == null) {
            return Reply.fail(REJECTED, requestId, "Invalid user");
        }
        Connection connection = null;
        try {
            connection = Db.connect();
            long balance = 0;
            try (PreparedStatement query = connection.prepareStatement(
                    "select balance from public.point_accounts where user_id = ?")) {
                query.setObject(1, user);
                try (ResultSet row = query.executeQuery()) {
                    if (row.next()) {
                        balance = row.getLong(1);
                    }
                }
            }
            Map<String, Integer> items = new HashMap<>();
            for (String id : SHOP.keySet()) {
                items.put(id, 0);
            }
            boolean moleEmoticons = false;
            try (PreparedStatement query = connection.prepareStatement(
                    "select item_id, quantity from public.user_items where user_id = ?")) {
                query.setObject(1, user);
                try (ResultSet row = query.executeQuery()) {
                    while (row.next()) {
                        if (MOLE_EMOTICONS.equals(row.getString(1))) {
                            moleEmoticons = row.getInt(2) > 0;
                        } else {
                            items.put(row.getString(1), row.getInt(2));
                        }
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
            for (Item item : SHOP.values()) {
                shop.add(Map.of("id", item.id, "label", item.label, "price", item.price, "description", item.description));
            }
            Map<String, Object> result = Reply.ok("POINTS", requestId);
            result.put("balance", balance);
            result.put("items", items);
            result.put("moleEmoticons", moleEmoticons);
            result.put("shop", shop);
            result.put("history", history);
            return result;
        } catch (SQLException unavailable) {
            return Reply.fail(REJECTED, requestId, "Database unavailable");
        } finally {
            Db.release(connection);
        }
    }

    // 아이템 사기: 잔액 행을 잠그고(for update) 확인한 뒤 차감해서, 동시에 두 번 눌러도 잔액이 마이너스가 되지 않는다.
    Map<String, Object> buy(String userText, String itemId, String requestId) {
        UUID user = UserId.parse(userText);
        if (user == null) {
            return Reply.fail(REJECTED, requestId, "Invalid user");
        }
        Item item = SHOP.get(itemId);
        if (item == null) {
            return Reply.fail(REJECTED, requestId, "Unknown item");
        }
        Connection connection = null;
        try {
            connection = Db.connect();
            connection.setAutoCommit(false);
            try {
                try (PreparedStatement ensure = connection.prepareStatement(
                        "insert into public.point_accounts(user_id) values (?) on conflict do nothing")) {
                    ensure.setObject(1, user);
                    ensure.executeUpdate();
                }
                long balance;
                try (PreparedStatement lock = connection.prepareStatement(
                        "select balance from public.point_accounts where user_id = ? for update")) {
                    lock.setObject(1, user);
                    try (ResultSet row = lock.executeQuery()) {
                        row.next();
                        balance = row.getLong(1);
                    }
                }
                if (balance < item.price) {
                    connection.rollback();
                    return Reply.fail(REJECTED, requestId, "Not enough points");
                }
                try (PreparedStatement spend = connection.prepareStatement(
                        "update public.point_accounts set balance = balance - ?, updated_at = now() where user_id = ?")) {
                    spend.setLong(1, item.price);
                    spend.setObject(2, user);
                    spend.executeUpdate();
                }
                int quantity;
                try (PreparedStatement add = connection.prepareStatement(
                        "insert into public.user_items(user_id, item_id, quantity) values (?, ?, 1) "
                        + "on conflict (user_id, item_id) do update set quantity = user_items.quantity + 1 returning quantity")) {
                    add.setObject(1, user);
                    add.setString(2, item.id);
                    try (ResultSet row = add.executeQuery()) {
                        row.next();
                        quantity = row.getInt(1);
                    }
                }
                try (PreparedStatement ledger = connection.prepareStatement(
                        "insert into public.point_ledger(user_id, amount, reason, ref) values (?, ?, 'ITEM', ?)")) {
                    ledger.setObject(1, user);
                    ledger.setLong(2, -item.price);
                    ledger.setString(3, item.id + ":" + UUID.randomUUID());
                    ledger.executeUpdate();
                }
                connection.commit();
                Map<String, Object> result = Reply.ok("ITEM_BOUGHT", requestId);
                result.put("itemId", item.id);
                result.put("quantity", quantity);
                result.put("balance", balance - item.price);
                return result;
            } catch (SQLException failure) {
                connection.rollback();
                return Reply.fail(REJECTED, requestId, "Purchase could not be saved");
            }
        } catch (SQLException unavailable) {
            return Reply.fail(REJECTED, requestId, "Database unavailable");
        } finally {
            Db.release(connection);
        }
    }

    // 아이템 쓰기: 내 상품이고 아직 판매 중일 때만
    Map<String, Object> use(String userText, String itemId, long productId, String requestId) {
        UUID user = UserId.parse(userText);
        if (user == null) {
            return Reply.fail(REJECTED, requestId, "Invalid user");
        }
        if (!SHOP.containsKey(itemId)) {
            return Reply.fail(REJECTED, requestId, "Unknown item");
        }
        boolean highlight = itemId.equals("highlight");
        Connection connection = null;
        try {
            connection = Db.connect();
            connection.setAutoCommit(false);
            try {
                try (PreparedStatement product = connection.prepareStatement(
                        "select p.seller_id, p.status, p.sale_type, a.status from public.products p "
                        + "left join public.auctions a on a.product_id = p.id where p.id = ? for update of p")) {
                    product.setLong(1, productId);
                    try (ResultSet row = product.executeQuery()) {
                        String problem = null;
                        if (!row.next()) {
                            problem = "Product not found";
                        } else if (!user.equals(row.getObject(1, UUID.class))) {
                            problem = "Not your product";
                        } else if (!"OPEN".equals(row.getString(2)) || (row.getString(4) != null && !"OPEN".equals(row.getString(4)))) {
                            problem = "Product closed";
                        } else if (highlight && !"AUCTION".equals(row.getString(3))) {
                            problem = "Auctions only";
                        }
                        if (problem != null) {
                            connection.rollback();
                            return Reply.fail(REJECTED, requestId, problem);
                        }
                    }
                }
                int left;
                try (PreparedStatement spend = connection.prepareStatement(
                        "update public.user_items set quantity = quantity - 1 "
                        + "where user_id = ? and item_id = ? and quantity > 0 returning quantity")) {
                    spend.setObject(1, user);
                    spend.setString(2, itemId);
                    try (ResultSet row = spend.executeQuery()) {
                        if (!row.next()) {
                            connection.rollback();
                            return Reply.fail(REJECTED, requestId, "No ticket");
                        }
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
                        if (row.getTimestamp(1) != null) {
                            bumpedAt = row.getTimestamp(1).toInstant();
                        }
                        if (row.getTimestamp(2) != null) {
                            highlightUntil = row.getTimestamp(2).toInstant();
                        }
                    }
                }
                connection.commit();

                Map<String, Object> event = new HashMap<>();
                event.put("type", "PRODUCT_PROMOTED");
                event.put("productId", productId);
                event.put("bumpedAt", bumpedAt == null ? null : bumpedAt.toString());
                event.put("highlightUntil", highlightUntil == null ? null : highlightUntil.toString());
                events.send(event);

                Map<String, Object> result = Reply.ok("ITEM_USED", requestId);
                result.putAll(event);
                result.put("type", "ITEM_USED");
                result.put("left", left);
                return result;
            } catch (SQLException failure) {
                connection.rollback();
                return Reply.fail(REJECTED, requestId, "Ticket could not be used");
            }
        } catch (SQLException unavailable) {
            return Reply.fail(REJECTED, requestId, "Database unavailable");
        } finally {
            Db.release(connection);
        }
    }

    // 두더지 이모티콘을 열었는지 (채팅으로 보낼 때 확인)
    boolean hasMoleEmoticons(String userText) {
        UUID user = UserId.parse(userText);
        if (user == null) {
            return false;
        }
        Connection connection = null;
        try {
            connection = Db.connect();
            try (PreparedStatement query = connection.prepareStatement(
                    "select 1 from public.user_items where user_id = ? and item_id = ? and quantity > 0")) {
                query.setObject(1, user);
                query.setString(2, MOLE_EMOTICONS);
                try (ResultSet row = query.executeQuery()) {
                    return row.next();
                }
            }
        } catch (SQLException unavailable) {
            return false;
        } finally {
            Db.release(connection);
        }
    }
}
