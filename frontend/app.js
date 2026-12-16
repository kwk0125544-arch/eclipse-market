'use strict';

const icons = {
  bell: '<path d="M6 9a6 6 0 0 1 12 0c0 5 2 6.5 2 6.5H4S6 14 6 9Z"/><path d="M10 19.5a2.2 2.2 0 0 0 4 0"/>',
  star: '<path d="m12 3 2.7 5.6 6.1.9-4.4 4.3 1 6.1L12 17l-5.4 2.9 1-6.1L3.2 9.5l6.1-.9Z"/>',
  search: '<circle cx="10.5" cy="10.5" r="6.5"/><path d="m16 16 5 5"/>',
  heart: '<path d="M20.8 4.6a5.5 5.5 0 0 0-7.8 0L12 5.7l-1.1-1.1a5.5 5.5 0 0 0-7.8 7.8L12 21l8.8-8.6a5.5 5.5 0 0 0 0-7.8Z"/>',
  chat: '<path d="M21 11.5a8.5 8.5 0 0 1-8.5 8.5H4l-2 2V11.5a9.5 9.5 0 0 1 19 0Z"/><path d="M7 10h10M7 14h6"/>',
  user: '<circle cx="12" cy="7" r="4"/><path d="M4 21v-2a8 8 0 0 1 16 0v2"/>',
  plus: '<path d="M12 5v14M5 12h14"/>',
  menu: '<path d="M4 6h16M4 12h16M4 18h16"/>',
  arrow: '<path d="M4 12h16m-6-6 6 6-6 6"/>',
  chevron: '<path d="m9 5 7 7-7 7"/>',
  back: '<path d="m15 5-7 7 7 7"/>',
  close: '<path d="m6 6 12 12M6 18 18 6"/>',
  clock: '<circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/>',
  hammer: '<path d="m13 3 8 8-3 3-8-8 3-3ZM12 8l-8 8 3 3 8-8M13 21h9"/>',
  home: '<path d="m3 10 9-7 9 7v11h-6v-7H9v7H3Z"/>',
  grid: '<rect x="3" y="3" width="7" height="7" rx="1"/><rect x="14" y="3" width="7" height="7" rx="1"/><rect x="3" y="14" width="7" height="7" rx="1"/><rect x="14" y="14" width="7" height="7" rx="1"/>',
  headphones: '<path d="M4 14v-3a8 8 0 0 1 16 0v3"/><rect x="3" y="12" width="4" height="9" rx="2"/><rect x="17" y="12" width="4" height="9" rx="2"/>',
  shirt: '<path d="m8 3-6 4 3 5 3-2v11h8V10l3 2 3-5-6-4c-1 4-7 4-8 0Z"/>',
  shoe: '<path d="M3 6h5l3 7 8 3c3 1 3 5 0 5H3V6ZM3 17h18M11 12l-3 2M15 14l-3 2"/>',
  bag: '<rect x="4" y="7" width="16" height="15" rx="2"/><path d="M8 9V6a4 4 0 0 1 8 0v3"/>',
  chair: '<path d="M5 13V5a2 2 0 0 1 2-2h10a2 2 0 0 1 2 2v8M3 11v6h18v-6M6 17v5M18 17v5M5 13h14"/>',
  ball: '<circle cx="12" cy="12" r="9"/><path d="M3 12h18M12 3v18M5.5 5.5c7 1 12 6 13 13M18.5 5.5c-7 1-12 6-13 13"/>',
  star: '<path d="m12 3 2.8 5.7 6.2.9-4.5 4.4 1.1 6.2-5.6-3-5.6 3 1.1-6.2L3 9.6l6.2-.9L12 3Z"/>',
  camera: '<path d="m8 4-2 3H3v14h18V7h-3l-2-3Z"/><circle cx="12" cy="13" r="4"/>',
  truck: '<path d="M2 5h12v13H2ZM14 10h4l4 4v4h-8"/><circle cx="6" cy="19" r="2"/><circle cx="18" cy="19" r="2"/>',
  check: '<path d="m5 12 4 4L19 6"/>',
  send: '<path d="m3 3 19 9-19 9 4-9-4-9ZM7 12h15"/>',
};
const icon = name => `<svg viewBox="0 0 24 24" aria-hidden="true">${icons[name] || icons.grid}</svg>`;
const money = value => new Intl.NumberFormat('ko-KR').format(value);
const escapeHtml = value => String(value ?? '').replace(/[&<>"']/g, char => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[char]));
const timeLabel = value => new Date(value).toLocaleTimeString('ko-KR', {hour:'2-digit',minute:'2-digit',hour12:false});
const categories = [
  ['전체','grid'],['디지털·가전','headphones'],['의류','shirt'],['신발','shoe'],
  ['가방·잡화','bag'],['가구·리빙','chair'],['스포츠','ball'],['취미·컬렉션','star'],
];
const conditionCodes = {'거의 새 상품':'LIKE_NEW','사용감 적음':'GOOD','사용감 있음':'USED'};
const conditionLabels = {LIKE_NEW:'거의 새 상품',GOOD:'사용감 적음',USED:'사용감 있음'};
const storageKey = 'eclipse-market-prototype-v1';
const app = document.querySelector('#app');
const dialog = document.querySelector('#modal');
let selectedCategory = '전체';
let searchQuery = '';
let sortMode = 'recommended';
let shownCount = 10;
let listType = 'all';
let profileTab = 'own';
let likesFilter = 'all';
let draftImage = '';
let draftFile = null;
let toastTimer;
let signedInUser = null;
let myActivity = { bidProductIds: [], wonProductIds: [] };

// The last products and chats are kept in this browser so a reload shows them while the server answers.
function readState() {
  try {
    const saved = JSON.parse(localStorage.getItem(storageKey));
    if (saved?.version === 1 && Array.isArray(saved.products) && Array.isArray(saved.chats)) {
      // Older versions also kept sample products, sample chats and 찜 here.
      return { version: 1, products: saved.products.filter(product => product.remote), chats: saved.chats.filter(chat => chat.remote) };
    }
  } catch { /* Start empty when browser storage is unavailable. */ }
  return { version: 1, products: [], chats: [] };
}
let state = readState();
let productsStatus = 'loading'; // loading, ready or failed

function fromApiProduct(row) {
  const auctionData = Array.isArray(row.auctions) ? row.auctions[0] : row.auctions;
  const sellerProfile = Array.isArray(row.profiles) ? row.profiles[0] : row.profiles;
  const auction = row.sale_type === 'AUCTION';
  return {
    id: `db-${row.id}`,
    databaseId: row.id,
    remote: true,
    title: row.title,
    category: row.category,
    condition: conditionLabels[row.condition_grade] || row.condition_grade,
    description: row.description,
    price: Number(auctionData?.current_price ?? row.price),
    startPrice: Number(auctionData?.start_price ?? row.price),
    buyNow: auctionData?.buy_now_price == null ? null : Number(auctionData.buy_now_price),
    increment: Number(auctionData?.bid_increment ?? 5000),
    type: auction ? 'auction' : 'sale',
    image: row.image_url || 'assets/placeholder.svg',
    sellerId: row.seller_id,
    seller: row.seller_id === signedInUser?.id ? '나' : (sellerProfile?.nickname || '이클립스 판매자'),
    sellerRating: row.seller_rating || null,
    bumpedAt: row.bumped_at ? new Date(row.bumped_at).getTime() : null,
    highlightUntil: row.highlight_until ? new Date(row.highlight_until).getTime() : null,
    status: String(auctionData?.status ?? row.status).toLowerCase(),
    createdAt: new Date(row.created_at).getTime(),
    endsAt: auctionData?.ends_at ? new Date(auctionData.ends_at).getTime() : null,
    bids: [], count: Number(auctionData?.version ?? 0), version: Number(auctionData?.version ?? 0),
    views: Number(row.view_count || 0), likes: 0, antiSniping: true,
    buyer: row.is_buyer ? '나' : null
  };
}

// 찜 is saved per account on the server. Signed out, nothing is 찜.
let remoteLikes = new Set();
const announcedEndings = new Set();
function isLiked(id) {
  return Boolean(signedInUser) && remoteLikes.has(String(id));
}
function likeCount(product) {
  // The server count already includes this account's own 찜.
  return product.likes || 0;
}
async function loadRemoteFavorites() {
  const reply = await fetch('/api/favorites').then(response => response.ok ? response.json() : null).catch(() => null);
  if (!reply) return;
  remoteLikes = new Set((reply.mine || []).map(id => `db-${id}`));
  for (const product of state.products) product.likes = Number(reply.counts?.[product.databaseId] || 0);
}
async function toggleRemoteLike(product) {
  if (!requireLogin('찜하려면 먼저 로그인해 주세요.')) return;
  const id = product.id;
  const wasLiked = remoteLikes.has(id);
  const show = (liked, count) => {
    if (liked) remoteLikes.add(id); else remoteLikes.delete(id);
    product.likes = Math.max(0, count);
    if (route()[0] === 'likes') render(); else updateLikeUI(id);
  };
  show(!wasLiked, (product.likes || 0) + (wasLiked ? -1 : 1)); // Answer the tap right away.
  toast(wasLiked ? '찜한 상품에서 해제했어요.' : '찜한 상품에 담았어요.');
  try {
    const response = await fetch(`/api/favorites/${product.databaseId}`, { method: 'POST' });
    if (!response.ok) throw new Error('favorite failed');
    const result = await response.json();
    show(result.liked, Number(result.count));
  } catch {
    show(wasLiked, (product.likes || 0) + (wasLiked ? 1 : -1));
    toast('찜을 저장하지 못했어요.');
  }
}

async function loadRemoteProducts() {
  let result;
  try {
    const response = await fetch('/api/products');
    if (!response.ok) throw new Error('Products request failed');
    result = await response.json();
  } catch (error) {
    if (productsStatus !== 'ready') { productsStatus = 'failed'; if (route()[0] !== 'sell') render(); }
    throw error;
  }
  const remoteProducts = result.products.map(fromApiProduct);
  if (signedInUser) {
    // Finished auctions are not in the public list, so the shop asks for the ones this account took part in.
    const mine = await fetch('/api/me/products').then(reply => reply.ok ? reply.json() : null).catch(() => null);
    for (const row of mine?.products || []) {
      if (!remoteProducts.some(product => product.databaseId === row.id)) remoteProducts.push(fromApiProduct(row));
    }
  }
  state.products = remoteProducts;
  productsStatus = 'ready';
  await loadRemoteFavorites();
  save();
  if (route()[0] !== 'sell') render(); // Do not wipe a listing form that is being filled in.
}
function save() {
  try { localStorage.setItem(storageKey,JSON.stringify(state)); }
  catch { toast('브라우저 저장 공간이 부족해 이번 변경은 새로고침 시 사라질 수 있어요.'); }
}
function toast(message) {
  const element = document.querySelector('#toast');
  element.textContent = message;
  element.classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => element.classList.remove('show'),3200);
}
function openModal(content) {
  dialog.classList.remove('compact');
  document.querySelector('#modal-content').innerHTML = `<div class="modal-body">${content}</div>`;
  if (!dialog.open) dialog.showModal();
  dialog.focus(); // Otherwise the browser selects the X button and draws a box around it.
}
const modalHeading = title => `<div class="modal-heading"><h2>${title}</h2><button data-action="close" aria-label="닫기">${icon('close')}</button></div>`;

function showAuthForm(mode, message = '') {
  const signup = mode === 'signup';
  const title = signup ? '회원가입' : '로그인';
  openModal(`${modalHeading(title)}
    <form id="auth-form" data-mode="${mode}">
      <label class="field">이메일<input name="email" type="email" autocomplete="email" required></label>
      <label class="field">비밀번호<input name="password" type="password" autocomplete="${signup ? 'new-password' : 'current-password'}" ${signup ? 'minlength="8"' : ''} required></label>
      ${signup ? '<label class="field">닉네임<input name="nickname" minlength="2" maxlength="40" required></label>' : ''}
      <p class="note" role="status">${escapeHtml(message)}</p>
      <div class="action-row">
        <button class="btn primary" type="submit">${title}</button>
        <button class="btn" type="button" data-action="${signup ? 'auth-login' : 'auth-signup'}">${signup ? '로그인으로' : '회원가입'}</button>
      </div>
    </form>`);
  dialog.querySelector('input').focus();
}

function setAccount(user) {
  const changedUser = signedInUser?.id !== user?.id;
  signedInUser = user;
  const button = document.querySelector('#account-button');
  button.hidden = false;
  button.textContent = user ? '계정' : '로그인';
  button.dataset.action = user ? 'auth-account' : 'auth-login';
  void loadRemoteProducts().catch(() => {});
  if (changedUser) { // The last account's alerts must not stay, even if loading the new ones fails.
    alerts = { items: [], unread: 0 };
    showAlertBadge();
  }
  void loadAlerts();
  if (changedUser) {
    remoteLikes = new Set();
    myActivity = { bidProductIds: [], wonProductIds: [] };
    pointsInfo = null;
    state.chats = [];
    tradeInfo.clear(); // The same room looks different to its seller and its buyer.
    loadingTrade.clear();
    if (dialog.querySelector('#shipping-form, #shipping-view')) { // The last account's address must not stay on screen.
      dialog.close();
      document.querySelector('#modal-content').innerHTML = '';
    }
    save();
    if (['chat', 'likes', 'notifications'].includes(route()[0])) render();
  }
  if (user) {
    void loadRemoteChats();
    void loadMyActivity(user.id);
  }
  // The access cookie changes when a user signs in or out. Reconnect immediately
  // so the server can associate this browser socket with the current account.
  if (changedUser) restartLiveConnection();
}

async function loadMyActivity(userId) {
  try {
    const response = await fetch('/api/me/activity');
    if (!response.ok) return;
    const result = await response.json();
    if (signedInUser?.id !== userId) return;
    myActivity = result;
    if (route()[0] === 'my') render();
  } catch { /* The shop still shows the user's current listings. */ }
}

// 안 읽은 채팅. The server counts the other person's messages after the last one this account read.
// The header dot is on only while some room has unread messages.
let chatChanges = 0; // Goes up when a message arrives or a room is read, so an older room list is not used.
function showChatDot() {
  const unread = signedInUser ? state.chats.reduce((sum, chat) => sum + (chat.unread || 0), 0) : 0;
  const dot = document.querySelector('#chat-count');
  dot.style.display = unread ? 'block' : 'none';
  dot.parentElement.setAttribute('aria-label', unread ? `채팅, 안 읽은 메시지 ${unread}개` : '채팅');
}
// The room whose messages are really on screen (not the list on a phone, not a hidden tab).
function shownRoomId() {
  if (route()[0] !== 'chat' || document.hidden || !document.querySelector('#messages')?.getClientRects().length) return null;
  return document.querySelector('#chat-form')?.dataset.id || null;
}
function markRoomRead(room) {
  if (!signedInUser || !room?.unread || !state.chats.includes(room) || shownRoomId() !== room.id) return;
  const newest = Math.max(0, ...room.messages.map(message => Number(message.id) || 0));
  if (!newest || newest < (room.lastId || 0)) return; // The new messages are not on screen yet.
  const count = room.unread;
  room.unread = 0;
  chatChanges += 1;
  save(); showChatDot();
  document.querySelector(`[data-unread="${room.id}"]`)?.remove();
  fetch(`/api/chat/rooms/${room.databaseId}/read`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ messageId: newest })
  }).then(response => { if (!response.ok) throw new Error('read failed'); })
    .catch(() => { room.unread += count; save(); showChatDot(); }); // Opening the room again retries.
}
async function loadRemoteChats() {
  try {
    const userId = signedInUser?.id;
    let rooms, started, tries = 0;
    do {
      started = chatChanges;
      const response = await fetch('/api/chat/rooms');
      if (!response.ok) return;
      ({ rooms } = await response.json());
      if (signedInUser?.id !== userId) return;
    } while (started !== chatChanges && ++tries < 3);
    const remote = rooms.map(row => ({
      id: `server-room-${row.id}`, databaseId: Number(row.id), remote: true,
      productId: `db-${row.product_id}`, otherName: row.other_name,
      roomType: row.room_type, title: row.title, price: Number(row.price),
      status: String(row.product_status || 'OPEN').toLowerCase(), hasTrade: Boolean(row.has_trade),
      image: row.image_url || 'assets/placeholder.svg',
      messages: state.chats.find(chat => chat.id === `server-room-${row.id}`)?.messages || [],
      lastMessage: row.last_message || '', lastId: Number(row.last_message_id) || 0, unread: Number(row.unread) || 0
    }));
    state.chats = remote;
    save();
    showChatDot();
    if (route()[0] === 'chat') render();
    const active = remote.find(chat => chat.id === (route()[1] || shownRoomId()));
    if (active) await loadRemoteMessages(active);
  } catch { /* The last chats stay on screen while the server is offline. */ }
}

