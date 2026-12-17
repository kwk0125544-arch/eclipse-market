package market.eclipse.auction;

import java.util.HashMap;
import java.util.Map;

// 웹 서버에 돌려보낼 응답을 만드는 곳
// 모든 응답에는 종류(type)와 요청 번호(requestId)가 들어가서, 웹 서버가 어떤 요청의 답인지 알 수 있다.
final class Reply {
    private Reply() {
    }

    static Map<String, Object> ok(String type, String requestId) {
        Map<String, Object> result = new HashMap<>();
        result.put("type", type);
        result.put("requestId", requestId);
        return result;
    }

    // 거절 응답: 거절 종류와 이유(message)를 함께 보낸다.
    // 이유는 짧은 영어 문장으로 통일하고, 웹 서버가 이것을 보고 화면에 보여 줄 한글 문장으로 바꾼다.
    static Map<String, Object> fail(String type, String requestId, String message) {
        Map<String, Object> result = ok(type, requestId);
        result.put("message", message);
        return result;
    }
}
