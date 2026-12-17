import net from 'node:net';
import { randomUUID } from 'node:crypto';
import { demoLog, summary } from './demo-log.js';

// Java 경매 서버와 TCP로 이야기하는 부분
// - requestAuctionServer: 요청 하나를 보내고 답 한 줄을 받으면 연결을 닫는다.
// - connectAuctionEvents: 연결 하나를 계속 열어 두고 Java가 먼저 보내는 이벤트를 받는다.

const MAX_REPLY_LENGTH = 1024 * 1024; // 답이 너무 크면 끊는다 (1MB)

function auctionAddress() {
  return {
    host: process.env.AUCTION_SERVER_HOST || '127.0.0.1',
    port: Number(process.env.AUCTION_SERVER_PORT || 9100)
  };
}

export function requestAuctionServer(command) {
  return new Promise((resolve, reject) => {
    const socket = net.createConnection(auctionAddress());
    const started = Date.now();
    const shown = command.type !== 'VIEWERS_REPORT';
    let reply = '';
    socket.setEncoding('utf8');
    socket.setTimeout(8000); // 8초 안에 답이 없으면 실패

    socket.on('connect', () => {
      if (shown) {
        demoLog('Node', 'Java', 'TCP', command.type, summary(command));
      }
      socket.write(JSON.stringify(command) + '\n'); // JSON 한 줄 = 요청 하나
    });

    socket.on('data', chunk => {
      reply += chunk;
      if (reply.length > MAX_REPLY_LENGTH) {
        socket.destroy(new Error('Auction response too large'));
        return;
      }
      // 데이터가 여러 번 나눠 올 수 있으므로 줄바꿈이 올 때까지 모은다.
      const end = reply.indexOf('\n');
      if (end < 0) {
        return;
      }
      let result;
      try {
        result = JSON.parse(reply.slice(0, end));
      } catch (error) {
        socket.destroy(error);
        return;
      }
      if (shown) {
        const detail = summary(result) + ' (' + (Date.now() - started) + 'ms)';
        demoLog('Java', 'Node', 'TCP', result.type, detail.trim());
      }
      socket.end();
      resolve(result);
    });

    socket.on('timeout', () => {
      socket.destroy(new Error('Auction server timeout'));
    });
    socket.on('error', reject);
    socket.on('close', () => {
      if (!reply.includes('\n')) {
        reject(new Error('Auction server disconnected'));
      }
    });
  });
}

export function connectAuctionEvents(onEvent) {
  const socket = net.createConnection(auctionAddress());
  let buffer = '';

  socket.on('connect', () => {
    console.log('Subscribed to Java auction server events');
    const subscribe = { type: 'SUBSCRIBE', requestId: randomUUID(), source: 'web-server' };
    socket.write(JSON.stringify(subscribe) + '\n');
  });

  socket.on('data', chunk => {
    buffer += chunk.toString('utf8');
    // 여러 이벤트가 한 번에 오거나, 한 이벤트가 나눠 올 수 있어 줄 단위로 자른다.
    const lines = buffer.split('\n');
    buffer = lines.pop(); // 아직 덜 온 마지막 줄은 다음 데이터와 합친다.
    for (const line of lines) {
      if (line.trim() === '') {
        continue;
      }
      try {
        onEvent(JSON.parse(line));
      } catch (error) {
        console.warn('Bad auction event:', error.message);
      }
    }
  });

  socket.on('error', error => {
    console.warn('Java auction server connection:', error.message);
  });

  socket.on('close', () => {
    // Java 서버가 다시 켜질 수 있으니 3초 뒤 다시 연결
    setTimeout(() => connectAuctionEvents(onEvent), 3000);
  });
}