// 거래 완료와 후기: what the open chat room's trade bar shows, per room (filled from the server).
const tradeInfo = new Map();
const loadingTrade = new Map(); // room -> its newest request; older replies are dropped.
async function loadTradeInfo(room, again = false) {
  if (!room?.remote || (loadingTrade.has(room.databaseId) && !again)) return;
  const request = {};
  loadingTrade.set(room.databaseId, request);
  try {
    const response = await fetch(`/api/chat/rooms/${room.databaseId}/trade`);
    if (!response.ok) return;
    const info = await response.json();
    if (loadingTrade.get(room.databaseId) !== request) return;
    tradeInfo.set(room.databaseId, info);
    const bar = document.querySelector('#trade-bar');
    if (bar && document.querySelector('#chat-form')?.dataset.id === room.id) bar.innerHTML = tradeBar(room);
    // A seller looking at the address sees a change at once, so nothing goes to the old one.
    if (dialog.open && dialog.querySelector('#shipping-view')?.dataset.room === room.id) showShipping(room.id);
  } catch { /* The bar stays empty; opening the room again retries. */ }
  finally { if (loadingTrade.get(room.databaseId) === request) loadingTrade.delete(room.databaseId); }
}
const stars = rating => '★'.repeat(rating) + '☆'.repeat(5 - rating);
// 자동 거래 완료: a paid trade with an address completes by itself 7 days after payment.
function autoCompleteNote(iso, buyer) {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return '';
  const when = date.toLocaleString('ko-KR', { month: 'long', day: 'numeric', hour: 'numeric', minute: '2-digit' });
  return buyer ? `<br><small class="auto-complete">누르지 않으면 ${when}에 자동으로 거래 완료돼요.</small>`
    : `<br><small class="auto-complete">구매자가 누르지 않아도 ${when}에 자동으로 거래 완료돼요.</small>`;
}
function tradeBar(room) {
  const info = tradeInfo.get(room.databaseId);
  if (!info) { void loadTradeInfo(room); return ''; }
  const trade = info.trade;
  const product = info.productId;
  if (!trade) return info.canSell
    ? `<p>이 분과 거래하기로 했나요?</p><button class="btn primary" data-action="sell-to" data-room="${room.databaseId}">이 분에게 판매 확정</button>`
    : '';
  if (trade.needsPayment) return trade.isBuyer
    ? `<p>낙찰을 축하해요! 결제하면 판매자에게 바로 알려 드려요.</p><button class="btn primary" data-action="pay-trade" data-id="${room.id}">${money(trade.price)}원 결제하기</button>`
    : `<p>낙찰됐어요! 구매자의 <b>${money(trade.price)}원</b> 결제를 기다리고 있어요. 결제가 끝난 뒤에 상품을 보내 주세요.</p>`;
  const paid = trade.paidBy ? `<b class="paid-mark">결제 완료 ${money(trade.price)}원</b> ` : '';
  if (trade.canShip) {
    const shipButton = label => `<button class="btn ${trade.shipping ? '' : 'primary'}" data-action="shipping" data-id="${room.id}">${label}</button>`;
    const auto = trade.shipping && trade.autoCompleteAt ? autoCompleteNote(trade.autoCompleteAt, trade.isBuyer) : '';
    if (trade.isBuyer) return `<p>${paid}${trade.shipping ? `물건을 받은 뒤 거래 완료를 눌러 주세요.${auto}` : '배송지를 저장하면 거래 완료를 누를 수 있어요.'}</p><div class="trade-buttons">${shipButton(trade.shipping ? '배송지 수정' : '배송지 입력')}<button class="btn ${trade.shipping ? 'primary' : ''}" data-action="complete-trade" data-product="${product}" data-room="${room.databaseId}" ${trade.shipping ? '' : 'disabled'}>거래 완료</button></div>`;
    return trade.shipping
      ? `<p>${paid}배송지를 확인하고 상품을 보내 주세요.${auto}</p><button class="btn primary" data-action="shipping" data-id="${room.id}">배송지 보기</button>`
      : `<p>${paid}구매자가 배송지를 입력하면 여기에서 볼 수 있어요.</p>`;
  }
  if (trade.status !== 'COMPLETED') return trade.isBuyer
    ? `<p>${paid}물건을 받으셨나요? 받은 뒤에 눌러 주세요.</p><button class="btn primary" data-action="complete-trade" data-product="${product}" data-room="${room.databaseId}">거래 완료</button>`
    : `<p>${paid || '거래가 확정됐어요. '}구매자가 물건을 받고 <b>거래 완료</b>를 누르면 끝나요.</p>`;
  if (trade.review) return `<p>거래 완료 · 후기 <b class="stars">${stars(trade.review.rating)}</b>${trade.review.content ? ` "${escapeHtml(trade.review.content)}"` : ''}</p>`;
  return trade.isBuyer
    ? `<p>거래가 끝났어요. 판매자는 어땠나요?</p><button class="btn primary" data-action="write-review" data-product="${product}" data-room="${room.databaseId}">후기 남기기</button>`
    : '<p>거래 완료! 구매자의 후기를 기다리고 있어요.</p>';
}
async function tradeAction(url, body, done, roomId) {
  try {
    const response = await fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body || {}) });
    const result = await response.json().catch(() => ({}));
    if (!response.ok) { toast(result.error || '처리하지 못했어요.'); return false; }
    toast(done);
    return true;
  } catch { toast('서버에 연결할 수 없어요.'); return false; }
  finally { reloadTrade(roomId); }
}
function reloadTrade(roomId) {
  tradeInfo.delete(roomId);
  const room = state.chats.find(chat => chat.databaseId === roomId);
  if (room) void loadTradeInfo(room, true);
}
// 배송지 (personal data): kept only in memory, never in browser storage. The buyer edits it, the seller reads it.
const phoneText = digits => /^01\d{8,9}$/.test(digits) ? digits.replace(/^(\d{3})(\d{3,4})(\d{4})$/, '$1-$2-$3') : digits;
function showShipping(roomId, paidProductId = null) {
  const room = state.chats.find(chat => chat.id === roomId);
  const info = room && tradeInfo.get(room.databaseId);
  const saved = info?.trade?.shipping;
  if (!signedInUser) return;
  if (info && !info.trade?.canShip) { if (dialog.querySelector('#shipping-view')) dialog.close(); return; }
  if (info && !info.trade.isBuyer) {
    if (!saved) return;
    openModal(`${modalHeading('배송지')}<div id="shipping-view" data-room="${escapeHtml(roomId)}"><dl class="shipping-info"><dt>받는 분</dt><dd>${escapeHtml(saved.recipient)}</dd><dt>연락처</dt><dd>${escapeHtml(phoneText(saved.phone))}</dd><dt>주소</dt><dd>(${escapeHtml(saved.postcode)}) ${escapeHtml(saved.address)}${saved.detail ? `<br>${escapeHtml(saved.detail)}` : ''}</dd>${saved.request ? `<dt>요청사항</dt><dd>${escapeHtml(saved.request)}</dd>` : ''}</dl></div><p class="note">상품을 보낼 때만 사용해 주세요. 거래가 완료되면 배송지는 더 이상 보이지 않아요.</p>`);
    return;
  }
  const productId = info?.productId || paidProductId; // Right after paying, the trade may still be loading.
  if (!productId) { toast('거래 정보를 불러오는 중이에요. 잠시 후 다시 눌러 주세요.'); return; }
  const input = (label, name, extra, value) => `<label class="field">${label}<input name="${name}" value="${escapeHtml(value || '')}" ${extra}></label>`;
  openModal(`${modalHeading(saved ? '배송지 수정' : '배송지 입력')}${saved ? '' : '<p>결제가 완료됐어요! 상품을 받을 곳을 알려 주세요.</p>'}<form id="shipping-form" class="shipping-form" data-product="${productId}" data-room="${escapeHtml(roomId)}">
    <div class="form-grid">${input('받는 분', 'recipient', 'required maxlength="40" autocomplete="name" placeholder="예) 홍길동"', saved?.recipient)}${input('연락처', 'phone', 'required type="tel" inputmode="tel" maxlength="20" autocomplete="tel" placeholder="예) 010-1234-5678"', phoneText(saved?.phone || ''))}</div>
    <div class="postcode-row">${input('우편번호', 'postcode', 'required inputmode="numeric" pattern="[0-9]{5}" maxlength="5" title="숫자 5자리" autocomplete="postal-code" placeholder="숫자 5자리"', saved?.postcode)}<button class="btn" type="button" data-action="find-postcode" aria-expanded="false" aria-controls="postcode-box">우편번호 검색</button></div>
    <div id="postcode-box" class="postcode-box" hidden></div>
    ${input('주소', 'address', 'required maxlength="200" autocomplete="address-line1" placeholder="도로명 주소 또는 지번 주소"', saved?.address)}
    ${input('상세주소 (선택)', 'detail', 'maxlength="100" autocomplete="address-line2" placeholder="동·호수 등"', saved?.detail)}
    ${input('배송 요청사항 (선택)', 'request', 'maxlength="100" autocomplete="off" placeholder="예) 문 앞에 놓아 주세요"', saved?.request)}
    <p class="note">배송지는 이 거래의 판매자와 나만 볼 수 있고, 채팅에는 주소가 표시되지 않아요.<br>거래 완료 전까지 수정할 수 있어요.</p>
    <p class="checkout-error" role="alert"></p>
    <div class="action-row"><button class="btn" type="button" data-action="close">${saved ? '취소' : '나중에 입력'}</button><button class="btn primary" type="submit">배송지 저장</button></div></form>`);
}
// 우편번호 검색 (Kakao, free, no key): https://postcode.map.kakao.com/guide
// Its script is loaded only when someone searches. It gets the search words, never the form's values.
let postcodeScript = null;
function loadPostcodeScript() {
  postcodeScript ||= new Promise((resolve, reject) => {
    const script = document.createElement('script');
    const timer = setTimeout(() => fail(), 10000);
    const fail = () => { clearTimeout(timer); script.remove(); postcodeScript = null; reject(new Error('Postcode search unavailable')); };
    script.src = 'https://t1.kakaocdn.net/mapjsapi/bundle/postcode/prod/postcode.v2.js';
    script.onerror = fail;
    script.onload = () => { if (!window.kakao?.Postcode) return fail(); clearTimeout(timer); resolve(); };
    document.head.append(script);
  });
  return postcodeScript;
}
function closePostcode(form) {
  const box = form.querySelector('#postcode-box');
  const button = form.querySelector('[data-action="find-postcode"]');
  box.hidden = true;
  box.replaceChildren();
  button.textContent = '우편번호 검색';
  button.setAttribute('aria-expanded', 'false');
}
async function findPostcode(button) {
  const form = button.form;
  const box = form.querySelector('#postcode-box');
  const error = form.querySelector('[role="alert"]');
  if (!box.hidden) { closePostcode(form); return; }
  button.disabled = true;
  button.textContent = '불러오는 중…';
  error.textContent = '';
  try {
    await loadPostcodeScript();
    if (!form.isConnected) return;
    box.hidden = false;
    button.textContent = '검색 닫기';
    button.setAttribute('aria-expanded', 'true');
    new window.kakao.Postcode({
      width: '100%', height: '100%', minWidth: 240,
      submitMode: false, // Searching must not add steps to the browser's back button.
      oncomplete: data => {
        if (form.isConnected) { fillAddress(form, data); closePostcode(form); form.elements.detail.focus(); }
      }
    }).embed(box, { autoClose: false }); // closePostcode removes it.
  } catch {
    if (!form.isConnected) return;
    closePostcode(form);
    error.textContent = '우편번호 검색을 불러오지 못했어요. 우편번호와 주소를 직접 입력해 주세요.';
  } finally { button.disabled = false; }
}
function fillAddress(form, data) {
  const road = data.userSelectedType === 'R';
  let address = (road ? data.roadAddress : data.jibunAddress) || data.address;
  if (road) { // 도로명 주소 is written with the 동 and the apartment name: (삼선동2가, OO아파트)
    const extra = [/[동로가]$/.test(data.bname) && data.bname, data.apartment === 'Y' && data.buildingName].filter(Boolean).join(', ');
    if (extra) address += ` (${extra})`;
  }
  const { postcode, address: field, detail } = form.elements;
  if (postcode.value !== data.zonecode || field.value !== address) detail.value = ''; // The old 동·호수 belongs to the old address.
  postcode.value = data.zonecode;
  field.value = address;
}
async function saveShipping(form) {
  const button = form.querySelector('[type="submit"]');
  const error = form.querySelector('[role="alert"]');
  const address = Object.fromEntries(new FormData(form));
  if (button.disabled) return;
  if (!/^0\d{8,11}$/.test(address.phone.replace(/[\s-]/g, ''))) {
    error.textContent = '연락처를 다시 확인해 주세요. 예) 010-1234-5678';
    form.elements.phone.focus();
    return;
  }
  button.disabled = true;
  error.textContent = '';
  try {
    const response = await fetch(`/api/trades/${form.dataset.product}/shipping`, {
      method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(address)
    });
    const result = await response.json().catch(() => ({}));
    if (!response.ok) { // The form stays open, so nothing has to be typed again.
      error.textContent = response.status === 401 ? '로그인이 만료됐어요. 다시 로그인한 뒤 입력해 주세요.' : result.error || '배송지를 저장하지 못했어요. 다시 시도해 주세요.';
      return;
    }
    if (form.isConnected) dialog.close();
    toast(result.result === 'SAME' ? '바뀐 내용이 없어요.'
      : result.result === 'EDITED' ? '배송지를 수정했어요. 판매자에게도 알렸어요.' : '배송지를 저장했어요. 판매자에게도 알렸어요.');
    const room = state.chats.find(chat => chat.id === form.dataset.room);
    if (room) reloadTrade(room.databaseId);
  } catch { error.textContent = '서버에 연결할 수 없어요. 다시 시도해 주세요.'; }
  finally { if (button.isConnected) button.disabled = false; }
}
let reviewRating = 5;
function showReviewForm(productId, roomId) {
  reviewRating = 5;
  openModal(`${modalHeading('거래 후기 남기기')}<p>판매자와의 거래는 어땠나요? 후기는 판매자 별점에 반영돼요.</p>
    <div class="star-picker" role="radiogroup" aria-label="별점">${[1,2,3,4,5].map(n => `<button type="button" data-action="review-star" data-star="${n}" aria-label="별 ${n}개" class="on">★</button>`).join('')}</div>
    <textarea id="review-text" class="review-text" maxlength="500" placeholder="친절했어요, 설명과 같았어요 등 (선택)"></textarea>
    <div class="action-row"><button class="btn" data-action="close">나중에</button><button class="btn primary" data-action="submit-review" data-product="${productId}" data-room="${roomId}">후기 등록</button></div>`);
}
// Seller reviews shown under a product.
async function loadSellerReviews(product) {
  const box = document.querySelector('#seller-reviews');
  if (!box) return;
  try {
    const response = await fetch(`/api/sellers/${product.sellerId}/reviews`);
    const result = response.ok ? await response.json() : { reviews: [] };
    if (!box.isConnected) return;
    box.innerHTML = `<h2>판매자 후기 ${product.sellerRating ? `<span class="stars">★ ${Number(product.sellerRating.average).toFixed(1)}</span> <small>(${product.sellerRating.count})</small>` : ''}</h2>${result.reviews.length
      ? `<ul class="review-list">${result.reviews.map(review => `<li><b class="stars">${stars(review.rating)}</b><p>${escapeHtml(review.content || '(내용 없음)')}</p><small>${escapeHtml(review.buyer)} · ${escapeHtml(review.product)} · ${new Date(review.at).toLocaleDateString('ko-KR')}</small></li>`).join('')}</ul>`
      : '<p class="helper">아직 후기가 없어요. 거래가 끝나면 구매자가 후기를 남길 수 있어요.</p>'}`;
  } catch { /* No reviews shown. */ }
}
// 알림함: saved notifications (outbid, ending, won, sold, trade done, review).
let alerts = { items: [], unread: 0 };
const alertIcons = { OUTBID: '🔨', ENDING: '⏰', WON: '🎉', SOLD: '💰', EXPIRED: '⌛', SOLD_TO_YOU: '🤝', TRADE_DONE: '✅', REVIEW: '⭐', SALE_PAID: '💰', PAID: '💳', SHIPPING: '📦', SHIPPING_EDITED: '✏️' };
// The bell is always there, like 채팅 and 내 상점; signed out, its page asks the person to log in.
function showAlertBadge() {
  const count = document.querySelector('#alert-count');
  count.hidden = !alerts.unread;
  count.textContent = alerts.unread > 99 ? '99+' : alerts.unread;
}
async function loadAlerts() {
  if (!signedInUser) { alerts = { items: [], unread: 0 }; showAlertBadge(); return; }
  try {
    const userId = signedInUser.id;
    const response = await fetch('/api/notifications');
    if (!response.ok) return;
    const loaded = await response.json();
    if (signedInUser?.id !== userId) return;
    alerts = loaded;
    showAlertBadge();
    if (route()[0] === 'notifications') render();
  } catch { /* Kept as it was. */ }
}
// New notifications stay pink while the list is first open. One that was clicked, or the whole
// list after leaving the page, turns grey (the server already saved them as read).
let alertsShown = false;
function greyAlert(link) {
  const item = alerts.items.find(alert => String(alert.id) === link.dataset.alert);
  if (item) item.read = true;
  link.parentElement.className = 'read';
}
function greyShownAlerts() {
  if (alertsShown) for (const item of alerts.items) item.read = true;
  alertsShown = false;
}
function renderAlerts() {
  if (!signedInUser) {
    app.innerHTML = `<div class="page-title"><h1>알림</h1><p>알림을 보려면 로그인해 주세요.</p></div><button class="btn primary" data-action="auth-login">로그인</button>`;
    return;
  }
  app.innerHTML = `<div class="page-title"><h1>알림</h1><p>입찰, 낙찰, 거래, 후기 소식을 모아 보여 줘요.</p></div>${alerts.items.length
    ? `<ul class="alert-list">${alerts.items.map(item => `<li class="${item.read ? 'read' : 'unread'}"><a href="${escapeHtml(item.link || '#/')}" data-alert="${item.id}"><span class="alert-icon">${alertIcons[item.kind] || '🔔'}</span><span><p>${escapeHtml(item.message)}</p><time>${new Date(item.at).toLocaleDateString('ko-KR')} ${timeLabel(item.at)}</time></span></a></li>`).join('')}</ul>`
    : emptyState('아직 알림이 없어요', '입찰가가 밀리거나 낙찰되면 여기에서 알려 드려요.')}`;
  alertsShown = true;
  if (alerts.unread) {
    alerts.unread = 0; showAlertBadge();
    void fetch('/api/notifications/read', { method: 'POST' }).catch(() => {});
  }
}

