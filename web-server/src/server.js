import 'dotenv/config';
import express from 'express';
import { createServer } from 'node:http';
import net from 'node:net';
import { WebSocket, WebSocketServer } from 'ws';

const port = Number(process.env.WEB_PORT || 3000);
const auctionHost = process.env.AUCTION_SERVER_HOST || '127.0.0.1';
const auctionPort = Number(process.env.AUCTION_SERVER_PORT || 9100);

const app = express();
app.use(express.json());
app.use(express.static(new URL('../../frontend', import.meta.url).pathname));

app.get('/api/health', (_request, response) => {
  response.json({ service: 'eclipse-market-web', status: 'ok' });
});

const server = createServer(app);
const webSockets = new WebSocketServer({ server, path: '/ws' });
const clients = new Set();

webSockets.on('connection', socket => {
  clients.add(socket);
  socket.send(JSON.stringify({ type: 'CONNECTED', service: 'eclipse-market-web' }));
  socket.on('close', () => clients.delete(socket));
});

let buffer = '';
const auctionSocket = net.createConnection({ host: auctionHost, port: auctionPort });

auctionSocket.on('connect', () => {
  auctionSocket.write(JSON.stringify({ type: 'PING', source: 'web-server' }) + '\n');
});

auctionSocket.on('data', chunk => {
  buffer += chunk.toString('utf8');
  const lines = buffer.split('\n');
  buffer = lines.pop() || '';
  for (const line of lines) {
    if (!line.trim()) continue;
    for (const client of clients) {
      if (client.readyState === WebSocket.OPEN) client.send(line);
    }
  }
});

auctionSocket.on('error', error => {
  console.warn('Java auction server connection:', error.message);
});

server.listen(port, () => {
  console.log('Eclipse Market web server: http://localhost:' + port);
});

