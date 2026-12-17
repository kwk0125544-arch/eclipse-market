'use strict';

// 시작 부분: 화면 그리기(render), 클릭·입력 처리, 처음 실행할 일

// 사용 방법 안내 창
function showGuide() {
  const steps = [
    '마음에 드는 상품을 검색하거나 둘러보세요.',
    '일반 상품은 즉시구매로 결제하거나 판매자와 채팅해 보세요.',
    '경매 상품은 입찰하거나 즉시구매로 결제할 수 있어요.',
    '입찰로 낙찰받으면 거래 채팅방에서 결제해 주세요.',
    '결제한 뒤에는 배송지를 입력해 주세요. 판매자와 나만 볼 수 있어요.',
    '결제나 판매 확정이 끝나면 채팅방에서 배송을 이야기하고, 물건을 받은 뒤 거래 완료를 눌러 주세요.'
  ];
  openModal(`${modalHeading('이클립스 마켓 사용하기')}<p>전국 어디서든, 좋아하는 물건으로 연결되는 곳.</p>` +
    `<ol>${steps.map(step => `<li>${step}</li>`).join('')}</ol>` +
    '<p class="note">입찰, 채팅, 찜, 구매는 로그인한 뒤에 할 수 있어요. 결제는 모의 결제라 실제 돈은 나가지 않아요.</p>' +
    '<button class="btn primary" style="width:100%;margin-top:20px" data-action="close">둘러보기</button>');
}

// 주소에 맞는 화면 그리기
function render() {
  const [page, id] = route();
  if (page !== 'event' && window.MoleGame) window.MoleGame.cleanup();
  const draft = chatDraft();
  app.classList.remove('chat-page');
  if (page === 'event' && window.MoleGame) window.MoleGame.mount(app);
  else if (page === 'product') {
    renderDetail(id);
    const product = getProduct(id);
    if (product && ui.pendingView === id) {
      ui.pendingView = null;
      recordView(product);
      if (product.type === 'auction') loadBidHistory(product);
      loadSellerReviews(product);
    }
  }
  else if (page === 'chat') renderChat(id);
  else if (page === 'sell') renderSell(route()[1] === 'edit' ? getProduct(route()[2]) || {} : null);
  else if (page === 'my') renderMy();
  else if (page === 'points') renderPoints();
  else if (page === 'notifications') renderAlerts();
  else renderHome(page);
  restoreChatDraft(draft);
  // 위쪽 메뉴에서 지금 화면에 맞는 칸을 표시한다.
  const navNames = { points: 'points', event: 'event', auction: 'auction', market: 'sale' };
  const nav = navNames[page] || 'all';
  document.querySelectorAll('[data-nav]').forEach(link => link.classList.toggle('active', link.dataset.nav === nav));
  document.querySelectorAll('.mobile-nav a').forEach(link => link.classList.toggle('active', link.hash === `#/${page || ''}`));
  showChatDot();
  showAuctionDot();
  const watched = page === 'product' ? getProduct(id) : null;
  watchAuction(watched && watched.type === 'auction' && watched.status === 'open' ? watched.databaseId : null);
}

connectLiveBids();

for (const type of ['click', 'auxclick']) document.addEventListener(type, event => {
  const link = event.target.closest('[data-alert]');
  if (link && event.button !== 2) greyAlert(link);
});

