import { config } from 'dotenv';
import express from 'express';
import { createServer } from 'node:http';
import { randomUUID } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import net from 'node:net';
import { createClient } from '@supabase/supabase-js';
import multer from 'multer';
import { WebSocket, WebSocketServer } from 'ws';
import { demoLog, demoLogOn, summary } from './demo-log.js';

config({ path: fileURLToPath(new URL('../../.env', import.meta.url)) });

const port = Number(process.env.WEB_PORT || 3000);
const auctionHost = process.env.AUCTION_SERVER_HOST || '127.0.0.1';
const auctionPort = Number(process.env.AUCTION_SERVER_PORT || 9100);
const supabaseUrl = process.env.SUPABASE_URL;
const supabaseKey = process.env.SUPABASE_PUBLISHABLE_KEY;
const isSupabaseConfigured = Boolean(supabaseUrl && supabaseKey && !supabaseKey.startsWith('PASTE_'));
const createPublicClient = () => createClient(supabaseUrl, supabaseKey, {
      auth: { persistSession: false, autoRefreshToken: false }
    });
const createUserClient = token => createClient(supabaseUrl, supabaseKey, {
  global: { headers: { Authorization: `Bearer ${token}` } },
  auth: { persistSession: false, autoRefreshToken: false }
});
const supabase = isSupabaseConfigured ? createPublicClient() : null;
const productImagesBucket = 'product-images';
const productImageUpload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 5 * 1024 * 1024, files: 1 }
}).single('image');

const app = express();
app.use(express.json());
// 시연용 통신 로그: each change the browser asks for (POST, PUT, DELETE) shows as one HTTP line.
app.use('/api', (request, _response, next) => {
  if (demoLogOn && request.method !== 'GET') demoLog('브라우저', 'Node', 'HTTP', `${request.method} /api${request.path}`);
  next();
});
app.use(express.static(fileURLToPath(new URL('../../frontend/', import.meta.url))));

const authCookie = 'eclipse_access';
const authCookieOptions = {
  httpOnly: true,
  sameSite: 'strict',
  secure: process.env.NODE_ENV === 'production',
  path: '/api'
};

app.use('/api/auth', (_request, response, next) => {
  response.set('Cache-Control', 'no-store');
  next();
});

function setAuthCookie(response, session) {
  response.cookie(authCookie, session.access_token, {
    ...authCookieOptions,
    maxAge: session.expires_in * 1000
  });
}

function account(user) {
  return { id: user.id, email: user.email, nickname: user.user_metadata?.nickname };
}

function readAccessToken(request) {
  return request.headers.cookie?.match(/(?:^|;\s*)eclipse_access=([\w.-]+)/)?.[1] || null;
}

// Asking Supabase "who owns this token?" takes a network round trip, so a
// confirmed answer is reused for a short time (chat sends several requests).
const verifiedUsers = new Map();
const VERIFIED_USER_MS = 60_000;

async function userFromToken(token) {
  const cached = verifiedUsers.get(token);
  if (cached && cached.expires > Date.now()) return cached.user;
  verifiedUsers.delete(token);
  const { data, error } = await createPublicClient().auth.getUser(token);
  if (error || !data.user) return null;
  if (verifiedUsers.size > 500) verifiedUsers.clear();
  verifiedUsers.set(token, { user: data.user, expires: Date.now() + VERIFIED_USER_MS });
  return data.user;
}

async function signedInUser(request, response) {
  const token = readAccessToken(request);
  if (!token || !supabase) {
    response.status(401).json({ error: '로그인이 필요합니다.' });
    return null;
  }
  const user = await userFromToken(token);
  if (!user) {
    response.status(401).json({ error: '다시 로그인해 주세요.' });
    return null;
  }
  return user;
}

app.get('/api/event/mole/status', async (request, response) => {
  const user = await signedInUser(request, response);
  if (!user) return;
  const { data, error } = await createUserClient(readAccessToken(request)).rpc('mole_event_status');
  if (error) return response.status(503).json({ error: '이벤트 상태를 확인할 수 없어요.' });
  return response.json({ playedToday: Boolean(data) });
});

app.post('/api/event/mole/start', async (request, response) => {
  const user = await signedInUser(request, response);
  if (!user) return;
  const { data, error } = await createUserClient(readAccessToken(request)).rpc('mole_event_start');
  if (error) return response.status(503).json({ error: '이벤트 참여를 시작할 수 없어요.' });
  if (!data) return response.status(409).json({ error: '오늘은 이미 참여했어요. 내일 다시 도전해 주세요.' });
  // The Java server starts the timer for stage 1 and checks every stage from here on.
  const run = await requestAuctionServer({ type: 'MOLE_START', requestId: randomUUID(), userId: user.id }).catch(() => null);
  if (run?.type !== 'MOLE_STARTED') return response.status(503).json({ error: '이벤트 서버에 연결할 수 없어요.' });
  return response.json({ started: true });
});

// Each later stage starts, and every stage clear is checked, on the Java server.
app.post('/api/event/mole/stage/:stage/:step', async (request, response) => {
  const user = await signedInUser(request, response);
  if (!user) return;
  const stage = Number(request.params.stage);
  const step = request.params.step;
  if (!Number.isInteger(stage) || stage < 1 || stage > 5 || !['start', 'clear'].includes(step)) return response.sendStatus(400);
  let result;
  try {
    result = await requestAuctionServer({ type: step === 'start' ? 'MOLE_STAGE_START' : 'MOLE_STAGE_CLEAR',
      requestId: randomUUID(), userId: user.id, stage });
  } catch {
    return response.status(503).json({ error: '이벤트 서버에 연결할 수 없어요.' });
  }
  if (result.type === 'MOLE_REJECTED') {
    const messages = {
      'Too fast': '기록이 너무 빨라서 인정되지 않았어요.',
      'Stage not ready': '진행 순서가 맞지 않아요. 오늘의 도전이 끝났어요.'
    };
    return response.status(messages[result.message] ? 409 : 503)
      .json({ error: messages[result.message] || '결과를 저장하지 못했어요.' });
  }
  return response.json({ nextStage: result.nextStage ?? null, unlockedEmoticons: Boolean(result.unlockedEmoticons),
    points: result.points ?? null, balance: result.balance ?? null });
});

// 포인트: balance, tickets held, whether the mole emoticons are unlocked, the shop and history.
app.get('/api/points', async (request, response) => {
  const user = await signedInUser(request, response);
  if (!user) return;
  try {
    const result = await requestAuctionServer({ type: 'POINT_BALANCE', requestId: randomUUID(), userId: user.id });
    if (result.type !== 'POINTS') return response.status(503).json({ error: '포인트 정보를 불러올 수 없어요.' });
    const { type, requestId, ...points } = result;
    return response.json(points);
  } catch {
    return response.status(503).json({ error: '경매 서버에 연결할 수 없습니다.' });
  }
});

