// 웹 서버 (Node.js + Express)
// - 브라우저의 HTTP 요청을 받아 로그인을 확인한 뒤, 입찰/채팅/결제 같은 일은 Java 경매 서버에 TCP로 맡긴다.
// - Java 서버가 보내는 이벤트는 WebSocket으로 브라우저 화면에 바로 전달한다. (live.js)
// - 기능별 API는 routes 폴더에 나눠 두었다.
import './env.js';
import express from 'express';
import { fileURLToPath } from 'node:url';
import { createServer } from 'node:http';
import { demoLog, demoLogOn } from './demo-log.js';
import { supabase } from './common.js';
import { startLive } from './live.js';
import authRoutes from './routes/auth.js';
import pointRoutes from './routes/points.js';
import productRoutes from './routes/products.js';
import tradeRoutes from './routes/trades.js';
import auctionRoutes from './routes/auctions.js';
import chatRoutes from './routes/chat.js';

const port = Number(process.env.WEB_PORT || 3000);
const app = express();

app.use(express.json());

app.use('/api', (request, response, next) => {
  if (demoLogOn && request.method !== 'GET') {
    demoLog('브라우저', 'Node', 'HTTP', request.method + ' /api' + request.path);
  }
  next();
});

app.use(express.static(fileURLToPath(new URL('../../frontend/', import.meta.url))));

app.use('/api/auth', (request, response, next) => {
  response.set('Cache-Control', 'no-store');
  next();
});

app.get('/api/health', (request, response) => {
  let state = 'not-configured';
  if (supabase) {
    state = 'configured';
  }
  response.json({ service: 'eclipse-market-web', status: 'ok', supabase: state });
});

// 기능별 API (routes 폴더)
app.use(pointRoutes);
app.use(productRoutes);
app.use(tradeRoutes);
app.use(auctionRoutes);
app.use(chatRoutes);
app.use(authRoutes);

// 라우트에서 넘어온 오류를 받는 곳: 서버 쪽 문제는 로그를 남기고 500으로 답한다.
app.use((error, request, response, next) => {
  if (response.headersSent) {
    return next(error);
  }
  // JSON 형식이 깨진 요청처럼 브라우저 쪽 잘못이면 400번대로 답한다.
  if (error.status >= 400 && error.status < 500) {
    return response.status(error.status).json({ error: '요청 내용을 확인해 주세요.' });
  }
  console.error('Request failed:', request.method, request.path, error.message);
  return response.status(500).json({ error: '서버에서 문제가 생겼어요. 잠시 후 다시 시도해 주세요.' });
});

// HTTP 서버와 WebSocket 서버가 같은 포트를 쓴다. (WebSocket 주소: /api/ws)
const server = createServer(app);
startLive(server);

server.listen(port, () => {
  console.log('Eclipse Market web server: http://localhost:' + port);
});