// 버튼 클릭 처리: 버튼마다 따로 연결하지 않고, data-action 값을 보고 한 곳에서 처리한다.
document.addEventListener('click', event => {
  const button = event.target.closest('[data-action]');
  if (!button) return;
  const { action, id } = button.dataset;
  if (action === 'close') dialog.close();
  if (action === 'login-cancel') dialog.close();
  if (action === 'login-confirm') showAuthForm('login', button.dataset.message || '');
  if (action === 'toggle-emoticons') {
    ui.emoticonTrayOpen = !ui.emoticonTrayOpen;
    button.setAttribute('aria-expanded', ui.emoticonTrayOpen);
    document.querySelector('#emoticon-tray').hidden = !ui.emoticonTrayOpen;
    const list = document.querySelector('#messages');
    if (list) list.scrollTop = list.scrollHeight;
  }
  if (action === 'send-emoticon') {
    const room = state.chats.find(chat => chat.id === openRoomId());
    const emoticon = EMOTICONS.find(item => item.id === button.dataset.emoticon);
    if (emoticon && emoticon.group === '두더지' && !moleEmoticonsUnlocked()) {
      toast('🔒 두더지 이벤트를 한 번 클리어하면 무료로 열려요.');
      return;
    }
    if (room && emoticon) sendChatContent(room, emoticonCode(emoticon));
  }
  if (action === 'auth-login') showAuthForm('login');
  if (action === 'auth-signup') showAuthForm('signup');
  if (action === 'auth-account' && account.user) {
    openModal(`${modalHeading('내 계정')}<p class="note">${escapeHtml(account.user.nickname || account.user.email)}</p>` +
      `<button class="btn" data-action="auth-logout">로그아웃</button>`);
  }
  if (action === 'auth-logout') {
    button.disabled = true;
    fetch('/api/auth/logout', { method: 'POST' }).then(response => {
      if (!response.ok) throw new Error('Logout failed');
      setAccount(null);
      if (button.isConnected) dialog.close();
      toast('로그아웃했어요.');
    }).catch(() => toast('로그아웃을 다시 시도해 주세요.'))
      .finally(() => { button.disabled = false; });
  }
  if (action === 'like') {
    if (!requireLogin('찜하려면 먼저 로그인해 주세요.')) return;
    const likedProduct = getProduct(id);
    if (likedProduct) toggleLike(likedProduct);
  }
  if (action === 'category') {
    ui.category = button.dataset.category;
    ui.shown = 10;
    dialog.close();
    const page = route()[0];
    if (!['', 'market', 'auction', 'search'].includes(page)) navigate('#/'); else render();
  }
  if (action === 'categories') openModal(`${modalHeading('어떤 취향을 찾고 있나요?')}<div class="category-dialog-grid">${categoryButtons()}</div>`);
  if (action === 'filter-type') {
    ui.listType = button.dataset.type;
    ui.shown = 10;
    if (ui.search) {
      renderHome('search');
    } else if (ui.listType === 'auction') {
      navigate('#/auction');
    } else if (ui.listType === 'sale') {
      navigate('#/market');
    } else {
      navigate('#/');
    }
  }
  if (action === 'more') {
    ui.shown += 10;
    render();
  }
  if (action === 'profile-tab') {
    ui.profileTab = button.dataset.tab;
    render();
  }
  if (action === 'likes-filter') {
    ui.likesFilter = button.dataset.filter;
    render();
  }
  if (action === 'buy-item') pointAction(`/api/items/${encodeURIComponent(button.dataset.item)}/buy`, null, '이용권을 샀어요. 내 상품 상세 화면에서 쓸 수 있어요.');
  if (action === 'use-item') useItem(button.dataset.item, Number(button.dataset.product));
  if (action === 'sell-to') {
    tradeAction(`/api/chat/rooms/${button.dataset.room}/sell`, null, '판매를 확정했어요. 구매자가 물건을 받고 거래 완료를 누르면 끝나요.', Number(button.dataset.room));
  }
  if (action === 'complete-trade') {
    tradeAction(`/api/trades/${button.dataset.product}/complete`, null, '거래 완료! 이제 후기를 남길 수 있어요.', Number(button.dataset.room));
  }
  if (action === 'write-review') showReviewForm(button.dataset.product, button.dataset.room);
  if (action === 'review-star') {
    ui.reviewRating = Number(button.dataset.star);
    document.querySelectorAll('[data-action="review-star"]').forEach(star => {
      star.classList.toggle('on', Number(star.dataset.star) <= ui.reviewRating);
    });
  }
  if (action === 'submit-review') {
    const review = { rating: ui.reviewRating, content: reviewText() };
    tradeAction(`/api/trades/${button.dataset.product}/review`, review, '후기를 남겼어요. 고마워요!', Number(button.dataset.room)).then(ok => {
      if (ok) dialog.close();
    });
  }
  if (action === 'remove-product') {
    openModal(`${modalHeading('상품을 내릴까요?')}<p>내린 상품은 목록에서 사라지고 다시 올릴 수 없어요.</p>` +
      '<div class="action-row"><button class="btn" data-action="close">취소</button>' +
      `<button class="btn primary" data-action="confirm-remove" data-id="${escapeHtml(id)}">내리기</button></div>`);
  }
  if (action === 'confirm-remove') removeProduct(getProduct(id));
  if (action === 'increment') {
    const input = document.querySelector('#bid-amount');
    const product = getProduct(route()[1]);
    let amount = Number(input.value) + Number(button.dataset.amount);
    if (product.buyNow) {
      amount = Math.min(amount, product.buyNow); // 즉시구매가보다 높게는 못 올린다.
    }
    input.value = amount;
  }
  if (action === 'buy') showCheckout(id);
  if (action === 'pay-trade') showTradeCheckout(id);
  if (action === 'shipping') showShipping(id);
  if (action === 'find-postcode') findPostcode(button);
  if (action === 'chat') goChat(id);
  if (action === 'guide') showGuide();
});

document.querySelector('#search-form').addEventListener('submit', event => {
  event.preventDefault();
  ui.search = document.querySelector('#search').value.trim();
  ui.category = '전체';
  ui.shown = 10;
  ui.listType = 'all';
  navigate('#/search');
});

