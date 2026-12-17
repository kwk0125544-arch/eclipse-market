package market.eclipse.auction;

import com.fasterxml.jackson.databind.JsonNode;
import java.util.ArrayList;
import java.util.HashMap;
import java.util.Iterator;
import java.util.List;
import java.util.Map;

// 요청 하나를 type에 따라 알맞은 기능 객체(Jdbc...)로 넘기는 클래스
final class Commands {
    // 기능별로 DB 작업을 맡는 객체들. 이벤트가 생기면 서버의 EVENTS로 알린다.
    private static final JdbcBidding BIDDING = new JdbcBidding(AuctionServerApplication.EVENTS);
    private static final JdbcChat CHAT = new JdbcChat(AuctionServerApplication.EVENTS);
    static final JdbcTrades TRADES = new JdbcTrades(AuctionServerApplication.EVENTS);
    private static final JdbcPayments PAYMENTS = new JdbcPayments(AuctionServerApplication.EVENTS);
    static final JdbcFavorites FAVORITES = new JdbcFavorites(AuctionServerApplication.EVENTS);
    private static final JdbcViews VIEWS = new JdbcViews(AuctionServerApplication.EVENTS);
    private static final JdbcPoints POINTS = new JdbcPoints(AuctionServerApplication.EVENTS);
    private static final JdbcMole MOLE = new JdbcMole(AuctionServerApplication.EVENTS);
    private static final JdbcProducts PRODUCTS = new JdbcProducts(AuctionServerApplication.EVENTS);
    private static final JdbcReviews REVIEWS = new JdbcReviews(AuctionServerApplication.EVENTS);
    private static final JdbcShipping SHIPPING = new JdbcShipping(AuctionServerApplication.EVENTS);

    // 요청 종류(type)에 따라 맞는 기능 객체로 넘긴다.
    static Object handle(String type, JsonNode command, String requestId) {
        switch (type) {
            case "PING":
                return Map.of("type", "PONG", "requestId", requestId, "service", "auction-server");
            case "BID_PLACE_DB":
                return BIDDING.place(command.path("auctionId").asLong(),
                        command.path("bidderId").asText(""), command.path("amount").asLong(), requestId);
            case "BID_HISTORY":
                return BIDDING.history(command.path("auctionId").asLong(),
                        command.path("userId").asText(""), requestId);
            case "POINT_BALANCE":
                return POINTS.summary(command.path("userId").asText(""), requestId);
            case "ITEM_BUY":
                return POINTS.buy(command.path("userId").asText(""),
                        command.path("itemId").asText(""), requestId);
            case "ITEM_USE":
                return POINTS.use(command.path("userId").asText(""),
                        command.path("itemId").asText(""), command.path("productId").asLong(), requestId);
            case "MOLE_START":
                return MOLE.start(command.path("userId").asText(""), requestId);
            case "MOLE_STAGE_START":
                return MOLE.stageStart(command.path("userId").asText(""),
                        command.path("stage").asInt(), requestId);
            case "MOLE_STAGE_CLEAR":
                return MOLE.stageClear(command.path("userId").asText(""),
                        command.path("stage").asInt(), requestId);
            case "PRODUCT_UPDATE":
                return updateProduct(command, requestId);
            case "PRODUCT_ANNOUNCE":
                return PRODUCTS.created(command.path("userId").asText(""),
                        command.path("productId").asLong(), requestId);
            case "VIEWERS_REPORT":
                return viewers(command, requestId);
            case "PRODUCT_CANCEL":
                return PRODUCTS.cancel(command.path("userId").asText(""),
                        command.path("productId").asLong(), requestId);
            case "NOTIFICATIONS":
                return JdbcNotifications.list(command.path("userId").asText(""), requestId);
            case "NOTIFICATIONS_READ":
                return JdbcNotifications.readAll(command.path("userId").asText(""), requestId);
            case "TRADE_INFO":
                return TRADES.info(command.path("userId").asText(""), command.path("roomId").asLong(), requestId);
            case "TRADE_SELL":
                return TRADES.sellTo(command.path("userId").asText(""), command.path("roomId").asLong(), requestId);
            case "TRADE_COMPLETE":
                return TRADES.complete(command.path("userId").asText(""), command.path("productId").asLong(), requestId);
            case "REVIEW_WRITE":
                return REVIEWS.review(command.path("userId").asText(""), command.path("productId").asLong(),
                        command.path("rating").asInt(), command.path("content").asText(""), requestId);
            case "SELLER_RATINGS":
                return sellerRatings(command, requestId);
            case "SELLER_REVIEWS":
                return REVIEWS.reviewsOf(command.path("sellerId").asText(""), requestId);
            case "PURCHASE":
                return PAYMENTS.purchase(command.path("productId").asLong(),
                        command.path("buyerId").asText(""), command.path("amount").asLong(),
                        command.path("method").asText(""), command.path("orderId").asText(""), requestId);
            case "TRADE_PAY":
                return PAYMENTS.payWon(command.path("productId").asLong(),
                        command.path("buyerId").asText(""), command.path("amount").asLong(),
                        command.path("method").asText(""), command.path("orderId").asText(""), requestId);
            case "SHIPPING_SAVE":
                return saveShipping(command, requestId);
            case "CLOSED_PRODUCTS":
                return TRADES.closedProducts(command.path("userId").asText(""), requestId);
            case "CHAT_OPEN":
                return CHAT.open(command.path("productId").asLong(),
                        command.path("userId").asText(""), requestId);
            case "CHAT_LIST":
                return CHAT.list(command.path("userId").asText(""), requestId);
            case "CHAT_HISTORY":
                return CHAT.history(command.path("roomId").asLong(),
                        command.path("userId").asText(""), requestId);
            case "CHAT_READ":
                return CHAT.markRead(command.path("roomId").asLong(),
                        command.path("userId").asText(""), command.path("messageId").asLong(), requestId);
            case "CHAT_SEND":
                return sendChat(command, requestId);
            case "FAVORITE_TOGGLE":
                return FAVORITES.toggle(command.path("productId").asLong(),
                        command.path("userId").asText(""), requestId);
            case "FAVORITE_SUMMARY":
                return FAVORITES.summary(command.path("userId").asText(""), requestId);
            case "PRODUCT_VIEW":
                return VIEWS.view(command.path("productId").asLong(),
                        command.path("viewer").asText(""), command.path("userId").asText(""), requestId);
            default:
                return Reply.fail("ERROR", requestId, "Unsupported command");
        }
    }