// Messages typed here that the server has not confirmed yet (or that failed).
const unsentMessages = new Set();
function toChatMessage(message) {
  return { id: message.id, sender: message.kind === 'SYSTEM' ? 'system' : message.sender_id === signedInUser?.id ? 'buyer' : 'seller',
    text: message.content, time: new Date(message.created_at).getTime() };
}
// Puts one confirmed message into its room without asking the server again.
function addRemoteMessage(message) {
  const room = state.chats.find(chat => chat.remote && chat.databaseId === Number(message.room_id));
  if (!room) return false;
  if (!room.messages.some(item => item.id === message.id)) {
    const saved = toChatMessage(message);
    const waiting = saved.sender === 'buyer'
      ? room.messages.find(item => unsentMessages.has(item) && item.pending && item.text === saved.text) : null;
    if (waiting) { waiting.serverId = saved.id; room.messages[room.messages.indexOf(waiting)] = saved; unsentMessages.delete(waiting); }
    else room.messages.push(saved);
  }
  room.lastMessage = message.content;
  if (Number(message.id) > (room.lastId || 0)) {
    room.lastId = Number(message.id);
    chatChanges += 1;
    if (signedInUser && message.sender_id !== signedInUser.id) room.unread = (room.unread || 0) + 1;
  }
  save();
  showChatDot();
  if (route()[0] === 'chat') render();
  markRoomRead(room);
  return true;
}

async function loadRemoteMessages(room) {
  try {
    const response = await fetch(`/api/chat/rooms/${room.databaseId}/messages`);
    if (!response.ok) return;
    const { messages } = await response.json();
    const unsent = room.messages.filter(message => unsentMessages.has(message));
    room.messages = messages.map(toChatMessage);
    if (room.roomType === 'PRIVATE_TRADE') room.messages.unshift({ sender: 'system',
      text: '거래가 확정되어 판매자와 구매자 전용 거래 채팅방이 열렸어요.', time: room.messages[0]?.time || Date.now() });
    room.messages.push(...unsent.filter(message => !room.messages.some(saved => saved.id && saved.id === message.serverId)));
    save();
    if (route()[0] === 'chat' && document.querySelector('#chat-form')?.dataset.id === room.id) render();
    markRoomRead(room);
  } catch { toast('대화 내용을 불러올 수 없어요.'); }
}

let emoticonTrayOpen = false;
function messageBody(text) {
  const emoticon = findEmoticon(text);
  if (emoticon) return `<div class="emoticon-message">${emoticonArt(emoticon)}</div>`;
  if (isEmoticonCode(text)) return '<p class="emoticon-missing">(이모티콘)</p>';
  return `<p>${escapeHtml(text)}</p>`;
}
function sendChatContent(room, content) {
  void sendRemoteMessage(room, content);
}

async function sendRemoteMessage(room, content) {
  // Show the message right away; the server result replaces it when it arrives.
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
  } catch {
    waiting.pending = false;
    waiting.failed = true;
    toast('메시지를 보낼 수 없어요.');
    render();
  }
}

async function submitListing(form) {
  if (!requireLogin('상품을 등록하려면 먼저 로그인해 주세요.')) return;
  const data = new FormData(form);
  const editing = form.dataset.edit;
  const auction = editing ? !document.querySelector('#auction-fields').hidden : data.get('type') === 'auction';
  const payload = new FormData();
  payload.set('type', auction ? 'auction' : 'sale');
  payload.set('title', data.get('title').trim());
  payload.set('category', data.get('category'));
  payload.set('condition', conditionCodes[data.get('condition')]);
  payload.set('description', data.get('description').trim());
  payload.set('price', data.get('price'));
  payload.set('buyNow', auction ? data.get('buyNow') : '');
  payload.set('duration', auction ? data.get('duration') : '0');
  if (draftFile) payload.set('image', draftFile, draftFile.name);
  if (auction && Number(payload.get('buyNow')) <= Number(payload.get('price'))) {
    toast('즉시구매가는 시작가보다 높게 설정해 주세요.');
    return;
  }
  const submit = form.querySelector('[type="submit"]');
  submit.disabled = true;
  submit.textContent = '등록 중…';
  try {
    const response = await fetch(editing ? `/api/products/${editing}` : '/api/products', {
      method: editing ? 'PUT' : 'POST',
      body: payload
    });
    const result = await response.json();
    if (!response.ok) {
      if (response.status === 401) setAccount(null);
      toast(result.error || '상품 등록에 실패했어요.');
      return;
    }
    draftImage = '';
    draftFile = null;
    await loadRemoteProducts();
    navigate(`#/product/db-${editing || result.id}`);
    toast(editing ? '상품 정보를 수정했어요.' : '상품이 Supabase에 등록되었어요.');
  } catch {
    toast('서버에 연결할 수 없어요. 다시 시도해 주세요.');
  } finally {
    submit.disabled = false;
    submit.innerHTML = `상품 등록하기 ${icon('arrow')}`;
  }
}

