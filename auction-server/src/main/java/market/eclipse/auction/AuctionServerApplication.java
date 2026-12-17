package market.eclipse.auction;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import java.io.BufferedReader;
import java.io.BufferedWriter;
import java.io.IOException;
import java.io.InputStreamReader;
import java.io.OutputStreamWriter;
import java.net.InetAddress;
import java.net.ServerSocket;
import java.net.Socket;
import java.nio.charset.StandardCharsets;
import java.time.Instant;
import java.util.ArrayList;
import java.util.HashMap;
import java.util.Hashtable;
import java.util.Iterator;
import java.util.List;
import java.util.Map;
import java.util.Vector;

public final class AuctionServerApplication {
    private static final ObjectMapper JSON = new ObjectMapper();
    private static final Hashtable<Long, Auction> AUCTIONS = new Hashtable<>();
    private static final Vector<Link> SUBSCRIBERS = new Vector<>();

    private static final EventSender EVENTS = new ServerEvents();
    private static final EventBus BUS = new EventBus(new LocalDelivery());
    private static final JdbcBidding PERSISTENT_BIDDING = new JdbcBidding(EVENTS);
    private static final JdbcChat PERSISTENT_CHAT = new JdbcChat(EVENTS);
    private static final JdbcTrades TRADES = new JdbcTrades();
    private static final JdbcPayments PAYMENTS = new JdbcPayments(EVENTS);
    private static final JdbcFavorites FAVORITES = new JdbcFavorites(EVENTS);
    private static final JdbcViews VIEWS = new JdbcViews(EVENTS);
    private static final JdbcPoints POINTS = new JdbcPoints(EVENTS);
    private static final JdbcMole MOLE = new JdbcMole(EVENTS);
    private static final JdbcProducts PRODUCTS = new JdbcProducts(EVENTS);
    private static final JdbcReviews REVIEWS = new JdbcReviews(EVENTS);
    private static final JdbcShipping SHIPPING = new JdbcShipping(EVENTS);

    private static int clientCount = 0;

    public static void main(String[] args) throws IOException {
        int port = 9100;
        String portText = System.getenv("AUCTION_SERVER_PORT");
        if (portText != null) {
            port = Integer.parseInt(portText);
        }

        JdbcAuctionCloser closer = new JdbcAuctionCloser(EVENTS);
        if (closer.configured()) {
            JdbcNotifications.init(EVENTS);
            BUS.start();
            TimerThread timer = new TimerThread(closer);
            timer.start();
            System.out.println("Auction closer checks for ended auctions every second");
        } else {
            System.err.println("DATABASE_* not set: auctions will not close automatically");
        }

        ServerSocket listener = new ServerSocket(port, 50, InetAddress.getLoopbackAddress());
        System.out.printf("Eclipse Market auction server listening on %d%n", port);
        try {
            while (true) {
                Socket socket = listener.accept();
                clientCount++;
                ClientThread client = new ClientThread(socket, "client-" + clientCount);
                client.start();
            }
        } finally {
            listener.close();
        }
    }

    private static class ServerEvents implements EventSender {
        public void send(Map<String, Object> event) {
            publish(event);
        }
    }

    private static class LocalDelivery implements EventSender {
        public void send(Map<String, Object> event) {
            deliverLocally(event);
        }
    }

    private static void publish(Map<String, Object> event) {
        DemoLog.event(event);
        BUS.publish(event);
    }

    private static void deliverLocally(Map<String, Object> event) {
        ArrayList<Link> links = new ArrayList<>(SUBSCRIBERS);
        for (int i = 0; i < links.size(); i++) {
            Link link = links.get(i);
            try {
                link.send(event);
            } catch (IOException broken) {
                SUBSCRIBERS.remove(link);
            }
        }
    }

    private static void addSubscriber(Link link) {
        synchronized (SUBSCRIBERS) {
            if (!SUBSCRIBERS.contains(link)) {
                SUBSCRIBERS.add(link);
            }
        }
    }

    private static class TimerThread extends Thread {
        private JdbcAuctionCloser closer;

