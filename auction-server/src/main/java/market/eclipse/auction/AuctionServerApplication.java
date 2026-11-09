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
    private static final JdbcBidding PERSISTENT_BIDDING = new JdbcBidding();
    private static final JdbcChat PERSISTENT_CHAT = new JdbcChat();

    public static void main(String[] args) throws IOException {
        int port = Integer.parseInt(System.getenv().getOrDefault("AUCTION_SERVER_PORT", "9100"));
        ExecutorService clients = Executors.newCachedThreadPool();
        try (ServerSocket listener = new ServerSocket(port, 50, InetAddress.getLoopbackAddress())) {
            System.out.printf("Eclipse Market auction server listening on %d%n", port);
            while (true) {
                Socket socket = listener.accept();
                clients.submit(() -> serve(socket));
            }
        } finally {
            clients.shutdown();
        }
    }

    private static void serve(Socket socket) {
        try (socket;
             BufferedReader input = new BufferedReader(new InputStreamReader(socket.getInputStream(), StandardCharsets.UTF_8));
             BufferedWriter output = new BufferedWriter(new OutputStreamWriter(socket.getOutputStream(), StandardCharsets.UTF_8))) {
            String line;
            while ((line = input.readLine()) != null) {
                Object answer;
                try {
                    JsonNode command = JSON.readTree(line);
                    String type = command.path("type").asText();
                    String requestId = command.path("requestId").asText("");
                    answer = switch (type) {
                        case "PING" -> Map.of("type", "PONG", "requestId", requestId, "service", "auction-server");
                        case "AUCTION_REGISTER" -> register(command, requestId);
                        case "AUCTION_GET" -> state(command, requestId);
                        case "BID_PLACE" -> bid(command, requestId);
                        case "BID_PLACE_DB" -> PERSISTENT_BIDDING.place(command.path("auctionId").asLong(),
                                command.path("bidderId").asText(""), command.path("amount").asLong(), requestId);
                        case "CHAT_OPEN" -> PERSISTENT_CHAT.open(command.path("productId").asLong(),
                                command.path("userId").asText(""), requestId);
                        case "CHAT_LIST" -> PERSISTENT_CHAT.list(command.path("userId").asText(""), requestId);
                        case "CHAT_HISTORY" -> PERSISTENT_CHAT.history(command.path("roomId").asLong(),
                                command.path("userId").asText(""), requestId);
                        case "CHAT_SEND" -> PERSISTENT_CHAT.send(command.path("roomId").asLong(),
                                command.path("userId").asText(""), command.path("content").asText(""), requestId);
                        default -> error("ERROR", requestId, "Unsupported command");
                    };
                } catch (Exception invalid) {
                    answer = error("ERROR", "", "Invalid request");
                }
                output.write(JSON.writeValueAsString(answer));
                output.newLine();
                output.flush();
            }
        } catch (IOException disconnected) {
            System.err.println("Client disconnected: " + disconnected.getMessage());
        }
    }

    private static Map<String, Object> error(String type, String requestId, String message) {
        return Map.of("type", type, "requestId", requestId, "message", message);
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