async function submitAuth(form) {
  const submit = form.querySelector('[type="submit"]');
  const status = form.querySelector('[role="status"]');
  submit.disabled = true;
  status.textContent = '처리 중이에요…';
  try {
    const response = await fetch(`/api/auth/${form.dataset.mode}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(Object.fromEntries(new FormData(form)))
    });
    const result = await response.json();
    if (!response.ok) {
      status.textContent = result.error || '요청에 실패했어요. 다시 시도해 주세요.';
      return;
    }
    if (result.user) setAccount(result.user);
    if (!dialog.open || !form.isConnected) return;
    if (result.emailConfirmationRequired) {
      showAuthForm('login', '인증 이메일을 받았다면 링크를 눌러 인증한 뒤 로그인해 주세요.');
      return;
    }
    dialog.close();
    toast('로그인했어요.');
  } catch {
    status.textContent = '서버에 연결할 수 없어요. 다시 시도해 주세요.';
  } finally {
    submit.disabled = false;
  }
}
function getProduct(id) { return state.products.find(product => product.id === id); }
function remaining(product) {
  const seconds = Math.max(0,Math.ceil((product.endsAt-Date.now())/1000));
  if (product.status !== 'open' || seconds === 0) return '경매 종료';
  const hours = Math.floor(seconds/3600);
  return `${String(hours).padStart(2,'0')}:${String(Math.floor(seconds%3600/60)).padStart(2,'0')}:${String(seconds%60).padStart(2,'0')}`;
}
function route() { return location.hash.slice(2).split('/'); }
function navigate(hash) {
  if (location.hash === hash) render();
  else location.hash = hash;
}
function categoryButtons() {
  return categories.map(([name,symbol]) => `<button class="category ${selectedCategory===name?'selected':''}" data-action="category" data-category="${name}" aria-pressed="${selectedCategory===name}"><span class="category-icon">${icon(symbol)}</span>${name}</button>`).join('');
}
// A random id (version 4 UUID). crypto.randomUUID works only on HTTPS and localhost, so a site opened
// at a plain http:// address (for example http://server-ip:3000) builds one from crypto.getRandomValues.
function newId() {
  if (typeof crypto.randomUUID === 'function') return crypto.randomUUID();
  const bytes = crypto.getRandomValues(new Uint8Array(16));
  bytes[6] = (bytes[6] & 0x0f) | 0x40; // version 4
  bytes[8] = (bytes[8] & 0x3f) | 0x80; // RFC 4122 variant
  const hex = [...bytes].map(byte => byte.toString(16).padStart(2, '0')).join('');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}
// 조회수: counted once each time someone opens a product page (the server ignores repeats for 24 hours).
let pendingView = route()[0] === 'product' ? route()[1] : null;
function visitorId() {
  let id = localStorage.getItem('eclipse-visitor');
  if (!id) { id = newId(); localStorage.setItem('eclipse-visitor', id); }
  return id;
}
function showViews(product) {
  document.querySelectorAll('[data-view-count]').forEach(count => {
    if (count.dataset.viewCount === String(product.id)) count.textContent = product.views;
  });
}
function recordView(product) {
  fetch(`/api/products/${product.databaseId}/view`, { method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ visitorId: visitorId() }) })
    .then(response => response.ok ? response.json() : null)
    .then(result => { if (result) { product.views = Number(result.count); showViews(product); } })
    .catch(() => {});
}
function updateLikeUI(id) {
  const liked = isLiked(id);
  const product = getProduct(id);
  document.querySelectorAll('[data-action="like"]').forEach(button => {
    if (button.dataset.id !== String(id)) return;
    button.classList.toggle('liked', liked);
    button.setAttribute('aria-pressed', String(liked));
    const title = button.classList.contains('like-button') && product ? `${product.title} ` : '';
    button.setAttribute('aria-label', `${title}${liked ? '찜 해제' : '찜하기'}`);
  });
  document.querySelectorAll('[data-like-count]').forEach(count => {
    if (count.dataset.likeCount === String(id) && product) count.textContent = likeCount(product);
  });
}
// 새 상품: products that arrived while this page was open get a NEW tag for a minute.
const freshProducts = new Set();
function card(product) {
  const auction = product.type === 'auction';
  const liked = isLiked(product.id);
  const label = product.status === 'open' ? (auction?'경매':'') : (product.status==='sold'?'판매완료':'경매 종료');
  return `<article class="card${isHot(product)?' hot':''}${freshProducts.has(product.databaseId)?' fresh':''}">
    <a href="#/product/${product.id}" aria-label="${escapeHtml(product.title)} 상세 보기"><div class="card-photo">
      <img src="${escapeHtml(product.image)}" alt="${escapeHtml(product.title)}" loading="lazy">
      ${label||freshProducts.has(product.databaseId)?`<div class="photo-tags">${label?`<span class="photo-tag ${auction?'auction':''}">${label}</span>`:''}${freshProducts.has(product.databaseId)?'<span class="photo-tag new">NEW</span>':''}${isHot(product)?'<span class="photo-tag hot">🔥 HOT</span>':''}</div>`:''}
      ${auction?`<div class="time-ribbon"><span>${icon('clock')} ${product.status==='open'?'마감까지':'종료된 경매'}</span><b data-timer="${product.id}">${remaining(product)}</b></div>`:''}
    </div><div class="card-content"><h3 class="card-title">${escapeHtml(product.title)}</h3>
    <div class="price">${auction?'<small>현재가</small>':''}${money(product.price)}<span class="unit">원</span></div>
    <div class="card-meta"><span class="delivery">${auction?`${icon('hammer')} 입찰 ${product.count}회`:`${icon('truck')} 택배 거래`}</span><span>${icon('heart')} <span data-like-count="${product.id}">${likeCount(product)}</span></span></div></div></a>
    <button class="like-button ${liked?'liked':''}" data-action="like" data-id="${product.id}" aria-label="${escapeHtml(product.title)} ${liked?'찜 해제':'찜하기'}" aria-pressed="${liked}">${icon('heart')}</button>
  </article>`;
}
function emptyState(title,description,action='상품 둘러보기',href='#/') {
  return `<div class="empty">${icon('search')}<h3>${title}</h3><p>${description}</p><a class="btn" href="${href}">${action} ${icon('arrow')}</a></div>`;
}
function productsNotice() {
  return productsStatus === 'failed'
    ? `<div class="empty">${icon('search')}<h3>상품을 불러올 수 없어요</h3><p>서버 연결을 확인한 뒤 새로고침해 주세요.</p></div>`
    : `<div class="empty">${icon('search')}<h3>상품을 불러오는 중이에요</h3><p>잠시만 기다려 주세요.</p></div>`;
}
// The main banner shows up to two real products: HOT and soon-ending auctions first, then the newest.
function hero() {
  const open = state.products.filter(product => product.status === 'open');
  const picks = [
    ...open.filter(product => product.type === 'auction').sort((a, b) => Number(isHot(b)) - Number(isHot(a)) || a.endsAt - b.endsAt),
    ...open.filter(product => product.type !== 'auction').sort((a, b) => listTime(b) - listTime(a))
  ].slice(0, 2);
  const art = picks.map(product => `<a class="hero-product" href="#/product/${product.id}"><img src="${escapeHtml(product.image)}" alt="${escapeHtml(product.title)}"><small>${product.type === 'auction' ? 'LIVE AUCTION' : 'SECOND HAND'}</small><strong>${money(product.price)}<small style="display:inline;color:inherit"> 원</small></strong></a>`).join('');
  return `<section class="hero" aria-label="이클립스 마켓 소개"><div class="hero-copy"><div class="eyebrow">NEW WAY TO FIND YOUR FAVORITES</div><h1>좋아하는 물건을,<br><em>나만의 가격으로.</em></h1><p>취향을 발견하는 중고거래부터<br>설레는 실시간 경매까지, 이클립스 마켓.</p><a class="text-link" href="#/auction">지금 경매 둘러보기 ${icon('arrow')}</a></div><div class="hero-art"><span class="hero-stamp">지금, 새로운 취향을 발견하세요</span>${art}</div><span class="hero-counter">ECLIPSE MARKET &nbsp; / &nbsp; <b>01</b></span></section>`;
}
function filteredProducts(type) {
  let products = state.products.filter(product => {
    if (product.status !== 'open') return false;
    const matchType = type==='all' || product.type===type;
    const matchCategory = selectedCategory==='전체' || product.category===selectedCategory;
    const matchSearch = `${product.title} ${product.category} ${product.seller}`.toLowerCase().includes(searchQuery.toLowerCase());
    return matchType && matchCategory && matchSearch;
  });
  if (sortMode==='low') products.sort((a,b)=>a.price-b.price);
  if (sortMode==='high') products.sort((a,b)=>b.price-a.price);
  if (sortMode==='recommended') products.sort((a,b)=>Number(isHot(b))-Number(isHot(a)) || listTime(b)-listTime(a));
  if (sortMode==='latest') products.sort((a,b)=>listTime(b)-listTime(a));
  if (sortMode==='ending') products.sort((a,b)=>(a.endsAt||Infinity)-(b.endsAt||Infinity));
  return products;
}
function renderHome(page) {
  const type = page==='auction'?'auction':page==='market'?'sale':page==='search'?listType:'all';
  const isHome = !page && !searchQuery && selectedCategory==='전체';
  const isLikes = page==='likes';
  if (isLikes && !signedInUser) {
    app.innerHTML = `<section class="page-title"><h1>찜한 상품</h1></section><div class="empty">${icon('heart')}<h3>로그인이 필요해요</h3><p>로그인하면 찜한 상품을 볼 수 있어요.</p><button class="btn primary" type="button" data-action="auth-login">로그인</button></div>`;
    return;
  }
  let products = isLikes?state.products.filter(product=>isLiked(product.id)):filteredProducts(type);
  const likedAll = isLikes ? products : [];
  // 찜한 상품: what can still be bought first; filter by 판매·경매 중 / 판매완료.
  if (isLikes) products = openFirst(products.filter(product => likesFilter === 'all' || (likesFilter === 'open') === (product.status === 'open')));
  const auctionItems = state.products.filter(p=>p.type==='auction'&&p.status==='open').sort((a,b)=>Number(isHot(b))-Number(isHot(a)) || a.endsAt-b.endsAt).slice(0,4);
  const title = isLikes?'찜한 상품':searchQuery?`‘${escapeHtml(searchQuery)}’ 검색 결과`:page==='auction'?'실시간 경매':page==='market'?'중고거래':'취향을 발견하는 오늘의 상품';
  app.innerHTML = `${isHome?hero():`<div class="page-title"><h1>${title}</h1><p>${isLikes?'마음에 담아둔 물건을 다시 만나보세요.':page==='auction'?'지금의 입찰이, 새로운 취향의 시작.':page==='market'?'전국 어디서든, 좋은 물건과 새로운 만남.':'마음에 드는 상품을 찾아보세요.'}</p></div>`}
    ${!isLikes?`<div class="categories" id="categories">${categoryButtons()}</div>`:''}
    ${isHome && auctionItems.length?`<section class="section"><div class="section-heading"><div><h2>곧 마감되는 경매 <span class="label-live"><i class="live-dot"></i> LIVE</span></h2><p>망설이는 사이, 누군가의 취향이 될지도 몰라요.</p></div><a href="#/auction">전체 보기 ${icon('chevron')}</a></div><div class="grid auction-grid">${auctionItems.map(card).join('')}</div></section><hr class="divider">`:''}
    <section class="section"><div class="section-heading"><div><h2>${isHome?title:isLikes?'나의 위시리스트':selectedCategory==='전체'?'지금 만나볼 수 있는 상품':selectedCategory}</h2>${isHome?'<p>지금 이클립스에서 찾은, 당신을 위한 발견.</p>':''}</div><span class="result-count">${products.length}개 상품</span></div>
    ${isLikes?`<div class="filter-row"><div class="browse-tabs">${[['all',`전체 ${likedAll.length}`],['open',`판매·경매 중 ${likedAll.filter(p=>p.status==='open').length}`],['closed',`판매완료 ${likedAll.filter(p=>p.status!=='open').length}`]].map(([value,label])=>`<button class="chip ${likesFilter===value?'active':''}" data-action="likes-filter" data-filter="${value}">${label}</button>`).join('')}</div></div>`:''}
    ${!isLikes?`<div class="filter-row"><div class="browse-tabs">${[['all','전체'],['sale','일반 거래'],['auction','경매']].map(([value,label])=>`<button class="chip ${type===value?'active':''}" data-action="filter-type" data-type="${value}">${label}</button>`).join('')}</div><select aria-label="상품 정렬" id="sort">${[['recommended','추천순'],['latest','최신순'],['low','낮은 가격순'],['high','높은 가격순'],['ending','마감 임박순']].map(([value,label])=>`<option value="${value}" ${sortMode===value?'selected':''}>${label}</option>`).join('')}</select></div>`:''}
    <div class="grid">${products.length?products.slice(0,shownCount).map(card).join(''):!state.products.length&&productsStatus!=='ready'?productsNotice():emptyState(isLikes?'아직 찜한 상품이 없어요':'조건에 맞는 상품이 없어요',isLikes?'상품의 하트를 눌러 마음에 드는 물건을 모아보세요.':'다른 검색어 또는 카테고리로 찾아보세요.')}</div>
    ${products.length>shownCount?'<button class="btn load-more" data-action="more">상품 더 보기</button>':''}</section>
    ${!isLikes?`<aside class="intro-banner"><div><h3>잠들어 있던 물건에, 새로운 시작을.</h3><p>정해진 가격으로 판매하거나, 경매로 새로운 가치를 발견하세요.</p></div><a href="#/sell">내 상품 판매하기 &nbsp; →</a></aside>`:''}`;
}
// 상품 홍보권: a highlighted (HOT) auction is shown first; a bumped product counts as newly listed.
// Smallest raise for a bid: grows with the price (same table as minimumStep in JdbcBidding.java).
function bidStep(product) {
  const price = Number(product.price) || 0;
  const tier = price < 1e6 ? 1000 : price < 1e7 ? 10000 : price < 1e8 ? 100000 : price < 1e9 ? 1000000 : 10000000;
  return Math.max(Number(product.increment) || 0, tier);
}
const isHot = product => product.status === 'open' && (product.highlightUntil || 0) > Date.now();
const listTime = product => Math.max(product.createdAt || 0, product.bumpedAt || 0);
// Real auctions: bid history from the server, nicknames already masked there (울*라). databaseId -> history
const bidHistory = new Map();
const loadingHistory = new Set();
function bidsOf(product) {
  return bidHistory.get(product.databaseId)?.bids || [];
}
function bidsTable(product) {
  const bids = bidsOf(product);
  if (!bids.length) {
    const loading = (product.count || 0) > 0 && !bidHistory.has(product.databaseId);
    return `<p class="helper">${loading ? '입찰 기록을 불러오는 중이에요.' : '아직 입찰이 없어요. 첫 번째 입찰자가 되어보세요.'}</p>`;
  }
  return `<table class="bid-table"><thead><tr><th>입찰자</th><th>입찰 금액</th><th>시간</th></tr></thead><tbody>${bids.slice(0,7).map(bid=>`<tr><td>${escapeHtml(bid.name)}${bid.mine?' <span class="tag red">나</span>':''}</td><td>${money(bid.amount)}원</td><td>${timeLabel(bid.time)}</td></tr>`).join('')}</tbody></table>`;
}
function bidPanel(product) {
  const people = bidHistory.get(product.databaseId)?.bidderCount;
  return `<h2>입찰 내역 <span class="tag red">${product.count}</span>${people ? `<small class="bid-people">참여 ${people}명</small>` : ''}</h2>${bidsTable(product)}`;
}
function showBidPanel(product) {
  const panel = document.querySelector(`#bid-panel[data-id="${product.id}"]`);
  if (panel) panel.innerHTML = bidPanel(product); // Only this panel, so a half-typed bid amount stays.
}
async function loadBidHistory(product) {
  if (loadingHistory.has(product.databaseId)) return;
  loadingHistory.add(product.databaseId);
  try {
    const reply = await fetch(`/api/auctions/${product.databaseId}/bids`).then(response => response.ok ? response.json() : null);
    if (!reply) return;
    bidHistory.set(product.databaseId, {
      bidderCount: Number(reply.bidderCount),
      bids: reply.bids.map(bid => ({ id: bid.id, name: bid.bidder, mine: bid.mine, amount: Number(bid.amount), time: new Date(bid.at).getTime() }))
    });
    showBidPanel(product);
  } catch { /* The panel keeps its last state; opening the page again retries. */ }
  finally { loadingHistory.delete(product.databaseId); }
}
function addBidToHistory(event) {
  const product = getProduct(`db-${event.auctionId}`);
  const history = product && bidHistory.get(product.databaseId);
  if (!history || event.bidId == null || history.bids.some(bid => bid.id === Number(event.bidId))) return;
  history.bids.unshift({ id: Number(event.bidId), name: event.bidder, mine: Boolean(event.mine),
    amount: Number(event.currentPrice), time: new Date(event.at).getTime() });
  history.bids.sort((a, b) => b.amount - a.amount || b.id - a.id);
  // The new row shows at once; the participant count is checked with the server right after.
  if (route()[0] === 'product' && route()[1] === product.id) void loadBidHistory(product);
}
function renderDetail(id) {
  const product = getProduct(id);
  if (!product) { app.innerHTML=productsStatus!=='ready'?productsNotice():emptyState('판매가 끝났거나 찾을 수 없는 상품이에요','홈에서 다른 상품을 둘러보세요.'); return; }
  const auction = product.type==='auction';
  const closed = product.status!=='open';
  const own = product.seller==='나';
  const eligible = product.buyer==='나'||own;
  const minimum = product.version > 0
    ? product.price + bidStep(product) : product.startPrice;
  app.innerHTML = `<div class="breadcrumb"><a href="#/">홈</a><span>›</span><span>${product.category}</span><span>›</span><span>${auction?'실시간 경매':'중고거래'}</span></div>
  <section class="detail-layout"><div><div class="detail-image"><img src="${escapeHtml(product.image)}" alt="${escapeHtml(product.title)}"><span class="photo-tag ${auction?'auction':''}">${auction?'LIVE AUCTION':'SECOND HAND'}</span></div><div class="image-caption"><span>상품 사진 1 / 1</span><span>조회 <span data-view-count="${product.id}">${product.views}</span> · 찜 <span data-like-count="${product.id}">${likeCount(product)}</span></span></div></div>
  <div class="detail-info"><div class="detail-tags"><span class="tag ${auction?'red':''}">${auction?'실시간 경매':'일반 거래'}</span><span class="tag">${product.condition}</span><span class="tag">전국 택배</span></div><h1>${escapeHtml(product.title)}</h1>
  <div class="seller"><span class="avatar">${escapeHtml(product.seller.slice(0,1))}</span><div><b>${escapeHtml(product.seller)}</b><small>이클립스의 취향을 나누는 상점</small></div>${product.sellerRating?`<span class="seller-rating">★ ${Number(product.sellerRating.average).toFixed(1)} <span style="color:#aaa">(후기 ${product.sellerRating.count})</span></span>`:'<span class="seller-rating" style="color:#aaa">아직 후기가 없어요</span>'}</div>
  <div class="price-caption">${closed?(product.status==='sold'?'판매완료 금액':'마지막 입찰가'):auction?'현재 최고 입찰가':'판매 가격'}</div><div class="detail-price">${money(product.price)}<small>원</small></div>
  ${auction?`<div class="auction-clock"><span>${icon('clock')} ${closed?'경매가 종료되었어요':'경매 마감까지'}</span><b data-timer="${id}">${remaining(product)}</b></div>${closed?'':`<p class="viewer-count" data-viewers="${product.databaseId}"${viewerCounts.has(product.databaseId)?'':' hidden'}>${viewerText(viewerCounts.get(product.databaseId))}</p>`}`:''}
  <dl class="facts">${auction?`<dt>즉시구매가</dt><dd>${product.buyNow?`${money(product.buyNow)}원`:'없음'}</dd><dt>입찰 단위</dt><dd>${money(bidStep(product))}원 이상</dd>`:''}<dt>상품 상태</dt><dd>${product.condition}</dd><dt>배송 방법</dt><dd>전국 택배 · 배송비는 판매자와 협의</dd></dl>
  ${closed?`<div class="success-box">${product.status==='sold'?`${eligible?'거래가 확정되었어요.':'다른 구매자와 거래가 확정되었어요.'}<br>${eligible?'전용 채팅방에서 배송과 거래 일정을 이야기하세요.':'다른 상품을 둘러보세요.'}`:'입찰 없이 경매가 마감되었어요.'}</div>${product.status==='sold'&&eligible?`<button class="btn primary" data-action="chat" data-id="${id}">거래 채팅방으로 이동 ${icon('arrow')}</button>`:`<a class="btn" href="${auction?'#/auction':'#/market'}">다른 상품 둘러보기</a>`}`:
  own?`<div class="notice-inline">내가 등록한 상품입니다. 내 상점에서 거래 현황을 확인할 수 있어요.</div>${!closed?ownerButtons(product)+promoteButtons(product):''}`:
  auction?`<form class="bid-form" id="bid-form" data-id="${id}"><label for="bid-amount">입찰 금액 · 최소 ${money(minimum)}원</label><div class="money-input"><input type="number" id="bid-amount" min="${minimum}" ${product.buyNow?`max="${product.buyNow}"`:''} step="1" value="${minimum}" required inputmode="numeric"><span>원</span></div><div class="bid-shortcuts">${[1,2,10].map(times=>`<button type="button" data-action="increment" data-amount="${bidStep(product)*times}">+${money(bidStep(product)*times)}원</button>`).join('')}</div><div class="action-row"><button type="button" class="btn heart-btn" data-action="like" data-id="${id}" aria-label="찜하기">${icon('heart')}</button>${product.buyNow?`<button type="button" class="btn" data-action="buy" data-id="${id}">즉시구매</button>`:''}<button type="submit" class="btn primary">입찰하기 ${icon('hammer')}</button></div><p class="helper">마감 3초 이내 입찰 시 남은 시간이 10초로 연장돼요.<br>낙찰되면 판매자와의 거래 채팅방에서 결제해 주세요.</p></form>`:
  `<div class="action-row"><button class="btn heart-btn ${isLiked(id)?'liked':''}" data-action="like" data-id="${id}" aria-label="${isLiked(id)?'찜 해제':'찜하기'}" aria-pressed="${isLiked(id)}">${icon('heart')}</button><button class="btn" data-action="chat" data-id="${id}">${icon('chat')} 채팅하기</button><button class="btn primary" data-action="buy" data-id="${id}">즉시구매</button></div><p class="helper">궁금한 점은 채팅으로 먼저 물어보세요.<br>즉시구매로 결제하면 판매가 완료되고 거래 채팅방으로 이동해요.</p>`}
  </div></section>
  <section class="detail-bottom"><div class="panel"><h2>상품 이야기</h2><p class="description">${escapeHtml(product.description)}</p></div>${auction?`<div class="panel" id="bid-panel" data-id="${product.id}">${bidPanel(product)}</div>`:`<div class="panel"><h2>거래 안내</h2><p class="description">즉시구매로 결제하거나, 판매자와 채팅해 거래를 시작하세요.\n상품 상태, 구성품과 배송 방법을 먼저 확인하면\n더 편안하게 거래할 수 있어요.</p></div>`}<div class="panel seller-reviews" id="seller-reviews"><h2>판매자 후기</h2></div></section>`;
}
function renderChat(id) {
  if (!signedInUser) {
    app.innerHTML = `<section class="page-title"><h1>채팅</h1></section><div class="empty">${icon('chat')}<h3>로그인이 필요해요</h3><p>채팅은 로그인한 뒤에 이용할 수 있어요.</p><button class="btn primary" type="button" data-action="auth-login">로그인</button></div>`;
    return;
  }
  const chats = state.chats;
  let room = chats.find(chat=>chat.id===id);
  const mobileList = !id;
  const desktopRoom = room || (mobileList ? chats[0] : null);
  const product = desktopRoom ? (getProduct(desktopRoom.productId) || {
    id: desktopRoom.productId, type: desktopRoom.roomType === 'PRIVATE_TRADE' ? 'auction' : 'sale',
    image: desktopRoom.image, title: desktopRoom.title, price: desktopRoom.price, status: desktopRoom.status
  }) : null;
  app.classList.add('chat-page');
  app.innerHTML = `<section class="chat-shell ${room?'has-room':''}"><aside class="chat-sidebar"><h1>채팅</h1><p>취향이 이어지는 대화</p>${chats.length?chats.map(chat=>{
    const item=getProduct(chat.productId);const last=chat.messages.at(-1);
    return `<a class="chat-item ${desktopRoom?.id===chat.id?'active':''}" href="#/chat/${chat.id}"><img src="${escapeHtml(item?.image || chat.image)}" alt=""><div class="chat-preview"><b>${escapeHtml(chat.otherName)}</b><p>${escapeHtml(emoticonPreview(last?.text || chat.lastMessage || '대화를 시작해 보세요.'))}</p></div>${chat.unread?`<span class="unread-count" data-unread="${chat.id}" aria-label="안 읽은 메시지 ${chat.unread}개">${chat.unread>99?'99+':chat.unread}</span>`:''}</a>`;
  }).join(''):emptyState('대화를 시작해 보세요','마음에 드는 상품에서 채팅을 열어보세요.','상품 보기')}</aside>
  <div class="chat-content">${desktopRoom?`<div class="chat-top"><a href="#/chat" class="back-chat" aria-label="채팅 목록">${icon('back')}</a><span class="avatar">${escapeHtml(desktopRoom.otherName.slice(0,1))}</span><div><h2>${escapeHtml(desktopRoom.otherName)}</h2><small>${desktopRoom.hasTrade?'거래 전용 대화방':'상품 문의'}</small></div></div>
  <a class="chat-product" href="#/product/${product.id}"><img src="${escapeHtml(product.image)}" alt=""><div><p>${escapeHtml(product.title)}</p><strong>${money(product.price)}원</strong></div><span>${{sold:'판매완료',cancelled:'판매 중지',expired:'경매 종료'}[product.status]||'판매 중'} ›</span></a><div class="trade-bar" id="trade-bar">${tradeBar(desktopRoom)}</div>
  <div class="messages" id="messages">${desktopRoom.messages.map(message=>message.sender==='system'?`<p class="system-message">${escapeHtml(message.text)}</p>`:`<div class="message ${message.sender==='buyer'?'own':''} ${message.pending?'pending':''} ${message.failed?'failed':''}">${messageBody(message.text)}<time>${message.pending?'보내는 중':message.failed?'전송 실패':timeLabel(message.time)}</time></div>`).join('')}</div>
  <form class="chat-compose" id="chat-form" data-id="${desktopRoom.id}"><button class="emoticon-toggle" type="button" data-action="toggle-emoticons" aria-label="이모티콘" aria-expanded="${emoticonTrayOpen}" aria-controls="emoticon-tray"><svg viewBox="0 0 24 24"><circle cx="12" cy="12" r="9"/><path d="M8.5 14.5a4.5 4.5 0 0 0 7 0M9 9.5h.01M15 9.5h.01"/></svg></button><input aria-label="메시지" name="message" placeholder="메시지를 입력하세요" maxlength="2000" required autocomplete="off"><button class="btn primary" aria-label="메시지 보내기" type="submit">${icon('send')}</button></form>${emoticonTray(emoticonTrayOpen)}`:emptyState('새로운 거래의 시작','상품을 고르고 판매자와 이야기를 나눠보세요.')}</div></section>`;
  const messages = document.querySelector('#messages');
  if(messages) messages.scrollTop=messages.scrollHeight;
}
function renderSell(edit = null) {
  if (edit && !editableProduct(edit)) {
    app.innerHTML = emptyState('수정할 수 없는 상품이에요', edit && hasBids(edit) ? '입찰이 들어온 경매는 사기를 막기 위해 수정할 수 없어요.' : '내가 등록한 판매 중인 상품만 수정할 수 있어요.', '상품 보기');
    return;
  }
  app.innerHTML = `<div class="sell-form"><div class="page-title"><h1>어떤 물건을 판매하시나요?</h1><p>좋은 물건에 새로운 주인을 찾아주세요.</p></div><form id="sell-form">
  <section class="form-section"><h2>판매 방식</h2><div class="type-options"><label class="type-option"><input type="radio" name="type" value="sale" checked>일반 거래<small>정해진 가격으로 판매해요</small></label><label class="type-option"><input type="radio" name="type" value="auction">실시간 경매<small>입찰을 통해 새로운 가치를 발견해요</small></label></div></section>
  <section class="form-section"><h2>상품 사진 <span class="helper">1장</span></h2><label class="upload-box" id="upload-preview">${icon('camera')}<span>사진 등록</span><input type="file" id="photo" accept="image/jpeg,image/png,image/webp" aria-label="상품 사진 업로드"></label><p class="helper">JPG, PNG, WEBP · 최대 5MB<br>사진 없이 등록하면 기본 상품 이미지가 표시돼요.</p></section>
  <section class="form-section"><h2>상품 정보</h2><label class="field">상품명<input name="title" required maxlength="80" placeholder="브랜드, 상품명, 모델명을 적어주세요"></label><div class="form-grid"><label class="field">카테고리<select name="category" required><option value="">카테고리 선택</option>${categories.slice(1).map(([name])=>`<option>${name}</option>`).join('')}</select></label><label class="field">상품 상태<select name="condition"><option>거의 새 상품</option><option>사용감 적음</option><option>사용감 있음</option></select></label></div><label class="field">상품 설명<textarea name="description" required maxlength="2000" placeholder="사용 기간, 구성품, 상태 등 구매자에게 알려줄 내용을 적어주세요."></textarea></label></section>
  <section class="form-section"><h2 id="price-title">판매 가격</h2><label class="field"><span id="price-label">가격 (원)</span><input type="number" name="price" required min="1000" max="10000000000" step="1000" placeholder="예) 50000" inputmode="numeric"></label>
  <div id="auction-fields" hidden><div class="form-grid"><label class="field">즉시구매가 (원)<input type="number" name="buyNow" min="1000" max="10000000000" step="1000" placeholder="예) 150000"></label><label class="field">경매 진행 시간<select name="duration"><option value="86400">24시간</option><option value="259200">3일</option><option value="604800">7일</option><option value="60">1분</option></select></label></div><p class="helper">최소 입찰 단위는 5,000원부터 시작해 가격이 오를수록 커져요. 마감 3초 이내 입찰 시 남은 시간이 10초로 연장돼요.</p></div></section>
  <p class="notice-inline">상품 정보와 사진은 계정에 연결되어 Supabase에 안전하게 저장됩니다.</p><button type="submit" class="btn primary sell-submit">상품 등록하기 ${icon('arrow')}</button></form></div>`;
  if (edit) fillEditForm(edit);
}
// 상품 수정: an auction can be changed only before anyone bids (the Java server checks again).
const hasBids = product => (product.version || 0) > 0;
const editableProduct = product => product && signedInUser && product.sellerId === signedInUser.id && product.status === 'open' && !(product.type === 'auction' && hasBids(product));
function fillEditForm(product) {
  const form = document.querySelector('#sell-form');
  const auction = product.type === 'auction';
  form.dataset.edit = product.databaseId;
  document.querySelector('.sell-form .page-title h1').textContent = '상품 정보 수정';
  document.querySelector('.sell-form .page-title p').textContent = auction ? '입찰이 들어오기 전까지만 수정할 수 있어요. 판매 방식과 경매 시간은 바꿀 수 없어요.' : '판매 방식은 바꿀 수 없어요.';
  form.querySelectorAll('[name="type"]').forEach(radio => { radio.checked = radio.value === (auction ? 'auction' : 'sale'); radio.disabled = true; });
  document.querySelector('#auction-fields').hidden = !auction;
  form.querySelector('[name="buyNow"]').required = auction;
  document.querySelector('#price-title').textContent = auction ? '경매 설정' : '판매 가격';
  document.querySelector('#price-label').textContent = auction ? '시작가 (원)' : '가격 (원)';
  form.querySelector('[name="duration"]').closest('label').hidden = true;
  form.querySelector('[name="title"]').value = product.title;
  const category = form.querySelector('[name="category"]');
  if (![...category.options].some(option => option.value === product.category)) category.add(new Option(product.category, product.category));
  category.value = product.category;
  form.querySelector('[name="condition"]').value = product.condition;
  form.querySelector('[name="description"]').value = product.description;
  form.querySelector('[name="price"]').value = auction ? product.startPrice : product.price;
  if (auction && product.buyNow) form.querySelector('[name="buyNow"]').value = product.buyNow;
  draftImage = ''; draftFile = null;
  if (product.image && !product.image.includes('placeholder')) {
    const label = document.querySelector('#upload-preview');
    label.querySelectorAll('svg,span').forEach(element => element.remove());
    const image = document.createElement('img'); image.src = product.image; image.alt = '지금 상품 사진'; label.prepend(image);
  }
  form.querySelector('.notice-inline').textContent = '새 사진을 고르지 않으면 지금 사진이 그대로 유지돼요.';
  form.querySelector('[type="submit"]').innerHTML = `수정 완료 ${icon('arrow')}`;
}
async function removeProduct(product) {
  dialog.close();
  if (!product?.remote || !requireLogin('상품을 내리려면 먼저 로그인해 주세요.')) return;
  try {
    const response = await fetch(`/api/products/${product.databaseId}`, { method: 'DELETE' });
    const result = await response.json().catch(() => ({}));
    if (!response.ok) { toast(result.error || '상품을 내리지 못했어요.'); await loadRemoteProducts(); return; }
    toast('상품을 내렸어요.');
    await loadRemoteProducts();
    navigate('#/my');
  } catch { toast('서버에 연결할 수 없어요.'); }
}
function ownerButtons(product) {
  if (product.type === 'auction' && hasBids(product)) return '<p class="helper">입찰이 들어온 경매는 사기를 막기 위해 수정하거나 내릴 수 없어요.</p>';
  return `<div class="promote-row"><a class="btn" href="#/sell/edit/${product.id}">✏️ 상품 수정</a><button class="btn" data-action="remove-product" data-id="${product.id}">상품 내리기</button></div>`;
}
// 포인트 상점: balance and titles come from the Java server (it locks the balance while spending).
let pointsInfo = null;
let pointsLoading = false;
async function loadPoints() {
  if (!signedInUser || pointsLoading) return;
  pointsLoading = true;
  try {
    const response = await fetch('/api/points');
    if (!response.ok) return;
    pointsInfo = await response.json();
    if (['points', 'my', 'product', 'chat'].includes(route()[0])) render();
  } catch { /* Shown again the next time the page opens. */ }
  finally { pointsLoading = false; }
}
const pointReasons = { MOLE_CLEAR: '두더지 이벤트 클리어', ITEM: '이용권 구매' };
function moleEmoticonsUnlocked() { return Boolean(pointsInfo?.moleEmoticons); }
function renderPoints() {
  if (!signedInUser) {
    app.innerHTML = `<div class="page-title"><h1>포인트 상점</h1><p>포인트와 이용권을 보려면 로그인해 주세요.</p></div><button class="btn primary" data-action="auth-login">로그인</button>`;
    return;
  }
  if (!pointsInfo) {
    app.innerHTML = `<div class="page-title"><h1>포인트 상점</h1><p>포인트 정보를 불러오는 중이에요.</p></div>`;
    void loadPoints();
    return;
  }
  const info = pointsInfo;
  const itemLabel = ref => info.shop.find(item => ref.startsWith(`${item.id}:`))?.label || '이용권';
  app.innerHTML = `<div class="page-title"><h1>포인트 상점</h1><p>두더지 이벤트로 모은 포인트로 내 상품을 더 많은 사람에게 보여 주세요.</p></div>
    <section class="points-hero"><div><small>보유 포인트</small><strong>${money(info.balance)}<span>P</span></strong><p>두더지 이벤트를 처음 클리어하면 두더지 이모티콘, 그다음부터는 클리어할 때마다 300P를 받아요.</p></div><a class="btn" href="#/event">🎯 두더지 이벤트 하러 가기</a></section>
    <section class="mole-unlock ${info.moleEmoticons ? 'open' : ''}"><span>${info.moleEmoticons ? '🐹' : '🔒'}</span><div><b>두더지 이모티콘 6종</b><p>${info.moleEmoticons ? '열렸어요! 채팅의 이모티콘 버튼에서 보낼 수 있어요.' : '두더지 이벤트를 처음 클리어하면 무료로 열려요.'}</p></div></section>
    <section class="section"><div class="section-heading"><div><h2>이용권</h2><p>산 이용권은 내 상품 상세 화면에서 쓸 수 있어요.</p></div></div>
    <div class="title-grid">${info.shop.map(item => `<div class="title-card"><span class="item-name">${escapeHtml(item.label)}</span><p class="item-desc">${escapeHtml(item.description)}</p><small>보유 ${info.items[item.id] || 0}장 · ${money(item.price)}P</small><button class="btn primary" data-action="buy-item" data-item="${escapeHtml(item.id)}" ${info.balance < item.price ? 'disabled' : ''}>${money(item.price)}P로 사기</button></div>`).join('')}</div></section>
    <section class="section"><div class="section-heading"><div><h2>포인트 내역</h2></div></div>${info.history.length ? `<ul class="point-history">${info.history.map(entry => `<li><span>${entry.reason === 'ITEM' ? `${escapeHtml(itemLabel(entry.ref))} 구매` : escapeHtml(pointReasons[entry.reason] || entry.reason)}</span><b class="${entry.amount < 0 ? 'minus' : 'plus'}">${entry.amount > 0 ? '+' : ''}${money(entry.amount)}P</b><time>${new Date(entry.at).toLocaleDateString('ko-KR')} ${timeLabel(entry.at)}</time></li>`).join('')}</ul>` : '<p class="helper">아직 포인트 내역이 없어요.</p>'}</section>`;
}
// Ticket buttons on the seller's own product page.
function promoteButtons(product) {
  if (!pointsInfo) { void loadPoints(); return '<div class="promote-row"><small>이용권 정보를 불러오는 중이에요.</small></div>'; }
  const count = id => pointsInfo.items?.[id] || 0;
  const hot = isHot(product);
  return `<div class="promote-row"><button class="btn" data-action="use-item" data-item="bump" data-product="${product.databaseId}">⬆️ 끌어올리기 <small>보유 ${count('bump')}장</small></button>${product.type==='auction'?`<button class="btn" data-action="use-item" data-item="highlight" data-product="${product.databaseId}">🔥 ${hot?'강조 24시간 연장':'경매 강조 표시'} <small>보유 ${count('highlight')}장</small></button>`:''}</div>${hot?`<p class="helper">🔥 HOT 표시 중 · ${new Date(product.highlightUntil).toLocaleString('ko-KR',{month:'numeric',day:'numeric',hour:'2-digit',minute:'2-digit'})}까지</p>`:''}`;
}
async function useItem(itemId, productId) {
  if (!requireLogin('이용권을 쓰려면 먼저 로그인해 주세요.')) return;
  try {
    const response = await fetch(`/api/items/${itemId}/use`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ productId }) });
    const result = await response.json().catch(() => ({}));
    if (!response.ok) { toast(result.error || '이용권을 쓰지 못했어요.'); if (response.status === 409 && /이용권이 없어요/.test(result.error || '')) navigate('#/points'); return; }
    applyPromotion(result);
    toast(itemId === 'bump' ? '상품을 목록 맨 위로 올렸어요.' : '경매에 24시간 동안 HOT 표시를 달았어요.');
  } catch { toast('경매 서버에 연결할 수 없어요.'); }
  pointsInfo = null;
  await loadPoints();
  render();
}
function applyPromotion(event) {
  const product = state.products.find(item => item.remote && item.databaseId === Number(event.productId));
  if (!product) return;
  product.bumpedAt = event.bumpedAt ? new Date(event.bumpedAt).getTime() : product.bumpedAt;
  product.highlightUntil = event.highlightUntil ? new Date(event.highlightUntil).getTime() : product.highlightUntil;
  save();
}
async function pointAction(url, body, done) {
  if (!requireLogin('포인트를 쓰려면 먼저 로그인해 주세요.')) return;
  try {
    const response = await fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body || {}) });
    const result = await response.json().catch(() => ({}));
    if (!response.ok) { toast(result.error || '처리하지 못했어요.'); return; }
    toast(done);
  } catch { toast('경매 서버에 연결할 수 없어요.'); }
  pointsInfo = null;
  await loadPoints();
}
// 내 상점 lists: things still on sale first, then the newest.
const openFirst = list => [...list].sort((a, b) => (a.status === 'open' ? 0 : 1) - (b.status === 'open' ? 0 : 1) || b.createdAt - a.createdAt);
function renderMy() {
  if (!signedInUser) {
    app.innerHTML = `<div class="page-title"><h1>내 상점</h1><p>내 상품과 거래 내역을 보려면 로그인해 주세요.</p></div><button class="btn primary" data-action="auth-login">로그인</button>`;
    return;
  }
  const own = state.products.filter(p => p.sellerId === signedInUser.id);
  const bids = state.products.filter(p => myActivity.bidProductIds.includes(Number(p.databaseId)));
  const won = state.products.filter(p => myActivity.wonProductIds.includes(Number(p.databaseId)));
  const lists = {bids: openFirst(bids), own: openFirst(own), won: openFirst(won)};
  const nickname = signedInUser.nickname || signedInUser.email?.split('@')[0] || '사용자';
  if (!pointsInfo) void loadPoints();

  app.innerHTML = `<div class="page-title"><h1>내 상점</h1><p>나의 상품과 거래 내역</p></div><div class="my-head"><span class="avatar mine">${escapeHtml(nickname.slice(0,1))}</span><div><h2>${escapeHtml(nickname)}님의 상점</h2><p>등록 ${own.length}개 · 참여 경매 ${myActivity.bidProductIds.length}개 · 낙찰 ${myActivity.wonProductIds.length}개${pointsInfo ? ` · 포인트 ${money(pointsInfo.balance)}P` : ''}</p></div><a class="btn" href="#/points">포인트 상점</a><a class="btn primary" href="#/sell">${icon('plus')} 상품 판매하기</a></div><div class="browse-tabs">${[['bids',`참여한 경매 ${myActivity.bidProductIds.length}`],['won',`낙찰·구매 ${myActivity.wonProductIds.length}`],['own',`판매 상품 ${own.length}`]].map(([key,label])=>`<button class="chip ${profileTab===key?'active':''}" data-action="profile-tab" data-tab="${key}">${label}</button>`).join('')}</div><section class="section"><div class="grid">${lists[profileTab].length?lists[profileTab].map(card).join(''):emptyState('아직 거래 내역이 없어요','이 계정의 상품과 거래 내역이 여기에 표시돼요.')}</div></section>`;
}
function chatDraft() {
  const input = document.querySelector('#chat-form [name="message"]');
  if (!input) return null;
  return { room: input.form.dataset.id, value: input.value, focused: document.activeElement === input, start: input.selectionStart, end: input.selectionEnd };
}
function restoreChatDraft(draft) {
  const input = document.querySelector('#chat-form [name="message"]');
  if (!draft || !input || input.form.dataset.id !== draft.room) return;
  input.value = draft.value;
  if (draft.focused) { input.focus(); input.setSelectionRange(draft.start, draft.end); }
}
function render() {
  const [page,id] = route();
  if (page !== 'event') window.MoleGame?.cleanup();
  const draft = chatDraft();
  app.classList.remove('chat-page');
  if (page==='event') window.MoleGame?.mount(app);
  else if (page==='product') {
    renderDetail(id);
    const product = getProduct(id);
    // Real products may still be loading; count the view once they are on screen.
    if (product && pendingView === id) {
      pendingView = null; recordView(product);
      if (product.type === 'auction') void loadBidHistory(product); // Fresh each time the page opens.
      void loadSellerReviews(product);
    }
  }
  else if (page==='chat') renderChat(id);
  else if (page==='sell') renderSell(route()[1]==='edit' ? getProduct(route()[2]) || {} : null);
  else if (page==='my') renderMy();
  else if (page==='points') renderPoints();
  else if (page==='notifications') renderAlerts();
  else renderHome(page);
  restoreChatDraft(draft);
  const nav=page==='points'?'points':page==='event'?'event':page==='auction'?'auction':page==='market'?'sale':'all';
  document.querySelectorAll('[data-nav]').forEach(link=>link.classList.toggle('active',link.dataset.nav===nav));
  document.querySelectorAll('.mobile-nav a').forEach(link=>link.classList.toggle('active',link.hash===`#/${page||''}`));
  showChatDot();
  showAuctionDot();
  const watched = page === 'product' ? getProduct(id) : null;
  watchAuction(watched?.type === 'auction' && watched.status === 'open' && watched.remote ? watched.databaseId : null);
}
// 경매를 보는 사람 수: this browser tells the server which open auction it is looking at.
let watchingId = null;
const viewerCounts = new Map();
function viewerText(count) {
  return `<span class="live-dot"></span> ${count > 1 ? `지금 ${count}명이 이 경매를 보고 있어요` : '지금 이 경매를 보고 있는 사람은 나뿐이에요'}`;
}
function sendWatch() {
  if (liveSocket?.readyState === WebSocket.OPEN) {
    liveSocket.send(JSON.stringify({ type: 'WATCH', productId: watchingId, viewer: visitorId() }));
  }
}
function watchAuction(productId) {
  if (watchingId === productId) return;
  watchingId = productId;
  sendWatch();
}
function showViewerCount(event) {
  const productId = Number(event.productId), count = Number(event.count);
  if (!Number.isSafeInteger(productId) || !Number.isSafeInteger(count) || count < 0) return;
  viewerCounts.set(productId, count);
  document.querySelectorAll(`[data-viewers="${productId}"]`).forEach(line => {
    line.innerHTML = viewerText(count); line.hidden = false;
  });
}
// 실시간 경매 menu: the red dot means an auction is open right now.
function showAuctionDot() {
  document.querySelector('#auction-dot').hidden = !state.products.some(product =>
    product.type === 'auction' && product.status === 'open' && product.endsAt > Date.now());
}
function placeBid(id,amount) {
  const product=getProduct(id);
  if (!requireLogin('입찰하려면 먼저 로그인해 주세요.')) return;
  if (!product || product.status !== 'open') { toast('이미 종료된 경매예요.'); return; }
  if (product.buyNow && amount >= product.buyNow) { showCheckout(id); return; } // Reached the 즉시구매 price.
  void placeRemoteBid(product, amount);
}
async function placeRemoteBid(product, amount) {
  if (!requireLogin('입찰하려면 먼저 로그인해 주세요.')) return;
  const button = document.querySelector('#bid-form [type="submit"]');
  if (button) button.disabled = true;
  try {
    const response = await fetch(`/api/auctions/${product.databaseId}/bids`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ amount })
    });
    const result = await response.json();
    if (!response.ok) { toast(result.error || '입찰에 실패했어요.'); return; }
    applyBidEvent(result.bid);
    toast(result.bid.extended ? '입찰 성공! 마감 시간이 10초 연장됐어요.' : '최고가 입찰에 성공했어요.');
  } catch { toast('경매 서버에 연결할 수 없어요.'); }
  finally { if (button?.isConnected) button.disabled = false; }
}
function applyAuctionClosed(event) {
  const product = getProduct(`db-${event.auctionId}`);
  if (!product?.remote || product.status !== 'open') return;
  product.status = String(event.status).toLowerCase();
  if (event.finalPrice != null) product.price = Number(event.finalPrice);
  product.endsAt = Math.min(product.endsAt || Date.now(), Date.now());
  if (event.youWon) product.buyer = '나';
  save(); render();
  if ((event.youWon || event.youSold) && signedInUser) void loadMyActivity(signedInUser.id);
  if (event.youSold && product.status === 'expired') toast('입찰 없이 경매가 마감되었어요.');
  else if (!event.youWon && !event.youSold && route()[1] === product.id) toast('경매가 종료되었어요.');
}
function applyBidEvent(event) {
  addBidToHistory(event);
  const product = getProduct(`db-${event.auctionId}`);
  if (!product?.remote || Number(event.version) <= (product.version || 0)) return;
  product.price = Number(event.currentPrice);
  product.version = Number(event.version);
  product.count = Number(event.version);
  product.endsAt = new Date(event.endsAt).getTime();
  save(); render();
  showBidEffect(event);
}
// 입찰 효과: every screen showing this auction sees the new bid land (price pops, a bubble rises).
function showBidEffect(event) {
  const id = `db-${event.auctionId}`;
  const pop = element => { element.classList.remove('bid-flash'); void element.offsetWidth; element.classList.add('bid-flash'); };
  document.querySelectorAll(`a[href="#/product/${id}"] .price`).forEach(pop);
  if (route()[0] !== 'product' || route()[1] !== id) return;
  const price = document.querySelector('.detail-price');
  if (!price) return;
  pop(price);
  const bubble = document.createElement('div');
  bubble.className = `bid-burst${event.mine ? ' mine' : ''}`;
  bubble.textContent = `▲ ${money(Number(event.currentPrice))}원 · ${event.mine ? '내 입찰' : (event.bidder || '새 입찰')}`;
  price.after(bubble);
  setTimeout(() => bubble.remove(), 2600);
}
const liveProtocol = location.protocol === 'https:' ? 'wss:' : 'ws:';
let liveSocket;
let liveReconnectTimer;
function connectLiveBids() {
  if (liveSocket && (liveSocket.readyState === WebSocket.CONNECTING || liveSocket.readyState === WebSocket.OPEN)) return;
  const socket = new WebSocket(`${liveProtocol}//${location.host}/api/ws`);
  liveSocket = socket;
  socket.addEventListener('open', () => { if (liveSocket === socket) sendWatch(); });
  socket.addEventListener('message', message => {
    try {
      const event = JSON.parse(message.data);
      if (event.type === 'BID_ACCEPTED') applyBidEvent(event);
      if (event.type === 'CHAT_ROOM_CREATED') void loadRemoteChats();
      if (event.type === 'CHAT_READ') { // Read on another screen of this account.
        const room = state.chats.find(chat => chat.databaseId === Number(event.roomId));
        if (room?.unread && Number(event.messageId) >= (room.lastId || 0)) {
          room.unread = 0; chatChanges += 1; save(); showChatDot();
          document.querySelector(`[data-unread="${room.id}"]`)?.remove();
        } else if (room?.unread) void loadRemoteChats();
      }
      if (event.type === 'VIEW_COUNT') {
        const product = state.products.find(item => item.remote && item.databaseId === Number(event.productId));
        if (product) { product.views = Number(event.count); showViews(product); }
      }
      if (event.type === 'FAVORITE_COUNT') {
        const product = state.products.find(item => item.remote && item.databaseId === Number(event.productId));
        if (product) { product.likes = Number(event.count); updateLikeUI(product.id); }
      }
      if (event.type === 'PRODUCT_UPDATED' || event.type === 'PRODUCT_REMOVED') {
        const viewing = route()[0] === 'product' && route()[1] === `db-${event.productId}`;
        if (event.type === 'PRODUCT_REMOVED' && viewing) toast('판매자가 이 상품을 내렸어요.');
        void loadRemoteProducts().catch(() => {});
      }
      if (event.type === 'VIEWER_COUNT') showViewerCount(event);
      if (event.type === 'PRODUCT_CREATED') {
        const productId = Number(event.productId);
        if (!event.mine && Number.isSafeInteger(productId)) {
          freshProducts.add(productId);
          setTimeout(() => { freshProducts.delete(productId); document.querySelectorAll('.card.fresh').forEach(card => {
            if (!card.querySelector(`[href="#/product/db-${productId}"]`)) return;
            card.classList.remove('fresh'); card.querySelector('.photo-tag.new')?.remove(); }); }, 60_000);
          if (event.saleType === 'AUCTION') toast(`새 경매가 올라왔어요: "${String(event.title || '').slice(0, 40)}"`);
        }
        void loadRemoteProducts().catch(() => {});
      }
      if (event.type === 'PRODUCT_PROMOTED') {
        applyPromotion(event);
        if (['', 'market', 'auction', 'search', 'likes'].includes(route()[0])) render();
      }
      if (event.type === 'MOLE_CLEARED') {
        toast(`🐹 ${event.player}님이 두더지 이벤트를 클리어했어요!`);
      }
      if (event.type === 'OUTBID') {
        toast(`"${event.title}" 경매에서 입찰가가 밀렸어요. 현재 ${money(Number(event.currentPrice))}원`);
      }
      if (event.type === 'LIKED_AUCTION_ENDING' && !announcedEndings.has(event.auctionId)) {
        announcedEndings.add(event.auctionId); // Both team servers may announce it; show it once.
        toast(`찜한 경매 "${event.title}"이(가) 1분 안에 끝나요!`);
      }
      if (event.type === 'AUCTION_CLOSED') applyAuctionClosed(event);
      if (event.type === 'PRIVATE_CHAT_CREATED') {
        toast(event.role === 'buyer' ? '거래가 확정되어 판매자와 거래 채팅방이 열렸어요.'
          : '경매 상품이 판매되어 구매자와 거래 채팅방이 열렸어요.');
        void loadRemoteChats();
      }
      if (event.type === 'NOTIFICATION' && event.notification) {
        alerts.items.unshift(event.notification); alerts.items = alerts.items.slice(0, 30);
        alerts.unread += 1; showAlertBadge();
        // These have no other toast of their own (outbid, ending, won and sold already show one).
        if (['SOLD_TO_YOU', 'TRADE_DONE', 'REVIEW', 'EXPIRED', 'SALE_PAID', 'SHIPPING', 'SHIPPING_EDITED'].includes(event.notification.kind)) toast(event.notification.message);
        if (route()[0] === 'notifications') render();
      }
      if (event.type === 'TRADE_UPDATED') {
        for (const room of state.chats.filter(chat => chat.remote && chat.productId === `db-${event.productId}`)) {
          reloadTrade(room.databaseId);
        }
        if (route()[0] === 'my') void loadRemoteProducts().catch(() => {});
      }
      if (event.type === 'CHAT_MESSAGE') {
        // The event already carries the saved message, so it is added to the room
        // directly. Only an unknown room (a brand-new chat) reloads the room list.
        if (!event.message || !addRemoteMessage(event.message)) void loadRemoteChats();
      }
    }
    catch { /* Ignore malformed events. */ }
  });
  socket.addEventListener('close', () => {
    if (liveSocket !== socket) return;
    liveSocket = null;
    clearTimeout(liveReconnectTimer);
    liveReconnectTimer = setTimeout(connectLiveBids, 1000);
  });
}

