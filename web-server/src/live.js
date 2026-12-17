// 실시간 연결(WebSocket)
// Java 서버에서 온 이벤트를 알맞은 브라우저 화면으로 보내고, 경매를 "보고 있는 사람 수"를 센다.
import { WebSocket, WebSocketServer } from 'ws';
import { randomUUID } from 'node:crypto';
import { copyWithout, createPublicClient, nicknameOf, readAccessToken, supabase } from './common.js';
import { connectAuctionEvents, requestAuctionServer } from './auction-client.js';
import { demoLog, demoLogOn, summary } from './demo-log.js';

const clients = new Set(); // 지금 연결된 브라우저들

function isOpen(client) {
  return client.readyState === WebSocket.OPEN;
}

// 이 WebSocket이 누구의 화면인지 (쿠키의 로그인 토큰으로 한 번만 확인하고 기억)
async function socketUserId(socket) {
  if (socket.userId) {
    return socket.userId;
  }
  if (!socket.accessToken || !supabase) {
    return null;
  }
  try {
    const { data, error } = await createPublicClient().auth.getUser(socket.accessToken);
    if (error || !data.user) {
      return null;
    }
    socket.userId = data.user.id;
    const nickname = nicknameOf(data.user);
    if (nickname) {
      socket.demoName = nickname + ' 화면';
    }
    return socket.userId;
  } catch (error) {
    return null;
  }
}

// 모든 화면에 보내기 (브로드캐스트)
function sendToAll(text) {
  for (const client of clients) {
    if (isOpen(client)) {
      client.send(text);
    }
  }
}

// 채팅, 알림처럼 받을 사람이 정해진 이벤트는 그 사람 화면에만 보낸다.
async function sendIfMember(client, memberIds, text) {
  if (!isOpen(client)) {
    return;
  }
  const userId = await socketUserId(client);
  if (userId && memberIds.includes(userId) && isOpen(client)) {
    client.send(text);
  }
}

function sendToMembers(memberIds, message) {
  const text = JSON.stringify(message);
  for (const client of clients) {
    sendIfMember(client, memberIds, text);
  }
}

// 입찰한 본인 화면에만 mine: true를 붙여 보낸다. (누가 입찰했는지는 다른 사람에게 보내지 않는다)
async function sendWithMine(client, event, ownerId) {
  if (!isOpen(client)) {
    return;
  }
  const userId = await socketUserId(client);
  if (isOpen(client)) {
    const message = Object.assign({}, event);
    message.mine = Boolean(userId && userId === ownerId);
    client.send(JSON.stringify(message));
  }
}

// "지금 보고 있는 사람 수"
// 각 웹 서버는 자기에게 연결된 화면 수를 세서 Java에 보고하고, 다른 서버의 보고와 합쳐 보여 준다.
const viewerServerId = randomUUID();

const otherViewers = new Map(); // 다른 웹 서버들의 보고
const shownViewers = new Map(); // 화면에 마지막으로 보낸 숫자 (바뀔 때만 다시 보내려고)
const VIEWER_REPORT_MS = 10000;

const VIEWER_STALE_MS = 25000; // 25초 동안 보고가 없는 서버는 꺼진 것으로 본다.

function localViewers() {
  const byProduct = new Map();
  for (const client of clients) {
    if (!isOpen(client) || !client.watching) {
      continue;
    }
    if (!byProduct.has(client.watching)) {
      byProduct.set(client.watching, new Set());
    }
    byProduct.get(client.watching).add(client.viewer);
  }
  return byProduct;
}

function viewerTotal(productId, local) {
  let total = 0;
  if (local.has(productId)) {
    total = local.get(productId).size;
  }
  for (const [serverId, report] of otherViewers) {
    if (serverId !== viewerServerId) {
      total += Number(report.counts[productId] || 0);
    }
  }
  return total;
}

// 상품별 사람 수를 계산해서, 숫자가 바뀐 상품을 보고 있는 화면에만 보낸다.
function sendViewerCounts(onlyProductId = null) {
  const local = localViewers();
  const now = Date.now();
  for (const [serverId, report] of otherViewers) {
    if (now - report.at > VIEWER_STALE_MS) {
      otherViewers.delete(serverId);
    }
  }

  const watched = new Set();
  for (const client of clients) {
    if (client.watching) {
      watched.add(client.watching);
    }
  }
  for (const productId of Array.from(shownViewers.keys())) {
    if (!watched.has(productId)) {
      shownViewers.delete(productId);
    }
  }

  for (const productId of watched) {
    const count = viewerTotal(productId, local);
    const changed = shownViewers.get(productId) !== count;
    if (!changed && onlyProductId !== productId) {
      continue;
    }
    shownViewers.set(productId, count);
    const message = JSON.stringify({ type: 'VIEWER_COUNT', productId: productId, count: count });
    for (const client of clients) {
      if (isOpen(client) && client.watching === productId && (changed || client.needsViewerCount)) {
        client.send(message);
        client.needsViewerCount = false;
      }
    }
  }
}

