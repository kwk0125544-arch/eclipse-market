import { config } from 'dotenv';
import express from 'express';
import { createServer } from 'node:http';
import { randomUUID } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { createClient } from '@supabase/supabase-js';
import multer from 'multer';
import { WebSocket, WebSocketServer } from 'ws';
import { demoLog, demoLogOn, summary } from './demo-log.js';
import { requestAuctionServer, connectAuctionEvents } from './auction-client.js';

// 웹 서버 (Node.js + Express)
// - 브라우저의 HTTP 요청을 받아 로그인을 확인한 뒤, 입찰/채팅/결제 같은 일은 Java 경매 서버에 TCP로 맡긴다.
// - Java 서버가 보내는 이벤트는 WebSocket으로 브라우저 화면에 바로 전달한다.

// .env에서 설정 읽기 (비밀 값이라 코드에 직접 쓰지 않는다)
config({ path: fileURLToPath(new URL('../../.env', import.meta.url)) });

const port = Number(process.env.WEB_PORT || 3000);
const supabaseUrl = process.env.SUPABASE_URL;
const supabaseKey = process.env.SUPABASE_PUBLISHABLE_KEY;
const isSupabaseConfigured = Boolean(supabaseUrl && supabaseKey && !supabaseKey.startsWith('PASTE_'));

function createPublicClient() {
  return createClient(supabaseUrl, supabaseKey, {
    auth: { persistSession: false, autoRefreshToken: false }
  });
}

// 로그인한 사용자 권한으로 Supabase를 쓰는 클라이언트 (DB 보안 규칙이 그 사용자 기준으로 적용된다)
function createUserClient(token) {
  return createClient(supabaseUrl, supabaseKey, {
    global: { headers: { Authorization: 'Bearer ' + token } },
    auth: { persistSession: false, autoRefreshToken: false }
  });
}

let supabase = null;
if (isSupabaseConfigured) {
  supabase = createPublicClient();
}

const productImagesBucket = 'product-images';
const productImageUpload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 5 * 1024 * 1024, files: 1 } // 사진은 5MB, 1장까지
}).single('image');

const MAX_PRICE = 10000000000;
const UNAVAILABLE = '경매 서버에 연결할 수 없습니다.';
const NOT_CONFIGURED = '서버 설정이 끝나지 않았어요. (.env의 Supabase 값을 확인해 주세요)';

const app = express();

// async 라우트에서 생긴 예상 못 한 오류를 맨 아래 오류 처리기로 넘긴다.
// (이렇게 안 하면 오류 하나로 서버 전체가 꺼질 수 있다.)
function safe(handler) {
  return function (request, response, next) {
    handler(request, response, next).catch(next);
  };
}

app.use(express.json());
app.use('/api', (request, response, next) => {
  if (demoLogOn && request.method !== 'GET') {
    demoLog('브라우저', 'Node', 'HTTP', request.method + ' /api' + request.path);
  }
  next();
});
app.use(express.static(fileURLToPath(new URL('../../frontend/', import.meta.url))));

const authCookie = 'eclipse_access';

function cookieOptions() {
  return {
    httpOnly: true, // 자바스크립트로 쿠키를 읽을 수 없게 (토큰 도난 방지)
    sameSite: 'strict', // 다른 사이트에서 보낸 요청에는 쿠키를 안 붙임
    secure: process.env.NODE_ENV === 'production',
    path: '/api'
  };
}

app.use('/api/auth', (request, response, next) => {
  response.set('Cache-Control', 'no-store');
  next();
});

function setAuthCookie(response, session) {
  const options = cookieOptions();
  options.maxAge = session.expires_in * 1000;
  response.cookie(authCookie, session.access_token, options);
}

function nicknameOf(user) {
  if (!user.user_metadata) {
    return undefined;
  }
  return user.user_metadata.nickname;
}

function account(user) {
  return { id: user.id, email: user.email, nickname: nicknameOf(user) };
}

function readAccessToken(request) {
  const cookie = request.headers.cookie;
  if (!cookie) {
    return null;
  }
  const found = cookie.match(/(?:^|;\s*)eclipse_access=([\w.-]+)/);
  if (!found) {
    return null;
  }
  return found[1];
}

function bodyOf(request) {
  if (request.body) {
    return request.body;
  }
  return {};
}

function textField(request, name) {
  const value = bodyOf(request)[name];
  if (!value) {
    return '';
  }
  return String(value);
}

function positiveId(value) {
  const id = Number(value);
  if (Number.isSafeInteger(id) && id > 0) {
    return id;
  }
  return null;
}

function orNull(value) {
  if (value === undefined || value === null) {
    return null;
  }
  return value;
}

function copyWithout(object, removedKey) {
  const copy = {};
  for (const key of Object.keys(object)) {
    if (key !== removedKey) {
      copy[key] = object[key];
    }
  }
  return copy;
}

function uniqueList(values) {
  const list = [];
  for (const value of values) {
    if (!list.includes(value)) {
      list.push(value);
    }
  }
  return list;
}

// 로그인 토큰 확인 결과를 1분 동안 기억해서 요청마다 Supabase에 묻지 않게 한다.
const verifiedUsers = new Map();
const VERIFIED_USER_MS = 60000;

