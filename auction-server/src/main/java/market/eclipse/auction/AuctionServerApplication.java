package market.eclipse.auction;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import java.io.*;
import java.net.*;
import java.nio.charset.StandardCharsets;
import java.time.Instant;
import java.util.*;
import java.util.concurrent.*;

public final class AuctionServerApplication {
    private static final ObjectMapper JSON = new ObjectMapper();
    private static final Map<Long, Auction> AUCTIONS = new ConcurrentHashMap<>();
    /** Shares events with the other team member's server through the database (see EventBus). */
    private static final EventBus BUS = new EventBus(AuctionServerApplication::deliverLocally);
    private static final JdbcBidding PERSISTENT_BIDDING = new JdbcBidding(AuctionServerApplication::publish);
    private static final JdbcChat PERSISTENT_CHAT = new JdbcChat(AuctionServerApplication::publish);
    private static final JdbcTrades TRADES = new JdbcTrades();
    private static final JdbcPayments PAYMENTS = new JdbcPayments(AuctionServerApplication::publish);
    private static final JdbcFavorites FAVORITES = new JdbcFavorites(AuctionServerApplication::publish);
    private static final JdbcViews VIEWS = new JdbcViews(AuctionServerApplication::publish);
    private static final JdbcPoints POINTS = new JdbcPoints(AuctionServerApplication::publish);
    private static final JdbcMole MOLE = new JdbcMole(AuctionServerApplication::publish);
    private static final JdbcProducts PRODUCTS = new JdbcProducts(AuctionServerApplication::publish);
    private static final JdbcReviews REVIEWS = new JdbcReviews(AuctionServerApplication::publish);
    private static final JdbcShipping SHIPPING = new JdbcShipping(AuctionServerApplication::publish);
    /** Connections (the web server) that asked to receive pushed events such as AUCTION_CLOSED. */
    private static final Set<Link> SUBSCRIBERS = ConcurrentHashMap.newKeySet();

    public static void main(String[] args) throws IOException {
        int port = Integer.parseInt(System.getenv().getOrDefault("AUCTION_SERVER_PORT", "9100"));
        // Named threads, so logs show which connection or the timer did the work.
        java.util.concurrent.atomic.AtomicInteger connections = new java.util.concurrent.atomic.AtomicInteger();
        ExecutorService clients = Executors.newCachedThreadPool(task -> new Thread(task, "client-" + connections.incrementAndGet()));
        ScheduledExecutorService timer = Executors.newSingleThreadScheduledExecutor(task -> new Thread(task, "auction-timer"));
        JdbcAuctionCloser closer = new JdbcAuctionCloser(AuctionServerApplication::publish);
        if (closer.configured()) {
            JdbcNotifications.init(AuctionServerApplication::publish);
            BUS.start();
            timer.scheduleWithFixedDelay(closer::closeDue, 1, 1, TimeUnit.SECONDS);
            timer.scheduleWithFixedDelay(FAVORITES::announceEndingSoon, 2, 5, TimeUnit.SECONDS);
            timer.scheduleWithFixedDelay(REVIEWS::completeOverdue, 10, 60, TimeUnit.SECONDS);
            System.out.println("Auction closer checks for ended auctions every second");
        } else {
            System.err.println("DATABASE_* not set: auctions will not close automatically");
        }
        try (ServerSocket listener = new ServerSocket(port, 50, InetAddress.getLoopbackAddress())) {
            System.out.printf("Eclipse Market auction server listening on %d%n", port);
            while (true) {
                Socket socket = listener.accept();
                clients.submit(() -> serve(socket));
            }
        } finally {
            clients.shutdown();
            timer.shutdown();
        }
    }

    /** Sends an event to every server's web server (through the database channel). */
    private static void publish(Map<String, Object> event) {
        DemoLog.event(event);
        BUS.publish(event);
    }

    /** Sends an event to every web server subscribed to this Java server; a broken connection is dropped. */
    private static void deliverLocally(Map<String, Object> event) {
        for (Link link : SUBSCRIBERS) {
            try { link.send(event); }
            catch (IOException broken) { SUBSCRIBERS.remove(link); }
        }
    }