    private static Object updateProduct(JsonNode command, String requestId) {
        Long buyNow = null;
        if (command.hasNonNull("buyNow")) {
            buyNow = command.path("buyNow").asLong();
        }
        String imagePath = null;
        if (command.hasNonNull("imagePath")) {
            imagePath = command.path("imagePath").asText();
        }
        return PRODUCTS.update(command.path("userId").asText(""),
                command.path("productId").asLong(), command.path("title").asText(""),
                command.path("description").asText(""), command.path("category").asText(""),
                command.path("condition").asText(""), command.path("price").asLong(),
                buyNow, imagePath, requestId);
    }

    private static Object saveShipping(JsonNode command, String requestId) {
        JdbcShipping.Address address = new JdbcShipping.Address(
                command.path("recipient").asText(""), command.path("phone").asText(""),
                command.path("postcode").asText(""), command.path("address").asText(""),
                command.path("detail").asText(""), command.path("request").asText(""));
        return SHIPPING.save(command.path("userId").asText(""), command.path("productId").asLong(), address, requestId);
    }

    private static Object sellerRatings(JsonNode command, String requestId) {
        List<String> ids = new ArrayList<>();
        for (JsonNode id : command.path("sellerIds")) {
            ids.add(id.asText(""));
        }
        return REVIEWS.ratings(ids, requestId);
    }

    // 두더지 이모티콘은 두더지 게임을 깬 사람만 보낼 수 있다.
    private static Object sendChat(JsonNode command, String requestId) {
        String userId = command.path("userId").asText("");
        String content = command.path("content").asText("");
        boolean moleEmoticon = content.matches("\\[EMOTICON:mole-[\\w-]+]");
        if (moleEmoticon && !POINTS.hasMoleEmoticons(userId)) {
            return Reply.fail("CHAT_REJECTED", requestId, "Mole emoticons locked");
        }
        return CHAT.send(command.path("roomId").asLong(), userId, content, requestId);
    }

    // 웹 서버가 보낸 "상품별 보고 있는 사람 수"를 검사한 뒤 모든 서버에 알린다.
    private static Object viewers(JsonNode command, String requestId) {
        String server = command.path("serverId").asText("");
        JsonNode counts = command.path("counts");
        if (!server.matches("[0-9a-f-]{36}") || !counts.isObject() || counts.size() > 200) {
            return Reply.fail("ERROR", requestId, "Invalid viewers");
        }
        Map<String, Object> clean = new HashMap<>();
        Iterator<Map.Entry<String, JsonNode>> fields = counts.fields();
        while (fields.hasNext()) {
            Map.Entry<String, JsonNode> entry = fields.next();
            if (!entry.getKey().matches("[1-9][0-9]{0,17}") || !entry.getValue().canConvertToInt()) {
                continue;
            }
            int count = entry.getValue().asInt();
            if (count > 0 && count <= 100000) {
                clean.put(entry.getKey(), count);
            }
        }
        Map<String, Object> event = new HashMap<>();
        event.put("type", "VIEWERS");
        event.put("serverId", server);
        event.put("counts", clean);
        AuctionServerApplication.publish(event);
        return Reply.ok("VIEWERS_SHARED", requestId);
    }
}
