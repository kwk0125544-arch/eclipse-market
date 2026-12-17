// 상품 API: 목록, 등록(사진 포함), 수정, 내리기, 찜, 조회수, 내 상품
import express from 'express';
import multer from 'multer';
import { randomUUID } from 'node:crypto';
import {
  MAX_PRICE, NOT_CONFIGURED, UNAVAILABLE, authCookie, bodyOf, cookieOptions, createPublicClient,
  createUserClient, optionalUser, positiveId, productImagesBucket, readAccessToken, safe,
  sendFailure, signedInUser, supabase, textField, uniqueList, withImageUrl
} from '../common.js';
import { requestAuctionServer } from '../auction-client.js';

const router = express.Router();

const productImageUpload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 5 * 1024 * 1024, files: 1 } // 사진은 5MB, 1장까지
}).single('image');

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

function auctionOf(product) {
  if (Array.isArray(product.auctions)) {
    return product.auctions[0];
  }
  return product.auctions;
}

// 판매 중인 상품 목록 (판매자 별점은 Java에게 한 번에 물어본다)
router.get('/api/products', safe(async (request, response) => {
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

router.get('/api/me/products', safe(async (request, response) => {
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

router.get('/api/me/activity', safe(async (request, response) => {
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
router.post('/api/products', receiveProductImage, safe(async (request, response) => {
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

router.put('/api/products/:id', receiveProductImage, safe(async (request, response) => {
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

router.delete('/api/products/:id', safe(async (request, response) => {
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

router.get('/api/favorites', safe(async (request, response) => {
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

router.post('/api/favorites/:productId', safe(async (request, response) => {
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

router.post('/api/products/:productId/view', safe(async (request, response) => {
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

export default router;