// 상품 홍보권: buy a ticket with points, then use it on your own product. The Java server locks the
// balance while buying and the product while using a ticket.
app.post('/api/items/:itemId/buy', async (request, response) => {
  const user = await signedInUser(request, response);
  if (!user) return;
  try {
    const result = await requestAuctionServer({ type: 'ITEM_BUY', requestId: randomUUID(), userId: user.id,
      itemId: String(request.params.itemId).slice(0, 30) });
    if (result.type !== 'ITEM_BOUGHT') {
      const messages = { 'Not enough points': '포인트가 부족해요.', 'Unknown item': '없는 상품이에요.' };
      return response.status(messages[result.message] ? 409 : 503).json({ error: messages[result.message] || '구매하지 못했어요.' });
    }
    return response.json({ itemId: result.itemId, quantity: result.quantity, balance: result.balance });
  } catch {
    return response.status(503).json({ error: '경매 서버에 연결할 수 없습니다.' });
  }
});

app.post('/api/items/:itemId/use', async (request, response) => {
  const user = await signedInUser(request, response);
  if (!user) return;
  const productId = Number(request.body?.productId);
  if (!Number.isSafeInteger(productId) || productId <= 0) return response.sendStatus(400);
  try {
    const result = await requestAuctionServer({ type: 'ITEM_USE', requestId: randomUUID(), userId: user.id,
      itemId: String(request.params.itemId).slice(0, 30), productId });
    if (result.type !== 'ITEM_USED') {
      const messages = {
        'No ticket': '가진 이용권이 없어요. 포인트 상점에서 살 수 있어요.',
        'Not your product': '내 상품에만 쓸 수 있어요.',
        'Product closed': '판매가 끝난 상품이에요.',
        'Auctions only': '경매 상품에만 쓸 수 있어요.'
      };
      return response.status(messages[result.message] ? 409 : 503).json({ error: messages[result.message] || '이용권을 쓰지 못했어요.' });
    }
    return response.json({ productId: result.productId, bumpedAt: result.bumpedAt, highlightUntil: result.highlightUntil, left: result.left });
  } catch {
    return response.status(503).json({ error: '경매 서버에 연결할 수 없습니다.' });
  }
});


function receiveProductImage(request, response, next) {
  productImageUpload(request, response, error => {
    if (!error) return next();
    const message = error.code === 'LIMIT_FILE_SIZE'
      ? '사진은 5MB 이하만 업로드할 수 있습니다.'
      : '사진 업로드 요청을 확인해 주세요.';
    return response.status(400).json({ error: message });
  });
}

function imageType(buffer) {
  if (buffer.length >= 3 && buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff) {
    return { extension: 'jpg', contentType: 'image/jpeg' };
  }
  if (buffer.length >= 8 && buffer.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]))) {
    return { extension: 'png', contentType: 'image/png' };
  }
  if (buffer.length >= 12 && buffer.toString('ascii', 0, 4) === 'RIFF'
      && buffer.toString('ascii', 8, 12) === 'WEBP') {
    return { extension: 'webp', contentType: 'image/webp' };
  }
  return null;
}

function requestAuctionServer(command) {
  return new Promise((resolve, reject) => {
    const socket = net.createConnection({ host: auctionHost, port: auctionPort });
    let reply = '';
    socket.setEncoding('utf8');
    socket.setTimeout(8000);
    const started = Date.now();
    const shown = command.type !== 'VIEWERS_REPORT'; // sent every few seconds; the counts show as VIEWER_COUNT
    socket.on('connect', () => {
      if (shown) demoLog('Node', 'Java', 'TCP', command.type, summary(command));
      socket.write(JSON.stringify(command) + '\n');
    });
    socket.on('data', chunk => {
      reply += chunk;
      if (reply.length > 1024 * 1024) return socket.destroy(new Error('Auction response too large'));
      const end = reply.indexOf('\n');
      if (end < 0) return;
      try {
        const result = JSON.parse(reply.slice(0, end));
        if (shown) demoLog('Java', 'Node', 'TCP', result.type, `${summary(result)} (${Date.now() - started}ms)`.trim());
        socket.end();
        resolve(result);
      } catch (error) { socket.destroy(error); }
    });
    socket.on('timeout', () => socket.destroy(new Error('Auction server timeout')));
    socket.on('error', reject);
    socket.on('close', () => { if (!reply.includes('\n')) reject(new Error('Auction server disconnected')); });
  });
}

function withImageUrl(product) {
  return {
    ...product,
    image_url: product.image_path
      ? supabase.storage.from(productImagesBucket).getPublicUrl(product.image_path).data.publicUrl
      : null
  };
}

// Highest price for a listing, a buy-now price or a bid: 100억 원 (cars, watches...). Same in database/price_limits.sql.
const MAX_PRICE = 10_000_000_000;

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
    .select(`
      id, seller_id, sale_type, title, description, category, condition_grade,
      price, image_path, status, view_count, bumped_at, highlight_until, created_at,
      profiles!products_seller_id_fkey(nickname),
      auctions(start_price, current_price, buy_now_price, bid_increment, ends_at, status, version)
    `)
    .eq('status', 'OPEN')
    .order('created_at', { ascending: false });

  if (error) {
    return response.status(500).json({ error: error.message });
  }

  // Finished auctions leave the public list; their sellers, winners and bidders get them from /api/me/products.
  const listed = data.filter(product => {
    const auction = Array.isArray(product.auctions) ? product.auctions[0] : product.auctions;
    return !auction || auction.status === 'OPEN';
  });
  // Sellers' real star ratings (거래 후기) come from the Java server; the list still loads without them.
  const ratings = await requestAuctionServer({ type: 'SELLER_RATINGS', requestId: randomUUID(),
    sellerIds: [...new Set(listed.map(product => product.seller_id))] }).catch(() => null);
  return response.json({ products: listed.map(product =>
    ({ ...withImageUrl(product), seller_rating: ratings?.ratings?.[product.seller_id] || null })) });
});

app.get('/api/me/products', async (request, response) => {
  const user = await signedInUser(request, response);
  if (!user) return;
  try {
    const result = await requestAuctionServer({ type: 'CLOSED_PRODUCTS', requestId: randomUUID(), userId: user.id });
    if (result.type !== 'CLOSED_PRODUCTS') return response.status(503).json({ error: '거래 내역을 불러올 수 없습니다.' });
    return response.json({ products: result.products.map(withImageUrl) });
  } catch (error) {
    console.error('Read closed products:', error.message);
    return response.status(503).json({ error: '거래 내역을 불러올 수 없습니다.' });
  }
});

