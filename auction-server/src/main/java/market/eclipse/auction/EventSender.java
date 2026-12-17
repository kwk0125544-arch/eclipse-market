package market.eclipse.auction;

import java.util.Map;

// 이벤트(새 입찰, 새 채팅 등)를 보내는 쪽이 지켜야 할 약속
// 기능 객체들은 이 인터페이스만 알고, 실제로 어디로 보내는지는 몰라도 된다.
interface EventSender {
    void send(Map<String, Object> event);
}
