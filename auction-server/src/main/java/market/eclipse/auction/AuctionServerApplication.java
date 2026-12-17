package market.eclipse.auction;

import com.fasterxml.jackson.core.JsonProcessingException;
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
import java.util.ArrayList;
import java.util.HashMap;
import java.util.Iterator;
import java.util.List;
import java.util.Map;
import java.util.Vector;

// 경매 서버의 시작점
// 웹 서버(Node)가 TCP로 접속하면 접속마다 스레드를 하나 만들어 요청을 처리한다.
// 메시지는 JSON 한 줄이 요청 하나이고, 답도 JSON 한 줄로 보낸다.
public final class AuctionServerApplication {
    private static final ObjectMapper JSON = new ObjectMapper();
    // SUBSCRIBE를 보낸 연결 목록 (새 입찰, 채팅 같은 이벤트를 받을 곳)
    // 여러 스레드가 함께 쓰므로 동기화되는 Vector를 쓴다.
    private static final Vector<Link> SUBSCRIBERS = new Vector<>();

    // 기능별로 DB 작업을 맡는 객체들. 이벤트가 생기면 EVENTS로 알린다.
    private static final EventSender EVENTS = new ServerEvents();
    private static final EventBus BUS = new EventBus(new LocalDelivery());
    private static final JdbcBidding PERSISTENT_BIDDING = new JdbcBidding(EVENTS);
    private static final JdbcChat PERSISTENT_CHAT = new JdbcChat(EVENTS);
    private static final JdbcTrades TRADES = new JdbcTrades(EVENTS);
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

        // DB 설정이 있을 때만 알림 저장, 이벤트 채널, 타이머를 켠다.
        JdbcAuctionCloser closer = new JdbcAuctionCloser(EVENTS);
        if (Db.configured()) {
            JdbcNotifications.init(EVENTS);
            BUS.start();
            TimerThread timer = new TimerThread(closer);
            timer.start();
            System.out.println("Auction closer checks for ended auctions every second");
        } else {
            System.err.println("DATABASE_* not set: auctions will not close automatically");
        }

        ServerSocket listener = new ServerSocket(port, 50, InetAddress.getLoopbackAddress()); // 서버 소켓 생성 (같은 컴퓨터에서만 접속 가능)
        System.out.printf("Eclipse Market auction server listening on %d%n", port);
        try {
            while (true) {
                Socket socket = listener.accept(); // 클라이언트 접속 대기
                clientCount++;
                ClientThread client = new ClientThread(socket, "client-" + clientCount);
                client.start(); // 접속마다 스레드 하나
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

    // 이벤트를 DB 채널(EventBus)로 보낸다.
    // 서버가 여러 대여도 모든 서버의 구독자에게 전달된다.
    private static void publish(Map<String, Object> event) {
        DemoLog.event(event);
        BUS.publish(event);
    }

    // 이 서버에 연결된 구독자 모두에게 이벤트 보내기 (브로드캐스트)
    private static void deliverLocally(Map<String, Object> event) {
        ArrayList<Link> links = new ArrayList<>(SUBSCRIBERS); // 보내는 동안 목록이 바뀌어도 되도록 복사본 사용
        for (int i = 0; i < links.size(); i++) {
            Link link = links.get(i);
            try {
                link.send(event);
            } catch (IOException broken) { // 끊긴 연결은 목록에서 제거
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

    // 1초마다 깨어나 시간이 걸린 일을 처리하는 스레드
    // - 매초: 끝난 경매 마감
    // - 5초마다: 곧 끝나는 경매를 찜한 사람에게 알림
    // - 60초마다: 결제 후 오래된 거래 자동 완료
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
                        TRADES.completeOverdue();
                    }
                } catch (RuntimeException failure) {
                    System.err.println("Timer task failed: " + failure.getMessage());
                }
            }
        }
    }

    // 연결 하나에 쓰는 통로
    // 응답과 이벤트가 동시에 쓰여도 줄이 섞이지 않도록 synchronized로 한 번에 하나씩 보낸다.
    private static class Link {
        private BufferedWriter output;

        Link(BufferedWriter output) {
            this.output = output;
        }

        synchronized void send(Object message) throws IOException {
            output.write(JSON.writeValueAsString(message));
            output.newLine();
            output.flush(); // 버퍼 비우기
        }
    }

    // 클라이언트 연결 하나를 맡는 스레드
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
                while ((line = input.readLine()) != null) { // 한 줄 = 요청 하나
                    Object answer;
                    long started = System.currentTimeMillis();
                    try {
                        JsonNode command = JSON.readTree(line);
                        DemoLog.request(command);
                        String type = command.path("type").asText();
                        String requestId = command.path("requestId").asText("");
                        if (type.equals("SUBSCRIBE")) {
                            addSubscriber(link); // 이 연결로 이벤트도 받게 등록
                            answer = Reply.ok("SUBSCRIBED", requestId);
                        } else {
                            answer = handle(type, command, requestId);
                        }
                    } catch (JsonProcessingException badJson) {
                        answer = Reply.fail("ERROR", "", "Invalid request"); // JSON 형식이 아닌 줄
                    } catch (RuntimeException failure) {
                        // 처리 중 생긴 예상 못 한 오류: 로그를 남기고 연결은 유지한다.
                        System.err.println(getName() + " request failed: " + failure);
                        answer = Reply.fail("ERROR", "", "Server error");
                    }
                    DemoLog.reply(answer, System.currentTimeMillis() - started);
                    link.send(answer);
                }
            } catch (IOException disconnected) {
                System.err.println("Client disconnected: " + disconnected.getMessage());
            } finally { // 접속이 끝나면 목록에서 빼고 리소스 정리
                if (link != null) {
                    SUBSCRIBERS.remove(link);
                }
                closeQuietly(input, output, socket);
            }
        }
    }

    // 닫다가 생기는 오류는 이미 끊긴 연결이라 무시해도 된다.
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

    // 요청 종류(type)에 따라 맞는 기능 객체로 넘긴다.
    private static Object handle(String type, JsonNode command, String requestId) {
        switch (type) {
            case "PING":
                return Map.of("type", "PONG", "requestId", requestId, "service", "auction-server");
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
        return PERSISTENT_CHAT.send(command.path("roomId").asLong(), userId, content, requestId);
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
        publish(event);
        return Reply.ok("VIEWERS_SHARED", requestId);
    }
}