app.get('/api/me/activity', async (request, response) => {
  const user = await signedInUser(request, response);
  if (!user) return;
  const client = createUserClient(readAccessToken(request));
  const [bidResult, tradeResult] = await Promise.all([
    client.from('bids').select('auction_id').eq('bidder_id', user.id),
    client.from('transactions').select('product_id').eq('buyer_id', user.id)
  ]);
  if (bidResult.error || tradeResult.error) {
    return response.status(503).json({ error: '거래 내역을 불러올 수 없습니다.' });
  }
  return response.json({
    bidProductIds: [...new Set(bidResult.data.map(row => Number(row.auction_id)))],
    wonProductIds: [...new Set(tradeResult.data.map(row => Number(row.product_id)))]
  });
});

app.post('/api/products', receiveProductImage, async (request, response) => {
  const token = readAccessToken(request);
  if (!token) return response.status(401).json({ error: '로그인이 필요합니다.' });
  if (!supabase) return response.status(503).json({ error: 'Supabase is not configured' });

  const authClient = createPublicClient();
  const { data: authData, error: authError } = await authClient.auth.getUser(token);
  if (authError || !authData.user) {
    response.clearCookie(authCookie, authCookieOptions);
    return response.status(401).json({ error: '로그인이 만료되었습니다. 다시 로그인해 주세요.' });
  }

  const type = request.body?.type === 'auction' ? 'AUCTION' : 'FIXED_PRICE';
  const title = String(request.body?.title || '').trim();
  const description = String(request.body?.description || '').trim();
  const category = String(request.body?.category || '').trim();
  const condition = String(request.body?.condition || '');
  const price = Number(request.body?.price);
  const buyNowPrice = type === 'AUCTION' ? Number(request.body?.buyNow) : null;
  const durationSeconds = type === 'AUCTION' ? Number(request.body?.duration) : 0;
  const allowedConditions = new Set(['LIKE_NEW', 'GOOD', 'USED']);
  const detectedImage = request.file ? imageType(request.file.buffer) : null;

  if (title.length < 2 || title.length > 150 || !description || !category
      || !allowedConditions.has(condition) || !Number.isSafeInteger(price)
      || price < 1000 || price > MAX_PRICE) {
    return response.status(400).json({ error: '상품 정보를 다시 확인해 주세요.' });
  }
  if (type === 'AUCTION' && (!Number.isSafeInteger(buyNowPrice) || buyNowPrice <= price || buyNowPrice > MAX_PRICE
      || !Number.isSafeInteger(durationSeconds) || durationSeconds < 60 || durationSeconds > 604800)) {
    return response.status(400).json({ error: '경매 가격과 진행 시간을 다시 확인해 주세요.' });
  }

  if (request.file && !detectedImage) {
    return response.status(400).json({ error: 'JPG, PNG, WEBP 사진만 업로드할 수 있습니다.' });
  }

  const userClient = createUserClient(token);
  let imagePath = null;
  if (request.file) {
    imagePath = `${authData.user.id}/${randomUUID()}.${detectedImage.extension}`;
    const { error: uploadError } = await userClient.storage
      .from(productImagesBucket)
      .upload(imagePath, request.file.buffer, {
        contentType: detectedImage.contentType,
        cacheControl: '3600',
        upsert: false
      });
    if (uploadError) {
      console.error('Product image upload failed:', uploadError.message);
      return response.status(500).json({ error: '사진 업로드에 실패했습니다.' });
    }
  }

  const { data: productId, error } = await userClient.rpc('create_listing', {
    p_sale_type: type,
    p_title: title,
    p_description: description,
    p_category: category,
    p_condition_grade: condition,
    p_price: price,
    p_buy_now_price: buyNowPrice,
    p_duration_seconds: durationSeconds,
    p_image_path: imagePath
  });
  if (error) {
    if (imagePath) await userClient.storage.from(productImagesBucket).remove([imagePath]);
    console.error('Create listing failed:', error.code);
    return response.status(500).json({ error: '상품 등록에 실패했습니다.' });
  }
  // 새 상품 알림: Java checks the listing and shares the news with every team member's server.
  requestAuctionServer({ type: 'PRODUCT_ANNOUNCE', requestId: randomUUID(), userId: authData.user.id, productId })
    .catch(error => console.warn('New listing not announced:', error.message));
  return response.status(201).json({ id: productId });
});

// 상품 수정과 내리기. The Java server locks the product (and its auction) and refuses any change to
// an auction that already has a bid, so a seller cannot swap the item after people have bid.
const productMessages = {
  'Has bids': '입찰이 들어온 경매는 수정하거나 내릴 수 없어요.',
  'Not your product': '내가 등록한 상품만 바꿀 수 있어요.',
  'Product closed': '판매가 끝난 상품이에요.',
  'Product not found': '상품을 찾을 수 없어요.',
  'Invalid auction prices': '즉시구매가는 시작가보다 높고 100억 원 이하여야 해요.',
  'Invalid product': '상품 정보를 다시 확인해 주세요.'
};
app.put('/api/products/:id', receiveProductImage, async (request, response) => {
  const user = await signedInUser(request, response);
  if (!user) return;
  const productId = Number(request.params.id);
  const price = Number(request.body?.price);
  const buyNow = request.body?.buyNow ? Number(request.body.buyNow) : null;
  const detectedImage = request.file ? imageType(request.file.buffer) : null;
  if (!Number.isSafeInteger(productId) || productId <= 0 || !Number.isSafeInteger(price)
      || (buyNow !== null && !Number.isSafeInteger(buyNow))) return response.status(400).json({ error: '상품 정보를 다시 확인해 주세요.' });
  if (request.file && !detectedImage) return response.status(400).json({ error: 'JPG, PNG, WEBP 사진만 업로드할 수 있습니다.' });

  const userClient = createUserClient(readAccessToken(request));
  let imagePath = null;
  if (request.file) {
    imagePath = `${user.id}/${randomUUID()}.${detectedImage.extension}`;
    const { error: uploadError } = await userClient.storage.from(productImagesBucket)
      .upload(imagePath, request.file.buffer, { contentType: detectedImage.contentType, cacheControl: '3600', upsert: false });
    if (uploadError) return response.status(500).json({ error: '사진 업로드에 실패했습니다.' });
  }
  let result;
  try {
    result = await requestAuctionServer({ type: 'PRODUCT_UPDATE', requestId: randomUUID(), userId: user.id, productId,
      title: String(request.body?.title || ''), description: String(request.body?.description || ''),
      category: String(request.body?.category || ''), condition: String(request.body?.condition || ''),
      price, buyNow, imagePath });
  } catch {
    result = { message: 'unavailable' };
  }
  if (result.type !== 'PRODUCT_UPDATED') {
    if (imagePath) await userClient.storage.from(productImagesBucket).remove([imagePath]);
    const known = productMessages[result.message];
    return response.status(known ? 409 : 503).json({ error: known || '상품을 수정하지 못했어요.' });
  }
  return response.json({ productId });
});

