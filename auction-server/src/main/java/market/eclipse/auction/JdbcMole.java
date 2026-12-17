package market.eclipse.auction;

import java.sql.Connection;
import java.sql.PreparedStatement;
import java.sql.ResultSet;
import java.sql.SQLException;
import java.util.HashMap;
import java.util.Map;
import java.util.UUID;

// 두더지 잡기 이벤트 (하루 한 번, 5단계를 모두 깨면 포인트 지급)
// 점수는 화면이 보내지만, 서버가 단계마다 걸린 시간을 재서 말이 안 되게 빠르면 거절한다.
final class JdbcMole {
    private static final String REJECTED = "MOLE_REJECTED";
    private static final int[] TARGET = { 10, 12, 15, 18, 20 }; // 단계별로 잡아야 하는 두더지 수
    private static final int[] INTERVAL_MS = { 1000, 850, 700, 550, 450 }; // 단계별 두더지가 나오는 간격
    private static final double SLACK = 0.9; // 네트워크 지연을 생각해 10% 여유
    static final long REWARD = 300;
    private static final String TODAY = "(now() at time zone 'Asia/Seoul')::date"; // 날짜는 한국 시간 기준

    private final EventSender events;

    JdbcMole(EventSender events) {
        this.events = events;
    }

    // 그 단계를 깨는 데 필요한 가장 짧은 시간
    static long shortestMs(int stage) {
        return Math.round((TARGET[stage - 1] - 1) * INTERVAL_MS[stage - 1] * SLACK);
    }

    // 게임 시작: 오늘 참가 신청을 했고 아직 안 했을 때만
    Map<String, Object> start(String userText, String requestId) {
        UUID user = UserId.parse(userText);
        if (user == null) {
            return Reply.fail(REJECTED, requestId, "Invalid user");
        }
        Connection connection = null;
        try {
            connection = Db.connect();
            try (PreparedStatement entry = connection.prepareStatement(
                    "select 1 from public.mole_event_entries where user_id = ? and play_date = " + TODAY)) {
                entry.setObject(1, user);
                try (ResultSet row = entry.executeQuery()) {
                    if (!row.next()) {
                        return Reply.fail(REJECTED, requestId, "No entry today");
                    }
                }
            }
            try (PreparedStatement run = connection.prepareStatement(
                    "insert into public.mole_runs(user_id, play_date, stage, stage_started_at) values (?, " + TODAY
                    + ", 1, now()) on conflict do nothing")) {
                run.setObject(1, user);
                if (run.executeUpdate() == 0) {
                    return Reply.fail(REJECTED, requestId, "Already played today");
                }
            }
            return Reply.ok("MOLE_STARTED", requestId);
        } catch (SQLException unavailable) {
            return Reply.fail(REJECTED, requestId, "Database unavailable");
        } finally {
            Db.release(connection);
        }
    }

    // 2단계부터 단계 시작 시간 기록
    Map<String, Object> stageStart(String userText, int stage, String requestId) {
        UUID user = UserId.parse(userText);
        if (user == null) {
            return Reply.fail(REJECTED, requestId, "Invalid user");
        }
        if (stage < 2 || stage > 5) {
            return Reply.fail(REJECTED, requestId, "Invalid stage");
        }
        Connection connection = null;
        try {
            connection = Db.connect();
            try (PreparedStatement update = connection.prepareStatement(
                    "update public.mole_runs set stage_started_at = now() where user_id = ? and play_date = " + TODAY
                    + " and stage = ? and stage_started_at is null and cleared_at is null")) {
                update.setObject(1, user);
                update.setInt(2, stage);
                if (update.executeUpdate() == 0) {
                    return Reply.fail(REJECTED, requestId, "Stage not ready");
                }
                return Reply.ok("MOLE_STAGE_STARTED", requestId);
            }
        } catch (SQLException unavailable) {
            return Reply.fail(REJECTED, requestId, "Database unavailable");
        } finally {
            Db.release(connection);
        }
    }