function restartLiveConnection() {
  clearTimeout(liveReconnectTimer);
  const socket = liveSocket;
  liveSocket = null;
  if (socket && socket.readyState < WebSocket.CLOSING) socket.close();
  connectLiveBids();
}
connectLiveBids();
// 결제창 (모의 결제): only the method is chosen here. No card or account number is asked for.
let checkout = null; // One order id per checkout, kept when a failed try is repeated.
function showCheckout(id) {
  const product = getProduct(id);
  const auction = product?.type === 'auction';
  if (!product || product.status !== 'open') { toast('이미 판매가 끝난 상품이에요.'); return; }
  if (!requireLogin('구매하려면 먼저 로그인해 주세요.')) return;
  if (product.sellerId === signedInUser.id) { toast('내 상품은 구매할 수 없어요.'); return; }
  const amount = auction ? product.buyNow : product.price;
  if (!amount) { toast('즉시구매가 없는 상품이에요.'); return; }
  openCheckout({ url: `/api/products/${product.databaseId}/purchase`, amount, title: product.title,
    image: product.image, seller: product.seller, label: '즉시구매' });
}
// 낙찰 결제: the winner pays for the trade in its chat room.
function showTradeCheckout(roomId) {
  const room = state.chats.find(chat => chat.id === roomId);
  const info = room && tradeInfo.get(room.databaseId);
  if (!signedInUser || !info?.trade?.isBuyer || !info.trade.needsPayment) return;
  openCheckout({ url: `/api/trades/${info.productId}/pay`, amount: info.trade.price, title: room.title,
    image: room.image, seller: room.otherName, label: '낙찰', room });
}
function openCheckout({ url, amount, title, image, seller, label, room = null }) {
  if (checkout?.paying) { toast('결제를 처리하고 있어요. 잠시만 기다려 주세요.'); return; }
  if (!checkout || checkout.url !== url || checkout.amount !== amount || checkout.userId !== signedInUser.id)
    checkout = { url, amount, userId: signedInUser.id, roomId: room?.databaseId, orderId: newId(), paying: false };
  openModal(`${modalHeading('결제하기')}<form id="checkout-form">
    <div class="checkout-product"><img src="${escapeHtml(image)}" alt=""><div><p>${escapeHtml(title)}</p><small>판매자 ${escapeHtml(seller)} · ${label}</small></div></div>
    <fieldset class="pay-methods"><legend>결제 수단</legend>${[['CARD','💳','카드'],['TRANSFER','🏦','계좌이체'],['EASY_PAY','📱','간편결제']].map(([value,emoji,label],index) => `<label><input type="radio" name="method" value="${value}" ${index ? '' : 'checked'}><span>${emoji}<b>${label}</b></span></label>`).join('')}</fieldset>
    <div class="checkout-total"><span>총 결제 금액</span><strong>${money(amount)}<small>원</small></strong></div>
    <p class="note">모의 결제예요. 실제 돈은 나가지 않고, 카드번호나 계좌번호도 입력하지 않아요. 배송지는 결제한 뒤에 입력하고, 배송비는 판매자와 협의해 주세요.</p>
    <p class="checkout-error" role="alert"></p>
    <button class="btn primary checkout-pay" type="submit">${money(amount)}원 결제하기</button></form>`);
}
async function payCheckout(form) {
  const order = checkout;
  if (!order || order.paying) return;
  const button = form.querySelector('[type="submit"]');
  const error = form.querySelector('[role="alert"]');
  const method = new FormData(form).get('method');
  order.paying = true;
  button.disabled = true;
  button.textContent = '결제하는 중…';
  error.textContent = '';
  try {
    const response = await fetch(order.url, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ amount: order.amount, method, orderId: order.orderId })
    });
    const result = await response.json().catch(() => ({}));
    if (response.status === 401) { showAuthForm('login', '결제하려면 다시 로그인해 주세요.'); return; }
    if (response.status === 409) { // This try paid nothing: sold, already paid, or the price changed.
      checkout = null;
      reloadTrade(order.roomId);
      if (form.isConnected) dialog.close();
      toast(result.error || '결제할 수 없는 상품이에요.');
      await loadRemoteProducts().catch(() => {});
      return;
    }
    if (!response.ok) { error.textContent = result.error || '결제를 처리하지 못했어요. 다시 눌러도 두 번 결제되지 않아요.'; return; }
    checkout = null;
    reloadTrade(Number(result.roomId));
    if (form.isConnected) dialog.close();
    toast('결제가 완료됐어요! 판매자에게도 채팅으로 알렸어요.');
    await Promise.all([loadRemoteProducts().catch(() => {}), loadRemoteChats(), loadMyActivity(order.userId)]);
    if (signedInUser?.id !== order.userId) return;
    const roomId = `server-room-${result.roomId}`;
    const openShipping = () => { if (route()[1] === roomId) showShipping(roomId, result.productId); };
    if (location.hash === `#/chat/${roomId}`) openShipping();
    else { // Changing the page closes any dialog, so the address form opens after that.
      window.addEventListener('hashchange', openShipping, { once: true });
      navigate(`#/chat/${roomId}`);
    }
  } catch {
    error.textContent = '결제 결과를 확인하지 못했어요. 다시 눌러도 두 번 결제되지 않아요.';
  } finally {
    order.paying = false;
    if (button.isConnected) { button.disabled = false; button.textContent = `${money(order.amount)}원 결제하기`; }
  }
}
// Every action that acts as a user (찜, 채팅, 입찰, 구매) needs a signed-in account.
function requireLogin(message) {
  if (signedInUser) return true;
  // Ask first; 확인 opens the login form, 취소 just closes this box.
  openModal(`<div class="login-confirm"><p>로그인이 필요한 서비스입니다</p>
    <div class="login-confirm-actions"><button type="button" data-action="login-cancel">취소</button>
    <button type="button" data-action="login-confirm" data-message="${escapeHtml(message)}">확인</button></div></div>`);
  dialog.classList.add('compact');
  dialog.querySelector('[data-action="login-confirm"]').focus();
  return false;
}