app.delete('/api/products/:id', async (request, response) => {
  const user = await signedInUser(request, response);
  if (!user) return;
  const productId = Number(request.params.id);
  if (!Number.isSafeInteger(productId) || productId <= 0) return response.sendStatus(400);
  try {
    const result = await requestAuctionServer({ type: 'PRODUCT_CANCEL', requestId: randomUUID(), userId: user.id, productId });
    if (result.type !== 'PRODUCT_REMOVED') {
      const known = productMessages[result.message];
      return response.status(known ? 409 : 503).json({ error: known || '상품을 내리지 못했어요.' });
    }
    return response.json({ productId });
  } catch {
    return response.status(503).json({ error: '경매 서버에 연결할 수 없습니다.' });
  }
});

// 거래 완료와 후기, 알림함. The Java server checks who may do what (seller, buyer, once only).
const tradeMessages = {
  'Not the buyer': '구매자만 할 수 있어요.',
  'Already completed': '이미 거래 완료된 거래예요.',
  'Address before payment': '결제한 뒤에 배송지를 입력할 수 있어요.',
  'Invalid address': '받는 분, 연락처, 우편번호, 주소를 다시 확인해 주세요.',
  'Trade closed': '이미 끝난 거래라 배송지를 바꿀 수 없어요.',
  'No address': '배송지를 저장한 뒤에 거래 완료를 누를 수 있어요.',
  'Not paid': '낙찰 상품은 결제한 뒤에 거래 완료를 누를 수 있어요.',
  'Not completed': '거래 완료를 누른 뒤에 후기를 쓸 수 있어요.',
  'Already reviewed': '이미 후기를 남겼어요.',
  'Not your product': '내 상품만 판매 확정할 수 있어요.',
  'Product closed': '이미 판매가 끝난 상품이에요.',
  'Auctions sell by bidding': '경매 상품은 입찰로 판매돼요.',
  'No trade': '아직 거래가 없어요.',
  'Invalid rating': '별점을 1~5개로 골라 주세요.',
  'Review too long': '후기는 500자까지 쓸 수 있어요.',
  'Not a room member': '이 채팅방의 참여자가 아니에요.'
};
async function tradeCommand(response, command, okType, pick = () => ({})) {
  try {
    const result = await requestAuctionServer({ requestId: randomUUID(), ...command });
    if (result.type !== okType) {
      const known = tradeMessages[result.message];
      return response.status(known ? 409 : 503).json({ error: known || '처리하지 못했어요. 다시 시도해 주세요.' });
    }
    return response.json(pick(result));
  } catch {
    return response.status(503).json({ error: '경매 서버에 연결할 수 없습니다.' });
  }
}
app.get('/api/chat/rooms/:id/trade', async (request, response) => {
  const user = await signedInUser(request, response);
  if (!user) return;
  const roomId = Number(request.params.id);
  if (!Number.isSafeInteger(roomId) || roomId <= 0) return response.sendStatus(400);
  response.set('Cache-Control', 'no-store'); // It can hold the buyer's address.
  return tradeCommand(response, { type: 'TRADE_INFO', userId: user.id, roomId }, 'TRADE_INFO',
    ({ productId, roomType, isSeller, canSell, trade }) => ({ productId, roomType, isSeller, canSell, trade }));
});
app.post('/api/chat/rooms/:id/sell', async (request, response) => {
  const user = await signedInUser(request, response);
  if (!user) return;
  const roomId = Number(request.params.id);
  if (!Number.isSafeInteger(roomId) || roomId <= 0) return response.sendStatus(400);
  return tradeCommand(response, { type: 'TRADE_SELL', userId: user.id, roomId }, 'TRADE_SOLD', ({ productId }) => ({ productId }));
});
app.post('/api/trades/:productId/complete', async (request, response) => {
  const user = await signedInUser(request, response);
  if (!user) return;
  const productId = Number(request.params.productId);
  if (!Number.isSafeInteger(productId) || productId <= 0) return response.sendStatus(400);
  return tradeCommand(response, { type: 'TRADE_COMPLETE', userId: user.id, productId }, 'TRADE_COMPLETED');
});
// 배송지: the Java server lets only the buyer of a paid, unfinished trade save it. Never log this body.
app.put('/api/trades/:productId/shipping', async (request, response) => {
  const user = await signedInUser(request, response);
  if (!user) return;
  const productId = Number(request.params.productId);
  if (!Number.isSafeInteger(productId) || productId <= 0) return response.sendStatus(400);
  const address = {};
  for (const field of ['recipient', 'phone', 'postcode', 'address', 'detail', 'request']) {
    const value = request.body?.[field] ?? '';
    if (typeof value !== 'string' || value.length > 300) return response.status(400).json({ error: tradeMessages['Invalid address'] });
    address[field] = value;
  }
  return tradeCommand(response, { ...address, type: 'SHIPPING_SAVE', userId: user.id, productId }, 'SHIPPING_SAVED',
    ({ result }) => ({ result }));
});
app.post('/api/trades/:productId/review', async (request, response) => {
  const user = await signedInUser(request, response);
  if (!user) return;
  const productId = Number(request.params.productId);
  const rating = Number(request.body?.rating);
  const content = String(request.body?.content || '').slice(0, 500);
  if (!Number.isSafeInteger(productId) || productId <= 0 || !Number.isInteger(rating)) return response.sendStatus(400);
  return tradeCommand(response, { type: 'REVIEW_WRITE', userId: user.id, productId, rating, content }, 'REVIEW_SAVED');
});
app.get('/api/sellers/:id/reviews', async (request, response) => {
  const sellerId = String(request.params.id);
  if (!/^[0-9a-f-]{36}$/i.test(sellerId)) return response.sendStatus(400);
  return tradeCommand(response, { type: 'SELLER_REVIEWS', sellerId }, 'SELLER_REVIEWS', ({ reviews }) => ({ reviews }));
});
app.get('/api/notifications', async (request, response) => {
  const user = await signedInUser(request, response);
  if (!user) return;
  return tradeCommand(response, { type: 'NOTIFICATIONS', userId: user.id }, 'NOTIFICATIONS', ({ items, unread }) => ({ items, unread }));
});
app.post('/api/notifications/read', async (request, response) => {
  const user = await signedInUser(request, response);
  if (!user) return;
  return tradeCommand(response, { type: 'NOTIFICATIONS_READ', userId: user.id }, 'NOTIFICATIONS_READ');
});

