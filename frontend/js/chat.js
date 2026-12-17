'use strict';

// 채팅: 채팅방 목록, 메시지 주고받기, 읽음 표시

function openRoomId() {
  const form = document.querySelector('#chat-form');
  if (!form) return undefined;
  return form.dataset.id;
}

function showChatDot() {
  const unread = account.user ? state.chats.reduce((sum, chat) => sum + (chat.unread || 0), 0) : 0;
  const dot = document.querySelector('#chat-count');
  dot.style.display = unread ? 'block' : 'none';
  dot.parentElement.setAttribute('aria-label', unread ? `채팅, 안 읽은 메시지 ${unread}개` : '채팅');
}

function shownRoomId() {
  const messages = document.querySelector('#messages');
  if (route()[0] !== 'chat' || document.hidden || !messages || !messages.getClientRects().length) return null;
  return openRoomId() || null;
}

// 지금 보고 있는 채팅방이면 어디까지 읽었는지 서버에 알린다. (빨간 점 끄기)
function markRoomRead(room) {
  if (!account.user || !room || !room.unread || !state.chats.includes(room) || shownRoomId() !== room.id) return;
  let newest = 0;
  for (const message of room.messages) newest = Math.max(newest, Number(message.id) || 0);
  if (!newest || newest < (room.lastId || 0)) return;
  const count = room.unread;
  room.unread = 0;
  ui.chatChanges += 1;
  save();
  showChatDot();
  removeElement(document, `[data-unread="${room.id}"]`);
  fetch(`/api/chat/rooms/${room.databaseId}/read`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ messageId: newest })
  }).then(response => { if (!response.ok) throw new Error('read failed'); })
    .catch(() => {
      room.unread += count;
      save();
      showChatDot();
    });
}

// 채팅방 목록 다시 받기
async function loadChats() {
  try {
    const userId = myUserId();
    let rooms, started, tries = 0;
    do {
      started = ui.chatChanges;
      const response = await fetch('/api/chat/rooms');
      if (!response.ok) return;
      ({ rooms } = await response.json());
      if (myUserId() !== userId) return;
    } while (started !== ui.chatChanges && ++tries < 3);
    const chats = rooms.map(row => {
      const before = state.chats.find(chat => chat.id === `server-room-${row.id}`);
      return {
        id: `server-room-${row.id}`, databaseId: Number(row.id),
        productId: `db-${row.product_id}`, otherName: row.other_name,
        roomType: row.room_type, title: row.title, price: Number(row.price),
        status: String(row.product_status || 'OPEN').toLowerCase(), hasTrade: Boolean(row.has_trade),
        image: row.image_url || 'assets/placeholder.svg',
        messages: (before && before.messages) || [],
        lastMessage: row.last_message || '', lastId: Number(row.last_message_id) || 0, unread: Number(row.unread) || 0
      };
    });
    state.chats = chats;
    save();
    showChatDot();
    if (route()[0] === 'chat') render();
    const active = chats.find(chat => chat.id === (route()[1] || shownRoomId()));
    if (active) await loadMessages(active);
  } catch (e) {
    console.warn('Could not load chat rooms:', e.message);
  }
}

// 보내는 중인 메시지 (서버 저장 전에 화면에 먼저 보여 준다)
const unsentMessages = new Set();

function toChatMessage(message) {
  let sender = 'seller';
  if (message.kind === 'SYSTEM') sender = 'system';
  else if (message.sender_id === myUserId()) sender = 'buyer';
  return {
    id: message.id, sender: sender,
    text: message.content, time: new Date(message.created_at).getTime()
  };
}

// WebSocket으로 온 새 메시지를 채팅방에 넣는다.
// 내가 보낸 메시지가 돌아온 것이면 '보내는 중' 메시지를 진짜 메시지로 바꾼다.
function addMessage(message) {
  const room = state.chats.find(chat => chat.databaseId === Number(message.room_id));
  if (!room) return false;
  if (!room.messages.some(item => item.id === message.id)) {
    const saved = toChatMessage(message);
    const waiting = saved.sender === 'buyer'
      ? room.messages.find(item => unsentMessages.has(item) && item.pending && item.text === saved.text) : null;
    if (waiting) {
      waiting.serverId = saved.id;
      room.messages[room.messages.indexOf(waiting)] = saved;
      unsentMessages.delete(waiting);
    }
    else room.messages.push(saved);
  }
  room.lastMessage = message.content;
  if (Number(message.id) > (room.lastId || 0)) {
    room.lastId = Number(message.id);
    ui.chatChanges += 1;
    if (account.user && message.sender_id !== account.user.id) room.unread = (room.unread || 0) + 1;
  }
  save();
  showChatDot();
  if (route()[0] === 'chat') render();
  markRoomRead(room);
  return true;
}