async function userFromToken(token) {
  const cached = verifiedUsers.get(token);
  if (cached && cached.expires > Date.now()) {
    return cached.user;
  }
  verifiedUsers.delete(token);
  const { data, error } = await createPublicClient().auth.getUser(token);
  if (error || !data.user) {
    return null;
  }
  if (verifiedUsers.size > 500) {
    verifiedUsers.clear();
  }
  verifiedUsers.set(token, { user: data.user, expires: Date.now() + VERIFIED_USER_MS });
  return data.user;
}

// 로그인한 사용자 찾기. 로그인이 안 되어 있으면 401을 보내고 null을 돌려준다.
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

// 로그인을 안 해도 되는 화면용 (로그인했으면 사용자, 아니면 null)
async function optionalUser(request) {
  const token = readAccessToken(request);
  if (!token || !supabase) {
    return null;
  }
  try {
    return await userFromToken(token);
  } catch (error) {
    return null;
  }
}

// Java가 보낸 영어 거절 이유를 화면에 보여 줄 한글 문장으로 바꿔 보낸다.
function sendFailure(response, messages, result, fallback) {
  const known = messages[result.message];
  if (known) {
    return response.status(409).json({ error: known });
  }
  return response.status(503).json({ error: fallback });
}

app.get('/api/event/mole/status', safe(async (request, response) => {
  const user = await signedInUser(request, response);
  if (!user) return;
  const { data, error } = await createUserClient(readAccessToken(request)).rpc('mole_event_status');
  if (error) {
    return response.status(503).json({ error: '이벤트 상태를 확인할 수 없어요.' });
  }
  return response.json({ playedToday: Boolean(data) });
}));

// 두더지 이벤트: 하루 한 번 참가 기록은 Supabase에, 게임 진행 검사는 Java가 한다.
app.post('/api/event/mole/start', safe(async (request, response) => {
  const user = await signedInUser(request, response);
  if (!user) return;
  const { data, error } = await createUserClient(readAccessToken(request)).rpc('mole_event_start');
  if (error) {
    return response.status(503).json({ error: '이벤트 참여를 시작할 수 없어요.' });
  }
  if (!data) {
    return response.status(409).json({ error: '오늘은 이미 참여했어요. 내일 다시 도전해 주세요.' });
  }
  let run = null;
  try {
    run = await requestAuctionServer({ type: 'MOLE_START', requestId: randomUUID(), userId: user.id });
  } catch (error) {
    run = null;
  }
  if (!run || run.type !== 'MOLE_STARTED') {
    return response.status(503).json({ error: '이벤트 서버에 연결할 수 없어요.' });
  }
  return response.json({ started: true });
}));

const moleMessages = {
  'Too fast': '기록이 너무 빨라서 인정되지 않았어요.',
  'Stage not ready': '진행 순서가 맞지 않아요. 오늘의 도전이 끝났어요.'
};

app.post('/api/event/mole/stage/:stage/:step', safe(async (request, response) => {
  const user = await signedInUser(request, response);
  if (!user) return;
  const stage = Number(request.params.stage);
  const step = request.params.step;
  if (!Number.isInteger(stage) || stage < 1 || stage > 5 || (step !== 'start' && step !== 'clear')) {
    return response.sendStatus(400);
  }
  let type = 'MOLE_STAGE_CLEAR';
  if (step === 'start') {
    type = 'MOLE_STAGE_START';
  }
  let result;
  try {
    result = await requestAuctionServer({ type: type, requestId: randomUUID(), userId: user.id, stage: stage });
  } catch (error) {
    return response.status(503).json({ error: '이벤트 서버에 연결할 수 없어요.' });
  }
  if (result.type === 'MOLE_REJECTED') {
    return sendFailure(response, moleMessages, result, '결과를 저장하지 못했어요.');
  }
  return response.json({
    nextStage: orNull(result.nextStage),
    unlockedEmoticons: Boolean(result.unlockedEmoticons),
    points: orNull(result.points),
    balance: orNull(result.balance)
  });
}));

app.get('/api/points', safe(async (request, response) => {
  const user = await signedInUser(request, response);
  if (!user) return;
  try {
    const result = await requestAuctionServer({ type: 'POINT_BALANCE', requestId: randomUUID(), userId: user.id });
    if (result.type !== 'POINTS') {
      return response.status(503).json({ error: '포인트 정보를 불러올 수 없어요.' });
    }
    const points = copyWithout(copyWithout(result, 'type'), 'requestId');
    return response.json(points);
  } catch (error) {
    return response.status(503).json({ error: UNAVAILABLE });
  }
}));

const itemBuyMessages = {
  'Not enough points': '포인트가 부족해요.',
  'Unknown item': '없는 상품이에요.'
};

app.post('/api/items/:itemId/buy', safe(async (request, response) => {
  const user = await signedInUser(request, response);
  if (!user) return;
  try {
    const result = await requestAuctionServer({
      type: 'ITEM_BUY', requestId: randomUUID(), userId: user.id,
      itemId: String(request.params.itemId).slice(0, 30)
    });
    if (result.type !== 'ITEM_BOUGHT') {
      return sendFailure(response, itemBuyMessages, result, '구매하지 못했어요.');
    }
    return response.json({ itemId: result.itemId, quantity: result.quantity, balance: result.balance });
  } catch (error) {
    return response.status(503).json({ error: UNAVAILABLE });
  }
}));