    // 단계 클리어: 걸린 시간을 검사한 뒤 다음 단계로, 마지막 단계면 보상 지급
    Map<String, Object> stageClear(String userText, int stage, String requestId) {
        UUID user = UserId.parse(userText);
        if (user == null) {
            return Reply.fail(REJECTED, requestId, "Invalid user");
        }
        if (stage < 1 || stage > 5) {
            return Reply.fail(REJECTED, requestId, "Invalid stage");
        }
        Connection connection = null;
        try {
            connection = Db.connect();
            connection.setAutoCommit(false);
            try {
                long elapsedMs;
                try (PreparedStatement lock = connection.prepareStatement(
                        "select stage, extract(epoch from now() - stage_started_at) * 1000 from public.mole_runs "
                        + "where user_id = ? and play_date = " + TODAY + " and cleared_at is null for update")) {
                    lock.setObject(1, user);
                    try (ResultSet row = lock.executeQuery()) {
                        if (!row.next() || row.getInt(1) != stage) {
                            connection.rollback();
                            return Reply.fail(REJECTED, requestId, "Stage not ready");
                        }
                        double elapsed = row.getDouble(2);
                        if (row.wasNull()) {
                            connection.rollback();
                            return Reply.fail(REJECTED, requestId, "Stage not ready");
                        }
                        elapsedMs = Math.round(elapsed);
                    }
                }
                if (elapsedMs < shortestMs(stage)) {
                    connection.rollback();
                    Map<String, Object> refused = Reply.fail(REJECTED, requestId, "Too fast");
                    refused.put("shortestMs", shortestMs(stage));
                    return refused;
                }
                Map<String, Object> result;
                if (stage < 5) {
                    try (PreparedStatement next = connection.prepareStatement(
                            "update public.mole_runs set stage = stage + 1, stage_started_at = null "
                            + "where user_id = ? and play_date = " + TODAY)) {
                        next.setObject(1, user);
                        next.executeUpdate();
                    }
                    connection.commit();
                    result = Reply.ok("MOLE_STAGE_CLEARED", requestId);
                    result.put("nextStage", stage + 1);
                    return result;
                }

                String day;
                try (PreparedStatement done = connection.prepareStatement(
                        "update public.mole_runs set stage = 6, stage_started_at = null, cleared_at = now() "
                        + "where user_id = ? and play_date = " + TODAY + " returning play_date::text")) {
                    done.setObject(1, user);
                    try (ResultSet row = done.executeQuery()) {
                        row.next();
                        day = row.getString(1);
                    }
                }
                boolean unlocked = JdbcPoints.unlock(connection, user, JdbcPoints.MOLE_EMOTICONS);
                boolean paid = !unlocked && JdbcPoints.grant(connection, user, REWARD, "MOLE_CLEAR", day);
                String nickname = null;
                long balance = 0;
                try (PreparedStatement who = connection.prepareStatement(
                        "select p.nickname, coalesce(a.balance, 0) from public.profiles p "
                        + "left join public.point_accounts a on a.user_id = p.id where p.id = ?")) {
                    who.setObject(1, user);
                    try (ResultSet row = who.executeQuery()) {
                        if (row.next()) {
                            nickname = row.getString(1);
                            balance = row.getLong(2);
                        }
                    }
                }
                connection.commit();

                Map<String, Object> event = new HashMap<>();
                event.put("type", "MOLE_CLEARED");
                event.put("player", JdbcBidding.mask(nickname));
                events.send(event);

                result = Reply.ok("MOLE_EVENT_CLEARED", requestId);
                result.put("unlockedEmoticons", unlocked);
                result.put("points", paid ? REWARD : 0);
                result.put("balance", balance);
                return result;
            } catch (SQLException failure) {
                connection.rollback();
                return Reply.fail(REJECTED, requestId, "Result could not be saved");
            }
        } catch (SQLException unavailable) {
            return Reply.fail(REJECTED, requestId, "Database unavailable");
        } finally {
            Db.release(connection);
        }
    }
}
