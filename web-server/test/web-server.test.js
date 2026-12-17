// 웹 서버 자동 테스트 (npm test)
// 진짜 Java 서버와 Supabase 없이 돌아가도록, 가짜 Java 서버(TCP)를 띄우고 웹 서버를 켜서 확인한다.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import net from 'node:net';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { WebSocket } from 'ws';

const WEB_PORT = 3990;
const JAVA_PORT = 9190;
const base = 'http://127.0.0.1:' + WEB_PORT;

let fakeJava;
let webServer;
let subscriber = null; // 웹 서버가 SUBSCRIBE로 연결한 소켓 (여기로 이벤트를 보낸다)

// 가짜 Java 서버: SUBSCRIBE에는 SUBSCRIBED로, 나머지는 PONG으로 답한다.
function startFakeJava() {
  return new Promise(resolve => {
    fakeJava = net.createServer(socket => {
      let buffer = '';
      socket.on('data', chunk => {
        buffer += chunk.toString('utf8');
        let end = buffer.indexOf('\n');
        while (end >= 0) {
          const command = JSON.parse(buffer.slice(0, end));
          buffer = buffer.slice(end + 1);
          if (command.type === 'SUBSCRIBE') {
            subscriber = socket;
            socket.write(JSON.stringify({ type: 'SUBSCRIBED', requestId: command.requestId }) + '\n');
          } else {
            socket.write(JSON.stringify({ type: 'PONG', requestId: command.requestId }) + '\n');
          }
          end = buffer.indexOf('\n');
        }
      });
      socket.on('error', () => {});
    });
    fakeJava.listen(JAVA_PORT, '127.0.0.1', resolve);
  });
}

// 웹 서버 켜기. Supabase 값은 비워서 실제 계정에 접속하지 않게 한다.
function startWebServer() {
  return new Promise((resolve, reject) => {
    const serverFile = fileURLToPath(new URL('../src/server.js', import.meta.url));
    const env = Object.assign({}, process.env, {
      WEB_PORT: String(WEB_PORT),
      AUCTION_SERVER_HOST: '127.0.0.1',
      AUCTION_SERVER_PORT: String(JAVA_PORT),
      SUPABASE_URL: '',
      SUPABASE_PUBLISHABLE_KEY: '',
      DEMO_LOG: ''
    });
    webServer = spawn(process.execPath, [serverFile], { env: env });
    const timer = setTimeout(() => reject(new Error('web server did not start')), 10000);
    webServer.stdout.on('data', data => {
      if (data.toString().includes('web server')) {
        clearTimeout(timer);
        resolve();
      }
    });
  });
}

function waitFor(check) {
  return new Promise((resolve, reject) => {
    const started = Date.now();
    const timer = setInterval(() => {
      if (check()) {
        clearInterval(timer);
        resolve();
      } else if (Date.now() - started > 5000) {
        clearInterval(timer);
        reject(new Error('timed out'));
      }
    }, 20);
  });
}

before(async () => {
  await startFakeJava();
  await startWebServer();
});

after(() => {
  webServer.kill();
  if (subscriber) {
    subscriber.destroy();
  }
  fakeJava.close();
});

test('상태 확인 API는 Supabase 설정이 없다고 알려 준다', async () => {
  const response = await fetch(base + '/api/health');
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), { service: 'eclipse-market-web', status: 'ok', supabase: 'not-configured' });
});

test('화면 파일(index.html)을 보내 준다', async () => {
  const response = await fetch(base + '/');
  assert.equal(response.status, 200);
  const html = await response.text();
  assert.ok(html.includes('js/main.js'));
});

test('JSON 형식이 깨진 요청에는 400과 한글 안내를 보낸다', async () => {
  const response = await fetch(base + '/api/auth/login', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: '{broken'
  });
  assert.equal(response.status, 400);
  assert.deepEqual(await response.json(), { error: '요청 내용을 확인해 주세요.' });
});

test('Supabase 설정이 없으면 상품 목록은 503으로 답한다', async () => {
  const response = await fetch(base + '/api/products');
  assert.equal(response.status, 503);
  const body = await response.json();
  assert.ok(body.error.includes('.env'));
});

test('로그인하지 않고 입찰하면 401로 거절한다', async () => {
  const response = await fetch(base + '/api/auctions/1/bids', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ amount: 20000 })
  });
  assert.equal(response.status, 401);
});

test('로그아웃은 로그인 쿠키를 지운다', async () => {
  const response = await fetch(base + '/api/auth/logout', { method: 'POST' });
  assert.equal(response.status, 204);
  assert.ok(response.headers.get('set-cookie').startsWith('eclipse_access=;'));
});

test('Java 서버의 새 입찰 이벤트가 WebSocket으로 브라우저에 전달된다', async () => {
  await waitFor(() => subscriber !== null);
  const socket = new WebSocket('ws://127.0.0.1:' + WEB_PORT + '/api/ws');
  const received = [];
  socket.on('message', data => received.push(JSON.parse(data.toString())));
  await waitFor(() => received.some(message => message.type === 'CONNECTED'));

  // 가짜 Java 서버가 이벤트를 보낸다. 입찰자 번호(bidderId)는 브라우저로 가면 안 된다.
  const event = { type: 'BID_ACCEPTED', auctionId: 7, currentPrice: 21000, version: 3, bidderId: 'someone' };
  subscriber.write(JSON.stringify(event) + '\n');
  await waitFor(() => received.some(message => message.type === 'BID_ACCEPTED'));

  const bid = received.find(message => message.type === 'BID_ACCEPTED');
  assert.equal(bid.auctionId, 7);
  assert.equal(bid.currentPrice, 21000);
  assert.equal(bid.bidderId, undefined);
  assert.equal(bid.mine, false);
  socket.close();
});
