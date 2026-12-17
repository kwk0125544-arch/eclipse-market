// 경매 API: 입찰하기, 입찰 기록
import express from 'express';
import { randomUUID } from 'node:crypto';
import {
  MAX_PRICE, NOT_CONFIGURED, UNAVAILABLE, bodyOf, copyWithout, createPublicClient, optionalUser,
  positiveId, readAccessToken, safe, supabase
} from '../common.js';
import { requestAuctionServer } from '../auction-client.js';

const router = express.Router();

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

router.post('/api/auctions/:id/bids', safe(async (request, response) => {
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

router.get('/api/auctions/:id/bids', safe(async (request, response) => {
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

export default router;
