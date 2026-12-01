package market.eclipse.auction;

import java.sql.*;
import java.util.*;

/** Persists private conversations; the web server authenticates users before forwarding commands. */
final class JdbcChat {
    private final java.util.function.Consumer<Map<String, Object>> events;

    JdbcChat(java.util.function.Consumer<Map<String, Object>> events) {
        this.events = events;
    }

    private final String url = System.getenv("DATABASE_URL");
    private final String user = System.getenv("DATABASE_USER");
    private final String password = System.getenv("DATABASE_PASSWORD");

    private Connection connect() throws SQLException {
        if (url == null || url.isBlank() || user == null || user.isBlank() || password == null || password.isBlank())
            throw new SQLException("Database not configured");
        return Db.connect();
    }

    private static UUID userId(String text) {
        return UUID.fromString(text);
    }

    private static Map<String, Object> reply(String type, String requestId) {
        Map<String, Object> result = new HashMap<>();
        result.put("type", type);
        result.put("requestId", requestId);
        return result;
    }

    private static Map<String, Object> error(String requestId, String message) {
        Map<String, Object> result = reply("CHAT_REJECTED", requestId);
        result.put("message", message);
        return result;
    }

    Map<String, Object> open(long productId, String buyerText, String requestId) {
        if (productId <= 0) return error(requestId, "Invalid product");
        UUID buyer;
        try { buyer = userId(buyerText); }
        catch (IllegalArgumentException invalid) { return error(requestId, "Invalid user"); }
        try (Connection connection = connect()) {
            connection.setAutoCommit(false);
            try {
                try (PreparedStatement lock = connection.prepareStatement("select pg_advisory_xact_lock(?)")) {
                    lock.setLong(1, productId);
                    lock.execute();
                }
                UUID seller;
                try (PreparedStatement query = connection.prepareStatement(
                        "select seller_id,sale_type,status from public.products where id=?")) {
                    query.setLong(1, productId);
                    try (ResultSet row = query.executeQuery()) {
                        if (!row.next() || !"FIXED_PRICE".equals(row.getString("sale_type"))
                                || !"OPEN".equals(row.getString("status"))) {
                            connection.rollback();
                            return error(requestId, "채팅할 수 없는 상품입니다.");
                        }
                        seller = row.getObject("seller_id", UUID.class);
                    }
                }
                if (buyer.equals(seller)) {
                    connection.rollback();
                    return error(requestId, "내 상품에는 채팅을 시작할 수 없습니다.");
                }
                long roomId = inquiryRoom(connection, productId, seller, buyer);
                connection.commit();
                Map<String, Object> event = new HashMap<>();
                event.put("type", "CHAT_ROOM_CREATED");
                event.put("roomId", roomId);
                event.put("memberIds", List.of(seller.toString()));
                events.accept(event); // The seller's chat list updates on whichever server they use.
                Map<String, Object> result = reply("CHAT_ROOM_OPENED", requestId);
                result.put("roomId", roomId);
                result.put("sellerId", seller.toString());
                return result;
            } catch (SQLException failure) {
                connection.rollback();
                return error(requestId, "채팅방을 만들 수 없습니다.");
            }
        } catch (SQLException failure) { return error(requestId, "Chat database unavailable"); }
    }

    /** The buyer's inquiry room, created if needed. The caller holds pg_advisory_xact_lock(productId). */
    static long inquiryRoom(Connection connection, long productId, UUID seller, UUID buyer) throws SQLException {
        try (PreparedStatement query = connection.prepareStatement(
                "select r.id from public.chat_rooms r join public.chat_room_members m "
                + "on m.room_id=r.id and m.user_id=? where r.product_id=? "
                + "and r.room_type='PRODUCT_INQUIRY' limit 1")) {
            query.setObject(1, buyer);
            query.setLong(2, productId);
            try (ResultSet row = query.executeQuery()) { if (row.next()) return row.getLong(1); }
        }
        long roomId;
        try (PreparedStatement insert = connection.prepareStatement(
                "insert into public.chat_rooms(product_id,room_type) values(?,'PRODUCT_INQUIRY') returning id")) {
            insert.setLong(1, productId);
            try (ResultSet row = insert.executeQuery()) { row.next(); roomId = row.getLong(1); }
        }
        try (PreparedStatement members = connection.prepareStatement(
                "insert into public.chat_room_members(room_id,user_id) values(?,?),(?,?)")) {
            members.setLong(1, roomId); members.setObject(2, seller);
            members.setLong(3, roomId); members.setObject(4, buyer);
            members.executeUpdate();
        }
        return roomId;
    }

