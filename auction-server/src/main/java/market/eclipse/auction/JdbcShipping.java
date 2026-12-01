package market.eclipse.auction;

import java.sql.Connection;
import java.sql.PreparedStatement;
import java.sql.ResultSet;
import java.sql.SQLException;
import java.util.HashMap;
import java.util.List;
import java.util.Map;
import java.util.UUID;
import java.util.function.Consumer;

/**
 * 배송지. After paying, the buyer enters where to send the item and may change it until 거래 완료.
 *
 * The address is personal data. It is returned only by TRADE_INFO, to the buyer and the seller of
 * the trade, and only until 거래 완료. The chat notice, notification and events say that it was
 * entered or changed, never what it is, and database errors are not logged because they can
 * contain the row.
 */
final class JdbcShipping {
    /** What the buyer typed. Phone and postcode keep only their digits. */
    record Address(String recipient, String phone, String postcode, String address, String detail, String request) {
        Address {
            recipient = clean(recipient);
            phone = clean(phone).replaceAll("[\\s-]", "");
            postcode = clean(postcode);
            address = clean(address);
            detail = clean(detail);
            request = clean(request);
        }

        private static String clean(String text) {
            return text == null ? "" : text.strip();
        }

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

    private final Consumer<Map<String, Object>> events;

    JdbcShipping(Consumer<Map<String, Object>> events) {
        this.events = events;
    }

    private static Map<String, Object> reply(String type, String requestId) {
        Map<String, Object> result = new HashMap<>();
        result.put("type", type);
        result.put("requestId", requestId);
        return result;
    }

    private static Map<String, Object> reject(String requestId, String message) {
        Map<String, Object> result = reply("SHIPPING_REJECTED", requestId);
        result.put("message", message);
        return result;
    }

    /** result: ENTERED or EDITED (the seller was told), or SAME (nothing changed, so nobody was). */
    private static Map<String, Object> saved(String requestId, String result) {
        Map<String, Object> saved = reply("SHIPPING_SAVED", requestId);
        saved.put("result", result);
        return saved;
    }

    /** The saved address of a trade, or null. The caller has checked that the reader may see it. */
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

    /**
     * Saves the address of a paid trade. The trade row is locked (like payment and 거래 완료), so the
     * address cannot change after 거래 완료. Saving the same address again does not send another notice.
     */
    Map<String, Object> save(String buyerText, long productId, Address address, String requestId) {
        UUID buyer;
        try { buyer = UUID.fromString(buyerText); }
        catch (IllegalArgumentException | NullPointerException invalid) { return reject(requestId, "Invalid user"); }
        if (!address.valid()) return reject(requestId, "Invalid address");

        try (Connection connection = Db.connect()) {
            connection.setAutoCommit(false);
            try {
                long transactionId;
                UUID seller;
                String status;
                try (PreparedStatement lock = connection.prepareStatement(
                        "select id, buyer_id, seller_id, status from public.transactions where product_id = ? for update")) {
                    lock.setLong(1, productId);
                    try (ResultSet row = lock.executeQuery()) {
                        if (!row.next()) { connection.rollback(); return reject(requestId, "No trade"); }
                        if (!buyer.equals(row.getObject(2, UUID.class))) { connection.rollback(); return reject(requestId, "Not the buyer"); }
                        transactionId = row.getLong(1);
                        seller = row.getObject(3, UUID.class);
                        status = row.getString(4);
                    }
                }
                if (!"MATCHED".equals(status) && !"IN_PROGRESS".equals(status)) {
                    connection.rollback();
                    return reject(requestId, "Trade closed");
                }
                boolean paid;
                long roomId;
                // A new statement after the lock, so it sees a payment that just finished.
                try (PreparedStatement query = connection.prepareStatement(
                        "select exists(select 1 from public.payments where transaction_id = ?), "
                        + "(select id from public.chat_rooms where transaction_id = ? order by id limit 1)")) {
                    query.setLong(1, transactionId); query.setLong(2, transactionId);
                    try (ResultSet row = query.executeQuery()) {
                        row.next();
                        paid = row.getBoolean(1);
                        roomId = row.getLong(2);
                        if (row.wasNull()) throw new SQLException("Trade room missing");
                    }
                }
                if (!paid) { connection.rollback(); return reject(requestId, "Address before payment"); }

                Address before = find(connection, transactionId);
                if (address.equals(before)) { connection.rollback(); return saved(requestId, "SAME"); }
                try (PreparedStatement upsert = connection.prepareStatement(
                        "insert into public.shipping_addresses(transaction_id, recipient, phone, postcode, address, detail, request) "
                        + "values (?, ?, ?, ?, ?, ?, ?) on conflict (transaction_id) do update set recipient = excluded.recipient, "
                        + "phone = excluded.phone, postcode = excluded.postcode, address = excluded.address, "
                        + "detail = excluded.detail, request = excluded.request, updated_at = now()")) {
                    upsert.setLong(1, transactionId);
                    upsert.setString(2, address.recipient()); upsert.setString(3, address.phone());
                    upsert.setString(4, address.postcode()); upsert.setString(5, address.address());
                    upsert.setString(6, address.detail()); upsert.setString(7, address.request());
                    upsert.executeUpdate();
                }
                boolean first = before == null; // Entering and editing send different messages and notifications.
                List<String> members = List.of(seller.toString(), buyer.toString());
                List<Map<String, Object>> notices = JdbcChat.systemNotice(connection, roomId, seller, buyer,
                        (first ? "📦 배송지를 입력했어요." : "✏️ 배송지를 수정했어요.")
                                + "\n물건을 받은 뒤 위쪽의 '거래 완료'를 눌러 주세요.",
                        first ? "📦 구매자가 배송지를 입력했어요.\n위쪽의 '배송지 보기'에서 확인하고 상품을 보내 주세요."
                                : "✏️ 구매자가 배송지를 수정했어요.\n상품을 보내기 전에 위쪽의 '배송지 보기'에서 바뀐 배송지를 다시 확인해 주세요.");
                connection.commit();

                notices.forEach(events);
                Map<String, Object> trade = new HashMap<>();
                trade.put("type", "TRADE_UPDATED");
                trade.put("productId", productId);
                trade.put("memberIds", members);
                events.accept(trade);
                JdbcNotifications.aboutProduct(seller, first ? "SHIPPING" : "SHIPPING_EDITED", productId,
                        first ? "{title} 구매자가 배송지를 입력했어요. 채팅방에서 확인해 주세요."
                                : "{title} 구매자가 배송지를 수정했어요. 상품을 보내기 전에 바뀐 배송지를 다시 확인해 주세요.",
                        "#/chat/server-room-" + roomId);
                return saved(requestId, first ? "ENTERED" : "EDITED");
            } catch (SQLException failure) {
                connection.rollback();
                return reject(requestId, "Address could not be saved");
            }
        } catch (SQLException unavailable) {
            return reject(requestId, "Database unavailable");
        }
    }
}