        TimerThread(JdbcAuctionCloser closer) {
            super("auction-timer");
            this.closer = closer;
        }

        @Override
        public void run() {
            int seconds = 0;
            while (true) {
                try {
                    Thread.sleep(1000);
                } catch (InterruptedException stop) {
                    return;
                }
                seconds++;
                try {
                    closer.closeDue();
                    if (seconds >= 2 && (seconds - 2) % 5 == 0) {
                        FAVORITES.announceEndingSoon();
                    }
                    if (seconds >= 10 && (seconds - 10) % 60 == 0) {
                        REVIEWS.completeOverdue();
                    }
                } catch (RuntimeException failure) {
                    System.err.println("Timer task failed: " + failure.getMessage());
                }
            }
        }
    }

    private static class Link {
        private BufferedWriter output;

        Link(BufferedWriter output) {
            this.output = output;
        }

        synchronized void send(Object message) throws IOException {
            output.write(JSON.writeValueAsString(message));
            output.newLine();
            output.flush();
        }
    }

    private static class ClientThread extends Thread {
        private Socket socket;

        ClientThread(Socket socket, String name) {
            super(name);
            this.socket = socket;
        }

        @Override
        public void run() {
            Link link = null;
            BufferedReader input = null;
            BufferedWriter output = null;
            try {
                input = new BufferedReader(new InputStreamReader(socket.getInputStream(), StandardCharsets.UTF_8));
                output = new BufferedWriter(new OutputStreamWriter(socket.getOutputStream(), StandardCharsets.UTF_8));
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
                        if (type.equals("SUBSCRIBE")) {
                            addSubscriber(link);
                            answer = Map.of("type", "SUBSCRIBED", "requestId", requestId);
                        } else {
                            answer = handle(type, command, requestId);
                        }
                    } catch (Exception invalid) {
                        answer = error("ERROR", "", "Invalid request");
                    }
                    DemoLog.reply(answer, System.currentTimeMillis() - started);
                    link.send(answer);
                }
            } catch (IOException disconnected) {
                System.err.println("Client disconnected: " + disconnected.getMessage());
            } finally {
                if (link != null) {
                    SUBSCRIBERS.remove(link);
                }
                closeQuietly(input, output, socket);
            }
        }
    }

    private static void closeQuietly(BufferedReader input, BufferedWriter output, Socket socket) {
        try {
            if (output != null) {
                output.close();
            }
        } catch (IOException ignored) {
        }
        try {
            if (input != null) {
                input.close();
            }
        } catch (IOException ignored) {
        }
        try {
            socket.close();
        } catch (IOException ignored) {
        }
    }

    private static Object handle(String type, JsonNode command, String requestId) {
        switch (type) {
            case "PING":
                return Map.of("type", "PONG", "requestId", requestId, "service", "auction-server");
            case "AUCTION_REGISTER":
                return register(command, requestId);
            case "AUCTION_GET":
                return state(command, requestId);
            case "BID_PLACE":
                return bid(command, requestId);
            case "BID_PLACE_DB":
                return PERSISTENT_BIDDING.place(command.path("auctionId").asLong(),
                        command.path("bidderId").asText(""), command.path("amount").asLong(), requestId);
            case "BID_HISTORY":
                return PERSISTENT_BIDDING.history(command.path("auctionId").asLong(),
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
                return REVIEWS.info(command.path("userId").asText(""), command.path("roomId").asLong(), requestId);
            case "TRADE_SELL":
                return REVIEWS.sellTo(command.path("userId").asText(""), command.path("roomId").asLong(), requestId);
            case "TRADE_COMPLETE":
                return REVIEWS.complete(command.path("userId").asText(""), command.path("productId").asLong(), requestId);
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
                return PERSISTENT_CHAT.open(command.path("productId").asLong(),
                        command.path("userId").asText(""), requestId);
            case "CHAT_LIST":
                return PERSISTENT_CHAT.list(command.path("userId").asText(""), requestId);
            case "CHAT_HISTORY":
                return PERSISTENT_CHAT.history(command.path("roomId").asLong(),
                        command.path("userId").asText(""), requestId);
            case "CHAT_READ":
                return PERSISTENT_CHAT.markRead(command.path("roomId").asLong(),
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
                return error("ERROR", requestId, "Unsupported command");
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

    private static Object sendChat(JsonNode command, String requestId) {
        String userId = command.path("userId").asText("");
        String content = command.path("content").asText("");
        boolean moleEmoticon = content.matches("\\[EMOTICON:mole-[\\w-]+]");
        if (moleEmoticon && !POINTS.hasMoleEmoticons(userId)) {
            return error("CHAT_REJECTED", requestId, "Mole emoticons locked");
        }
        return PERSISTENT_CHAT.send(command.path("roomId").asLong(), userId, content, requestId);
    }

    private static Map<String, Object> error(String type, String requestId, String message) {
        return Map.of("type", type, "requestId", requestId, "message", message);
    }

    private static Object viewers(JsonNode command, String requestId) {
        String server = command.path("serverId").asText("");
        JsonNode counts = command.path("counts");
        if (!server.matches("[0-9a-f-]{36}") || !counts.isObject() || counts.size() > 200) {
            return error("ERROR", requestId, "Invalid viewers");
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
        if (AUCTIONS.putIfAbsent(id, auction) != null) {
            return error("ERROR", requestId, "Auction already registered");
        }
        return auction.snapshot("AUCTION_REGISTERED", requestId);
    }

    private static Object state(JsonNode command, String requestId) {
        Auction auction = AUCTIONS.get(command.path("auctionId").asLong());
        if (auction == null) {
            return error("ERROR", requestId, "Auction not found");
        }
        return auction.snapshot("AUCTION_STATE", requestId);
    }

    private static Object bid(JsonNode command, String requestId) {
        Auction auction = AUCTIONS.get(command.path("auctionId").asLong());
        if (auction == null) {
            return error("BID_REJECTED", requestId, "Auction not found");
        }
        return auction.placeBid(command.path("bidderId").asText(""), command.path("amount").asLong(), requestId);
    }

    private static class Auction {
        private long id;
        private long increment;
        private long buyNow;
        private String seller;
        private long current;
        private long endsAt;
        private long version;
        private String leader = "";
        private boolean closed;

        Auction(long id, String seller, long start, long increment, long buyNow, long endsAt) {
            this.id = id;
            this.seller = seller;
            this.current = start;
            this.increment = increment;
            this.buyNow = buyNow;
            this.endsAt = endsAt;
        }

        synchronized Object placeBid(String bidder, long amount, String requestId) {
            long now = System.currentTimeMillis();
            if (now >= endsAt) {
                closed = true;
            }
            long minimum = current;
            if (version != 0) {
                minimum = current + increment;
            }
            if (closed || bidder.isBlank() || bidder.equals(seller) || amount < minimum || amount >= buyNow) {
                String message = "Invalid bid";
                if (closed) {
                    message = "Auction closed";
                }
                Map<String, Object> rejected = new HashMap<>(error("BID_REJECTED", requestId, message));
                rejected.put("minimum", minimum);
                return rejected;
            }
            current = amount;
            leader = bidder;
            version++;
            boolean extended = endsAt - now <= 3000;
            if (extended) {
                endsAt = now + 10000;
            }
            Map<String, Object> accepted = snapshot("BID_ACCEPTED", requestId);
            accepted.put("extended", extended);
            return accepted;
        }

        synchronized Map<String, Object> snapshot(String type, String requestId) {
            if (System.currentTimeMillis() >= endsAt) {
                closed = true;
            }
            Map<String, Object> result = new HashMap<>();
            result.put("type", type);
            result.put("requestId", requestId);
            result.put("auctionId", id);
            result.put("currentPrice", current);
            result.put("leaderId", leader);
            result.put("endsAt", Instant.ofEpochMilli(endsAt).toString());
            result.put("version", version);
            if (closed) {
                result.put("status", "EXPIRED");
            } else {
                result.put("status", "OPEN");
            }
            return result;
        }
    }
}
