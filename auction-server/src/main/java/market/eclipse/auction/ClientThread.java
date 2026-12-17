package market.eclipse.auction;

import com.fasterxml.jackson.core.JsonProcessingException;
import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import java.io.BufferedReader;
import java.io.BufferedWriter;
import java.io.IOException;
import java.io.InputStreamReader;
import java.io.OutputStreamWriter;
import java.net.Socket;
import java.nio.charset.StandardCharsets;

// 클라이언트 연결 하나를 맡는 스레드
class ClientThread extends Thread {
    private static final ObjectMapper JSON = new ObjectMapper();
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
                        AuctionServerApplication.addSubscriber(link); // 이 연결로 이벤트도 받게 등록
                        answer = Reply.ok("SUBSCRIBED", requestId);
                    } else {
                        answer = Commands.handle(type, command, requestId);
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
                AuctionServerApplication.removeSubscriber(link);
            }
            closeQuietly(input, output, socket);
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
}
