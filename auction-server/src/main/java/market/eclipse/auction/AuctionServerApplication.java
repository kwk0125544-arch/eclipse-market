package market.eclipse.auction;

import java.io.BufferedReader;
import java.io.BufferedWriter;
import java.io.IOException;
import java.io.InputStreamReader;
import java.io.OutputStreamWriter;
import java.net.ServerSocket;
import java.net.Socket;
import java.nio.charset.StandardCharsets;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;

public final class AuctionServerApplication {
    private static final int DEFAULT_PORT = 9100;

    private AuctionServerApplication() {
    }

    public static void main(String[] args) throws IOException {
        int port = Integer.parseInt(
                System.getenv().getOrDefault("AUCTION_SERVER_PORT", String.valueOf(DEFAULT_PORT)));
        ExecutorService clients = Executors.newCachedThreadPool();

        try (ServerSocket serverSocket = new ServerSocket(port)) {
            System.out.printf("Eclipse Market auction server listening on %d%n", port);
            while (!serverSocket.isClosed()) {
                Socket socket = serverSocket.accept();
                clients.submit(() -> handleClient(socket));
            }
        } finally {
            clients.shutdown();
        }
    }

    private static void handleClient(Socket socket) {
        try (socket;
             BufferedReader reader = new BufferedReader(
                     new InputStreamReader(socket.getInputStream(), StandardCharsets.UTF_8));
             BufferedWriter writer = new BufferedWriter(
                     new OutputStreamWriter(socket.getOutputStream(), StandardCharsets.UTF_8))) {
            String line;
            while ((line = reader.readLine()) != null) {
                if (line.contains("\"type\":\"PING\"")) {
                    writer.write("{\"type\":\"PONG\",\"service\":\"auction-server\"}\n");
                } else {
                    writer.write("{\"type\":\"ERROR\",\"message\":\"Unsupported command\"}\n");
                }
                writer.flush();
            }
        } catch (IOException error) {
            System.err.println("Client disconnected: " + error.getMessage());
        }
    }
}