const itemUseMessages = {
  'No ticket': '가진 이용권이 없어요. 포인트 상점에서 살 수 있어요.',
  'Not your product': '내 상품에만 쓸 수 있어요.',
  'Product closed': '판매가 끝난 상품이에요.',
  'Auctions only': '경매 상품에만 쓸 수 있어요.'
};

app.post('/api/items/:itemId/use', safe(async (request, response) => {
  const user = await signedInUser(request, response);
  if (!user) return;
  const productId = positiveId(bodyOf(request).productId);
  if (productId === null) {
    return response.sendStatus(400);
  }
  try {
    const result = await requestAuctionServer({
      type: 'ITEM_USE', requestId: randomUUID(), userId: user.id,
      itemId: String(request.params.itemId).slice(0, 30), productId: productId
    });
    if (result.type !== 'ITEM_USED') {
      return sendFailure(response, itemUseMessages, result, '이용권을 쓰지 못했어요.');
    }
    return response.json({
      productId: result.productId, bumpedAt: result.bumpedAt,
      highlightUntil: result.highlightUntil, left: result.left
    });
  } catch (error) {
    return response.status(503).json({ error: UNAVAILABLE });
  }
}));

// 사진 업로드 받기 (용량 초과 같은 오류는 한글 문장으로)
function receiveProductImage(request, response, next) {
  productImageUpload(request, response, error => {
    if (!error) {
      return next();
    }
    let message = '사진 업로드 요청을 확인해 주세요.';
    if (error.code === 'LIMIT_FILE_SIZE') {
      message = '사진은 5MB 이하만 업로드할 수 있습니다.';
    }
    return response.status(400).json({ error: message });
  });
}

const PNG_SIGNATURE = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);

// 파일 이름이 아니라 파일 앞부분 내용을 보고 진짜 JPG/PNG/WEBP인지 확인한다.
function imageType(buffer) {
  if (buffer.length >= 3 && buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff) {
    return { extension: 'jpg', contentType: 'image/jpeg' };
  }
  if (buffer.length >= 8 && buffer.subarray(0, 8).equals(PNG_SIGNATURE)) {
    return { extension: 'png', contentType: 'image/png' };
  }
  if (buffer.length >= 12 && buffer.toString('ascii', 0, 4) === 'RIFF'
      && buffer.toString('ascii', 8, 12) === 'WEBP') {
    return { extension: 'webp', contentType: 'image/webp' };
  }
  return null;
}

function imageUrl(path) {
  if (!path) {
    return null;
  }
  return supabase.storage.from(productImagesBucket).getPublicUrl(path).data.publicUrl;
}

function withImageUrl(product) {
  const copy = Object.assign({}, product);
  copy.image_url = imageUrl(product.image_path);
  return copy;
}

app.get('/api/health', (request, response) => {
  let state = 'not-configured';
  if (supabase) {
    state = 'configured';
  }
  response.json({ service: 'eclipse-market-web', status: 'ok', supabase: state });
});

function auctionOf(product) {
  if (Array.isArray(product.auctions)) {
    return product.auctions[0];
  }
  return product.auctions;
}

// 판매 중인 상품 목록 (판매자 별점은 Java에게 한 번에 물어본다)
app.get('/api/products', safe(async (request, response) => {
  if (!supabase) {
    return response.status(503).json({ error: NOT_CONFIGURED });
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
    console.error('Load products:', error.message);
    return response.status(500).json({ error: '상품 목록을 불러오지 못했어요.' });
  }

  const listed = [];
  for (const product of data) {
    const auction = auctionOf(product);
    if (!auction || auction.status === 'OPEN') {
      listed.push(product);
    }
  }

  const sellerIds = uniqueList(listed.map(product => product.seller_id));
  let ratings = null;
  try {
    ratings = await requestAuctionServer({ type: 'SELLER_RATINGS', requestId: randomUUID(), sellerIds: sellerIds });
  } catch (error) {
    ratings = null;
  }

  const products = [];
  for (const product of listed) {
    const item = withImageUrl(product);
    item.seller_rating = null;
    if (ratings && ratings.ratings && ratings.ratings[product.seller_id]) {
      item.seller_rating = ratings.ratings[product.seller_id];
    }
    products.push(item);
  }
  return response.json({ products: products });
}));

app.get('/api/me/products', safe(async (request, response) => {
  const user = await signedInUser(request, response);
  if (!user) return;
  try {
    const result = await requestAuctionServer({ type: 'CLOSED_PRODUCTS', requestId: randomUUID(), userId: user.id });
    if (result.type !== 'CLOSED_PRODUCTS') {
      return response.status(503).json({ error: '거래 내역을 불러올 수 없습니다.' });
    }
    return response.json({ products: result.products.map(withImageUrl) });
  } catch (error) {
    console.error('Read closed products:', error.message);
    return response.status(503).json({ error: '거래 내역을 불러올 수 없습니다.' });
  }
}));

app.get('/api/me/activity', safe(async (request, response) => {
  const user = await signedInUser(request, response);
  if (!user) return;
  const client = createUserClient(readAccessToken(request));
  const results = await Promise.all([
    client.from('bids').select('auction_id').eq('bidder_id', user.id),
    client.from('transactions').select('product_id').eq('buyer_id', user.id)
  ]);
  const bidResult = results[0];
  const tradeResult = results[1];
  if (bidResult.error || tradeResult.error) {
    return response.status(503).json({ error: '거래 내역을 불러올 수 없습니다.' });
  }
  return response.json({
    bidProductIds: uniqueList(bidResult.data.map(row => Number(row.auction_id))),
    wonProductIds: uniqueList(tradeResult.data.map(row => Number(row.product_id)))
  });
}));