app.post('/api/auctions/:id/bids', async (request, response) => {
  const token = readAccessToken(request);
  if (!token) return response.status(401).json({ error: '로그인이 필요합니다.' });
  if (!supabase) return response.status(503).json({ error: 'Supabase is not configured' });
  const id = Number(request.params.id);
  const amount = Number(request.body?.amount);
  if (!Number.isSafeInteger(id) || id <= 0 || !Number.isSafeInteger(amount)
      || amount < 1000 || amount > MAX_PRICE) {
    return response.status(400).json({ error: '입찰 금액을 확인해 주세요.' });
  }
  const { data, error } = await createPublicClient().auth.getUser(token);
  if (error || !data.user) return response.status(401).json({ error: '다시 로그인해 주세요.' });
  let result;
  try {
    result = await requestAuctionServer({
      type: 'BID_PLACE_DB', requestId: randomUUID(), auctionId: id,
      bidderId: data.user.id, amount
    });
  } catch {
    return response.status(503).json({ error: '경매 서버에 연결할 수 없습니다.' });
  }
  if (result.type !== 'BID_ACCEPTED') {
    const message = result.message === 'Database connection is not configured'
      ? '경매 DB 연결 설정이 필요합니다.'
      : result.message === 'Auction closed' ? '이미 종료된 경매예요.'
      : result.message === 'Database unavailable' || result.message === 'Bid could not be saved'
        ? '입찰 저장에 실패했습니다. 다시 시도해 주세요.'
        : '최소 입찰가와 상품 상태를 확인해 주세요.';
    return response.status(result.message === 'Database connection is not configured' ? 503 : 409)
      .json({ error: message, minimum: result.minimum });
  }
  // Java announces BID_ACCEPTED to every server (routeAuctionEvent sends it to the browsers).
  const { leaderId, ...bid } = result;
  return response.status(201).json({ bid: { ...bid, mine: true } });
});

// Bid history with masked nicknames; "mine" marks the signed-in user's own bids.
app.get('/api/auctions/:id/bids', async (request, response) => {
  const id = Number(request.params.id);
  if (!Number.isSafeInteger(id) || id <= 0) return response.sendStatus(400);
  const token = readAccessToken(request);
  const user = token && supabase ? await userFromToken(token).catch(() => null) : null;
  try {
    const result = await requestAuctionServer({ type: 'BID_HISTORY', requestId: randomUUID(), auctionId: id, userId: user?.id || '' });
    if (result.type !== 'BID_HISTORY') return response.status(503).json({ error: '입찰 기록을 불러올 수 없어요.' });
    return response.json({ bids: result.bids, bidderCount: result.bidderCount });
  } catch {
    return response.status(503).json({ error: '경매 서버에 연결할 수 없습니다.' });
  }
});

// 즉시구매 of fixed-price and auction products (PURCHASE) and 낙찰 결제 (TRADE_PAY): a mock payment, so only the chosen method is sent, never card or account numbers.
// The Java server saves the payment and its chat notice (and the sale, for PURCHASE) in one transaction.
const paymentMethods = new Set(['CARD', 'TRANSFER', 'EASY_PAY']);
async function payThroughJava(type, request, response) {
  const user = await signedInUser(request, response);
  if (!user) return;
  const productId = Number(request.params.id);
  const amount = Number(request.body?.amount);
  const method = String(request.body?.method || '');
  const orderId = String(request.body?.orderId || '');
  if (!Number.isSafeInteger(productId) || productId <= 0 || !Number.isSafeInteger(amount) || amount <= 0
      || !paymentMethods.has(method) || !/^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(orderId)) {
    return response.status(400).json({ error: '결제 정보를 확인해 주세요.' });
  }
  let result;
  try {
    result = await requestAuctionServer({ type, requestId: randomUUID(), productId, buyerId: user.id, amount, method, orderId });
  } catch {
    return response.status(503).json({ error: '결제 결과를 확인하지 못했어요. 다시 눌러도 두 번 결제되지 않아요.' });
  }
  if (result.type !== 'PURCHASE_ACCEPTED') {
    const messages = {
      'Product closed': '이미 판매가 끝난 상품이에요. 결제되지 않았어요.',
      'Price changed': '상품 가격이 바뀌었어요. 결제되지 않았으니 새 가격을 확인해 주세요.',
      'Seller cannot buy': '내 상품은 구매할 수 없어요.',
      'Buy-now unavailable': '즉시구매가 없는 상품이에요.',
      'Product not found': '상품을 찾을 수 없어요.',
      'No trade': '낙찰된 거래를 찾을 수 없어요.',
      'Not the buyer': '낙찰받은 사람만 결제할 수 있어요.',
      'Not an auction': '결제할 낙찰 거래가 아니에요.',
      'Already paid': '이미 결제한 거래예요. 다시 결제되지 않았어요.',
      'Trade closed': '이미 끝난 거래예요. 결제되지 않았어요.',
      'Invalid order': '결제 정보가 맞지 않아요. 결제창을 다시 열어 주세요.'
    };
    const known = messages[result.message];
    return response.status(known ? 409 : 503).json({ error: known || '결제를 처리하지 못했어요. 다시 눌러도 두 번 결제되지 않아요.' });
  }
  return response.status(201).json({ productId: result.productId, amount: result.amount, roomId: result.roomId });
}
app.post('/api/products/:id/purchase', (request, response) => payThroughJava('PURCHASE', request, response));
app.post('/api/trades/:id/pay', (request, response) => payThroughJava('TRADE_PAY', request, response));

// Favorites (찜) are saved per account through the Java server, which can count everyone's.
app.get('/api/favorites', async (request, response) => {
  const token = readAccessToken(request);
  const user = token && supabase ? await userFromToken(token).catch(() => null) : null;
  try {
    const result = await requestAuctionServer({ type: 'FAVORITE_SUMMARY', requestId: randomUUID(), userId: user?.id || '' });
    if (result.type !== 'FAVORITES') return response.status(503).json({ error: '찜 정보를 불러올 수 없어요.' });
    return response.json({ counts: result.counts, mine: result.mine, signedIn: Boolean(user) });
  } catch {
    return response.status(503).json({ error: '경매 서버에 연결할 수 없습니다.' });
  }
});

app.post('/api/favorites/:productId', async (request, response) => {
  const user = await signedInUser(request, response);
  if (!user) return;
  const productId = Number(request.params.productId);
  if (!Number.isSafeInteger(productId) || productId <= 0) return response.sendStatus(400);
  try {
    const result = await requestAuctionServer({ type: 'FAVORITE_TOGGLE', requestId: randomUUID(),
      productId, userId: user.id });
    if (result.type !== 'FAVORITE_UPDATED') return response.status(result.message === 'Product not found' ? 404 : 503)
      .json({ error: '찜을 저장하지 못했어요.' });
    return response.json({ productId: result.productId, liked: result.liked, count: result.count });
  } catch {
    return response.status(503).json({ error: '경매 서버에 연결할 수 없습니다.' });
  }
});