    /**
     * Saves one trade notice in the caller's transaction, worded for each person, and returns the two
     * events to send after the commit. Each event goes to one person and holds only their own text.
     * People can only send TEXT, so a notice cannot be faked.
     */
    static List<Map<String, Object>> systemNotice(Connection connection, long roomId, UUID seller, UUID buyer,
                                                  String buyerText, String sellerText) throws SQLException {
        Map<String, Object> forBuyer;
        try (PreparedStatement insert = connection.prepareStatement(
                "insert into public.messages(room_id,sender_id,content,seller_content,kind) values(?,?,?,?,'SYSTEM') "
                + "returning id,room_id,sender_id,content,kind,created_at")) {
            insert.setLong(1, roomId); insert.setObject(2, buyer);
            insert.setString(3, buyerText); insert.setString(4, sellerText);
            try (ResultSet row = insert.executeQuery()) { row.next(); forBuyer = message(row); }
        }
        Map<String, Object> forSeller = new HashMap<>(forBuyer);
        forSeller.put("content", sellerText);
        return List.of(noticeEvent(forBuyer, buyer), noticeEvent(forSeller, seller));
    }

    private static Map<String, Object> noticeEvent(Map<String, Object> message, UUID reader) {
        Map<String, Object> event = new HashMap<>();
        event.put("type", "CHAT_MESSAGE");
        event.put("message", message);
        event.put("memberIds", List.of(reader.toString()));
        return event;
    }

    Map<String, Object> list(String userText, String requestId) {
        UUID member;
        try { member = userId(userText); }
        catch (IllegalArgumentException invalid) { return error(requestId, "Invalid user"); }
        String sql = "select r.id,r.product_id,r.room_type,p.title,p.price,p.image_path,p.status as product_status,"
                + "r.transaction_id is not null as has_trade,"
                + "other.user_id as other_id,coalesce(profile.nickname,'사용자') as other_name,"
                + "last.content as last_message,last.created_at as last_time,coalesce(last.id,0) as last_message_id,"
                + "(select count(*) from public.messages u where u.room_id=r.id and u.id>mine.last_read_id "
                + "and u.sender_id<>mine.user_id) as unread "
                + "from public.chat_room_members mine "
                + "join public.chat_rooms r on r.id=mine.room_id "
                + "join public.products p on p.id=r.product_id "
                + "join public.chat_room_members other on other.room_id=r.id and other.user_id<>? "
                + "left join public.profiles profile on profile.id=other.user_id "
                + "left join lateral (select id,case when p.seller_id=mine.user_id then coalesce(seller_content,content) "
                + "else content end as content,created_at from public.messages "
                + "where room_id=r.id order by id desc limit 1) last on true "
                + "where mine.user_id=? order by coalesce(last.created_at,r.created_at) desc";
        try (Connection connection = connect(); PreparedStatement query = connection.prepareStatement(sql)) {
            query.setObject(1, member); query.setObject(2, member);
            List<Map<String, Object>> rooms = new ArrayList<>();
            try (ResultSet row = query.executeQuery()) {
                while (row.next()) {
                    Map<String, Object> room = new HashMap<>();
                    room.put("id", row.getLong("id"));
                    room.put("product_id", row.getLong("product_id"));
                    room.put("room_type", row.getString("room_type"));
                    room.put("product_status", row.getString("product_status"));
                    room.put("has_trade", row.getBoolean("has_trade"));
                    room.put("title", row.getString("title"));
                    room.put("price", row.getLong("price"));
                    room.put("image_path", row.getString("image_path"));
                    room.put("other_id", row.getString("other_id"));
                    room.put("other_name", row.getString("other_name"));
                    room.put("last_message", row.getString("last_message"));
                    Timestamp last = row.getTimestamp("last_time");
                    room.put("last_time", last == null ? null : last.toInstant().toString());
                    room.put("last_message_id", row.getLong("last_message_id"));
                    room.put("unread", row.getLong("unread")); // Only the other person's messages count.
                    rooms.add(room);
                }
            }
            Map<String, Object> result = reply("CHAT_ROOMS", requestId);
            result.put("rooms", rooms);
            return result;
        } catch (SQLException failure) { return error(requestId, "Chat database unavailable"); }
    }

    Map<String, Object> history(long roomId, String userText, String requestId) {
        UUID member;
        try { member = userId(userText); }
        catch (IllegalArgumentException invalid) { return error(requestId, "Invalid user"); }
        if (roomId <= 0) return error(requestId, "Invalid room");
        try (Connection connection = connect()) {
            if (!isMember(connection, roomId, member)) return error(requestId, "Not a room member");
            List<Map<String, Object>> messages = new ArrayList<>();
            try (PreparedStatement query = connection.prepareStatement(
                    // The newest 200, shown oldest first.
                    "select * from (select m.id,m.sender_id,case when p.seller_id=? then coalesce(m.seller_content,m.content) "
                    + "else m.content end as content,m.kind,m.created_at from public.messages m "
                    + "join public.chat_rooms r on r.id=m.room_id join public.products p on p.id=r.product_id "
                    + "where m.room_id=? order by m.id desc limit 200) newest order by id asc")) {
                query.setObject(1, member);
                query.setLong(2, roomId);
                try (ResultSet row = query.executeQuery()) {
                    while (row.next()) messages.add(message(row));
                }
            }
            Map<String, Object> result = reply("CHAT_HISTORY", requestId);
            result.put("messages", messages);
            return result;
        } catch (SQLException failure) { return error(requestId, "Chat database unavailable"); }
    }

