import net from 'node:net';
import { randomUUID } from 'node:crypto';
import { demoLog, summary } from './demo-log.js';

const MAX_REPLY_LENGTH = 1024 * 1024;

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
    socket.setTimeout(8000);

    socket.on('connect', () => {
      if (shown) {
        demoLog('Node', 'Java', 'TCP', command.type, summary(command));
      }
      socket.write(JSON.stringify(command) + '\n');
    });

    socket.on('data', chunk => {
      reply += chunk;
      if (reply.length > MAX_REPLY_LENGTH) {
        socket.destroy(new Error('Auction response too large'));
        return;
      }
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
    const lines = buffer.split('\n');
    buffer = lines.pop();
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
    setTimeout(() => connectAuctionEvents(onEvent), 3000);
  });
}