const allowedConditions = ['LIKE_NEW', 'GOOD', 'USED'];

// 상품 등록: 사진은 Storage에, 상품은 DB 함수(create_listing)로 저장한 뒤 Java에게 새 상품을 알린다.
app.post('/api/products', receiveProductImage, safe(async (request, response) => {
  const token = readAccessToken(request);
  if (!token) {
    return response.status(401).json({ error: '로그인이 필요합니다.' });
  }
  if (!supabase) {
    return response.status(503).json({ error: NOT_CONFIGURED });
  }

  const { data: authData, error: authError } = await createPublicClient().auth.getUser(token);
  if (authError || !authData.user) {
    response.clearCookie(authCookie, cookieOptions());
    return response.status(401).json({ error: '로그인이 만료되었습니다. 다시 로그인해 주세요.' });
  }

  const body = bodyOf(request);
  let type = 'FIXED_PRICE';
  if (body.type === 'auction') {
    type = 'AUCTION';
  }
  const title = textField(request, 'title').trim();
  const description = textField(request, 'description').trim();
  const category = textField(request, 'category').trim();
  const condition = textField(request, 'condition');
  const price = Number(body.price);
  let buyNowPrice = null;
  let durationSeconds = 0;
  if (type === 'AUCTION') {
    buyNowPrice = Number(body.buyNow);
    durationSeconds = Number(body.duration);
  }
  let detectedImage = null;
  if (request.file) {
    detectedImage = imageType(request.file.buffer);
  }

  if (title.length < 2 || title.length > 150 || !description || !category
      || !allowedConditions.includes(condition) || !Number.isSafeInteger(price)
      || price < 1000 || price > MAX_PRICE) {
    return response.status(400).json({ error: '상품 정보를 다시 확인해 주세요.' });
  }
  if (type === 'AUCTION') {
    const badBuyNow = !Number.isSafeInteger(buyNowPrice) || buyNowPrice <= price || buyNowPrice > MAX_PRICE;
    const badDuration = !Number.isSafeInteger(durationSeconds) || durationSeconds < 60 || durationSeconds > 604800;
    if (badBuyNow || badDuration) {
      return response.status(400).json({ error: '경매 가격과 진행 시간을 다시 확인해 주세요.' });
    }
  }
  if (request.file && !detectedImage) {
    return response.status(400).json({ error: 'JPG, PNG, WEBP 사진만 업로드할 수 있습니다.' });
  }

  const userClient = createUserClient(token);
  let imagePath = null;
  if (request.file) {
    imagePath = authData.user.id + '/' + randomUUID() + '.' + detectedImage.extension;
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
    if (imagePath) {
      await userClient.storage.from(productImagesBucket).remove([imagePath]);
    }
    console.error('Create listing failed:', error.code);
    return response.status(500).json({ error: '상품 등록에 실패했습니다.' });
  }
  requestAuctionServer({ type: 'PRODUCT_ANNOUNCE', requestId: randomUUID(), userId: authData.user.id, productId: productId })
    .catch(error => console.warn('New listing not announced:', error.message));
  return response.status(201).json({ id: productId });
}));

const productMessages = {
  'Has bids': '입찰이 들어온 경매는 수정하거나 내릴 수 없어요.',
  'Not your product': '내가 등록한 상품만 바꿀 수 있어요.',
  'Product closed': '판매가 끝난 상품이에요.',
  'Product not found': '상품을 찾을 수 없어요.',
  'Invalid auction prices': '즉시구매가는 시작가보다 높고 100억 원 이하여야 해요.',
  'Invalid product': '상품 정보를 다시 확인해 주세요.'
};

app.put('/api/products/:id', receiveProductImage, safe(async (request, response) => {
  const user = await signedInUser(request, response);
  if (!user) return;
  const body = bodyOf(request);
  const productId = Number(request.params.id);
  const price = Number(body.price);
  let buyNow = null;
  if (body.buyNow) {
    buyNow = Number(body.buyNow);
  }
  let detectedImage = null;
  if (request.file) {
    detectedImage = imageType(request.file.buffer);
  }
  if (!Number.isSafeInteger(productId) || productId <= 0 || !Number.isSafeInteger(price)
      || (buyNow !== null && !Number.isSafeInteger(buyNow))) {
    return response.status(400).json({ error: '상품 정보를 다시 확인해 주세요.' });
  }
  if (request.file && !detectedImage) {
    return response.status(400).json({ error: 'JPG, PNG, WEBP 사진만 업로드할 수 있습니다.' });
  }

  const userClient = createUserClient(readAccessToken(request));
  let imagePath = null;
  if (request.file) {
    imagePath = user.id + '/' + randomUUID() + '.' + detectedImage.extension;
    const { error: uploadError } = await userClient.storage.from(productImagesBucket)
      .upload(imagePath, request.file.buffer, { contentType: detectedImage.contentType, cacheControl: '3600', upsert: false });
    if (uploadError) {
      return response.status(500).json({ error: '사진 업로드에 실패했습니다.' });
    }
  }

  let result;
  try {
    result = await requestAuctionServer({
      type: 'PRODUCT_UPDATE', requestId: randomUUID(), userId: user.id, productId: productId,
      title: textField(request, 'title'), description: textField(request, 'description'),
      category: textField(request, 'category'), condition: textField(request, 'condition'),
      price: price, buyNow: buyNow, imagePath: imagePath
    });
  } catch (error) {
    result = { message: 'unavailable' };
  }
  if (result.type !== 'PRODUCT_UPDATED') {
    if (imagePath) {
      await userClient.storage.from(productImagesBucket).remove([imagePath]);
    }
    return sendFailure(response, productMessages, result, '상품을 수정하지 못했어요.');
  }
  return response.json({ productId: productId });
}));

