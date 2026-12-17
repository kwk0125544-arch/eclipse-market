// 거래 API: 거래 정보, 판매 확정, 거래 완료, 배송지, 후기, 결제(모의)
import express from 'express';
import { randomUUID } from 'node:crypto';
import {
  bodyOf, positiveId, safe, sendFailure, signedInUser, textField, tradeCommand, tradeMessages
} from '../common.js';
import { requestAuctionServer } from '../auction-client.js';

const router = express.Router();

router.get('/api/chat/rooms/:id/trade', safe(async (request, response) => {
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

router.post('/api/chat/rooms/:id/sell', safe(async (request, response) => {
  const user = await signedInUser(request, response);
  if (!user) return;
  const roomId = positiveId(request.params.id);
  if (roomId === null) {
    return response.sendStatus(400);
  }
  return tradeCommand(response, { type: 'TRADE_SELL', userId: user.id, roomId: roomId }, 'TRADE_SOLD', ['productId']);
}));

router.post('/api/trades/:productId/complete', safe(async (request, response) => {
  const user = await signedInUser(request, response);
  if (!user) return;
  const productId = positiveId(request.params.productId);
  if (productId === null) {
    return response.sendStatus(400);
  }
  return tradeCommand(response, { type: 'TRADE_COMPLETE', userId: user.id, productId: productId }, 'TRADE_COMPLETED', []);
}));

const addressFields = ['recipient', 'phone', 'postcode', 'address', 'detail', 'request'];

router.put('/api/trades/:productId/shipping', safe(async (request, response) => {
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

router.post('/api/trades/:productId/review', safe(async (request, response) => {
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

router.get('/api/sellers/:id/reviews', safe(async (request, response) => {
  const sellerId = String(request.params.id);
  if (!/^[0-9a-f-]{36}$/i.test(sellerId)) {
    return response.sendStatus(400);
  }
  return tradeCommand(response, { type: 'SELLER_REVIEWS', sellerId: sellerId }, 'SELLER_REVIEWS', ['reviews']);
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

router.post('/api/products/:id/purchase', safe((request, response) => payThroughJava('PURCHASE', request, response)));

router.post('/api/trades/:id/pay', safe((request, response) => payThroughJava('TRADE_PAY', request, response)));

export default router;