document.addEventListener('change', async event => {
  if (event.target.id === 'sort') {
    ui.sort = event.target.value;
    render();
  }
  if (event.target.name === 'type') {
    const auction = event.target.value === 'auction';
    document.querySelector('#auction-fields').hidden = !auction;
    document.querySelector('[name="buyNow"]').required = auction;
    document.querySelector('#price-title').textContent = auction ? '경매 설정' : '판매 가격';
    document.querySelector('#price-label').textContent = auction ? '시작가 (원)' : '가격 (원)';
  }
  if (event.target.id === 'photo') {
    const file = event.target.files[0];
    if (!file) return;
    if (file.size > 5 * 1024 * 1024 || !['image/jpeg', 'image/png', 'image/webp'].includes(file.type)) {
      sellDraft.file = null;
      event.target.value = '';
      toast('5MB 이하의 JPG, PNG, WEBP 사진을 선택해 주세요.');
      return;
    }
    try {
      const bitmap = await createImageBitmap(file);
      const canvas = document.createElement('canvas');
      const scale = Math.min(1, 900 / Math.max(bitmap.width, bitmap.height));
      canvas.width = bitmap.width * scale;
      canvas.height = bitmap.height * scale;
      canvas.getContext('2d').drawImage(bitmap, 0, 0, canvas.width, canvas.height);
      bitmap.close();
      sellDraft.image = canvas.toDataURL('image/jpeg', .8);
      sellDraft.file = file;
      const label = document.querySelector('#upload-preview');
      removeElement(label, 'img');
      removeElement(label, 'svg');
      removeElement(label, 'span');
      const image = document.createElement('img');
      image.src = sellDraft.image;
      image.alt = '등록할 상품 사진';
      label.prepend(image);
    } catch (e) {
      sellDraft.file = null;
      event.target.value = '';
      toast('사진을 읽을 수 없어요. 다른 파일을 선택해 주세요.');
    }
  }
});

document.addEventListener('submit', event => {
  if (event.target.id === 'auth-form') {
    event.preventDefault();
    submitAuth(event.target);
    return;
  }
  if (event.target.id === 'checkout-form') {
    event.preventDefault();
    payCheckout(event.target);
    return;
  }
  if (event.target.id === 'shipping-form') {
    event.preventDefault();
    saveShipping(event.target);
    return;
  }
  if (event.target.id === 'bid-form') {
    event.preventDefault();
    placeBid(event.target.dataset.id, Number(document.querySelector('#bid-amount').value));
  }
  if (event.target.id === 'chat-form') {
    event.preventDefault();
    const input = event.target.elements.message;
    const text = input.value.trim();
    if (!text) return;
    const room = state.chats.find(chat => chat.id === event.target.dataset.id);
    if (!room) return;
    input.value = '';
    sendChatContent(room, text);
    const messageInput = document.querySelector('#chat-form [name="message"]');
    if (messageInput) messageInput.focus();
  }
  if (event.target.id === 'sell-form') {
    event.preventDefault();
    submitListing(event.target);
  }
});

dialog.addEventListener('click', event => { if (event.target === dialog) dialog.close(); });

// 주소가 바뀌면 (다른 화면으로 이동)
window.addEventListener('hashchange', () => {
  const page = route()[0];
  if (page !== 'notifications') greyShownAlerts();
  if (page !== 'search') {
    ui.search = '';
    document.querySelector('#search').value = '';
  }
  if (['', 'market', 'auction'].includes(page)) {
    ui.category = '전체';
    ui.shown = 10;
  }
  ui.pendingView = page === 'product' ? route()[1] : null;
  dialog.close();
  render();
  window.scrollTo(0, 0);
  if (page === 'chat' && account.user) loadChats();
  if (['points', 'my', 'chat'].includes(page) && account.user) loadPoints();
});

window.addEventListener('mole:complete', () => { myPoints.info = null; });

// 다른 탭에서 저장한 내용이 바뀌면 이 탭도 다시 그린다.
window.addEventListener('storage', event => {
  if (event.key === storageKey) {
    state = readState();
    render();
  }
});

window.addEventListener('focus', () => { syncAccount(); });

document.addEventListener('visibilitychange', () => {
  if (document.hidden) return;
  syncAccount();
  const room = state.chats.find(chat => chat.id === shownRoomId());
  if (room && room.unread) loadMessages(room);
});

document.querySelectorAll('[data-icon]').forEach(element => element.innerHTML = icon(element.dataset.icon));

document.querySelector('#search-icon').innerHTML = icon('search');

render();

if (location.protocol === 'http:' || location.protocol === 'https:') {
  fetch('/api/auth/me').then(response => response.ok ? response.json() : null)
    .then(async result => {
      if (result) setAccount(result.user);
      await loadProducts();
    }).catch(() => {});
}

// 1초마다 경매 남은 시간 갱신
setInterval(() => {
  showAuctionDot();
  document.querySelectorAll('[data-timer]').forEach(element => {
    const product = getProduct(element.dataset.timer);
    if (product) element.textContent = remaining(product);
  });
}, 1000);
