import { config } from 'dotenv';
import express from 'express';
import { createServer } from 'node:http';
import { fileURLToPath } from 'node:url';
import net from 'node:net';
import { createClient } from '@supabase/supabase-js';
import { WebSocket, WebSocketServer } from 'ws';

config({ path: fileURLToPath(new URL('../../.env', import.meta.url)) });

const port = Number(process.env.WEB_PORT || 3000);
const auctionHost = process.env.AUCTION_SERVER_HOST || '127.0.0.1';
const auctionPort = Number(process.env.AUCTION_SERVER_PORT || 9100);
const supabaseUrl = process.env.SUPABASE_URL;
const supabaseKey = process.env.SUPABASE_PUBLISHABLE_KEY;
const supabase = supabaseUrl && supabaseKey && !supabaseKey.startsWith('PASTE_')
  ? createClient(supabaseUrl, supabaseKey, {
      auth: { persistSession: false, autoRefreshToken: false }
    })
  : null;

const app = express();
app.use(express.json());
app.use(express.static(new URL('../../frontend', import.meta.url).pathname));

app.get('/api/health', (_request, response) => {
  response.json({
    service: 'eclipse-market-web',
    status: 'ok',
    supabase: supabase ? 'configured' : 'not-configured'
  });
});

app.get('/api/products', async (_request, response) => {
  if (!supabase) {
    return response.status(503).json({ error: 'Supabase is not configured' });
  }

  const { data, error } = await supabase
    .from('products')
    .select('id, sale_type, title, category, condition_grade, price, image_path, status, created_at')
    .eq('status', 'OPEN')
    .order('created_at', { ascending: false });

  if (error) {
    return response.status(500).json({ error: error.message });
  }

  return response.json({ products: data });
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

