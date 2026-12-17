package market.eclipse.auction;

import java.util.Map;

interface EventSender {
    void send(Map<String, Object> event);
}
