package market.eclipse.auction;

import java.sql.Connection;
import java.sql.PreparedStatement;
import java.sql.ResultSet;
import java.sql.SQLException;
import java.util.HashMap;
import java.util.Map;
import java.util.UUID;
import java.util.function.Consumer;

/**
 * Checks the mole event stage by stage, so a clear cannot be claimed without playing.
 *
 * The browser draws the game, but every stage start and stage clear is reported here.
 * Moles appear at fixed intervals, so each stage has a shortest possible time:
 * (moles needed - 1) x interval. A clear that arrives sooner is refused. Only a run that
 * clears all five stages in order gets the reward, once per account per day: the first clear
 * ever unlocks the mole emoticons, every clear after that pays points.
 */
final class JdbcMole {
    /** Same numbers as STAGE_CONFIG in frontend/mole-game.js: moles to catch and ms between moles. */
    private static final int[] TARGET = { 10, 12, 15, 18, 20 };
    private static final int[] INTERVAL_MS = { 1000, 850, 700, 550, 450 };
    /** 10% slack for network delay. Total for five stages: about 42 seconds. */
    private static final double SLACK = 0.9;
    static final long REWARD = 300;
    private static final String TODAY = "(now() at time zone 'Asia/Seoul')::date";

    private final Consumer<Map<String, Object>> events;

    JdbcMole(Consumer<Map<String, Object>> events) {
        this.events = events;
    }

    static long shortestMs(int stage) {
        return Math.round((TARGET[stage - 1] - 1) * INTERVAL_MS[stage - 1] * SLACK);
    }

    private static Map<String, Object> reply(String type, String requestId) {
        Map<String, Object> result = new HashMap<>();
        result.put("type", type);
        result.put("requestId", requestId);
        return result;
    }

    private static Map<String, Object> reject(String requestId, String message) {
        Map<String, Object> result = reply("MOLE_REJECTED", requestId);
        result.put("message", message);
        return result;
    }

    private static UUID user(String text) {
        try { return UUID.fromString(text); } catch (IllegalArgumentException | NullPointerException invalid) { return null; }
    }

    /** Stage 1 starts. The day's entry (mole_event_entries) must already be recorded by the web server. */
    Map<String, Object> start(String userText, String requestId) {
        UUID user = user(userText);
        if (user == null) return reject(requestId, "Invalid user");
        try (Connection connection = Db.connect()) {
            try (PreparedStatement entry = connection.prepareStatement(
                    "select 1 from public.mole_event_entries where user_id = ? and play_date = " + TODAY)) {
                entry.setObject(1, user);
                try (ResultSet row = entry.executeQuery()) { if (!row.next()) return reject(requestId, "No entry today"); }
            }
            try (PreparedStatement run = connection.prepareStatement(
                    "insert into public.mole_runs(user_id, play_date, stage, stage_started_at) values (?, " + TODAY
                    + ", 1, now()) on conflict do nothing")) {
                run.setObject(1, user);
                if (run.executeUpdate() == 0) return reject(requestId, "Already played today");
            }
            return reply("MOLE_STARTED", requestId);
        } catch (SQLException unavailable) {
            return reject(requestId, "Database unavailable");
        }
    }

    /** Stages 2-5 start only after the stage before was accepted. */
    Map<String, Object> stageStart(String userText, int stage, String requestId) {
        UUID user = user(userText);
        if (user == null) return reject(requestId, "Invalid user");
        if (stage < 2 || stage > 5) return reject(requestId, "Invalid stage");
        try (Connection connection = Db.connect();
             PreparedStatement update = connection.prepareStatement(
                     "update public.mole_runs set stage_started_at = now() where user_id = ? and play_date = " + TODAY
                     + " and stage = ? and stage_started_at is null and cleared_at is null")) {
            update.setObject(1, user); update.setInt(2, stage);
            if (update.executeUpdate() == 0) return reject(requestId, "Stage not ready");
            return reply("MOLE_STAGE_STARTED", requestId);
        } catch (SQLException unavailable) {
            return reject(requestId, "Database unavailable");
        }
    }