// 조회수: counted by the Java server, once per person per product every 24 hours.
app.post('/api/products/:productId/view', async (request, response) => {
  const productId = Number(request.params.productId);
  if (!Number.isSafeInteger(productId) || productId <= 0) return response.sendStatus(400);
  const visitorId = String(request.body?.visitorId || '');
  if (!/^[\w-]{8,64}$/.test(visitorId)) return response.sendStatus(400);
  const token = readAccessToken(request);
  const user = token && supabase ? await userFromToken(token).catch(() => null) : null;
  try {
    const result = await requestAuctionServer({ type: 'PRODUCT_VIEW', requestId: randomUUID(), productId,
      viewer: user ? `user:${user.id}` : `visitor:${visitorId}`, userId: user?.id || '' });
    if (result.type !== 'VIEW_COUNTED') return response.status(result.message === 'Product not found' ? 404 : 503)
      .json({ error: '조회수를 저장하지 못했어요.' });
    return response.json({ productId: result.productId, count: result.count, counted: result.counted });
  } catch {
    return response.status(503).json({ error: '경매 서버에 연결할 수 없습니다.' });
  }
});

app.post('/api/chat/rooms', async (request, response) => {
  const user = await signedInUser(request, response);
  if (!user) return;
  const productId = Number(request.body?.productId);
  if (!Number.isSafeInteger(productId) || productId <= 0) return response.sendStatus(400);
  try {
    const result = await requestAuctionServer({ type: 'CHAT_OPEN', requestId: randomUUID(),
      productId, userId: user.id });
    if (result.type !== 'CHAT_ROOM_OPENED') return response.status(409).json({ error: result.message });
    // Java announces CHAT_ROOM_CREATED to the seller on every server.
    return response.status(201).json({ roomId: result.roomId });
  } catch (error) {
    console.error('Open chat room:', error.message);
    return response.status(503).json({ error: '채팅 서버에 연결할 수 없습니다.' });
  }
});

app.get('/api/chat/rooms', async (request, response) => {
  const user = await signedInUser(request, response);
  if (!user) return;
  try {
    const result = await requestAuctionServer({ type: 'CHAT_LIST', requestId: randomUUID(), userId: user.id });
    if (result.type !== 'CHAT_ROOMS') return response.status(503).json({ error: result.message });
    return response.json({ rooms: result.rooms.map(room => ({ ...room, image_url: room.image_path
      ? supabase.storage.from(productImagesBucket).getPublicUrl(room.image_path).data.publicUrl : null })) });
  } catch (error) {
    console.error('List chat rooms:', error.message);
    return response.status(503).json({ error: '채팅방을 불러올 수 없습니다.' });
  }
});

app.get('/api/chat/rooms/:id/messages', async (request, response) => {
  const user = await signedInUser(request, response);
  if (!user) return;
  const roomId = Number(request.params.id);
  if (!Number.isSafeInteger(roomId) || roomId <= 0) return response.sendStatus(400);
  try {
    const result = await requestAuctionServer({ type: 'CHAT_HISTORY', requestId: randomUUID(),
      roomId, userId: user.id });
    return result.type === 'CHAT_HISTORY' ? response.json({ messages: result.messages })
      : response.status(result.message === 'Not a room member' ? 403 : 503).json({ error: result.message });
  } catch (error) {
    console.error('Read chat messages:', error.message);
    return response.status(503).json({ error: '메시지를 불러올 수 없습니다.' });
  }
});

app.post('/api/chat/rooms/:id/read', async (request, response) => {
  const user = await signedInUser(request, response);
  if (!user) return;
  const roomId = Number(request.params.id);
  const messageId = Number(request.body?.messageId);
  if (!Number.isSafeInteger(roomId) || roomId <= 0 || !Number.isSafeInteger(messageId) || messageId <= 0) return response.sendStatus(400);
  return tradeCommand(response, { type: 'CHAT_READ', roomId, messageId, userId: user.id }, 'CHAT_READ_SAVED',
    result => ({ messageId: result.messageId }));
});

app.post('/api/chat/rooms/:id/messages', async (request, response) => {
  const user = await signedInUser(request, response);
  if (!user) return;
  const roomId = Number(request.params.id);
  const content = String(request.body?.content || '').trim();
  if (!Number.isSafeInteger(roomId) || roomId <= 0 || !content || content.length > 2000)
    return response.sendStatus(400);
  try {
    const result = await requestAuctionServer({ type: 'CHAT_SEND', requestId: randomUUID(),
      roomId, userId: user.id, content });
    if (result.message === 'Mole emoticons locked')
      return response.status(403).json({ error: '두더지 이모티콘은 두더지 이벤트를 한 번 클리어하면 쓸 수 있어요.' });
    if (result.type !== 'CHAT_MESSAGE_SAVED') return response.status(result.message === 'Not a room member' ? 403 : 503)
      .json({ error: result.message });
    // Java announces CHAT_MESSAGE to both members on every server (see routeAuctionEvent).
    return response.status(201).json({ message: result.message });
  } catch (error) {
    console.error('Send chat message:', error.message);
    return response.status(503).json({ error: '메시지를 저장할 수 없습니다.' });
  }
});

app.post('/api/auth/signup', async (request, response) => {
  if (!supabase) {
    return response.status(503).json({ error: 'Supabase is not configured' });
  }

  const email = String(request.body?.email || '').trim().toLowerCase();
  const password = String(request.body?.password || '');
  const nickname = String(request.body?.nickname || '').trim();
  if (!email || password.length < 8 || nickname.length < 2 || nickname.length > 40) {
    return response.status(400).json({
      error: '이메일, 8자 이상의 비밀번호, 2~40자의 닉네임을 입력해 주세요.'
    });
  }

  const authClient = createPublicClient();
  const { data, error } = await authClient.auth.signUp({
    email,
    password,
    options: { data: { nickname } }
  });
  if (error) {
    return response.status(400).json({ error: error.message });
  }

  if (data.session) setAuthCookie(response, data.session);
  return response.status(201).json({
    user: data.session ? account(data.session.user) : null,
    emailConfirmationRequired: !data.session
  });
});