    /** One TCP connection. Replies (client thread) and pushed events (timer thread) share it, so writes are synchronized. */
    private static final class Link {
        private final BufferedWriter output;
        Link(BufferedWriter output) { this.output = output; }
        synchronized void send(Object message) throws IOException {
            output.write(JSON.writeValueAsString(message));
            output.newLine();
            output.flush();
        }
    }

    private static void serve(Socket socket) {
        Link link = null;
        try (socket;
             BufferedReader input = new BufferedReader(new InputStreamReader(socket.getInputStream(), StandardCharsets.UTF_8));
             BufferedWriter output = new BufferedWriter(new OutputStreamWriter(socket.getOutputStream(), StandardCharsets.UTF_8))) {
            link = new Link(output);
            String line;
            while ((line = input.readLine()) != null) {
                Object answer;
                long started = System.currentTimeMillis();
                try {
                    JsonNode command = JSON.readTree(line);
                    DemoLog.request(command);
                    String type = command.path("type").asText();
                    String requestId = command.path("requestId").asText("");
                    answer = switch (type) {
                        case "PING" -> Map.of("type", "PONG", "requestId", requestId, "service", "auction-server");
                        case "SUBSCRIBE" -> {
                            SUBSCRIBERS.add(link);
                            yield Map.of("type", "SUBSCRIBED", "requestId", requestId);
                        }
                        case "AUCTION_REGISTER" -> register(command, requestId);
                        case "AUCTION_GET" -> state(command, requestId);
                        case "BID_PLACE" -> bid(command, requestId);
                        case "BID_PLACE_DB" -> PERSISTENT_BIDDING.place(command.path("auctionId").asLong(),
                                command.path("bidderId").asText(""), command.path("amount").asLong(), requestId);
                        case "BID_HISTORY" -> PERSISTENT_BIDDING.history(command.path("auctionId").asLong(),
                                command.path("userId").asText(""), requestId);
                        case "POINT_BALANCE" -> POINTS.summary(command.path("userId").asText(""), requestId);
                        case "ITEM_BUY" -> POINTS.buy(command.path("userId").asText(""),
                                command.path("itemId").asText(""), requestId);
                        case "ITEM_USE" -> POINTS.use(command.path("userId").asText(""),
                                command.path("itemId").asText(""), command.path("productId").asLong(), requestId);
                        case "MOLE_START" -> MOLE.start(command.path("userId").asText(""), requestId);
                        case "MOLE_STAGE_START" -> MOLE.stageStart(command.path("userId").asText(""),
                                command.path("stage").asInt(), requestId);
                        case "MOLE_STAGE_CLEAR" -> MOLE.stageClear(command.path("userId").asText(""),
                                command.path("stage").asInt(), requestId);
                        case "PRODUCT_UPDATE" -> PRODUCTS.update(command.path("userId").asText(""),
                                command.path("productId").asLong(), command.path("title").asText(""),
                                command.path("description").asText(""), command.path("category").asText(""),
                                command.path("condition").asText(""), command.path("price").asLong(),
                                command.hasNonNull("buyNow") ? command.path("buyNow").asLong() : null,
                                command.hasNonNull("imagePath") ? command.path("imagePath").asText() : null, requestId);
                        case "PRODUCT_ANNOUNCE" -> PRODUCTS.created(command.path("userId").asText(""),
                                command.path("productId").asLong(), requestId);
                        case "VIEWERS_REPORT" -> viewers(command, requestId);
                        case "PRODUCT_CANCEL" -> PRODUCTS.cancel(command.path("userId").asText(""),
                                command.path("productId").asLong(), requestId);
                        case "NOTIFICATIONS" -> JdbcNotifications.list(command.path("userId").asText(""), requestId);
                        case "NOTIFICATIONS_READ" -> JdbcNotifications.readAll(command.path("userId").asText(""), requestId);
                        case "TRADE_INFO" -> REVIEWS.info(command.path("userId").asText(""), command.path("roomId").asLong(), requestId);
                        case "TRADE_SELL" -> REVIEWS.sellTo(command.path("userId").asText(""), command.path("roomId").asLong(), requestId);
                        case "TRADE_COMPLETE" -> REVIEWS.complete(command.path("userId").asText(""), command.path("productId").asLong(), requestId);
                        case "REVIEW_WRITE" -> REVIEWS.review(command.path("userId").asText(""), command.path("productId").asLong(),
                                command.path("rating").asInt(), command.path("content").asText(""), requestId);
                        case "SELLER_RATINGS" -> {
                            List<String> ids = new ArrayList<>();
                            command.path("sellerIds").forEach(id -> ids.add(id.asText("")));
                            yield REVIEWS.ratings(ids, requestId);
                        }
                        case "SELLER_REVIEWS" -> REVIEWS.reviewsOf(command.path("sellerId").asText(""), requestId);
                        case "PURCHASE" -> PAYMENTS.purchase(command.path("productId").asLong(),
                                command.path("buyerId").asText(""), command.path("amount").asLong(),
                                command.path("method").asText(""), command.path("orderId").asText(""), requestId);
                        case "TRADE_PAY" -> PAYMENTS.payWon(command.path("productId").asLong(),
                                command.path("buyerId").asText(""), command.path("amount").asLong(),
                                command.path("method").asText(""), command.path("orderId").asText(""), requestId);
                        case "SHIPPING_SAVE" -> SHIPPING.save(command.path("userId").asText(""),
                                command.path("productId").asLong(), new JdbcShipping.Address(
                                        command.path("recipient").asText(""), command.path("phone").asText(""),
                                        command.path("postcode").asText(""), command.path("address").asText(""),
                                        command.path("detail").asText(""), command.path("request").asText("")), requestId);
                        case "CLOSED_PRODUCTS" -> TRADES.closedProducts(command.path("userId").asText(""), requestId);
                        case "CHAT_OPEN" -> PERSISTENT_CHAT.open(command.path("productId").asLong(),
                                command.path("userId").asText(""), requestId);
                        case "CHAT_LIST" -> PERSISTENT_CHAT.list(command.path("userId").asText(""), requestId);
                        case "CHAT_HISTORY" -> PERSISTENT_CHAT.history(command.path("roomId").asLong(),
                                command.path("userId").asText(""), requestId);
                        case "CHAT_READ" -> PERSISTENT_CHAT.markRead(command.path("roomId").asLong(),
                                command.path("userId").asText(""), command.path("messageId").asLong(), requestId);
                        case "CHAT_SEND" -> command.path("content").asText("").matches("\\[EMOTICON:mole-[\\w-]+]")
                                && !POINTS.hasMoleEmoticons(command.path("userId").asText(""))
                                ? error("CHAT_REJECTED", requestId, "Mole emoticons locked")
                                : PERSISTENT_CHAT.send(command.path("roomId").asLong(),
                                command.path("userId").asText(""), command.path("content").asText(""), requestId);
                        case "FAVORITE_TOGGLE" -> FAVORITES.toggle(command.path("productId").asLong(),
                                command.path("userId").asText(""), requestId);
                        case "FAVORITE_SUMMARY" -> FAVORITES.summary(command.path("userId").asText(""), requestId);
                        case "PRODUCT_VIEW" -> VIEWS.view(command.path("productId").asLong(),
                                command.path("viewer").asText(""), command.path("userId").asText(""), requestId);
                        default -> error("ERROR", requestId, "Unsupported command");
                    };
                } catch (Exception invalid) {
                    answer = error("ERROR", "", "Invalid request");
                }
                DemoLog.reply(answer, System.currentTimeMillis() - started);
                link.send(answer);
            }
        } catch (IOException disconnected) {
            System.err.println("Client disconnected: " + disconnected.getMessage());
        } finally {
            if (link != null) SUBSCRIBERS.remove(link);
        }
    }

