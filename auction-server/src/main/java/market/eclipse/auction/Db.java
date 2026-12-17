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
        properties.setProperty("prepareThreshold", "0");
        return DriverManager.getConnection(url, properties);
    }

    static Connection openDedicated() throws SQLException {
        String url = System.getenv("DATABASE_URL");
        String user = System.getenv("DATABASE_USER");
        String password = System.getenv("DATABASE_PASSWORD");
        if (url == null || url.isBlank() || user == null || user.isBlank() || password == null || password.isBlank())
            throw new SQLException("Database not configured");
        return open(url, user, password);
    }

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
                connection.rollback();
                connection.setAutoCommit(true);
            }
            if (IDLE.size() < MAX_CONNECTIONS) {
                IDLE.offerFirst(new Idle(connection, System.currentTimeMillis()));
                return;
            }
        } catch (SQLException broken) {
        }
        closeQuietly(connection);
    }

    private static void closeQuietly(Connection connection) {
        try { connection.close(); } catch (SQLException ignored) { }
    }
}
