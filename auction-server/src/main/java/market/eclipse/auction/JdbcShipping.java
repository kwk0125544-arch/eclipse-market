package market.eclipse.auction;

import java.sql.Connection;
import java.sql.PreparedStatement;
import java.sql.ResultSet;
import java.sql.SQLException;
import java.util.HashMap;
import java.util.List;
import java.util.Map;
import java.util.UUID;

// 배송지 저장 (결제한 구매자만, 거래가 끝나기 전까지 고칠 수 있다)
final class JdbcShipping {
    private static final String REJECTED = "SHIPPING_REJECTED";

    // 배송지 한 건. 앞뒤 공백을 지우고, 전화번호의 '-'와 띄어쓰기를 뺀 값으로 저장한다.
    static class Address {
        String recipient;
        String phone;
        String postcode;
        String address;
        String detail;
        String request;

        Address(String recipient, String phone, String postcode, String address, String detail, String request) {
            this.recipient = clean(recipient);
            this.phone = clean(phone).replaceAll("[\\s-]", "");
            this.postcode = clean(postcode);
            this.address = clean(address);
            this.detail = clean(detail);
            this.request = clean(request);
        }

        boolean sameAs(Address other) {
            if (other == null) {
                return false;
            }
            return recipient.equals(other.recipient) && phone.equals(other.phone)
                    && postcode.equals(other.postcode) && address.equals(other.address)
                    && detail.equals(other.detail) && request.equals(other.request);
        }

        private static String clean(String text) {
            return text == null ? "" : text.strip();
        }

        // 받는 분, 전화번호(0으로 시작 9~12자리), 우편번호 5자리, 주소 길이 검사
        boolean valid() {
            return !recipient.isEmpty() && recipient.length() <= 40 && phone.matches("0[0-9]{8,11}")
                    && postcode.matches("[0-9]{5}") && !address.isEmpty() && address.length() <= 200
                    && detail.length() <= 100 && request.length() <= 100;
        }

        Map<String, Object> toMap() {
            return Map.of("recipient", recipient, "phone", phone, "postcode", postcode,
                    "address", address, "detail", detail, "request", request);
        }
    }

    private final EventSender events;

    JdbcShipping(EventSender events) {
        this.events = events;
    }

    private static Map<String, Object> saved(String requestId, String result) {
        Map<String, Object> saved = Reply.ok("SHIPPING_SAVED", requestId);
        saved.put("result", result);
        return saved;
    }

    static Address find(Connection connection, long transactionId) throws SQLException {
        try (PreparedStatement query = connection.prepareStatement(
                "select recipient, phone, postcode, address, detail, request from public.shipping_addresses "
                + "where transaction_id = ?")) {
            query.setLong(1, transactionId);
            try (ResultSet row = query.executeQuery()) {
                return row.next() ? new Address(row.getString(1), row.getString(2), row.getString(3),
                        row.getString(4), row.getString(5), row.getString(6)) : null;
            }
        }
    }