    private static Map<String, Object> error(String type, String requestId, String message) {
        return Map.of("type", type, "requestId", requestId, "message", message);
    }

    /**
     * 경매를 보는 사람 수. Each web server reports how many people on it are looking at each auction
     * (only auctions someone is watching). Java passes the report on through the event channel, so
     * every web server can add up the numbers from both team members' servers.
     */
    private static Object viewers(JsonNode command, String requestId) {
        String server = command.path("serverId").asText("");
        JsonNode counts = command.path("counts");
        if (!server.matches("[0-9a-f-]{36}") || !counts.isObject() || counts.size() > 200) {
            return error("ERROR", requestId, "Invalid viewers");
        }
        Map<String, Object> clean = new HashMap<>();
        for (Iterator<Map.Entry<String, JsonNode>> it = counts.fields(); it.hasNext(); ) {
            Map.Entry<String, JsonNode> entry = it.next();
            if (!entry.getKey().matches("[1-9][0-9]{0,17}") || !entry.getValue().canConvertToInt()) continue;
            int count = entry.getValue().asInt();
            if (count > 0 && count <= 100_000) clean.put(entry.getKey(), count);
        }
        Map<String, Object> event = new HashMap<>();
        event.put("type", "VIEWERS");
        event.put("serverId", server);
        event.put("counts", clean);
        publish(event);
        return Map.of("type", "VIEWERS_SHARED", "requestId", requestId);
    }

