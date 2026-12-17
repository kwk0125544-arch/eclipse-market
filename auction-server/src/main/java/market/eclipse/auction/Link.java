package market.eclipse.auction;

import com.fasterxml.jackson.databind.ObjectMapper;
import java.io.BufferedWriter;
import java.io.IOException;

// 연결 하나에 쓰는 통로
// 응답과 이벤트가 동시에 쓰여도 줄이 섞이지 않도록 synchronized로 한 번에 하나씩 보낸다.
class Link {
    private static final ObjectMapper JSON = new ObjectMapper();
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
