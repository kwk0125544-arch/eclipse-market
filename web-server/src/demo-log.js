// 시연용 통신 로그. Off unless DEMO_LOG=1: then every message between the browser, this web server
// and the Java server is printed (and, with DEMO_LOG_FILE, written as one JSON line each), so a demo
// can show the protocol as it happens. Only safe fields are shown: never tokens, passwords,
// account ids, phone numbers or addresses.
import { appendFileSync } from 'node:fs';

export const demoLogOn = process.env.DEMO_LOG === '1';
const file = process.env.DEMO_LOG_FILE || '';

// Fields that may appear in the log. Chat text is shown so a demo can follow the conversation.
const SHOWN = ['productId', 'auctionId', 'roomId', 'messageId', 'amount', 'currentPrice', 'finalPrice',
  'extended', 'status', 'stage', 'itemId', 'rating', 'method', 'saleType', 'title', 'count', 'favoriteCount',
  'viewCount', 'nickname', 'minimum', 'message', 'content', 'youWon', 'youSold', 'role', 'endsAt', 'version'];

function short(value) {
  if (typeof value === 'string') return value.length > 28 ? `${value.slice(0, 28)}…` : value;
  return value;
}

// The fields of a message worth showing, written as key=value.
export function summary(message) {
  if (!message || typeof message !== 'object') return '';
  const parts = [];
  for (const key of SHOWN) {
    let value = message[key];
    if (value === undefined || value === null || value === '') continue;
    if (key === 'message' && typeof value === 'object') value = value.content; // CHAT_MESSAGE carries the message object
    if (typeof value === 'object') continue;
    parts.push(`${key}=${short(value)}`);
  }
  if (message.address || message.recipient || message.phone) parts.push('배송지=(가림)');
  return parts.join(' ');
}

const pad = n => String(n).padStart(2, '0');
function clock(date) {
  return `${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}.${String(date.getMilliseconds()).padStart(3, '0')}`;
}

/** from, to: '브라우저', 'Node', 'Java'; via: 'HTTP', 'WebSocket', 'TCP'. */
export function demoLog(from, to, via, type, detail = '') {
  if (!demoLogOn) return;
  const now = new Date();
  console.log(`${clock(now)}  [${from} → ${to}] ${via.padEnd(9)} ${type}${detail ? '  ' + detail : ''}`);
  if (file) {
    try { appendFileSync(file, JSON.stringify({ t: now.getTime(), src: 'node', from, to, via, type, detail }) + '\n'); }
    catch { /* The log file is only for the demo; never fail a request over it. */ }
  }
}
