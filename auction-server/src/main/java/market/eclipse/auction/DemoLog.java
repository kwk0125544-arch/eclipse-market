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

// 시연용 통신 로그
// DEMO_LOG=1로 켜면 Node와 Java 사이에 오가는 요청, 응답, 이벤트를 한 줄씩 화면에 보여 준다.
// 꺼져 있으면 아무 일도 하지 않는다.
final class DemoLog {
    static final boolean ON = "1".equals(System.getenv("DEMO_LOG"));
    private static final String FILE = System.getenv().getOrDefault("DEMO_LOG_FILE", "");
    private static final ObjectMapper JSON = new ObjectMapper();
    private static final DateTimeFormatter CLOCK = DateTimeFormatter.ofPattern("HH:mm:ss.SSS");
    private static final Set<String> QUIET = Set.of("VIEWERS_REPORT", "VIEWERS_SHARED", "VIEWERS", "PING", "PONG"); // 너무 자주 오가서 로그에서 뺄 메시지
    private static final List<String> SHOWN = List.of("productId", "auctionId", "roomId", "messageId", "amount", // 로그에 보여 줄 항목만 골라 둔 목록
            "currentPrice", "finalPrice", "extended", "status", "stage", "itemId", "rating", "method", "saleType",
            "title", "count", "favoriteCount", "viewCount", "nickname", "minimum", "content", "message", "endsAt");

    private DemoLog() {
    }

    static void request(JsonNode command) {
        if (!ON) {
            return;
        }
        String type = command.path("type").asText();
        if (QUIET.contains(type)) {
            return;
        }
        Map<String, Object> fields = new LinkedHashMap<>();
        for (String key : SHOWN) {
            JsonNode value = command.get(key);
            if (value != null && value.isValueNode() && !value.asText().isEmpty()) {
                fields.put(key, value.asText());
            }
        }
        // | command.has("phone")) {|개인 정보인 배송지는 로그에 남기지 않는다.
        if (command.has("address") || command.has("phone")) {
            fields.put("배송지", "(가림)");
        }
        write("Node", "Java", "요청 " + type, fields);
    }

    static void reply(Object answer, long millis) {
        if (!ON || !(answer instanceof Map)) {
            return;
        }
        Map<?, ?> map = (Map<?, ?>) answer;
        String type = String.valueOf(map.get("type"));
        if (QUIET.contains(type)) {
            return;
        }
        Map<String, Object> fields = pick(map);
        fields.put("처리시간", millis + "ms");
        write("Java", "Node", "응답 " + type, fields);
    }

    static void event(Map<String, Object> event) {
        if (!ON) {
            return;
        }
        String type = String.valueOf(event.get("type"));
        if (QUIET.contains(type)) {
            return;
        }
        write("Java", "모든 서버", "이벤트 " + type, pick(event));
    }

    private static Map<String, Object> pick(Map<?, ?> map) {
        Map<String, Object> fields = new LinkedHashMap<>();
        for (String key : SHOWN) {
            Object value = map.get(key);
            if (value instanceof Map) {
                value = ((Map<?, ?>) value).get("content");
            }
            if (value == null || value instanceof Map || value instanceof List || String.valueOf(value).isEmpty()) {
                continue;
            }
            String text = String.valueOf(value);
            fields.put(key, text.length() > 28 ? text.substring(0, 28) + "…" : text);
        }
        return fields;
    }

    // 여러 스레드가 동시에 써도 줄이 섞이지 않게 synchronized
    private static synchronized void write(String from, String to, String what, Map<String, Object> fields) {
        StringBuilder detail = new StringBuilder();
        for (Map.Entry<String, Object> field : fields.entrySet()) {
            if (detail.length() > 0) {
                detail.append(" ");
            }
            detail.append(field.getKey()).append('=').append(field.getValue());
        }
        String thread = Thread.currentThread().getName();
        System.out.printf("%s  [%s → %s] %-28s %s  (%s)%n", LocalTime.now().format(CLOCK), from, to, what, detail, thread);
        if (FILE.isEmpty()) {
            return;
        }
        try (FileWriter out = new FileWriter(FILE, true)) {
            out.write(JSON.writeValueAsString(Map.of("t", System.currentTimeMillis(), "src", "java", "from", from, "to", to,
                    "via", "TCP", "type", what, "detail", detail.toString(), "thread", thread)) + "\n");
        } catch (IOException ignored) {
            // 로그 파일을 못 써도 서버 동작에는 영향이 없으므로 넘어간다.
        }
    }
}
