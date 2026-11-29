package market.eclipse.auction;

import java.sql.Connection;
import java.sql.PreparedStatement;
import java.sql.ResultSet;
import java.sql.SQLException;
import java.util.ArrayList;
import java.util.HashMap;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.UUID;

/**
 * 포인트와 칭호. The balance row is locked (FOR UPDATE) while points are spent, so two
 * tabs buying at the same moment cannot spend the same points twice or go below zero.
 */
final class JdbcPoints {
    /** Title id -> label and price. The shop shows them in this order. */
    record Title(String id, String label, long price) {}
    static final Map<String, Title> TITLES = new LinkedHashMap<>();
    static {
        for (Title title : List.of(
                new Title("sprout", "🌱 새싹 거래러", 100),
                new Title("bidder", "🔨 입찰 장인", 200),
                new Title("mole", "🐹 두더지 사냥꾼", 300),
                new Title("vip", "🌙 이클립스 VIP", 500)))
            TITLES.put(title.id(), title);
    }

    static String label(String titleId) {
        Title title = titleId == null ? null : TITLES.get(titleId);
        return title == null ? null : title.label();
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

    /** Balance, owned and equipped titles, the shop list and recent history. */
    Map<String, Object> summary(String userText, String requestId) {
        UUID user = user(userText);
        if (user == null) return reject(requestId, "Invalid user");
        try (Connection connection = Db.connect()) {
            long balance = 0;
            String equipped = null;
            try (PreparedStatement query = connection.prepareStatement(
                    "select balance, equipped_title from public.point_accounts where user_id = ?")) {
                query.setObject(1, user);
                try (ResultSet row = query.executeQuery()) {
                    if (row.next()) { balance = row.getLong(1); equipped = row.getString(2); }
                }
            }
            List<String> owned = new ArrayList<>();
            try (PreparedStatement query = connection.prepareStatement(
                    "select title_id from public.user_titles where user_id = ? order by bought_at")) {
                query.setObject(1, user);
                try (ResultSet row = query.executeQuery()) { while (row.next()) owned.add(row.getString(1)); }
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
            for (Title title : TITLES.values())
                shop.add(Map.of("id", title.id(), "label", title.label(), "price", title.price()));
            Map<String, Object> result = reply("POINTS", requestId);
            result.put("balance", balance);
            result.put("equipped", equipped);
            result.put("owned", owned);
            result.put("titles", shop);
            result.put("history", history);
            return result;
        } catch (SQLException unavailable) {
            return reject(requestId, "Database unavailable");
        }
    }

    /** Spends points on a title. Concurrent buys wait for the locked balance row, so points are spent once. */
    Map<String, Object> buy(String userText, String titleId, String requestId) {
        UUID user = user(userText);
        if (user == null) return reject(requestId, "Invalid user");
        Title title = TITLES.get(titleId);
        if (title == null) return reject(requestId, "Unknown title");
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
                try (PreparedStatement owned = connection.prepareStatement(
                        "select 1 from public.user_titles where user_id = ? and title_id = ?")) {
                    owned.setObject(1, user); owned.setString(2, title.id());
                    try (ResultSet row = owned.executeQuery()) {
                        if (row.next()) { connection.rollback(); return reject(requestId, "Already owned"); }
                    }
                }
                if (balance < title.price()) { connection.rollback(); return reject(requestId, "Not enough points"); }
                try (PreparedStatement spend = connection.prepareStatement(
                        "update public.point_accounts set balance = balance - ?, updated_at = now() where user_id = ?")) {
                    spend.setLong(1, title.price()); spend.setObject(2, user); spend.executeUpdate();
                }
                try (PreparedStatement own = connection.prepareStatement(
                        "insert into public.user_titles(user_id, title_id) values (?, ?)")) {
                    own.setObject(1, user); own.setString(2, title.id()); own.executeUpdate();
                }
                try (PreparedStatement ledger = connection.prepareStatement(
                        "insert into public.point_ledger(user_id, amount, reason, ref) values (?, ?, 'TITLE', ?)")) {
                    ledger.setObject(1, user); ledger.setLong(2, -title.price()); ledger.setString(3, title.id());
                    ledger.executeUpdate();
                }
                connection.commit();
                Map<String, Object> result = reply("TITLE_BOUGHT", requestId);
                result.put("titleId", title.id());
                result.put("balance", balance - title.price());
                return result;
            } catch (SQLException failure) {
                connection.rollback();
                return reject(requestId, "Purchase could not be saved");
            }
        } catch (SQLException unavailable) {
            return reject(requestId, "Database unavailable");
        }
    }

    /** Shows an owned title next to the nickname; a blank id takes the title off. */
    Map<String, Object> equip(String userText, String titleId, String requestId) {
        UUID user = user(userText);
        if (user == null) return reject(requestId, "Invalid user");
        String chosen = titleId == null || titleId.isBlank() ? null : titleId;
        if (chosen != null && !TITLES.containsKey(chosen)) return reject(requestId, "Unknown title");
        try (Connection connection = Db.connect()) {
            if (chosen != null) {
                try (PreparedStatement owned = connection.prepareStatement(
                        "select 1 from public.user_titles where user_id = ? and title_id = ?")) {
                    owned.setObject(1, user); owned.setString(2, chosen);
                    try (ResultSet row = owned.executeQuery()) { if (!row.next()) return reject(requestId, "Not owned"); }
                }
            }
            try (PreparedStatement update = connection.prepareStatement(
                    "insert into public.point_accounts(user_id, equipped_title) values (?, ?) "
                    + "on conflict (user_id) do update set equipped_title = excluded.equipped_title, updated_at = now()")) {
                update.setObject(1, user); update.setString(2, chosen); update.executeUpdate();
            }
            Map<String, Object> result = reply("TITLE_EQUIPPED", requestId);
            result.put("equipped", chosen);
            return result;
        } catch (SQLException unavailable) {
            return reject(requestId, "Database unavailable");
        }
    }

    /** Title labels of several accounts (for sellers shown on product pages). */
    Map<String, Object> titlesOf(List<String> userTexts, String requestId) {
        List<UUID> users = new ArrayList<>();
        for (String text : userTexts) { UUID user = user(text); if (user != null && users.size() < 200) users.add(user); }
        Map<String, String> titles = new HashMap<>();
        if (!users.isEmpty()) {
            try (Connection connection = Db.connect();
                 PreparedStatement query = connection.prepareStatement(
                         "select user_id, equipped_title from public.point_accounts "
                         + "where user_id = any(?) and equipped_title is not null")) {
                query.setArray(1, connection.createArrayOf("uuid", users.toArray()));
                try (ResultSet row = query.executeQuery()) {
                    while (row.next()) {
                        String label = label(row.getString(2));
                        if (label != null) titles.put(row.getString(1), label);
                    }
                }
            } catch (SQLException unavailable) {
                return reject(requestId, "Database unavailable");
            }
        }
        Map<String, Object> result = reply("TITLES", requestId);
        result.put("titles", titles);
        return result;
    }
}
