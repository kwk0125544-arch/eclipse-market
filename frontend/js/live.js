'use strict';

// 실시간 연결(WebSocket): 서버가 보내는 이벤트를 받아 화면의 해당 부분만 바꾼다.

const liveProtocol = location.protocol === 'https:' ? 'wss:' : 'ws:';

// 실시간 연결 (WebSocket)
// 서버가 보내는 이벤트 종류에 따라 화면의 해당 부분만 바꾼다.
function connectLiveBids() {
  if (live.socket && (live.socket.readyState === WebSocket.CONNECTING || live.socket.readyState === WebSocket.OPEN)) return;
  const socket = new WebSocket(`${liveProtocol}//${location.host}/api/ws`);
  live.socket = socket;
  socket.addEventListener('open', () => { if (live.socket === socket) sendWatch(); });
  socket.addEventListener('message', message => {
    try {
      const event = JSON.parse(message.data);
      if (event.type === 'BID_ACCEPTED') applyBidEvent(event);
      if (event.type === 'CHAT_ROOM_CREATED') loadChats();
      if (event.type === 'CHAT_READ') {
        const room = state.chats.find(chat => chat.databaseId === Number(event.roomId));
        if (room && room.unread && Number(event.messageId) >= (room.lastId || 0)) {
          room.unread = 0;
          ui.chatChanges += 1;
          save();
          showChatDot();
          removeElement(document, `[data-unread="${room.id}"]`);
        } else if (room && room.unread) loadChats();
      }
      if (event.type === 'VIEW_COUNT') {
        const product = state.products.find(item => item.databaseId === Number(event.productId));
        if (product) {
          product.views = Number(event.count);
          showViews(product);
        }
      }
      if (event.type === 'FAVORITE_COUNT') {
        const product = state.products.find(item => item.databaseId === Number(event.productId));
        if (product) {
          product.likes = Number(event.count);
          updateLikeUI(product.id);
        }
      }
      if (event.type === 'PRODUCT_UPDATED' || event.type === 'PRODUCT_REMOVED') {
        const viewing = route()[0] === 'product' && route()[1] === `db-${event.productId}`;
        if (event.type === 'PRODUCT_REMOVED' && viewing) toast('판매자가 이 상품을 내렸어요.');
        loadProducts().catch(() => {});
      }
      if (event.type === 'VIEWER_COUNT') showViewerCount(event);
      if (event.type === 'PRODUCT_CREATED') {
        const productId = Number(event.productId);
        if (!event.mine && Number.isSafeInteger(productId)) {
          freshProducts.add(productId);
          setTimeout(() => {
            freshProducts.delete(productId);
            document.querySelectorAll('.card.fresh').forEach(card => {
              if (!card.querySelector(`[href="#/product/db-${productId}"]`)) return;
              card.classList.remove('fresh');
              removeElement(card, '.photo-tag.new');
            });
          }, 60000);
          if (event.saleType === 'AUCTION') toast(`새 경매가 올라왔어요: "${String(event.title || '').slice(0, 40)}"`);
        }
        loadProducts().catch(() => {});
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
        announcedEndings.add(event.auctionId);
        toast(`찜한 경매 "${event.title}"이(가) 1분 안에 끝나요!`);
      }
      if (event.type === 'AUCTION_CLOSED') applyAuctionClosed(event);
      if (event.type === 'PRIVATE_CHAT_CREATED') {
        toast(event.role === 'buyer' ? '거래가 확정되어 판매자와 거래 채팅방이 열렸어요.'
          : '경매 상품이 판매되어 구매자와 거래 채팅방이 열렸어요.');
        loadChats();
      }
      if (event.type === 'NOTIFICATION' && event.notification) {
        account.alerts.items.unshift(event.notification);
        account.alerts.items = account.alerts.items.slice(0, 30);
        account.alerts.unread += 1;
        showAlertBadge();
        const toastKinds = ['SOLD_TO_YOU', 'TRADE_DONE', 'REVIEW', 'EXPIRED', 'SALE_PAID', 'SHIPPING', 'SHIPPING_EDITED'];
        if (toastKinds.includes(event.notification.kind)) toast(event.notification.message);
        if (route()[0] === 'notifications') render();
      }
      if (event.type === 'TRADE_UPDATED') {
        for (const room of state.chats.filter(chat => chat.productId === `db-${event.productId}`)) {
          reloadTrade(room.databaseId);
        }
        if (route()[0] === 'my') loadProducts().catch(() => {});
      }
      if (event.type === 'CHAT_MESSAGE') {
        if (!event.message || !addMessage(event.message)) loadChats();
      }
    } catch (e) {
      console.warn('Bad live event:', e.message);
    }
  });
  socket.addEventListener('close', () => {
    if (live.socket !== socket) return;
    live.socket = null;
    clearTimeout(live.reconnectTimer);
    // 연결이 끊기면 1초 뒤 다시 연결
    live.reconnectTimer = setTimeout(connectLiveBids, 1000);
  });
}

// 로그인 계정이 바뀌면 새 계정으로 다시 연결
function restartLiveConnection() {
  clearTimeout(live.reconnectTimer);
  const socket = live.socket;
  live.socket = null;
  if (socket && socket.readyState < WebSocket.CLOSING) socket.close();
  connectLiveBids();
}