    private static Object register(JsonNode command, String requestId) {
        long id = command.path("auctionId").asLong();
        long start = command.path("startPrice").asLong();
        long increment = command.path("bidIncrement").asLong();
        long buyNow = command.path("buyNowPrice").asLong();
        long end = command.path("endsAtEpochMs").asLong();
        String seller = command.path("sellerId").asText("");
        if (id <= 0 || start < 1000 || increment <= 0 || buyNow <= start || end <= System.currentTimeMillis() || seller.isBlank()) {
            return error("ERROR", requestId, "Invalid auction");
        }
        Auction auction = new Auction(id, seller, start, increment, buyNow, end);
        if (AUCTIONS.putIfAbsent(id, auction) != null) return error("ERROR", requestId, "Auction already registered");
        return auction.snapshot("AUCTION_REGISTERED", requestId);
    }

    private static Object state(JsonNode command, String requestId) {
        Auction auction = AUCTIONS.get(command.path("auctionId").asLong());
        return auction == null ? error("ERROR", requestId, "Auction not found") : auction.snapshot("AUCTION_STATE", requestId);
    }

    private static Object bid(JsonNode command, String requestId) {
        Auction auction = AUCTIONS.get(command.path("auctionId").asLong());
        return auction == null ? error("BID_REJECTED", requestId, "Auction not found")
                : auction.placeBid(command.path("bidderId").asText(""), command.path("amount").asLong(), requestId);
    }

    private static final class Auction {
        private final long id, increment, buyNow;
        private final String seller;
        private long current, endsAt, version;
        private String leader = "";
        private boolean closed;

        private Auction(long id, String seller, long start, long increment, long buyNow, long endsAt) {
            this.id = id; this.seller = seller; this.current = start;
            this.increment = increment; this.buyNow = buyNow; this.endsAt = endsAt;
        }

        private synchronized Object placeBid(String bidder, long amount, String requestId) {
            long now = System.currentTimeMillis();
            if (now >= endsAt) closed = true;
            long minimum = version == 0 ? current : current + increment;
            if (closed || bidder.isBlank() || bidder.equals(seller) || amount < minimum || amount >= buyNow) {
                Map<String, Object> rejected = new HashMap<>(error("BID_REJECTED", requestId, closed ? "Auction closed" : "Invalid bid"));
                rejected.put("minimum", minimum);
                return rejected;
            }
            current = amount; leader = bidder; version++;
            boolean extended = endsAt - now <= 3000;
            if (extended) endsAt = now + 10000;
            Map<String, Object> accepted = snapshot("BID_ACCEPTED", requestId);
            accepted.put("extended", extended);
            return accepted;
        }

        private synchronized Map<String, Object> snapshot(String type, String requestId) {
            if (System.currentTimeMillis() >= endsAt) closed = true;
            Map<String, Object> result = new HashMap<>();
            result.put("type", type); result.put("requestId", requestId); result.put("auctionId", id);
            result.put("currentPrice", current); result.put("leaderId", leader);
            result.put("endsAt", Instant.ofEpochMilli(endsAt).toString());
            result.put("version", version); result.put("status", closed ? "EXPIRED" : "OPEN");
            return result;
        }
    }
}