    // 배송지가 바뀐 경우에만 저장하고 판매자에게 알린다.
    Map<String, Object> save(String buyerText, long productId, Address address, String requestId) {
        UUID buyer;
        try {
            buyer = UUID.fromString(buyerText);
        } catch (IllegalArgumentException | NullPointerException invalid) {
            return Reply.fail(REJECTED, requestId, "Invalid user");
        }
        if (!address.valid()) {
            return Reply.fail(REJECTED, requestId, "Invalid address");
        }

        Connection connection = null;
        try {
            connection = Db.connect();
            connection.setAutoCommit(false);
            try {
                long transactionId;
                UUID seller;
                String status;
                try (PreparedStatement lock = connection.prepareStatement(
                        "select id, buyer_id, seller_id, status from public.transactions where product_id = ? for update")) {
                    lock.setLong(1, productId);
                    try (ResultSet row = lock.executeQuery()) {
                        if (!row.next()) {
                            connection.rollback();
                            return Reply.fail(REJECTED, requestId, "No trade");
                        }
                        if (!buyer.equals(row.getObject(2, UUID.class))) {
                            connection.rollback();
                            return Reply.fail(REJECTED, requestId, "Not the buyer");
                        }
                        transactionId = row.getLong(1);
                        seller = row.getObject(3, UUID.class);
                        status = row.getString(4);
                    }
                }
                if (!"MATCHED".equals(status) && !"IN_PROGRESS".equals(status)) {
                    connection.rollback();
                    return Reply.fail(REJECTED, requestId, "Trade closed");
                }
                boolean paid;
                long roomId;
                try (PreparedStatement query = connection.prepareStatement(
                        "select exists(select 1 from public.payments where transaction_id = ?), "
                        + "(select id from public.chat_rooms where transaction_id = ? order by id limit 1)")) {
                    query.setLong(1, transactionId);
                    query.setLong(2, transactionId);
                    try (ResultSet row = query.executeQuery()) {
                        row.next();
                        paid = row.getBoolean(1);
                        roomId = row.getLong(2);
                        if (row.wasNull()) {
                            throw new SQLException("Trade room missing");
                        }
                    }
                }
                if (!paid) {
                    connection.rollback();
                    return Reply.fail(REJECTED, requestId, "Address before payment");
                }

                Address before = find(connection, transactionId);
                if (address.sameAs(before)) {
                    connection.rollback();
                    return saved(requestId, "SAME");
                }
                try (PreparedStatement upsert = connection.prepareStatement(
                        "insert into public.shipping_addresses(transaction_id, recipient, phone, postcode, address, detail, request) "
                        + "values (?, ?, ?, ?, ?, ?, ?) on conflict (transaction_id) do update set recipient = excluded.recipient, "
                        + "phone = excluded.phone, postcode = excluded.postcode, address = excluded.address, "
                        + "detail = excluded.detail, request = excluded.request, updated_at = now()")) {
                    upsert.setLong(1, transactionId);
                    upsert.setString(2, address.recipient);
                    upsert.setString(3, address.phone);
                    upsert.setString(4, address.postcode);
                    upsert.setString(5, address.address);
                    upsert.setString(6, address.detail);
                    upsert.setString(7, address.request);
                    upsert.executeUpdate();
                }
                boolean first = before == null;
                List<String> members = List.of(seller.toString(), buyer.toString());
                List<Map<String, Object>> notices = JdbcChat.systemNotice(connection, roomId, seller, buyer,
                        (first ? "📦 배송지를 입력했어요." : "✏️ 배송지를 수정했어요.")
                                + "\n물건을 받은 뒤 위쪽의 '거래 완료'를 눌러 주세요.",
                        first ? "📦 구매자가 배송지를 입력했어요.\n위쪽의 '배송지 보기'에서 확인하고 상품을 보내 주세요."
                                : "✏️ 구매자가 배송지를 수정했어요.\n상품을 보내기 전에 위쪽의 '배송지 보기'에서 바뀐 배송지를 다시 확인해 주세요.");
                connection.commit();

                for (Map<String, Object> event : notices) {

                    events.send(event);

                }
                Map<String, Object> trade = new HashMap<>();
                trade.put("type", "TRADE_UPDATED");
                trade.put("productId", productId);
                trade.put("memberIds", members);
                events.send(trade);
                JdbcNotifications.aboutProduct(seller, first ? "SHIPPING" : "SHIPPING_EDITED", productId,
                        first ? "{title} 구매자가 배송지를 입력했어요. 채팅방에서 확인해 주세요."
                                : "{title} 구매자가 배송지를 수정했어요. 상품을 보내기 전에 바뀐 배송지를 다시 확인해 주세요.",
                        "#/chat/server-room-" + roomId);
                return saved(requestId, first ? "ENTERED" : "EDITED");
            } catch (SQLException failure) {
                connection.rollback();
                return Reply.fail(REJECTED, requestId, "Address could not be saved");
            }
        } catch (SQLException unavailable) {
            return Reply.fail(REJECTED, requestId, "Database unavailable");
        } finally {
            Db.release(connection);
        }
    }
}
