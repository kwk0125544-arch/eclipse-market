package market.eclipse.auction;

import java.lang.reflect.InvocationTargetException;
import java.lang.reflect.Proxy;
import java.sql.Connection;
import java.sql.DriverManager;
import java.sql.SQLException;
import java.util.Properties;
import java.util.concurrent.BlockingDeque;
import java.util.concurrent.LinkedBlockingDeque;
import java.util.concurrent.Semaphore;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicBoolean;

/**
 * Keeps finished database connections and lends them to the next request.
 * Opening a new connection to Supabase takes about 0.1s (network + TLS + login),
 * which used to be paid on every bid, chat message and timer check.
 * The free Supabase database accepts only 15 connections in total (shared by
 * every team member's server), so this server never holds more than 4 here, plus
 * the 2 EventBus keeps for itself: extra requests wait for a free connection
 * instead of being refused.
 */
final class Db {
    private static final int MAX_CONNECTIONS = 4;
    private static final Semaphore FREE = new Semaphore(MAX_CONNECTIONS, true);
    private static final long CHECK_AFTER_MS = 30_000;
    private static final BlockingDeque<Idle> IDLE = new LinkedBlockingDeque<>();

    private record Idle(Connection connection, long since) {}

    private Db() {}

    static Connection connect() throws SQLException {
        String url = System.getenv("DATABASE_URL");
        String user = System.getenv("DATABASE_USER");
        String password = System.getenv("DATABASE_PASSWORD");
        if (url == null || url.isBlank() || user == null || user.isBlank() || password == null || password.isBlank())
            throw new SQLException("Database not configured");

        try {
            if (!FREE.tryAcquire(10, TimeUnit.SECONDS)) throw new SQLException("Database busy");
        } catch (InterruptedException interrupted) {
            Thread.currentThread().interrupt();
            throw new SQLException("Interrupted while waiting for a database connection");
        }
        try {
            return borrow(url, user, password);
        } catch (SQLException | RuntimeException failure) {
            FREE.release();
            throw failure;
        }
    }

    private static Connection borrow(String url, String user, String password) throws SQLException {
        Idle idle;
        while ((idle = IDLE.pollFirst()) != null) {
            Connection connection = idle.connection();
            boolean fresh = System.currentTimeMillis() - idle.since() < CHECK_AFTER_MS;
            if (fresh || connection.isValid(2)) return lend(connection);
            closeQuietly(connection);
        }

        return lend(open(url, user, password));
    }

    private static Connection open(String url, String user, String password) throws SQLException {
        Properties properties = new Properties();
        properties.setProperty("user", user);
        properties.setProperty("password", password);
        // If .env ever points at the transaction pooler (port 6543), server connections
        // are shared between clients, so prepared statements must not stay on them.
        properties.setProperty("prepareThreshold", "0");
        return DriverManager.getConnection(url, properties);
    }

    /** A connection outside the pool, kept open for a long time (used by EventBus to LISTEN). */
    static Connection openDedicated() throws SQLException {
        String url = System.getenv("DATABASE_URL");
        String user = System.getenv("DATABASE_USER");
        String password = System.getenv("DATABASE_PASSWORD");
        if (url == null || url.isBlank() || user == null || user.isBlank() || password == null || password.isBlank())
            throw new SQLException("Database not configured");
        return open(url, user, password);
    }

    /** Wraps the connection so that close() returns it to the pool instead of closing it. */
    private static Connection lend(Connection real) {
        AtomicBoolean returned = new AtomicBoolean(false);
        return (Connection) Proxy.newProxyInstance(Db.class.getClassLoader(), new Class<?>[] { Connection.class },
                (proxy, method, args) -> {
                    String name = method.getName();
                    if (name.equals("close") && method.getParameterCount() == 0) {
                        if (returned.compareAndSet(false, true)) {
                            giveBack(real);
                            FREE.release();
                        }
                        return null;
                    }
                    if (name.equals("isClosed") && method.getParameterCount() == 0) return returned.get() || real.isClosed();
                    if (returned.get()) throw new SQLException("Connection already returned to the pool");
                    try {
                        return method.invoke(real, args);
                    } catch (InvocationTargetException failure) {
                        throw failure.getCause();
                    }
                });
    }

    private static void giveBack(Connection connection) {
        try {
            if (connection.isClosed()) return;
            if (!connection.getAutoCommit()) {
                connection.rollback(); // Undo anything a failed request left open.
                connection.setAutoCommit(true);
            }
            if (IDLE.size() < MAX_CONNECTIONS) {
                IDLE.offerFirst(new Idle(connection, System.currentTimeMillis()));
                return;
            }
        } catch (SQLException broken) {
            // Fall through and close the broken connection.
        }
        closeQuietly(connection);
    }

    private static void closeQuietly(Connection connection) {
        try { connection.close(); } catch (SQLException ignored) { /* Already unusable. */ }
    }
}
