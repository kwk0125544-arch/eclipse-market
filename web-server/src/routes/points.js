// 포인트 API: 두더지 이벤트, 포인트 조회, 이용권 사기/쓰기
import express from 'express';
import { randomUUID } from 'node:crypto';
import {
  UNAVAILABLE, bodyOf, copyWithout, createUserClient, orNull, positiveId, readAccessToken, safe,
  sendFailure, signedInUser
} from '../common.js';
import { requestAuctionServer } from '../auction-client.js';

const router = express.Router();

router.get('/api/event/mole/status', safe(async (request, response) => {
  const user = await signedInUser(request, response);
  if (!user) return;
  const { data, error } = await createUserClient(readAccessToken(request)).rpc('mole_event_status');
  if (error) {
    return response.status(503).json({ error: '이벤트 상태를 확인할 수 없어요.' });
  }
  return response.json({ playedToday: Boolean(data) });
}));

// 두더지 이벤트: 하루 한 번 참가 기록은 Supabase에, 게임 진행 검사는 Java가 한다.
router.post('/api/event/mole/start', safe(async (request, response) => {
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

router.post('/api/event/mole/stage/:stage/:step', safe(async (request, response) => {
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

router.get('/api/points', safe(async (request, response) => {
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

router.post('/api/items/:itemId/buy', safe(async (request, response) => {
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

router.post('/api/items/:itemId/use', safe(async (request, response) => {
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

export default router;
