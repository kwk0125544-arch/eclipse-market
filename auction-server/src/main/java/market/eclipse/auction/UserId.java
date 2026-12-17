package market.eclipse.auction;

import java.util.UUID;

// 웹 서버가 보낸 사용자 번호(UUID 글자)를 UUID로 바꾸는 곳
final class UserId {
    private UserId() {
    }

    // 형식이 틀리거나 비어 있으면 null을 돌려준다. (부르는 쪽에서 "Invalid user"로 거절)
    static UUID parse(String text) {
        try {
            return UUID.fromString(text);
        } catch (IllegalArgumentException | NullPointerException invalid) {
            return null;
        }
    }
}
