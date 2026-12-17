package market.eclipse.auction;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import java.io.FileWriter;
import java.io.IOException;
import java.time.LocalTime;
import java.time.format.DateTimeFormatter;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.Set;

/**
 * 시연용 통신 로그. Off unless DEMO_LOG=1: then every request from a web server, every reply and every
 * event this server sends out is printed with the thread that handled it (and, with DEMO_LOG_FILE,
 * written as one JSON line each). Only safe fields are shown: never account ids, phone numbers or addresses.
 */
final class DemoLog {
    static final boolean ON = "1".equals(System.getenv("DEMO_LOG"));
    private static final String FILE = System.getenv().getOrDefault("DEMO_LOG_FILE", "");
    private static final ObjectMapper JSON = new ObjectMapper();
    private static final DateTimeFormatter CLOCK = DateTimeFormatter.ofPattern("HH:mm:ss.SSS");
    /** Sent every few seconds or only to keep the connection: they would hide the interesting lines. */
    private static final Set<String> QUIET = Set.of("VIEWERS_REPORT", "VIEWERS_SHARED", "VIEWERS", "PING", "PONG");
    private static final List<String> SHOWN = List.of("productId", "auctionId", "roomId", "messageId", "amount",
            "currentPrice", "finalPrice", "extended", "status", "stage", "itemId", "rating", "method", "saleType",
            "title", "count", "favoriteCount", "viewCount", "nickname", "minimum", "content", "message", "endsAt");

    private DemoLog() {}

    /** A request that arrived from a web server. */
    static void request(JsonNode command) {
        if (!ON) return;
        String type = command.path("type").asText();
        if (QUIET.contains(type)) return;
        Map<String, Object> fields = new LinkedHashMap<>();
        for (String key : SHOWN) {
            JsonNode value = command.get(key);
            if (value != null && value.isValueNode() && !value.asText().isEmpty()) fields.put(key, value.asText());
        }
        if (command.has("address") || command.has("phone")) fields.put("배송지", "(가림)");
        write("Node", "Java", "요청 " + type, fields);
    }

    /** The reply sent back for one request, with how long it took. */
    static void reply(Object answer, long millis) {
        if (!ON || !(answer instanceof Map<?, ?> map)) return;
        String type = String.valueOf(map.get("type"));
        if (QUIET.contains(type)) return;
        Map<String, Object> fields = pick(map);
        fields.put("처리시간", millis + "ms");
        write("Java", "Node", "응답 " + type, fields);
    }

    /** An event this server publishes to every server (through the database channel). */
    static void event(Map<String, Object> event) {
        if (!ON) return;
        String type = String.valueOf(event.get("type"));
        if (QUIET.contains(type)) return;
        write("Java", "모든 서버", "이벤트 " + type, pick(event));
    }

    private static Map<String, Object> pick(Map<?, ?> map) {
        Map<String, Object> fields = new LinkedHashMap<>();
        for (String key : SHOWN) {
            Object value = map.get(key);
            if (value instanceof Map<?, ?> nested) value = nested.get("content"); // CHAT_MESSAGE: show the text
            if (value == null || value instanceof Map || value instanceof List || String.valueOf(value).isEmpty()) continue;
            String text = String.valueOf(value);
            fields.put(key, text.length() > 28 ? text.substring(0, 28) + "…" : text);
        }
        return fields;
    }

    private static synchronized void write(String from, String to, String what, Map<String, Object> fields) {
        StringBuilder detail = new StringBuilder();
        fields.forEach((key, value) -> detail.append(detail.length() == 0 ? "" : " ").append(key).append('=').append(value));
        String thread = Thread.currentThread().getName();
        System.out.printf("%s  [%s → %s] %-28s %s  (%s)%n", LocalTime.now().format(CLOCK), from, to, what, detail, thread);
        if (FILE.isEmpty()) return;
        try (FileWriter out = new FileWriter(FILE, true)) {
            out.write(JSON.writeValueAsString(Map.of("t", System.currentTimeMillis(), "src", "java", "from", from, "to", to,
                    "via", "TCP", "type", what, "detail", detail.toString(), "thread", thread)) + "\n");
        } catch (IOException ignored) {
            // The log file is only for the demo; a request never fails over it.
        }
    }
}