app.post('/api/auth/login', async (request, response) => {
  if (!supabase) {
    return response.status(503).json({ error: 'Supabase is not configured' });
  }

  const email = String(request.body?.email || '').trim().toLowerCase();
  const password = String(request.body?.password || '');
  if (!email || !password) {
    return response.status(400).json({ error: '이메일과 비밀번호를 입력해 주세요.' });
  }

  const authClient = createPublicClient();
  const { data, error } = await authClient.auth.signInWithPassword({ email, password });
  if (error) {
    if (error.code === 'email_not_confirmed') {
      return response.status(401).json({ error: '가입 확인 이메일에서 인증을 완료해 주세요.' });
    }
    return response.status(401).json({ error: '이메일 또는 비밀번호를 확인해 주세요.' });
  }

  setAuthCookie(response, data.session);
  return response.json({ user: account(data.user) });
});

app.get('/api/auth/me', async (request, response) => {
  const token = readAccessToken(request);
  if (!token) return response.json({ user: null });
  if (!supabase) return response.sendStatus(503);

  const { data, error } = await createPublicClient().auth.getUser(token);
  if (error || !data.user) {
    if (error && error.status !== 400 && error.status !== 401 && error.status !== 403) {
      return response.sendStatus(503);
    }
    response.clearCookie(authCookie, authCookieOptions);
    return response.json({ user: null });
  }
  return response.json({ user: account(data.user) });
});

app.post('/api/auth/logout', (request, response) => {
  const token = readAccessToken(request);
  if (token) verifiedUsers.delete(token);
  response.clearCookie(authCookie, authCookieOptions);
  response.sendStatus(204);
});

const server = createServer(app);
const webSockets = new WebSocketServer({ server, path: '/api/ws' });
const clients = new Set();

async function socketUserId(socket) {
  if (socket.userId) return socket.userId;
  if (!socket.accessToken || !supabase) return null;
  try {
    const { data, error } = await createPublicClient().auth.getUser(socket.accessToken);
    if (error || !data.user) return null;
    socket.userId = data.user.id;
    if (data.user.user_metadata?.nickname) socket.demoName = `${data.user.user_metadata.nickname} 화면`;
    return socket.userId;
  } catch {
    return null;
  }
}

async function notifyChatMembers(memberIds, event) {
  await Promise.all([...clients].map(async client => {
    if (client.readyState !== WebSocket.OPEN) return;
    const userId = await socketUserId(client);
    if (userId && memberIds.includes(userId) && client.readyState === WebSocket.OPEN) {
      client.send(event);
    }
  }));
}

// 경매를 보는 사람 수. A browser on an auction page sends WATCH with the auction id and its visitor id
// (one count per browser, even with two tabs). This server reports its own numbers to Java, which passes
// them through the event channel; the numbers from the other team member's server arrive as VIEWERS events.
const viewerServerId = randomUUID();
const otherViewers = new Map(); // serverId -> { counts: { productId: n }, at }
const shownViewers = new Map(); // productId -> count last sent to browsers
const VIEWER_REPORT_MS = 10_000, VIEWER_STALE_MS = 25_000;

function localViewers() {
  const byProduct = new Map();
  for (const client of clients) {
    if (client.readyState !== WebSocket.OPEN || !client.watching) continue;
    if (!byProduct.has(client.watching)) byProduct.set(client.watching, new Set());
    byProduct.get(client.watching).add(client.viewer);
  }
  return byProduct;
}

function viewerTotal(productId, local) {
  let total = local.get(productId)?.size || 0;
  for (const [serverId, report] of otherViewers) {
    if (serverId !== viewerServerId) total += Number(report.counts[productId] || 0);
  }
  return total;
}

function sendViewerCounts(onlyProductId = null) {
  const local = localViewers();
  const now = Date.now();
  for (const [serverId, report] of otherViewers) if (now - report.at > VIEWER_STALE_MS) otherViewers.delete(serverId);
  const watched = new Set([...clients].map(client => client.watching).filter(Boolean));
  for (const productId of [...shownViewers.keys()]) if (!watched.has(productId)) shownViewers.delete(productId);
  for (const productId of watched) {
    const count = viewerTotal(productId, local);
    const changed = shownViewers.get(productId) !== count;
    if (!changed && onlyProductId !== productId) continue;
    shownViewers.set(productId, count);
    const message = JSON.stringify({ type: 'VIEWER_COUNT', productId, count });
    for (const client of clients) {
      if (client.readyState === WebSocket.OPEN && client.watching === productId
          && (changed || client.needsViewerCount)) { client.send(message); client.needsViewerCount = false; }
    }
  }
}

// A change is reported within 0.3 s, and the numbers are repeated every 10 s so a lost report heals.
// A change made while a report is on its way is sent right after it, not 10 s later.
let viewerReportTimer = null, viewerReporting = false, viewersChanged = false;
function sendViewerReport() {
  viewerReporting = true; viewersChanged = false;
  const counts = {};
  for (const [productId, viewers] of localViewers()) counts[productId] = viewers.size;
  requestAuctionServer({ type: 'VIEWERS_REPORT', requestId: randomUUID(), serverId: viewerServerId, counts })
    .catch(() => { /* Java is down: this server's own numbers still show. */ })
    .finally(() => {
      viewerReporting = false;
      viewerReportTimer = setTimeout(sendViewerReport, viewersChanged ? 300 : VIEWER_REPORT_MS);
    });
}
function reportViewers() {
  viewersChanged = true;
  if (viewerReporting) return;
  clearTimeout(viewerReportTimer);
  viewerReportTimer = setTimeout(sendViewerReport, 300);
}
viewerReportTimer = setTimeout(sendViewerReport, VIEWER_REPORT_MS);
setInterval(() => sendViewerCounts(), 5_000).unref(); // Drops numbers from a server that stopped reporting.

function watch(socket, productId, viewer) {
  const next = Number.isSafeInteger(productId) && productId > 0 ? productId : null;
  socket.viewer = typeof viewer === 'string' && /^[0-9a-f-]{36}$/.test(viewer) ? viewer : socket.viewer;
  if (socket.watching === next) return;
  socket.watching = next;
  socket.needsViewerCount = Boolean(next);
  sendViewerCounts(next);
  reportViewers();
}

let demoBrowsers = 0;
webSockets.on('connection', (socket, request) => {
  clients.add(socket);
  if (demoLogOn) {
    // 시연용 통신 로그: name the browser, and log every message this server pushes to it.
    socket.demoName = `브라우저#${++demoBrowsers}`;
    const send = socket.send.bind(socket);
    socket.send = (data, ...rest) => {
      try { const message = JSON.parse(data); demoLog('Node', socket.demoName, 'WebSocket', message.type, summary(message)); }
      catch { /* Not JSON: nothing to show. */ }
      return send(data, ...rest);
    };
  }
  socket.viewer = randomUUID();
  socket.send(JSON.stringify({ type: 'CONNECTED', service: 'eclipse-market-web' }));
  socket.on('message', data => {
    if (data.length > 200) return;
    try {
      const message = JSON.parse(data.toString('utf8'));
      if (message.type === 'WATCH') {
        demoLog(socket.demoName || '브라우저', 'Node', 'WebSocket', 'WATCH', message.productId ? `productId=${message.productId}` : '(경매 화면에서 나감)');
        watch(socket, Number(message.productId), message.viewer);
      }
    } catch { /* Ignore malformed messages. */ }
  });
  socket.on('close', () => {
    clients.delete(socket);
    if (socket.watching) { socket.watching = null; sendViewerCounts(); reportViewers(); }
  });
  socket.accessToken = readAccessToken(request);
  // Start the lookup now, and retry on delivery if this first lookup is slow.
  void socketUserId(socket);
});

