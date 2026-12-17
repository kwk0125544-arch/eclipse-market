import { appendFileSync } from 'node:fs';

// 시연용 통신 로그 (DEMO_LOG=1일 때만)
// 브라우저 ↔ Node ↔ Java 사이에 오가는 메시지를 한 줄씩 터미널에 보여 준다.
export const demoLogOn = process.env.DEMO_LOG === '1';
const file = process.env.DEMO_LOG_FILE || '';

const SHOWN = ['productId', 'auctionId', 'roomId', 'messageId', 'amount', 'currentPrice', 'finalPrice', // 로그에 보여 줄 항목만 고른 목록
  'extended', 'status', 'stage', 'itemId', 'rating', 'method', 'saleType', 'title', 'count', 'favoriteCount',
  'viewCount', 'nickname', 'minimum', 'message', 'content', 'youWon', 'youSold', 'role', 'endsAt', 'version'];

function short(value) {
  if (typeof value === 'string' && value.length > 28) {
    return value.slice(0, 28) + '…';
  }
  return value;
}

export function summary(message) {
  if (!message || typeof message !== 'object') return '';
  const parts = [];
  for (const key of SHOWN) {
    let value = message[key];
    if (value === undefined || value === null || value === '') continue;
    if (key === 'message' && typeof value === 'object') value = value.content;
    if (typeof value === 'object') continue;
    parts.push(key + '=' + short(value));
  }
  if (message.address || message.recipient || message.phone) parts.push('배송지=(가림)'); // | message.recipient || message.phone) parts.push('배송지=(가림)');|개인 정보는 가림
  return parts.join(' ');
}

function pad(number, size) {
  return String(number).padStart(size, '0');
}

function clock(date) {
  return pad(date.getHours(), 2) + ':' + pad(date.getMinutes(), 2) + ':' + pad(date.getSeconds(), 2)
    + '.' + pad(date.getMilliseconds(), 3);
}

export function demoLog(from, to, via, type, detail = '') {
  if (!demoLogOn) return;
  const now = new Date();
  let line = clock(now) + '  [' + from + ' → ' + to + '] ' + via.padEnd(9) + ' ' + type;
  if (detail) {
    line += '  ' + detail;
  }
  console.log(line);
  if (file) {
    const record = { t: now.getTime(), src: 'node', from: from, to: to, via: via, type: type, detail: detail };
    try {
      appendFileSync(file, JSON.stringify(record) + '\n');
    } catch (error) {
      // 로그 파일을 못 써도 서버 동작에는 영향이 없으므로 넘어간다.
    }
  }
}