let viewerReportTimer = null;
let viewerReporting = false;
let viewersChanged = false;

// 10초마다 (사람 수가 바뀌면 0.3초 뒤에) Java에 보고
async function sendViewerReport() {
  viewerReporting = true;
  viewersChanged = false;
  const counts = {};
  for (const [productId, viewers] of localViewers()) {
    counts[productId] = viewers.size;
  }
  try {
    await requestAuctionServer({ type: 'VIEWERS_REPORT', requestId: randomUUID(), serverId: viewerServerId, counts: counts });
  } catch (error) {
    // Java 서버가 잠깐 꺼져 있어도 다음 보고(10초 뒤) 때 다시 보내므로 넘어간다.
  }
  viewerReporting = false;
  let delay = VIEWER_REPORT_MS;
  if (viewersChanged) {
    delay = 300;
  }
  viewerReportTimer = setTimeout(sendViewerReport, delay);
}

function reportViewers() {
  viewersChanged = true;
  if (viewerReporting) {
    return;
  }
  clearTimeout(viewerReportTimer);
  viewerReportTimer = setTimeout(sendViewerReport, 300);
}

// 브라우저가 "이 경매를 보고 있어요"(WATCH)라고 알릴 때
function watch(socket, productId, viewer) {
  let next = null;
  if (Number.isSafeInteger(productId) && productId > 0) {
    next = productId;
  }
  if (typeof viewer === 'string' && /^[0-9a-f-]{36}$/.test(viewer)) {
    socket.viewer = viewer;
  }
  if (socket.watching === next) {
    return;
  }
  socket.watching = next;
  socket.needsViewerCount = Boolean(next);
  sendViewerCounts(next);
  reportViewers();
}

let demoBrowsers = 0;

// 시연 로그용: 이 화면으로 보내는 메시지를 터미널에도 찍는다.
function logOutgoingMessages(socket) {
  demoBrowsers++;
  socket.demoName = '브라우저#' + demoBrowsers;
  const send = socket.send.bind(socket);
  socket.send = function (data, options, callback) {
    try {
      const message = JSON.parse(data);
      demoLog('Node', socket.demoName, 'WebSocket', message.type, summary(message));
    } catch (error) {
      // 로그용으로만 읽는 것이라, 못 읽어도 메시지는 그대로 보낸다.
    }
    return send(data, options, callback);
  };
}

function membersOf(event) {
  if (event.memberIds) {
    return event.memberIds;
  }
  return [];
}

// 경매 끝: 모든 화면에 알리되, 낙찰자와 판매자 화면에는 youWon / youSold를 표시
function sendAuctionClosed(event) {
  for (const client of clients) {
    if (!isOpen(client)) {
      continue;
    }
    client.send(JSON.stringify({
      type: 'AUCTION_CLOSED', auctionId: event.auctionId, status: event.status,
      finalPrice: event.finalPrice, closedAt: event.closedAt,
      youWon: Boolean(client.userId) && client.userId === event.winnerId,
      youSold: Boolean(client.userId) && client.userId === event.sellerId
    }));
  }
}

function sendPrivateChatCreated(event) {
  const members = membersOf(event);
  for (const client of clients) {
    if (!isOpen(client) || !members.includes(client.userId)) {
      continue;
    }
    let role = 'buyer';
    if (client.userId === event.sellerId) {
      role = 'seller';
    }
    client.send(JSON.stringify({ type: 'PRIVATE_CHAT_CREATED', auctionId: event.auctionId, roomId: event.roomId, role: role }));
  }
}