app.delete('/api/products/:id', safe(async (request, response) => {
  const user = await signedInUser(request, response);
  if (!user) return;
  const productId = positiveId(request.params.id);
  if (productId === null) {
    return response.sendStatus(400);
  }
  try {
    const result = await requestAuctionServer({ type: 'PRODUCT_CANCEL', requestId: randomUUID(), userId: user.id, productId: productId });
    if (result.type !== 'PRODUCT_REMOVED') {
      return sendFailure(response, productMessages, result, '상품을 내리지 못했어요.');
    }
    return response.json({ productId: productId });
  } catch (error) {
    return response.status(503).json({ error: UNAVAILABLE });
  }
}));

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

function pickFields(result, names) {
  const picked = {};
  for (const name of names) {
    picked[name] = result[name];
  }
  return picked;
}

// 거래 관련 요청을 Java에 보내고, 성공이면 필요한 값만 골라 브라우저에 돌려준다.
async function tradeCommand(response, command, okType, fields) {
  command.requestId = randomUUID();
  try {
    const result = await requestAuctionServer(command);
    if (result.type !== okType) {
      return sendFailure(response, tradeMessages, result, '처리하지 못했어요. 다시 시도해 주세요.');
    }
    return response.json(pickFields(result, fields));
  } catch (error) {
    return response.status(503).json({ error: UNAVAILABLE });
  }
}

app.get('/api/chat/rooms/:id/trade', safe(async (request, response) => {
  const user = await signedInUser(request, response);
  if (!user) return;
  const roomId = positiveId(request.params.id);
  if (roomId === null) {
    return response.sendStatus(400);
  }
  response.set('Cache-Control', 'no-store');
  return tradeCommand(response, { type: 'TRADE_INFO', userId: user.id, roomId: roomId }, 'TRADE_INFO',
    ['productId', 'roomType', 'isSeller', 'canSell', 'trade']);
}));

app.post('/api/chat/rooms/:id/sell', safe(async (request, response) => {
  const user = await signedInUser(request, response);
  if (!user) return;
  const roomId = positiveId(request.params.id);
  if (roomId === null) {
    return response.sendStatus(400);
  }
  return tradeCommand(response, { type: 'TRADE_SELL', userId: user.id, roomId: roomId }, 'TRADE_SOLD', ['productId']);
}));

app.post('/api/trades/:productId/complete', safe(async (request, response) => {
  const user = await signedInUser(request, response);
  if (!user) return;
  const productId = positiveId(request.params.productId);
  if (productId === null) {
    return response.sendStatus(400);
  }
  return tradeCommand(response, { type: 'TRADE_COMPLETE', userId: user.id, productId: productId }, 'TRADE_COMPLETED', []);
}));

const addressFields = ['recipient', 'phone', 'postcode', 'address', 'detail', 'request'];

app.put('/api/trades/:productId/shipping', safe(async (request, response) => {
  const user = await signedInUser(request, response);
  if (!user) return;
  const productId = positiveId(request.params.productId);
  if (productId === null) {
    return response.sendStatus(400);
  }
  const body = bodyOf(request);
  const command = {};
  for (const field of addressFields) {
    let value = body[field];
    if (value === undefined || value === null) {
      value = '';
    }
    if (typeof value !== 'string' || value.length > 300) {
      return response.status(400).json({ error: tradeMessages['Invalid address'] });
    }
    command[field] = value;
  }
  command.type = 'SHIPPING_SAVE';
  command.userId = user.id;
  command.productId = productId;
  return tradeCommand(response, command, 'SHIPPING_SAVED', ['result']);
}));

app.post('/api/trades/:productId/review', safe(async (request, response) => {
  const user = await signedInUser(request, response);
  if (!user) return;
  const productId = Number(request.params.productId);
  const rating = Number(bodyOf(request).rating);
  const content = textField(request, 'content').slice(0, 500);
  if (!Number.isSafeInteger(productId) || productId <= 0 || !Number.isInteger(rating)) {
    return response.sendStatus(400);
  }
  const command = { type: 'REVIEW_WRITE', userId: user.id, productId: productId, rating: rating, content: content };
  return tradeCommand(response, command, 'REVIEW_SAVED', []);
}));

app.get('/api/sellers/:id/reviews', safe(async (request, response) => {
  const sellerId = String(request.params.id);
  if (!/^[0-9a-f-]{36}$/i.test(sellerId)) {
    return response.sendStatus(400);
  }
  return tradeCommand(response, { type: 'SELLER_REVIEWS', sellerId: sellerId }, 'SELLER_REVIEWS', ['reviews']);
}));

