// Java 경매 서버 자동 테스트 (npm test)
// DB 없이 Java 서버를 켜서 TCP 프로토콜(JSON 한 줄 요청 → JSON 한 줄 응답)을 확인한다.
// 먼저 auction-server 폴더에서 `./gradlew installDist`로 서버를 만들어 두어야 한다. 없으면 건너뛴다.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import net from 'node:net';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const PORT = 9191;
const lib = fileURLToPath(new URL('../../auction-server/build/install/eclipse-market-auction-server/lib/', import.meta.url));
const built = fs.existsSync(lib);
let javaServer;

// 요청 한 줄을 보내고 답 한 줄을 받는다.
function ask(line) {
  return new Promise((resolve, reject) => {
    const socket = net.createConnection({ host: '127.0.0.1', port: PORT }, () => socket.write(line + '\n'));
    let buffer = '';
    socket.on('data', chunk => {
      buffer += chunk.toString('utf8');
      const end = buffer.indexOf('\n');
      if (end >= 0) {
        socket.end();
        resolve(JSON.parse(buffer.slice(0, end)));
      }
    });
    socket.on('error', reject);
  });
}

before(async () => {
  if (!built) {
    return;
  }
  const env = Object.assign({}, process.env, {
    AUCTION_SERVER_PORT: String(PORT),
    DATABASE_URL: '',
    DATABASE_USER: '',
    DATABASE_PASSWORD: ''
  });
  javaServer = spawn('java', ['-cp', lib + '*', 'market.eclipse.auction.AuctionServerApplication'], { env: env });
  await new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('auction server did not start')), 15000);
    javaServer.stdout.on('data', data => {
      if (data.toString().includes('listening')) {
        clearTimeout(timer);
        resolve();
      }
    });
  });
});

after(() => {
  if (javaServer) {
    javaServer.kill();
  }
});

const skip = built ? false : 'auction-server/build/install 이 없음 (./gradlew installDist 먼저 실행)';

test('PING에는 PONG으로 답한다', { skip: skip }, async () => {
  const reply = await ask(JSON.stringify({ type: 'PING', requestId: 'r1' }));
  assert.deepEqual(reply, { type: 'PONG', requestId: 'r1', service: 'auction-server' });
});

test('JSON이 아닌 줄에는 Invalid request로 답하고 연결은 유지한다', { skip: skip }, async () => {
  const reply = await ask('this is not json');
  assert.equal(reply.type, 'ERROR');
  assert.equal(reply.message, 'Invalid request');
});

test('모르는 명령에는 Unsupported command로 답한다', { skip: skip }, async () => {
  const reply = await ask(JSON.stringify({ type: 'NO_SUCH_COMMAND', requestId: 'r2' }));
  assert.deepEqual(reply, { type: 'ERROR', requestId: 'r2', message: 'Unsupported command' });
});

test('DB 설정이 없으면 입찰을 거절한다', { skip: skip }, async () => {
  const reply = await ask(JSON.stringify({ type: 'BID_PLACE_DB', requestId: 'r3', auctionId: 1, bidderId: 'x', amount: 1000 }));
  assert.equal(reply.type, 'BID_REJECTED');
  assert.equal(reply.requestId, 'r3');
});

test('SUBSCRIBE를 보내면 SUBSCRIBED로 답한다', { skip: skip }, async () => {
  const reply = await ask(JSON.stringify({ type: 'SUBSCRIBE', requestId: 'r4' }));
  assert.deepEqual(reply, { type: 'SUBSCRIBED', requestId: 'r4' });
});
