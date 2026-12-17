package market.eclipse.auction;

import java.sql.Connection;
import java.sql.DriverManager;
import java.sql.SQLException;
import java.util.ArrayList;
import java.util.Properties;

final class Db {
    private static final int MAX_CONNECTIONS = 4;
    private static final long CHECK_AFTER_MS = 30000;
    private static final long WAIT_MS = 10000;

    private static ArrayList<Connection> idleConnections = new ArrayList<>();
    private static ArrayList<Long> idleSince = new ArrayList<>();
    private static int lentCount = 0;

    private Db() {
    }

    static Connection connect() throws SQLException {
        String url = System.getenv("DATABASE_URL");
        String user = System.getenv("DATABASE_USER");
        String password = System.getenv("DATABASE_PASSWORD");
        if (isEmpty(url) || isEmpty(user) || isEmpty(password)) {
            throw new SQLException("Database not configured");
        }

        waitForTurn();
        try {
            Connection connection = takeIdleConnection();
            if (connection == null) {
                connection = open(url, user, password);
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

    static Connection openDedicated() throws SQLException {
        String url = System.getenv("DATABASE_URL");
        String user = System.getenv("DATABASE_USER");
        String password = System.getenv("DATABASE_PASSWORD");
        if (isEmpty(url) || isEmpty(user) || isEmpty(password)) {
            throw new SQLException("Database not configured");
        }
        return open(url, user, password);
    }

    private static boolean isEmpty(String text) {
        return text == null || text.isBlank();
    }

    private static Connection open(String url, String user, String password) throws SQLException {
        Properties properties = new Properties();
        properties.setProperty("user", user);
        properties.setProperty("password", password);
        properties.setProperty("prepareThreshold", "0");
        return DriverManager.getConnection(url, properties);
    }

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

    private static synchronized void giveTurnBack() {
        lentCount--;
        Db.class.notifyAll();
    }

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