    /** Accepts a stage clear if it took at least the shortest possible time; the fifth one pays the reward. */
    Map<String, Object> stageClear(String userText, int stage, String requestId) {
        UUID user = user(userText);
        if (user == null) return reject(requestId, "Invalid user");
        if (stage < 1 || stage > 5) return reject(requestId, "Invalid stage");
        try (Connection connection = Db.connect()) {
            connection.setAutoCommit(false);
            try {
                long elapsedMs;
                try (PreparedStatement lock = connection.prepareStatement(
                        "select stage, extract(epoch from now() - stage_started_at) * 1000 from public.mole_runs "
                        + "where user_id = ? and play_date = " + TODAY + " and cleared_at is null for update")) {
                    lock.setObject(1, user);
                    try (ResultSet row = lock.executeQuery()) {
                        if (!row.next() || row.getInt(1) != stage) { connection.rollback(); return reject(requestId, "Stage not ready"); }
                        double elapsed = row.getDouble(2);
                        if (row.wasNull()) { connection.rollback(); return reject(requestId, "Stage not ready"); }
                        elapsedMs = Math.round(elapsed);
                    }
                }
                if (elapsedMs < shortestMs(stage)) {
                    connection.rollback();
                    Map<String, Object> refused = reject(requestId, "Too fast");
                    refused.put("shortestMs", shortestMs(stage));
                    return refused;
                }
                Map<String, Object> result;
                if (stage < 5) {
                    try (PreparedStatement next = connection.prepareStatement(
                            "update public.mole_runs set stage = stage + 1, stage_started_at = null "
                            + "where user_id = ? and play_date = " + TODAY)) {
                        next.setObject(1, user); next.executeUpdate();
                    }
                    connection.commit();
                    result = reply("MOLE_STAGE_CLEARED", requestId);
                    result.put("nextStage", stage + 1);
                    return result;
                }

                String day;
                try (PreparedStatement done = connection.prepareStatement(
                        "update public.mole_runs set stage = 6, stage_started_at = null, cleared_at = now() "
                        + "where user_id = ? and play_date = " + TODAY + " returning play_date::text")) {
                    done.setObject(1, user);
                    try (ResultSet row = done.executeQuery()) { row.next(); day = row.getString(1); }
                }
                // First clear ever: the mole emoticons, free. Every clear after that: points.
                boolean unlocked = JdbcPoints.unlock(connection, user, JdbcPoints.MOLE_EMOTICONS);
                boolean paid = !unlocked && JdbcPoints.grant(connection, user, REWARD, "MOLE_CLEAR", day);
                String nickname = null;
                long balance = 0;
                try (PreparedStatement who = connection.prepareStatement(
                        "select p.nickname, coalesce(a.balance, 0) from public.profiles p "
                        + "left join public.point_accounts a on a.user_id = p.id where p.id = ?")) {
                    who.setObject(1, user);
                    try (ResultSet row = who.executeQuery()) {
                        if (row.next()) { nickname = row.getString(1); balance = row.getLong(2); }
                    }
                }
                connection.commit();

                // Everyone online sees the clear; the nickname is masked like in bid history.
                Map<String, Object> event = new HashMap<>();
                event.put("type", "MOLE_CLEARED");
                event.put("player", JdbcBidding.mask(nickname));
                events.accept(event);

                result = reply("MOLE_EVENT_CLEARED", requestId);
                result.put("unlockedEmoticons", unlocked);
                result.put("points", paid ? REWARD : 0);
                result.put("balance", balance);
                return result;
            } catch (SQLException failure) {
                connection.rollback();
                return reject(requestId, "Result could not be saved");
            }
        } catch (SQLException unavailable) {
            return reject(requestId, "Database unavailable");
        }
    }
}
