package market.eclipse.auction;

import java.sql.Connection;
import java.sql.DriverManager;
import java.sql.SQLException;
import java.util.ArrayList;
import java.util.Properties;

// DB 연결을 빌려주고 돌려받는 곳 (연결 풀)
// 연결을 매번 새로 만들면 느리므로 다 쓴 연결은 닫지 않고 모아 두었다가 다시 빌려준다.
// 동시에 빌려줄 수 있는 연결은 최대 MAX_CONNECTIONS개이다.
final class Db {
    private static final int MAX_CONNECTIONS = 4;
    private static final long CHECK_AFTER_MS = 30000; // 30초 넘게 쉰 연결은 쓰기 전에 살아 있는지 확인
    private static final long WAIT_MS = 10000; // 연결이 모자랄 때 최대 10초까지 기다림
    private static final String URL = System.getenv("DATABASE_URL");
    private static final String USER = System.getenv("DATABASE_USER");
    private static final String PASSWORD = System.getenv("DATABASE_PASSWORD");

    private static ArrayList<Connection> idleConnections = new ArrayList<>();
    private static ArrayList<Long> idleSince = new ArrayList<>();
    private static int lentCount = 0; // 지금 빌려준 연결 수

    private Db() {
    }

    // .env에 DB 주소, 아이디, 비밀번호가 모두 있는지
    static boolean configured() {
        return !isEmpty(URL) && !isEmpty(USER) && !isEmpty(PASSWORD);
    }

    static Connection connect() throws SQLException {
        if (!configured()) {
            throw new SQLException("Database not configured");
        }

        waitForTurn();
        try {
            Connection connection = takeIdleConnection();
            if (connection == null) {
                connection = open();
            }
            return connection;
        } catch (SQLException failure) {
            giveTurnBack();
            throw failure;
        } catch (RuntimeException failure) {
            giveTurnBack();
            throw failure;
        }
    }

    // 다 쓴 연결 돌려받기. 트랜잭션이 남아 있으면 되돌린 뒤 보관한다.
    static void release(Connection connection) {
        if (connection == null) {
            return;
        }
        boolean kept = false;
        try {
            if (connection.isClosed()) {
                kept = true;
            } else {
                if (!connection.getAutoCommit()) {
                    connection.rollback();
                    connection.setAutoCommit(true);
                }
                kept = keepIdle(connection);
            }
        } catch (SQLException broken) {
            kept = false;
        }
        if (!kept) {
            closeQuietly(connection);
        }
        giveTurnBack();
    }

    // 풀과 따로 쓰는 전용 연결 (이벤트 채널처럼 계속 붙잡고 있는 용도)
    static Connection openDedicated() throws SQLException {
        if (!configured()) {
            throw new SQLException("Database not configured");
        }
        return open();
    }

    private static boolean isEmpty(String text) {
        return text == null || text.isBlank();
    }

    private static Connection open() throws SQLException {
        Properties properties = new Properties();
        properties.setProperty("user", USER);
        properties.setProperty("password", PASSWORD);
        properties.setProperty("prepareThreshold", "0"); // Supabase 연결 중계기(pooler)에서 오류가 나지 않게 하는 설정
        return DriverManager.getConnection(URL, properties);
    }

    // 빌려줄 연결이 없으면 다른 스레드가 돌려줄 때까지 wait()로 기다린다.
    private static synchronized void waitForTurn() throws SQLException {
        long deadline = System.currentTimeMillis() + WAIT_MS;
        while (lentCount >= MAX_CONNECTIONS) {
            long left = deadline - System.currentTimeMillis();
            if (left <= 0) {
                throw new SQLException("Database busy");
            }
            try {
                Db.class.wait(left);
            } catch (InterruptedException interrupted) {
                Thread.currentThread().interrupt();
                throw new SQLException("Interrupted while waiting for a database connection");
            }
        }
        lentCount++;
    }

    // 기다리는 스레드를 깨운다.
    private static synchronized void giveTurnBack() {
        lentCount--;
        Db.class.notifyAll();
    }

    // 보관 중인 연결을 하나 꺼낸다. 오래 쉰 연결이 끊겨 있으면 버리고 다음 것을 본다.
    private static Connection takeIdleConnection() throws SQLException {
        while (true) {
            Connection connection;
            long since;
            synchronized (Db.class) {
                if (idleConnections.isEmpty()) {
                    return null;
                }
                connection = idleConnections.remove(0);
                since = idleSince.remove(0);
            }
            boolean fresh = System.currentTimeMillis() - since < CHECK_AFTER_MS;
            if (fresh || connection.isValid(2)) {
                return connection;
            }
            closeQuietly(connection);
        }
    }

    private static synchronized boolean keepIdle(Connection connection) {
        if (idleConnections.size() >= MAX_CONNECTIONS) {
            return false;
        }
        idleConnections.add(0, connection);
        idleSince.add(0, System.currentTimeMillis());
        return true;
    }

    private static void closeQuietly(Connection connection) {
        try {
            connection.close();
        } catch (SQLException ignored) {
        }
    }
}