async function goChat(id) {
  const product=getProduct(id);
  if(!product) return;
  if (!requireLogin('채팅하려면 먼저 로그인해 주세요.')) return;
  if (product.type === 'auction' || product.status !== 'open') {
    // A finished sale already has its room; a new inquiry cannot be opened any more.
    const tradeRoom = () => state.chats.find(chat => chat.hasTrade && chat.productId === product.id);
    if (!tradeRoom()) await loadRemoteChats();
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
    if (!response.ok) { toast(result.error || '채팅방을 열 수 없어요.'); return; }
    navigate(`#/chat/server-room-${result.roomId}`);
    await loadRemoteChats();
  } catch { toast('채팅 서버에 연결할 수 없어요.'); }
}
for (const type of ['click', 'auxclick']) document.addEventListener(type, event => { // Also a middle click (new tab).
  const link = event.target.closest('[data-alert]');
  if (link && event.button !== 2) greyAlert(link);
});
document.addEventListener('click',event=>{
  const button=event.target.closest('[data-action]');
  if(!button) return;
  const {action,id}=button.dataset;
  if(action==='close') dialog.close();
  if(action==='login-cancel') dialog.close();
  if(action==='login-confirm') showAuthForm('login', button.dataset.message || '');
  if(action==='toggle-emoticons') {
    emoticonTrayOpen=!emoticonTrayOpen;
    button.setAttribute('aria-expanded',emoticonTrayOpen);
    document.querySelector('#emoticon-tray').hidden=!emoticonTrayOpen;
    const list=document.querySelector('#messages');
    if(list) list.scrollTop=list.scrollHeight;
  }
  if(action==='send-emoticon') {
    const room=state.chats.find(chat=>chat.id===document.querySelector('#chat-form')?.dataset.id);
    const emoticon=EMOTICONS.find(item=>item.id===button.dataset.emoticon);
    if(emoticon?.group==='두더지' && !moleEmoticonsUnlocked()) {toast('🔒 두더지 이벤트를 한 번 클리어하면 무료로 열려요.');return;}
    if(room && emoticon) sendChatContent(room,emoticonCode(emoticon));
  }
  if(action==='auth-login') showAuthForm('login');
  if(action==='auth-signup') showAuthForm('signup');
  if(action==='auth-account' && signedInUser) {
    openModal(`${modalHeading('내 계정')}<p class="note">${escapeHtml(signedInUser.nickname || signedInUser.email)}</p><button class="btn" data-action="auth-logout">로그아웃</button>`);
  }
  if(action==='auth-logout') {
    button.disabled = true;
    fetch('/api/auth/logout', { method: 'POST' }).then(response => {
      if (!response.ok) throw new Error('Logout failed');
      setAccount(null);
      if (button.isConnected) dialog.close();
      toast('로그아웃했어요.');
    }).catch(() => toast('로그아웃을 다시 시도해 주세요.'))
      .finally(() => { button.disabled = false; });
  }
  if(action==='like') {
    if(!requireLogin('찜하려면 먼저 로그인해 주세요.')) return;
    const likedProduct=getProduct(id);
    if(likedProduct) void toggleRemoteLike(likedProduct);
  }
  if(action==='category') {
    selectedCategory=button.dataset.category;shownCount=10;dialog.close();
    const page=route()[0];
    if(!['','market','auction','search'].includes(page)) navigate('#/');else render();
  }
  if(action==='categories') openModal(`${modalHeading('어떤 취향을 찾고 있나요?')}<div class="category-dialog-grid">${categoryButtons()}</div>`);
  if(action==='filter-type') {
    listType=button.dataset.type;shownCount=10;
    if(searchQuery) renderHome('search');else navigate(listType==='auction'?'#/auction':listType==='sale'?'#/market':'#/');
  }
  if(action==='more') {shownCount+=10;render();}
  if(action==='profile-tab') {profileTab=button.dataset.tab;render();}
  if(action==='likes-filter') {likesFilter=button.dataset.filter;render();}
  if(action==='buy-item') void pointAction(`/api/items/${encodeURIComponent(button.dataset.item)}/buy`, null, '이용권을 샀어요. 내 상품 상세 화면에서 쓸 수 있어요.');
  if(action==='use-item') void useItem(button.dataset.item, Number(button.dataset.product));
  if(action==='sell-to') void tradeAction(`/api/chat/rooms/${button.dataset.room}/sell`, null, '판매를 확정했어요. 구매자가 물건을 받고 거래 완료를 누르면 끝나요.', Number(button.dataset.room));
  if(action==='complete-trade') void tradeAction(`/api/trades/${button.dataset.product}/complete`, null, '거래 완료! 이제 후기를 남길 수 있어요.', Number(button.dataset.room));
  if(action==='write-review') showReviewForm(button.dataset.product, button.dataset.room);
  if(action==='review-star') {reviewRating=Number(button.dataset.star);document.querySelectorAll('[data-action="review-star"]').forEach(star=>star.classList.toggle('on',Number(star.dataset.star)<=reviewRating));}
  if(action==='submit-review') void tradeAction(`/api/trades/${button.dataset.product}/review`, { rating: reviewRating, content: document.querySelector('#review-text')?.value || '' }, '후기를 남겼어요. 고마워요!', Number(button.dataset.room)).then(ok => { if (ok) dialog.close(); });
  if(action==='remove-product') openModal(`${modalHeading('상품을 내릴까요?')}<p>내린 상품은 목록에서 사라지고 다시 올릴 수 없어요.</p><div class="action-row"><button class="btn" data-action="close">취소</button><button class="btn primary" data-action="confirm-remove" data-id="${escapeHtml(id)}">내리기</button></div>`);
  if(action==='confirm-remove') void removeProduct(getProduct(id));
  if(action==='increment') {
    const input=document.querySelector('#bid-amount');
    const product=getProduct(route()[1]);
    input.value=product.buyNow?Math.min(Number(input.value)+Number(button.dataset.amount),product.buyNow):Number(input.value)+Number(button.dataset.amount);
  }
  if(action==='buy') showCheckout(id);
  if(action==='pay-trade') showTradeCheckout(id);
  if(action==='shipping') showShipping(id);
  if(action==='find-postcode') void findPostcode(button);
  if(action==='chat') goChat(id);
  if(action==='guide') openModal(`${modalHeading('이클립스 마켓 사용하기')}<p>전국 어디서든, 좋아하는 물건으로 연결되는 곳.</p><ol><li>마음에 드는 상품을 검색하거나 둘러보세요.</li><li>일반 상품은 즉시구매로 결제하거나 판매자와 채팅해 보세요.</li><li>경매 상품은 입찰하거나 즉시구매로 결제할 수 있어요.</li><li>입찰로 낙찰받으면 거래 채팅방에서 결제해 주세요.</li><li>결제한 뒤에는 배송지를 입력해 주세요. 판매자와 나만 볼 수 있어요.</li><li>결제나 판매 확정이 끝나면 채팅방에서 배송을 이야기하고, 물건을 받은 뒤 거래 완료를 눌러 주세요.</li></ol><p class="note">입찰, 채팅, 찜, 구매는 로그인한 뒤에 할 수 있어요. 결제는 모의 결제라 실제 돈은 나가지 않아요.</p><button class="btn primary" style="width:100%;margin-top:20px" data-action="close">둘러보기</button>`);
});
document.querySelector('#search-form').addEventListener('submit',event=>{
  event.preventDefault();searchQuery=document.querySelector('#search').value.trim();selectedCategory='전체';shownCount=10;listType='all';navigate('#/search');
});
document.addEventListener('change',async event=>{
  if(event.target.id==='sort') {sortMode=event.target.value;render();}
  if(event.target.name==='type') {
    const auction=event.target.value==='auction';
    document.querySelector('#auction-fields').hidden=!auction;
    document.querySelector('[name="buyNow"]').required=auction;
    document.querySelector('#price-title').textContent=auction?'경매 설정':'판매 가격';
    document.querySelector('#price-label').textContent=auction?'시작가 (원)':'가격 (원)';
  }
  if(event.target.id==='photo') {
    const file=event.target.files[0];
    if(!file) return;
    if(file.size>5*1024*1024||!['image/jpeg','image/png','image/webp'].includes(file.type)) {draftFile=null;event.target.value='';toast('5MB 이하의 JPG, PNG, WEBP 사진을 선택해 주세요.');return;}
    try {
      const bitmap=await createImageBitmap(file);
      const canvas=document.createElement('canvas');
      const scale=Math.min(1,900/Math.max(bitmap.width,bitmap.height));
      canvas.width=bitmap.width*scale;canvas.height=bitmap.height*scale;
      canvas.getContext('2d').drawImage(bitmap,0,0,canvas.width,canvas.height);bitmap.close();
      draftImage=canvas.toDataURL('image/jpeg',.8);
      draftFile=file;
      const label=document.querySelector('#upload-preview');
      label.querySelector('img')?.remove();label.querySelector('svg')?.remove();label.querySelector('span')?.remove();
      const image=document.createElement('img');image.src=draftImage;image.alt='등록할 상품 사진';label.prepend(image);
    }catch{draftFile=null;event.target.value='';toast('사진을 읽을 수 없어요. 다른 파일을 선택해 주세요.');}
  }
});
document.addEventListener('submit',event=>{
  if (event.target.id === 'auth-form') {
    event.preventDefault();
    void submitAuth(event.target);
    return;
  }
  if (event.target.id === 'checkout-form') {
    event.preventDefault();
    void payCheckout(event.target);
    return;
  }
  if (event.target.id === 'shipping-form') {
    event.preventDefault();
    void saveShipping(event.target);
    return;
  }
  if(event.target.id==='bid-form') {event.preventDefault();placeBid(event.target.dataset.id,Number(document.querySelector('#bid-amount').value));}
  if(event.target.id==='chat-form') {
    event.preventDefault();const input=event.target.elements.message;const text=input.value.trim();if(!text)return;
    const room=state.chats.find(chat=>chat.id===event.target.dataset.id);
    if (!room) return;
    input.value='';sendChatContent(room,text);
    document.querySelector('#chat-form [name="message"]')?.focus();
  }
  if(event.target.id==='sell-form') {
    event.preventDefault();
    void submitListing(event.target);
  }
});
dialog.addEventListener('click',event=>{if(event.target===dialog)dialog.close();});
window.addEventListener('hashchange',()=>{
  const page=route()[0];
  if (page !== 'notifications') greyShownAlerts();
  if(page!=='search') {searchQuery='';document.querySelector('#search').value='';}
  if(['','market','auction'].includes(page)) {selectedCategory='전체';shownCount=10;}
  pendingView = page === 'product' ? route()[1] : null;
  dialog.close();render();window.scrollTo(0,0);
  if (page === 'chat' && signedInUser) void loadRemoteChats();
  if (['points', 'my', 'chat'].includes(page) && signedInUser) void loadPoints(); // Points and unlocks may have changed.
});
window.addEventListener('mole:complete', () => { pointsInfo = null; });
window.addEventListener('storage',event=>{if(event.key===storageKey){state=readState();render();}});
async function syncAccount() {
  try {
    const response = await fetch('/api/auth/me', { cache: 'no-store' });
    if (!response.ok) return;
    const { user } = await response.json();
    if (user?.id !== signedInUser?.id) setAccount(user);
  } catch { /* Keep the last visible state while offline. */ }
}
window.addEventListener('focus', () => { void syncAccount(); });
document.addEventListener('visibilitychange', () => {
  if (document.hidden) return;
  void syncAccount();
  const room = state.chats.find(chat => chat.id === shownRoomId());
  if (room?.unread) void loadRemoteMessages(room); // Coming back to an open room reads it.
});
document.querySelectorAll('[data-icon]').forEach(element=>element.innerHTML=icon(element.dataset.icon));
document.querySelector('#search-icon').innerHTML=icon('search');
render();
if (location.protocol === 'http:' || location.protocol === 'https:') {
  fetch('/api/auth/me').then(response => response.ok ? response.json() : null)
    .then(async result => {
      if (result) setAccount(result.user);
      await loadRemoteProducts();
    }).catch(() => {});
}
setInterval(()=>{
  showAuctionDot();
  document.querySelectorAll('[data-timer]').forEach(element=>{
    const product=getProduct(element.dataset.timer);if(product)element.textContent=remaining(product);
  });
},1000);
