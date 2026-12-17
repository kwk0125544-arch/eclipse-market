package market.eclipse.auction;

import java.sql.Connection;
import java.sql.PreparedStatement;
import java.sql.ResultSet;
import java.sql.SQLException;
import java.sql.Timestamp;
import java.util.ArrayList;
import java.util.HashMap;
import java.util.List;
import java.util.Map;
import java.util.UUID;

// 1:1 채팅방과 메시지를 DB에 저장하는 곳
// 방의 멤버인지 항상 먼저 확인해서, 남의 채팅은 읽거나 쓸 수 없다.
final class JdbcChat {
    private static final String REJECTED = "CHAT_REJECTED";
    private final EventSender events;

    JdbcChat(EventSender events) {
        this.events = events;
    }

    private static UUID userId(String text) {
        return UUID.fromString(text);
    }

    // 상품 문의 채팅방 열기 (이미 있으면 그 방을 돌려준다)
    Map<String, Object> open(long productId, String buyerText, String requestId) {
        if (productId <= 0) {
            return Reply.fail(REJECTED, requestId, "Invalid product");
        }
        UUID buyer;
        try {
            buyer = userId(buyerText);
        } catch (IllegalArgumentException invalid) {
            return Reply.fail(REJECTED, requestId, "Invalid user");
        }
        Connection connection = null;
        try {
            connection = Db.connect();
            connection.setAutoCommit(false);
            try {
                // 같은 상품에 문의 버튼을 두 번 빨리 눌러도 방이 두 개 생기지 않게 상품 번호로 잠근다.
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
                            return Reply.fail(REJECTED, requestId, "Product not chattable");
                        }
                        seller = row.getObject("seller_id", UUID.class);
                    }
                }
                if (buyer.equals(seller)) {
                    connection.rollback();
                    return Reply.fail(REJECTED, requestId, "Own product");
                }
                long roomId = inquiryRoom(connection, productId, seller, buyer);
                connection.commit();
                Map<String, Object> event = new HashMap<>();
                event.put("type", "CHAT_ROOM_CREATED");
                event.put("roomId", roomId);
                event.put("memberIds", List.of(seller.toString()));
                events.send(event);
                Map<String, Object> result = Reply.ok("CHAT_ROOM_OPENED", requestId);
                result.put("roomId", roomId);
                result.put("sellerId", seller.toString());
                return result;
            } catch (SQLException failure) {
                connection.rollback();
                return Reply.fail(REJECTED, requestId, "Room not created");
            }
        } catch (SQLException failure) {
            return Reply.fail(REJECTED, requestId, "Chat database unavailable");
        } finally {
            Db.release(connection);
        }
    }

    // 구매자와 판매자의 문의 방을 찾고, 없으면 만든다. (결제할 때도 쓴다)
    static long inquiryRoom(Connection connection, long productId, UUID seller, UUID buyer) throws SQLException {
        try (PreparedStatement query = connection.prepareStatement(
                "select r.id from public.chat_rooms r join public.chat_room_members m "
                + "on m.room_id=r.id and m.user_id=? where r.product_id=? "
                + "and r.room_type='PRODUCT_INQUIRY' limit 1")) {
            query.setObject(1, buyer);
            query.setLong(2, productId);
            try (ResultSet row = query.executeQuery()) {
                if (row.next()) {
                    return row.getLong(1);
                }
            }
        }
        long roomId;
        try (PreparedStatement insert = connection.prepareStatement(
                "insert into public.chat_rooms(product_id,room_type) values(?,'PRODUCT_INQUIRY') returning id")) {
            insert.setLong(1, productId);
            try (ResultSet row = insert.executeQuery()) {
                row.next();
                roomId = row.getLong(1);
            }
        }
        try (PreparedStatement members = connection.prepareStatement(
                "insert into public.chat_room_members(room_id,user_id) values(?,?),(?,?)")) {
            members.setLong(1, roomId);
            members.setObject(2, seller);
            members.setLong(3, roomId);
            members.setObject(4, buyer);
            members.executeUpdate();
        }
        return roomId;
    }

    // 거래 알림 메시지 남기기 (예: "결제가 완료됐어요")
    // 같은 알림이라도 구매자와 판매자에게 보이는 문장이 달라서 두 개를 저장해 둔다.
    static List<Map<String, Object>> systemNotice(Connection connection, long roomId, UUID seller, UUID buyer,
                                                  String buyerText, String sellerText) throws SQLException {
        Map<String, Object> forBuyer;
        try (PreparedStatement insert = connection.prepareStatement(
                "insert into public.messages(room_id,sender_id,content,seller_content,kind) values(?,?,?,?,'SYSTEM') "
                + "returning id,room_id,sender_id,content,kind,created_at")) {
            insert.setLong(1, roomId);
            insert.setObject(2, buyer);
            insert.setString(3, buyerText);
            insert.setString(4, sellerText);
            try (ResultSet row = insert.executeQuery()) {
                row.next();
                forBuyer = message(row);
            }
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

    // 내가 들어가 있는 채팅방 목록 (상대 닉네임, 마지막 메시지, 안 읽은 수 포함)
    Map<String, Object> list(String userText, String requestId) {
        UUID member;
        try {
            member = userId(userText);
        } catch (IllegalArgumentException invalid) {
            return Reply.fail(REJECTED, requestId, "Invalid user");
        }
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
        Connection connection = null;
        try {
            connection = Db.connect();
            try (PreparedStatement query = connection.prepareStatement(sql)) {
                query.setObject(1, member);
                query.setObject(2, member);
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
                        room.put("unread", row.getLong("unread"));
                        rooms.add(room);
                    }
                }
                Map<String, Object> result = Reply.ok("CHAT_ROOMS", requestId);
                result.put("rooms", rooms);
                return result;
            }
        } catch (SQLException failure) {
            return Reply.fail(REJECTED, requestId, "Chat database unavailable");
        } finally {
            Db.release(connection);
        }
    }

    // 방의 최근 메시지 200개
    Map<String, Object> history(long roomId, String userText, String requestId) {
        UUID member;
        try {
            member = userId(userText);
        } catch (IllegalArgumentException invalid) {
            return Reply.fail(REJECTED, requestId, "Invalid user");
        }
        if (roomId <= 0) {
            return Reply.fail(REJECTED, requestId, "Invalid room");
        }
        Connection connection = null;
        try {
            connection = Db.connect();
            if (!isMember(connection, roomId, member)) {
                return Reply.fail(REJECTED, requestId, "Not a room member");
            }
            List<Map<String, Object>> messages = new ArrayList<>();
            try (PreparedStatement query = connection.prepareStatement(
                    "select * from (select m.id,m.sender_id,case when p.seller_id=? then coalesce(m.seller_content,m.content) "
                    + "else m.content end as content,m.kind,m.created_at from public.messages m "
                    + "join public.chat_rooms r on r.id=m.room_id join public.products p on p.id=r.product_id "
                    + "where m.room_id=? order by m.id desc limit 200) newest order by id asc")) {
                query.setObject(1, member);
                query.setLong(2, roomId);
                try (ResultSet row = query.executeQuery()) {
                    while (row.next()) {
                        messages.add(message(row));
                    }
                }
            }
            Map<String, Object> result = Reply.ok("CHAT_HISTORY", requestId);
            result.put("messages", messages);
            return result;
        } catch (SQLException failure) {
            return Reply.fail(REJECTED, requestId, "Chat database unavailable");
        } finally {
            Db.release(connection);
        }
    }

    // 어디까지 읽었는지 저장 (안 읽은 메시지 빨간 점에 쓰인다)
    Map<String, Object> markRead(long roomId, String userText, long messageId, String requestId) {
        UUID member;
        try {
            member = userId(userText);
        } catch (IllegalArgumentException invalid) {
            return Reply.fail(REJECTED, requestId, "Invalid user");
        }
        if (roomId <= 0 || messageId <= 0) {
            return Reply.fail(REJECTED, requestId, "Invalid message");
        }
        long readId;
        Connection connection = null;
        try {
            connection = Db.connect();
            // 읽은 위치는 뒤로 가지 않고, 그 방의 마지막 메시지 번호를 넘지 않는다.
            try (PreparedStatement update = connection.prepareStatement(
                    "update public.chat_room_members set last_read_id=greatest(last_read_id,least(?,"
                    + "coalesce((select max(id) from public.messages where room_id=?),0))) "
                    + "where room_id=? and user_id=? returning last_read_id")) {
                update.setLong(1, messageId);
                update.setLong(2, roomId);
                update.setLong(3, roomId);
                update.setObject(4, member);
                try (ResultSet row = update.executeQuery()) {
                    if (!row.next()) {
                        return Reply.fail(REJECTED, requestId, "Not a room member");
                    }
                    readId = row.getLong(1);
                }
            }
        } catch (SQLException failure) {
            return Reply.fail(REJECTED, requestId, "Chat database unavailable");
        } finally {
            Db.release(connection);
        }
        Map<String, Object> event = new HashMap<>();
        // 같은 계정으로 켜 둔 다른 화면에서도 빨간 점이 꺼지게 알린다.
        event.put("type", "CHAT_READ");
        event.put("roomId", roomId);
        event.put("messageId", readId);
        event.put("memberIds", List.of(member.toString()));
        events.send(event);
        Map<String, Object> result = Reply.ok("CHAT_READ_SAVED", requestId);
        result.put("messageId", readId);
        return result;
    }

    // 메시지 저장 후 방의 두 사람에게만 이벤트로 보낸다.
    Map<String, Object> send(long roomId, String userText, String content, String requestId) {
        UUID member;
        try {
            member = userId(userText);
        } catch (IllegalArgumentException invalid) {
            return Reply.fail(REJECTED, requestId, "Invalid user");
        }
        if (roomId <= 0 || content == null || content.isBlank() || content.length() > 2000) {
            return Reply.fail(REJECTED, requestId, "Invalid message");
        }
        Connection connection = null;
        try {
            connection = Db.connect();
            connection.setAutoCommit(false);
            try {
                if (!isMember(connection, roomId, member)) {
                    connection.rollback();
                    return Reply.fail(REJECTED, requestId, "Not a room member");
                }
                Map<String, Object> saved;
                try (PreparedStatement insert = connection.prepareStatement(
                        "insert into public.messages(room_id,sender_id,content) values(?,?,?) "
                        + "returning id,room_id,sender_id,content,kind,created_at")) {
                    insert.setLong(1, roomId);
                    insert.setObject(2, member);
                    insert.setString(3, content.trim());
                    try (ResultSet row = insert.executeQuery()) {
                        row.next();
                        saved = message(row);
                    }
                }
                List<String> members = new ArrayList<>();
                try (PreparedStatement query = connection.prepareStatement(
                        "select user_id from public.chat_room_members where room_id=?")) {
                    query.setLong(1, roomId);
                    try (ResultSet row = query.executeQuery()) {
                        while (row.next()) {
                            members.add(row.getString(1));
                        }
                    }
                }
                connection.commit();
                Map<String, Object> event = new HashMap<>();
                event.put("type", "CHAT_MESSAGE");
                event.put("message", saved);
                event.put("memberIds", members);
                events.send(event);
                Map<String, Object> result = Reply.ok("CHAT_MESSAGE_SAVED", requestId);
                result.put("message", saved);
                result.put("memberIds", members);
                return result;
            } catch (SQLException failure) {
                connection.rollback();
                return Reply.fail(REJECTED, requestId, "Message not saved");
            }
        } catch (SQLException failure) {
            return Reply.fail(REJECTED, requestId, "Chat database unavailable");
        } finally {
            Db.release(connection);
        }
    }

    private static boolean isMember(Connection connection, long roomId, UUID user) throws SQLException {
        try (PreparedStatement query = connection.prepareStatement(
                "select 1 from public.chat_room_members where room_id=? and user_id=?")) {
            query.setLong(1, roomId);
            query.setObject(2, user);
            try (ResultSet row = query.executeQuery()) {
                return row.next();
            }
        }
    }

    private static Map<String, Object> message(ResultSet row) throws SQLException {
        Map<String, Object> result = new HashMap<>();
        result.put("id", row.getLong("id"));
        try {
            result.put("room_id", row.getLong("room_id"));
        } catch (SQLException noColumn) {
            // 채팅 기록 조회처럼 room_id 열을 가져오지 않은 경우에는 넣지 않는다.
        }
        result.put("sender_id", row.getString("sender_id"));
        result.put("content", row.getString("content"));
        result.put("kind", row.getString("kind"));
        result.put("created_at", row.getTimestamp("created_at").toInstant().toString());
        return result;
    }
}