async function loadMessages(room) {
  try {
    const response = await fetch(`/api/chat/rooms/${room.databaseId}/messages`);
    if (!response.ok) return;
    const { messages } = await response.json();
    const unsent = room.messages.filter(message => unsentMessages.has(message));
    room.messages = messages.map(toChatMessage);
    if (room.roomType === 'PRIVATE_TRADE') room.messages.unshift({
      sender: 'system',
      text: '거래가 확정되어 판매자와 구매자 전용 거래 채팅방이 열렸어요.', time: (room.messages[0] && room.messages[0].time) || Date.now()
    });
    const missing = unsent.filter(message => !room.messages.some(saved => saved.id && saved.id === message.serverId));
    for (const message of missing) room.messages.push(message);
    save();
    if (route()[0] === 'chat' && openRoomId() === room.id) render();
    markRoomRead(room);
  } catch (e) { toast('대화 내용을 불러올 수 없어요.'); }
}

function messageBody(text) {
  const emoticon = findEmoticon(text);
  if (emoticon) return `<div class="emoticon-message">${emoticonArt(emoticon)}</div>`;
  if (isEmoticonCode(text)) return '<p class="emoticon-missing">(이모티콘)</p>';
  return `<p>${escapeHtml(text)}</p>`;
}

function sendChatContent(room, content) {
  sendMessage(room, content);
}

// 메시지 보내기: 화면에 먼저 보여 주고, 실패하면 '전송 실패'로 표시
async function sendMessage(room, content) {
  const waiting = { sender: 'buyer', text: content, time: Date.now(), pending: true };
  unsentMessages.add(waiting);
  room.messages.push(waiting);
  render();
  try {
    const response = await fetch(`/api/chat/rooms/${room.databaseId}/messages`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ content })
    });
    if (!response.ok) throw new Error('send failed');
    const { message } = await response.json();
    if (unsentMessages.has(waiting)) {
      waiting.serverId = message.id;
      unsentMessages.delete(waiting);
      const current = state.chats.find(chat => chat.id === room.id) || room;
      const index = current.messages.indexOf(waiting);
      if (index >= 0) {
        if (current.messages.some(item => item.id === message.id)) current.messages.splice(index, 1);
        else current.messages[index] = toChatMessage(message);
      }
      current.lastMessage = message.content;
      save();
      if (route()[1] === current.id) render();
    }
  } catch (e) {
    waiting.pending = false;
    waiting.failed = true;
    toast('메시지를 보낼 수 없어요.');
    render();
  }
}

// 채팅 목록의 방 하나
function chatListItem(chat, activeRoom) {
  const item = getProduct(chat.productId);
  const last = chat.messages[chat.messages.length - 1];
  const active = activeRoom && activeRoom.id === chat.id ? 'active' : '';
  const preview = (last && last.text) || chat.lastMessage || '대화를 시작해 보세요.';
  let unread = '';
  if (chat.unread) {
    const count = chat.unread > 99 ? '99+' : chat.unread;
    unread = `<span class="unread-count" data-unread="${chat.id}" aria-label="안 읽은 메시지 ${chat.unread}개">${count}</span>`;
  }
  return `<a class="chat-item ${active}" href="#/chat/${chat.id}">` +
    `<img src="${escapeHtml((item && item.image) || chat.image)}" alt=""><div class="chat-preview">` +
    `<b>${escapeHtml(chat.otherName)}</b><p>${escapeHtml(emoticonPreview(preview))}</p>` +
    `</div>${unread}</a>`;
}

// 대화 메시지 하나 (안내 메시지 또는 말풍선)
function chatMessageHtml(message) {
  if (message.sender === 'system') {
    return `<p class="system-message">${escapeHtml(message.text)}</p>`;
  }
  let time = timeLabel(message.time);
  if (message.pending) {
    time = '보내는 중';
  } else if (message.failed) {
    time = '전송 실패';
  }
  const own = message.sender === 'buyer' ? 'own' : '';
  return `<div class="message ${own} ${message.pending ? 'pending' : ''} ${message.failed ? 'failed' : ''}">` +
    `${messageBody(message.text)}<time>${time}</time></div>`;
}

// 채팅방 위의 상품 정보 (상품 목록에 없으면 채팅방에 저장된 정보로 만든다)
function chatProduct(room) {
  const product = getProduct(room.productId);
  if (product) {
    return product;
  }
  return {
    id: room.productId, type: room.roomType === 'PRIVATE_TRADE' ? 'auction' : 'sale',
    image: room.image, title: room.title, price: room.price, status: room.status
  };
}