    /** Saves how far this person has read. It never moves back, or past the newest message of the room. */
    Map<String, Object> markRead(long roomId, String userText, long messageId, String requestId) {
        UUID member;
        try { member = userId(userText); }
        catch (IllegalArgumentException invalid) { return error(requestId, "Invalid user"); }
        if (roomId <= 0 || messageId <= 0) return error(requestId, "Invalid message");
        long readId;
        try (Connection connection = connect(); PreparedStatement update = connection.prepareStatement(
                "update public.chat_room_members set last_read_id=greatest(last_read_id,least(?,"
                + "coalesce((select max(id) from public.messages where room_id=?),0))) "
                + "where room_id=? and user_id=? returning last_read_id")) {
            update.setLong(1, messageId); update.setLong(2, roomId);
            update.setLong(3, roomId); update.setObject(4, member);
            try (ResultSet row = update.executeQuery()) {
                if (!row.next()) return error(requestId, "Not a room member");
                readId = row.getLong(1);
            }
        } catch (SQLException failure) { return error(requestId, "Chat database unavailable"); }
        Map<String, Object> event = new HashMap<>();
        event.put("type", "CHAT_READ");
        event.put("roomId", roomId);
        event.put("messageId", readId);
        event.put("memberIds", List.of(member.toString())); // Their other screens turn the dot off too.
        events.accept(event);
        Map<String, Object> result = reply("CHAT_READ_SAVED", requestId);
        result.put("messageId", readId);
        return result;
    }

    Map<String, Object> send(long roomId, String userText, String content, String requestId) {
        UUID member;
        try { member = userId(userText); }
        catch (IllegalArgumentException invalid) { return error(requestId, "Invalid user"); }
        if (roomId <= 0 || content == null || content.isBlank() || content.length() > 2000)
            return error(requestId, "Invalid message");
        try (Connection connection = connect()) {
            connection.setAutoCommit(false);
            try {
                if (!isMember(connection, roomId, member)) {
                    connection.rollback();
                    return error(requestId, "Not a room member");
                }
                Map<String, Object> saved;
                try (PreparedStatement insert = connection.prepareStatement(
                        "insert into public.messages(room_id,sender_id,content) values(?,?,?) "
                        + "returning id,room_id,sender_id,content,kind,created_at")) {
                    insert.setLong(1, roomId); insert.setObject(2, member); insert.setString(3, content.trim());
                    try (ResultSet row = insert.executeQuery()) { row.next(); saved = message(row); }
                }
                List<String> members = new ArrayList<>();
                try (PreparedStatement query = connection.prepareStatement(
                        "select user_id from public.chat_room_members where room_id=?")) {
                    query.setLong(1, roomId);
                    try (ResultSet row = query.executeQuery()) {
                        while (row.next()) members.add(row.getString(1));
                    }
                }
                connection.commit();
                Map<String, Object> event = new HashMap<>();
                event.put("type", "CHAT_MESSAGE");
                event.put("message", saved);
                event.put("memberIds", members);
                events.accept(event); // Both people see it, even on different computers.
                Map<String, Object> result = reply("CHAT_MESSAGE_SAVED", requestId);
                result.put("message", saved);
                result.put("memberIds", members);
                return result;
            } catch (SQLException failure) {
                connection.rollback();
                return error(requestId, "메시지를 저장할 수 없습니다.");
            }
        } catch (SQLException failure) { return error(requestId, "Chat database unavailable"); }
    }

    private static boolean isMember(Connection connection, long roomId, UUID user) throws SQLException {
        try (PreparedStatement query = connection.prepareStatement(
                "select 1 from public.chat_room_members where room_id=? and user_id=?")) {
            query.setLong(1, roomId); query.setObject(2, user);
            try (ResultSet row = query.executeQuery()) { return row.next(); }
        }
    }

    private static Map<String, Object> message(ResultSet row) throws SQLException {
        Map<String, Object> result = new HashMap<>();
        result.put("id", row.getLong("id"));
        try { result.put("room_id", row.getLong("room_id")); }
        catch (SQLException ignored) { /* History already identifies its room. */ }
        result.put("sender_id", row.getString("sender_id"));
        result.put("content", row.getString("content"));
        result.put("kind", row.getString("kind"));
        result.put("created_at", row.getTimestamp("created_at").toInstant().toString());
        return result;
    }
}
