// 채팅 API: 채팅방 열기, 목록, 메시지 읽기/보내기, 읽음 표시
import express from 'express';
import { randomUUID } from 'node:crypto';
import { bodyOf, imageUrl, positiveId, safe, signedInUser, textField, tradeCommand } from '../common.js';
import { requestAuctionServer } from '../auction-client.js';

const router = express.Router();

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

router.post('/api/chat/rooms', safe(async (request, response) => {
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

router.get('/api/chat/rooms', safe(async (request, response) => {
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

router.get('/api/chat/rooms/:id/messages', safe(async (request, response) => {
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

router.post('/api/chat/rooms/:id/read', safe(async (request, response) => {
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

router.post('/api/chat/rooms/:id/messages', safe(async (request, response) => {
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

export default router;