// 열린 채팅방 화면 (상품 정보, 거래 바, 메시지, 입력 칸)
function chatRoomHtml(room) {
  const product = chatProduct(room);
  const statusNames = { sold: '판매완료', cancelled: '판매 중지', expired: '경매 종료' };
  const status = statusNames[product.status] || '판매 중';
  return `<div class="chat-top"><a href="#/chat" class="back-chat" aria-label="채팅 목록">${icon('back')}</a>` +
    `<span class="avatar">${escapeHtml(room.otherName.slice(0, 1))}</span><div><h2>${escapeHtml(room.otherName)}</h2>` +
    `<small>${room.hasTrade ? '거래 전용 대화방' : '상품 문의'}</small></div></div>
  <a class="chat-product" href="#/product/${product.id}"><img src="${escapeHtml(product.image)}" alt="">` +
    `<div><p>${escapeHtml(product.title)}</p><strong>${money(product.price)}원</strong></div><span>${status} ›</span>` +
    `</a><div class="trade-bar" id="trade-bar">${tradeBar(room)}</div>
  <div class="messages" id="messages">${room.messages.map(chatMessageHtml).join('')}</div>
  <form class="chat-compose" id="chat-form" data-id="${room.id}"><button class="emoticon-toggle" type="button" data-action="toggle-emoticons"` +
    ` aria-label="이모티콘" aria-expanded="${ui.emoticonTrayOpen}" aria-controls="emoticon-tray">` +
    `<svg viewBox="0 0 24 24"><circle cx="12" cy="12" r="9"/><path d="M8.5 14.5a4.5 4.5 0 0 0 7 0M9 9.5h.01M15 9.5h.01"/>` +
    `</svg></button><input aria-label="메시지" name="message" placeholder="메시지를 입력하세요" maxlength="2000" required autocomplete="off">` +
    `<button class="btn primary" aria-label="메시지 보내기" type="submit">${icon('send')}</button></form>${emoticonTray(ui.emoticonTrayOpen)}`;
}

function renderChat(id) {
  if (!account.user) {
    app.innerHTML = `<section class="page-title"><h1>채팅</h1></section><div class="empty">${icon('chat')}<h3>로그인이 필요해요</h3>` +
      `<p>채팅은 로그인한 뒤에 이용할 수 있어요.</p><button class="btn primary" type="button" data-action="auth-login">로그인</button>` +
      `</div>`;
    return;
  }
  const chats = state.chats;
  const room = chats.find(chat => chat.id === id);
  // 주소에 방 번호가 없으면(목록 화면) 넓은 화면에서는 첫 번째 방을 옆에 보여 준다.
  let shownRoom = room;
  if (!shownRoom && !id) {
    shownRoom = chats[0];
  }
  let list = emptyState('대화를 시작해 보세요', '마음에 드는 상품에서 채팅을 열어보세요.', '상품 보기');
  if (chats.length) {
    list = chats.map(chat => chatListItem(chat, shownRoom)).join('');
  }
  let content = emptyState('새로운 거래의 시작', '상품을 고르고 판매자와 이야기를 나눠보세요.');
  if (shownRoom) {
    content = chatRoomHtml(shownRoom);
  }
  app.classList.add('chat-page');
  app.innerHTML = `<section class="chat-shell ${room ? 'has-room' : ''}"><aside class="chat-sidebar"><h1>채팅</h1>` +
    `<p>취향이 이어지는 대화</p>${list}</aside>
  <div class="chat-content">${content}</div></section>`;
  const messages = document.querySelector('#messages');
  if (messages) messages.scrollTop = messages.scrollHeight;
}

// 화면을 다시 그려도 쓰던 채팅 글이 사라지지 않게 잠깐 보관
function chatDraft() {
  const input = document.querySelector('#chat-form [name="message"]');
  if (!input) return null;
  return {
    room: input.form.dataset.id, value: input.value, focused: document.activeElement === input,
    start: input.selectionStart, end: input.selectionEnd
  };
}

function restoreChatDraft(draft) {
  const input = document.querySelector('#chat-form [name="message"]');
  if (!draft || !input || input.form.dataset.id !== draft.room) return;
  input.value = draft.value;
  if (draft.focused) {
    input.focus();
    input.setSelectionRange(draft.start, draft.end);
  }
}

async function goChat(id) {
  const product = getProduct(id);
  if (!product) return;
  if (!requireLogin('채팅하려면 먼저 로그인해 주세요.')) return;
  if (product.type === 'auction' || product.status !== 'open') {
    const tradeRoom = () => state.chats.find(chat => chat.hasTrade && chat.productId === product.id);
    if (!tradeRoom()) await loadChats();
    const room = tradeRoom();
    if (room) navigate(`#/chat/${room.id}`);
    else toast(product.status === 'sold' ? '거래 채팅방을 찾을 수 없어요. 잠시 후 다시 시도해 주세요.'
      : '경매 거래 채팅은 낙찰 후 열려요.');
    return;
  }
  try {
    const response = await fetch('/api/chat/rooms', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ productId: product.databaseId })
    });
    const result = await response.json();
    if (!response.ok) {
      toast(result.error || '채팅방을 열 수 없어요.');
      return;
    }
    navigate(`#/chat/server-room-${result.roomId}`);
    await loadChats();
  } catch (e) { toast('채팅 서버에 연결할 수 없어요.'); }
}