app.get('/api/notifications', safe(async (request, response) => {
  const user = await signedInUser(request, response);
  if (!user) return;
  return tradeCommand(response, { type: 'NOTIFICATIONS', userId: user.id }, 'NOTIFICATIONS', ['items', 'unread']);
}));

app.post('/api/notifications/read', safe(async (request, response) => {
  const user = await signedInUser(request, response);
  if (!user) return;
  return tradeCommand(response, { type: 'NOTIFICATIONS_READ', userId: user.id }, 'NOTIFICATIONS_READ', []);
}));

function bidErrorMessage(message) {
  if (message === 'Database connection is not configured') {
    return '경매 DB 연결 설정이 필요합니다.';
  }
  if (message === 'Auction closed') {
    return '이미 종료된 경매예요.';
  }
  if (message === 'Database unavailable' || message === 'Bid could not be saved') {
    return '입찰 저장에 실패했습니다. 다시 시도해 주세요.';
  }
  return '최소 입찰가와 상품 상태를 확인해 주세요.';
}

app.post('/api/auctions/:id/bids', safe(async (request, response) => {
  const token = readAccessToken(request);
  if (!token) {
    return response.status(401).json({ error: '로그인이 필요합니다.' });
  }
  if (!supabase) {
    return response.status(503).json({ error: NOT_CONFIGURED });
  }
  const id = Number(request.params.id);
  const amount = Number(bodyOf(request).amount);
  if (!Number.isSafeInteger(id) || id <= 0 || !Number.isSafeInteger(amount)
      || amount < 1000 || amount > MAX_PRICE) {
    return response.status(400).json({ error: '입찰 금액을 확인해 주세요.' });
  }
  const { data, error } = await createPublicClient().auth.getUser(token);
  if (error || !data.user) {
    return response.status(401).json({ error: '다시 로그인해 주세요.' });
  }
  let result;
  try {
    result = await requestAuctionServer({
      type: 'BID_PLACE_DB', requestId: randomUUID(), auctionId: id,
      bidderId: data.user.id, amount: amount
    });
  } catch (error) {
    return response.status(503).json({ error: UNAVAILABLE });
  }
  if (result.type !== 'BID_ACCEPTED') {
    let status = 409;
    if (result.message === 'Database connection is not configured') {
      status = 503;
    }
    return response.status(status).json({ error: bidErrorMessage(result.message), minimum: result.minimum });
  }
  const bid = copyWithout(result, 'leaderId');
  bid.mine = true;
  return response.status(201).json({ bid: bid });
}));

app.get('/api/auctions/:id/bids', safe(async (request, response) => {
  const id = positiveId(request.params.id);
  if (id === null) {
    return response.sendStatus(400);
  }
  const user = await optionalUser(request);
  let userId = '';
  if (user) {
    userId = user.id;
  }
  try {
    const result = await requestAuctionServer({ type: 'BID_HISTORY', requestId: randomUUID(), auctionId: id, userId: userId });
    if (result.type !== 'BID_HISTORY') {
      return response.status(503).json({ error: '입찰 기록을 불러올 수 없어요.' });
    }
    return response.json({ bids: result.bids, bidderCount: result.bidderCount });
  } catch (error) {
    return response.status(503).json({ error: UNAVAILABLE });
  }
}));