// Events the Java server pushes on its own (not replies to a request), routed to the right browsers.
// They may come from either team member's server: Java shares them through the database channel.
function routeAuctionEvent(event) {
  if (event.type !== 'VIEWERS') demoLog('Java', 'Node', 'TCP', `이벤트 ${event.type}`, summary(event));
  if (event.type === 'BID_ACCEPTED') {
    // Everyone sees the new bid; only the bidder's own screens get mine=true. The account id stays here.
    const { bidderId, ...publicEvent } = event;
    void Promise.all([...clients].map(async client => {
      if (client.readyState !== WebSocket.OPEN) return;
      const userId = await socketUserId(client);
      if (client.readyState === WebSocket.OPEN) {
        client.send(JSON.stringify({ ...publicEvent, mine: Boolean(userId && userId === bidderId) }));
      }
    }));
  }
  if (event.type === 'FAVORITE_COUNT' || event.type === 'VIEW_COUNT' || event.type === 'MOLE_CLEARED'
      || event.type === 'PRODUCT_PROMOTED' || event.type === 'PRODUCT_UPDATED' || event.type === 'PRODUCT_REMOVED') {
    const message = JSON.stringify(event);
    for (const client of clients) if (client.readyState === WebSocket.OPEN) client.send(message);
  }
  if (event.type === 'PRODUCT_CREATED') {
    // Everyone's list gains the product; the seller's own screens are told it was theirs. The id stays here.
    const { sellerId, ...publicEvent } = event;
    void Promise.all([...clients].map(async client => {
      if (client.readyState !== WebSocket.OPEN) return;
      const userId = await socketUserId(client);
      if (client.readyState === WebSocket.OPEN) {
        client.send(JSON.stringify({ ...publicEvent, mine: Boolean(userId && userId === sellerId) }));
      }
    }));
  }
  if (event.type === 'VIEWERS' && typeof event.serverId === 'string' && event.counts && typeof event.counts === 'object') {
    if (event.serverId !== viewerServerId) {
      otherViewers.set(event.serverId, { counts: event.counts, at: Date.now() });
      sendViewerCounts();
    }
  }
  if (event.type === 'CHAT_MESSAGE') {
    // Retry the cookie-based account lookup at delivery time when the first
    // WebSocket lookup was still in progress. Only room members receive it.
    void notifyChatMembers(event.memberIds || [], JSON.stringify({ type: 'CHAT_MESSAGE', message: event.message }));
  }
  if (event.type === 'CHAT_READ') { // Only the reader's own screens.
    void notifyChatMembers(event.memberIds || [], JSON.stringify({ type: 'CHAT_READ', roomId: event.roomId, messageId: event.messageId }));
  }
  if (event.type === 'CHAT_ROOM_CREATED') {
    void notifyChatMembers(event.memberIds || [], JSON.stringify({ type: 'CHAT_ROOM_CREATED', roomId: event.roomId }));
  }
  if (event.type === 'NOTIFICATION') {
    void notifyChatMembers(event.memberIds || [], JSON.stringify({ type: 'NOTIFICATION', notification: event.notification }));
  }
  if (event.type === 'TRADE_UPDATED') {
    void notifyChatMembers(event.memberIds || [], JSON.stringify({ type: 'TRADE_UPDATED', productId: event.productId }));
  }
  if (event.type === 'OUTBID') {
    // Only the person who was winning hears it; who outbid them stays private.
    void notifyChatMembers(event.memberIds || [], JSON.stringify({ type: 'OUTBID',
      auctionId: event.auctionId, title: event.title, currentPrice: event.currentPrice }));
  }
  if (event.type === 'LIKED_AUCTION_ENDING') {
    void notifyChatMembers(event.memberIds || [], JSON.stringify({ type: 'LIKED_AUCTION_ENDING',
      auctionId: event.auctionId, title: event.title, endsAt: event.endsAt }));
  }
  if (event.type === 'AUCTION_CLOSED') {
    // Everyone sees the auction end; only the winner is told it was them. User ids stay on the server.
    for (const client of clients) {
      if (client.readyState !== WebSocket.OPEN) continue;
      client.send(JSON.stringify({ type: 'AUCTION_CLOSED', auctionId: event.auctionId, status: event.status,
        finalPrice: event.finalPrice, closedAt: event.closedAt,
        youWon: Boolean(client.userId) && client.userId === event.winnerId,
        youSold: Boolean(client.userId) && client.userId === event.sellerId }));
    }
  }
  if (event.type === 'PRIVATE_CHAT_CREATED') {
    const members = event.memberIds || [];
    for (const client of clients) {
      if (client.readyState !== WebSocket.OPEN || !members.includes(client.userId)) continue;
      client.send(JSON.stringify({ type: 'PRIVATE_CHAT_CREATED', auctionId: event.auctionId,
        roomId: event.roomId, role: client.userId === event.sellerId ? 'seller' : 'buyer' }));
    }
  }
}

// One long-lived TCP connection subscribed to Java's pushed events; reconnects if Java restarts.
function connectAuctionEvents() {
  let buffer = '';
  const auctionSocket = net.createConnection({ host: auctionHost, port: auctionPort });
  auctionSocket.on('connect', () => {
    console.log('Subscribed to Java auction server events');
    auctionSocket.write(JSON.stringify({ type: 'SUBSCRIBE', requestId: randomUUID(), source: 'web-server' }) + '\n');
  });
  auctionSocket.on('data', chunk => {
    buffer += chunk.toString('utf8');
    const lines = buffer.split('\n');
    buffer = lines.pop() || '';
    for (const line of lines) {
      if (!line.trim()) continue;
      try { routeAuctionEvent(JSON.parse(line)); }
      catch (error) { console.warn('Bad auction event:', error.message); }
    }
  });
  auctionSocket.on('error', error => {
    console.warn('Java auction server connection:', error.message);
  });
  auctionSocket.on('close', () => setTimeout(connectAuctionEvents, 3000));
}
connectAuctionEvents();

server.listen(port, () => {
  console.log('Eclipse Market web server: http://localhost:' + port);
});