// Java에서 온 이벤트를 종류에 따라 알맞은 화면으로 보낸다.
function routeAuctionEvent(event) {
  if (event.type !== 'VIEWERS') {
    demoLog('Java', 'Node', 'TCP', '이벤트 ' + event.type, summary(event));
  }

  switch (event.type) {
    case 'BID_ACCEPTED': {
      const publicEvent = copyWithout(event, 'bidderId'); // 입찰자 번호는 지우고 보냄
      for (const client of clients) {
        sendWithMine(client, publicEvent, event.bidderId);
      }
      break;
    }
    case 'FAVORITE_COUNT':
    case 'VIEW_COUNT':
    case 'MOLE_CLEARED':
    case 'PRODUCT_PROMOTED':
    case 'PRODUCT_UPDATED':
    case 'PRODUCT_REMOVED':
      sendToAll(JSON.stringify(event));
      break;
    case 'PRODUCT_CREATED': {
      const publicEvent = copyWithout(event, 'sellerId');
      for (const client of clients) {
        sendWithMine(client, publicEvent, event.sellerId);
      }
      break;
    }
    case 'VIEWERS':
      if (typeof event.serverId === 'string' && event.counts && typeof event.counts === 'object'
          && event.serverId !== viewerServerId) {
        otherViewers.set(event.serverId, { counts: event.counts, at: Date.now() });
        sendViewerCounts();
      }
      break;
    case 'CHAT_MESSAGE':
      sendToMembers(membersOf(event), { type: 'CHAT_MESSAGE', message: event.message });
      break;
    case 'CHAT_READ':
      sendToMembers(membersOf(event), { type: 'CHAT_READ', roomId: event.roomId, messageId: event.messageId });
      break;
    case 'CHAT_ROOM_CREATED':
      sendToMembers(membersOf(event), { type: 'CHAT_ROOM_CREATED', roomId: event.roomId });
      break;
    case 'NOTIFICATION':
      sendToMembers(membersOf(event), { type: 'NOTIFICATION', notification: event.notification });
      break;
    case 'TRADE_UPDATED':
      sendToMembers(membersOf(event), { type: 'TRADE_UPDATED', productId: event.productId });
      break;
    case 'OUTBID':
      sendToMembers(membersOf(event), {
        type: 'OUTBID', auctionId: event.auctionId, title: event.title, currentPrice: event.currentPrice
      });
      break;
    case 'LIKED_AUCTION_ENDING':
      sendToMembers(membersOf(event), {
        type: 'LIKED_AUCTION_ENDING', auctionId: event.auctionId, title: event.title, endsAt: event.endsAt
      });
      break;
    case 'AUCTION_CLOSED':
      sendAuctionClosed(event);
      break;
    case 'PRIVATE_CHAT_CREATED':
      sendPrivateChatCreated(event);
      break;
  }
}

// 서버가 켜질 때 한 번 부른다: WebSocket 서버를 붙이고, 보는 사람 수 보고와 Java 이벤트 받기를 시작한다.
export function startLive(server) {
  const webSockets = new WebSocketServer({ server: server, path: '/api/ws' });

  viewerReportTimer = setTimeout(sendViewerReport, VIEWER_REPORT_MS);

  setInterval(() => sendViewerCounts(), 5000).unref();

  // 브라우저 하나가 WebSocket으로 연결될 때
  webSockets.on('connection', (socket, request) => {
    clients.add(socket);
    if (demoLogOn) {
      logOutgoingMessages(socket);
    }
    socket.viewer = randomUUID();
    socket.send(JSON.stringify({ type: 'CONNECTED', service: 'eclipse-market-web' }));

    socket.on('message', data => {
      if (data.length > 200) { // 브라우저가 보내는 메시지는 WATCH뿐이라 짧다. 긴 메시지는 무시
        return;
      }
      try {
        const message = JSON.parse(data.toString('utf8'));
        if (message.type === 'WATCH') {
          let detail = '(경매 화면에서 나감)';
          if (message.productId) {
            detail = 'productId=' + message.productId;
          }
          demoLog(socket.demoName || '브라우저', 'Node', 'WebSocket', 'WATCH', detail);
          watch(socket, Number(message.productId), message.viewer);
        }
      } catch (error) {
        // 브라우저가 보낸 JSON이 깨져 있으면 그 메시지만 무시한다.
      }
    });

    socket.on('close', () => {
      clients.delete(socket); // 리스트에서 제거
      if (socket.watching) {
        socket.watching = null;
        sendViewerCounts();
        reportViewers();
      }
    });

    socket.accessToken = readAccessToken(request);
    socketUserId(socket);
  });

  connectAuctionEvents(routeAuctionEvent); // Java 서버 이벤트 받기 시작
}