const paymentMethods = ['CARD', 'TRANSFER', 'EASY_PAY'];
const paymentMessages = {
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

// 결제(모의 결제)는 바로 구매와 낙찰 결제가 같은 순서라 함수 하나로 처리한다.
async function payThroughJava(type, request, response) {
  const user = await signedInUser(request, response);
  if (!user) return;
  const productId = Number(request.params.id);
  const amount = Number(bodyOf(request).amount);
  const method = textField(request, 'method');
  const orderId = textField(request, 'orderId');
  if (!Number.isSafeInteger(productId) || productId <= 0 || !Number.isSafeInteger(amount) || amount <= 0
      || !paymentMethods.includes(method) || !/^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(orderId)) {
    return response.status(400).json({ error: '결제 정보를 확인해 주세요.' });
  }
  let result;
  try {
    result = await requestAuctionServer({
      type: type, requestId: randomUUID(), productId: productId, buyerId: user.id,
      amount: amount, method: method, orderId: orderId
    });
  } catch (error) {
    return response.status(503).json({ error: '결제 결과를 확인하지 못했어요. 다시 눌러도 두 번 결제되지 않아요.' });
  }
  if (result.type !== 'PURCHASE_ACCEPTED') {
    return sendFailure(response, paymentMessages, result, '결제를 처리하지 못했어요. 다시 눌러도 두 번 결제되지 않아요.');
  }
  return response.status(201).json({ productId: result.productId, amount: result.amount, roomId: result.roomId });
}

app.post('/api/products/:id/purchase', safe((request, response) => payThroughJava('PURCHASE', request, response)));
app.post('/api/trades/:id/pay', safe((request, response) => payThroughJava('TRADE_PAY', request, response)));

app.get('/api/favorites', safe(async (request, response) => {
  const user = await optionalUser(request);
  let userId = '';
  if (user) {
    userId = user.id;
  }
  try {
    const result = await requestAuctionServer({ type: 'FAVORITE_SUMMARY', requestId: randomUUID(), userId: userId });
    if (result.type !== 'FAVORITES') {
      return response.status(503).json({ error: '찜 정보를 불러올 수 없어요.' });
    }
    return response.json({ counts: result.counts, mine: result.mine, signedIn: Boolean(user) });
  } catch (error) {
    return response.status(503).json({ error: UNAVAILABLE });
  }
}));

app.post('/api/favorites/:productId', safe(async (request, response) => {
  const user = await signedInUser(request, response);
  if (!user) return;
  const productId = positiveId(request.params.productId);
  if (productId === null) {
    return response.sendStatus(400);
  }
  try {
    const result = await requestAuctionServer({ type: 'FAVORITE_TOGGLE', requestId: randomUUID(), productId: productId, userId: user.id });
    if (result.type !== 'FAVORITE_UPDATED') {
      let status = 503;
      if (result.message === 'Product not found') {
        status = 404;
      }
      return response.status(status).json({ error: '찜을 저장하지 못했어요.' });
    }
    return response.json({ productId: result.productId, liked: result.liked, count: result.count });
  } catch (error) {
    return response.status(503).json({ error: UNAVAILABLE });
  }
}));

app.post('/api/products/:productId/view', safe(async (request, response) => {
  const productId = positiveId(request.params.productId);
  if (productId === null) {
    return response.sendStatus(400);
  }
  const visitorId = textField(request, 'visitorId');
  if (!/^[\w-]{8,64}$/.test(visitorId)) {
    return response.sendStatus(400);
  }
  const user = await optionalUser(request);
  let viewer = 'visitor:' + visitorId;
  let userId = '';
  if (user) {
    viewer = 'user:' + user.id;
    userId = user.id;
  }
  try {
    const result = await requestAuctionServer({ type: 'PRODUCT_VIEW', requestId: randomUUID(), productId: productId, viewer: viewer, userId: userId });
    if (result.type !== 'VIEW_COUNTED') {
      let status = 503;
      if (result.message === 'Product not found') {
        status = 404;
      }
      return response.status(status).json({ error: '조회수를 저장하지 못했어요.' });
    }
    return response.json({ productId: result.productId, count: result.count, counted: result.counted });
  } catch (error) {
    return response.status(503).json({ error: UNAVAILABLE });
  }
}));

// Java 채팅 거절 이유 → 화면에 보여 줄 문장
const chatMessages = {
  'Product not chattable': '채팅할 수 없는 상품입니다.',
  'Own product': '내 상품에는 채팅을 시작할 수 없습니다.',
  'Room not created': '채팅방을 만들 수 없습니다.',
  'Message not saved': '메시지를 저장할 수 없습니다.',
  'Not a room member': '이 채팅방의 참여자가 아니에요.',
  'Invalid room': '채팅방 정보가 올바르지 않아요.',
  'Invalid message': '메시지 내용을 확인해 주세요.',
  'Invalid product': '상품 정보가 올바르지 않아요.',
  'Invalid user': '다시 로그인해 주세요.',
  'Chat database unavailable': '채팅 서버에 연결할 수 없습니다.'
};

function chatError(result, fallback) {
  return chatMessages[result.message] || fallback;
}

app.post('/api/chat/rooms', safe(async (request, response) => {
  const user = await signedInUser(request, response);
  if (!user) return;
  const productId = positiveId(bodyOf(request).productId);
  if (productId === null) {
    return response.sendStatus(400);
  }
  try {
    const result = await requestAuctionServer({ type: 'CHAT_OPEN', requestId: randomUUID(), productId: productId, userId: user.id });
    if (result.type !== 'CHAT_ROOM_OPENED') {
      return response.status(409).json({ error: chatError(result, '채팅방을 만들 수 없습니다.') });
    }
    return response.status(201).json({ roomId: result.roomId });
  } catch (error) {
    console.error('Open chat room:', error.message);
    return response.status(503).json({ error: '채팅 서버에 연결할 수 없습니다.' });
  }
}));

app.get('/api/chat/rooms', safe(async (request, response) => {
  const user = await signedInUser(request, response);
  if (!user) return;
  try {
    const result = await requestAuctionServer({ type: 'CHAT_LIST', requestId: randomUUID(), userId: user.id });
    if (result.type !== 'CHAT_ROOMS') {
      return response.status(503).json({ error: chatError(result, '채팅방을 불러올 수 없습니다.') });
    }
    const rooms = [];
    for (const room of result.rooms) {
      const copy = Object.assign({}, room);
      copy.image_url = imageUrl(room.image_path);
      rooms.push(copy);
    }
    return response.json({ rooms: rooms });
  } catch (error) {
    console.error('List chat rooms:', error.message);
    return response.status(503).json({ error: '채팅방을 불러올 수 없습니다.' });
  }
}));

app.get('/api/chat/rooms/:id/messages', safe(async (request, response) => {
  const user = await signedInUser(request, response);
  if (!user) return;
  const roomId = positiveId(request.params.id);
  if (roomId === null) {
    return response.sendStatus(400);
  }
  try {
    const result = await requestAuctionServer({ type: 'CHAT_HISTORY', requestId: randomUUID(), roomId: roomId, userId: user.id });
    if (result.type === 'CHAT_HISTORY') {
      return response.json({ messages: result.messages });
    }
    let status = 503;
    if (result.message === 'Not a room member') {
      status = 403;
    }
    return response.status(status).json({ error: chatError(result, '메시지를 불러올 수 없습니다.') });
  } catch (error) {
    console.error('Read chat messages:', error.message);
    return response.status(503).json({ error: '메시지를 불러올 수 없습니다.' });
  }
}));

app.post('/api/chat/rooms/:id/read', safe(async (request, response) => {
  const user = await signedInUser(request, response);
  if (!user) return;
  const roomId = positiveId(request.params.id);
  const messageId = positiveId(bodyOf(request).messageId);
  if (roomId === null || messageId === null) {
    return response.sendStatus(400);
  }
  const command = { type: 'CHAT_READ', roomId: roomId, messageId: messageId, userId: user.id };
  return tradeCommand(response, command, 'CHAT_READ_SAVED', ['messageId']);
}));

app.post('/api/chat/rooms/:id/messages', safe(async (request, response) => {
  const user = await signedInUser(request, response);
  if (!user) return;
  const roomId = Number(request.params.id);
  const content = textField(request, 'content').trim();
  if (!Number.isSafeInteger(roomId) || roomId <= 0 || !content || content.length > 2000) {
    return response.sendStatus(400);
  }
  try {
    const result = await requestAuctionServer({ type: 'CHAT_SEND', requestId: randomUUID(), roomId: roomId, userId: user.id, content: content });
    if (result.message === 'Mole emoticons locked') {
      return response.status(403).json({ error: '두더지 이모티콘은 두더지 이벤트를 한 번 클리어하면 쓸 수 있어요.' });
    }
    if (result.type !== 'CHAT_MESSAGE_SAVED') {
      let status = 503;
      if (result.message === 'Not a room member') {
        status = 403;
      }
      return response.status(status).json({ error: chatError(result, '메시지를 저장할 수 없습니다.') });
    }
    return response.status(201).json({ message: result.message });
  } catch (error) {
    console.error('Send chat message:', error.message);
    return response.status(503).json({ error: '메시지를 저장할 수 없습니다.' });
  }
}));

app.post('/api/auth/signup', safe(async (request, response) => {
  if (!supabase) {
    return response.status(503).json({ error: NOT_CONFIGURED });
  }

  const email = textField(request, 'email').trim().toLowerCase();
  const password = textField(request, 'password');
  const nickname = textField(request, 'nickname').trim();
  if (!email || password.length < 8 || nickname.length < 2 || nickname.length > 40) {
    return response.status(400).json({
      error: '이메일, 8자 이상의 비밀번호, 2~40자의 닉네임을 입력해 주세요.'
    });
  }

  const { data, error } = await createPublicClient().auth.signUp({
    email: email,
    password: password,
    options: { data: { nickname: nickname } }
  });
  if (error) {
    console.warn('Sign up failed:', error.code, error.message);
    if (error.code === 'user_already_exists') {
      return response.status(400).json({ error: '이미 가입한 이메일이에요.' });
    }
    return response.status(400).json({ error: '회원가입을 하지 못했어요. 입력한 내용을 다시 확인해 주세요.' });
  }

  if (data.session) {
    setAuthCookie(response, data.session);
    return response.status(201).json({ user: account(data.session.user), emailConfirmationRequired: false });
  }
  return response.status(201).json({ user: null, emailConfirmationRequired: true });
}));

// 로그인에 성공하면 토큰을 httpOnly 쿠키에 담는다.
app.post('/api/auth/login', safe(async (request, response) => {
  if (!supabase) {
    return response.status(503).json({ error: NOT_CONFIGURED });
  }

  const email = textField(request, 'email').trim().toLowerCase();
  const password = textField(request, 'password');
  if (!email || !password) {
    return response.status(400).json({ error: '이메일과 비밀번호를 입력해 주세요.' });
  }

  const { data, error } = await createPublicClient().auth.signInWithPassword({ email: email, password: password });
  if (error) {
    if (error.code === 'email_not_confirmed') {
      return response.status(401).json({ error: '가입 확인 이메일에서 인증을 완료해 주세요.' });
    }
    return response.status(401).json({ error: '이메일 또는 비밀번호를 확인해 주세요.' });
  }

  setAuthCookie(response, data.session);
  return response.json({ user: account(data.user) });
}));

app.get('/api/auth/me', safe(async (request, response) => {
  const token = readAccessToken(request);
  if (!token) {
    return response.json({ user: null });
  }
  if (!supabase) {
    return response.sendStatus(503);
  }

  const { data, error } = await createPublicClient().auth.getUser(token);
  if (error || !data.user) {
    if (error && error.status !== 400 && error.status !== 401 && error.status !== 403) {
      return response.sendStatus(503);
    }
    response.clearCookie(authCookie, cookieOptions());
    return response.json({ user: null });
  }
  return response.json({ user: account(data.user) });
}));

app.post('/api/auth/logout', (request, response) => {
  const token = readAccessToken(request);
  if (token) {
    verifiedUsers.delete(token);
  }
  response.clearCookie(authCookie, cookieOptions());
  response.sendStatus(204);
});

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
const webSockets = new WebSocketServer({ server: server, path: '/api/ws' });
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

viewerReportTimer = setTimeout(sendViewerReport, VIEWER_REPORT_MS);
setInterval(() => sendViewerCounts(), 5000).unref();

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

connectAuctionEvents(routeAuctionEvent); // Java 서버 이벤트 받기 시작

server.listen(port, () => {
  console.log('Eclipse Market web server: http://localhost:' + port);
});
