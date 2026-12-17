'use strict';

// 계정: 로그인/회원가입, 알림, 포인트

function showAuthForm(mode, message = '') {
  const signup = mode === 'signup';
  const title = signup ? '회원가입' : '로그인';
  openModal(`${modalHeading(title)}
    <form id="auth-form" data-mode="${mode}">
      <label class="field">이메일<input name="email" type="email" autocomplete="email" required></label>
      <label class="field">비밀번호<input name="password" type="password"` +
    ` autocomplete="${signup ? 'new-password' : 'current-password'}" ${signup ? 'minlength="8"' : ''} required></label>
      ${signup ? '<label class="field">닉네임<input name="nickname" minlength="2" maxlength="40" required></label>' : ''}
      <p class="note" role="status">${escapeHtml(message)}</p>
      <div class="action-row">
        <button class="btn primary" type="submit">${title}</button>
        <button class="btn" type="button" data-action="${signup ? 'auth-login' : 'auth-signup'}">${signup ? '로그인으로' : '회원가입'}</button>
      </div>
    </form>`);
  dialog.querySelector('input').focus();
}

// 로그인/로그아웃 때 계정이 바뀌면 그 계정의 데이터를 다시 불러온다.
function setAccount(user) {
  const changedUser = myUserId() !== (user ? user.id : undefined);
  account.user = user;
  const button = document.querySelector('#account-button');
  button.hidden = false;
  button.textContent = user ? '계정' : '로그인';
  button.dataset.action = user ? 'auth-account' : 'auth-login';
  loadProducts().catch(() => {});
  if (changedUser) {
    account.alerts = { items: [], unread: 0 };
    showAlertBadge();
  }
  loadAlerts();
  if (changedUser) {
    account.likedIds = new Set();
    account.activity = { bidProductIds: [], wonProductIds: [] };
    myPoints.info = null;
    state.chats = [];
    tradeInfo.clear();
    loadingTrade.clear();
    if (dialog.querySelector('#shipping-form, #shipping-view')) {
      dialog.close();
      document.querySelector('#modal-content').innerHTML = '';
    }
    save();
    if (['chat', 'likes', 'notifications'].includes(route()[0])) render();
  }
  if (user) {
    loadChats();
    loadMyActivity(user.id);
  }
  if (changedUser) restartLiveConnection();
}

async function loadMyActivity(userId) {
  try {
    const response = await fetch('/api/me/activity');
    if (!response.ok) return;
    const result = await response.json();
    if (myUserId() !== userId) return;
    account.activity = result;
    if (route()[0] === 'my') render();
  } catch (e) {
    console.warn('Could not load my activity:', e.message);
  }
}

const alertIcons = {
  OUTBID: '🔨', ENDING: '⏰', WON: '🎉', SOLD: '💰', EXPIRED: '⌛', SOLD_TO_YOU: '🤝',
  TRADE_DONE: '✅', REVIEW: '⭐', SALE_PAID: '💰', PAID: '💳', SHIPPING: '📦', SHIPPING_EDITED: '✏️'
};

function showAlertBadge() {
  const count = document.querySelector('#alert-count');
  count.hidden = !account.alerts.unread;
  count.textContent = account.alerts.unread > 99 ? '99+' : account.alerts.unread;
}

// 알림 목록 (종 모양)
async function loadAlerts() {
  if (!account.user) {
    account.alerts = { items: [], unread: 0 };
    showAlertBadge();
    return;
  }
  try {
    const userId = account.user.id;
    const response = await fetch('/api/notifications');
    if (!response.ok) return;
    const loaded = await response.json();
    if (myUserId() !== userId) return;
    account.alerts = loaded;
    showAlertBadge();
    if (route()[0] === 'notifications') render();
  } catch (e) {
    console.warn('Could not load notifications:', e.message);
  }
}

function greyAlert(link) {
  const item = account.alerts.items.find(alert => String(alert.id) === link.dataset.alert);
  if (item) item.read = true;
  link.parentElement.className = 'read';
}

function greyShownAlerts() {
  if (ui.alertsShown) for (const item of account.alerts.items) item.read = true;
  ui.alertsShown = false;
}

function renderAlerts() {
  if (!account.user) {
    app.innerHTML = '<div class="page-title"><h1>알림</h1><p>알림을 보려면 로그인해 주세요.</p></div>' +
      '<button class="btn primary" data-action="auth-login">로그인</button>';
    return;
  }
  app.innerHTML = `<div class="page-title"><h1>알림</h1><p>입찰, 낙찰, 거래, 후기 소식을 모아 보여 줘요.</p></div>${account.alerts.items.length
    ? `<ul class="alert-list">${account.alerts.items.map(item => `<li class="${item.read ? 'read' : 'unread'}">` +
      `<a href="${escapeHtml(item.link || '#/')}" data-alert="${item.id}"><span class="alert-icon">${alertIcons[item.kind] || '🔔'}</span>` +
      `<span><p>${escapeHtml(item.message)}</p><time>${new Date(item.at).toLocaleDateString('ko-KR')} ${timeLabel(item.at)}</time>` +
      `</span></a></li>`).join('')}</ul>`
    : emptyState('아직 알림이 없어요', '입찰가가 밀리거나 낙찰되면 여기에서 알려 드려요.')}`;
  ui.alertsShown = true;
  if (account.alerts.unread) {
    account.alerts.unread = 0;
    showAlertBadge();
    fetch('/api/notifications/read', { method: 'POST' }).catch(() => {});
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
      body: JSON.stringify(formToObject(form))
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
  } catch (e) {
    status.textContent = '서버에 연결할 수 없어요. 다시 시도해 주세요.';
  } finally {
    submit.disabled = false;
  }
}

async function loadPoints() {
  if (!account.user || myPoints.loading) return;
  myPoints.loading = true;
  try {
    const response = await fetch('/api/points');
    if (!response.ok) return;
    myPoints.info = await response.json();
    if (['points', 'my', 'product', 'chat'].includes(route()[0])) render();
  } catch (e) {
    console.warn('Could not load points:', e.message);
  }
  finally { myPoints.loading = false; }
}

const pointReasons = { MOLE_CLEAR: '두더지 이벤트 클리어', ITEM: '이용권 구매' };

function moleEmoticonsUnlocked() { return Boolean(myPoints.info && myPoints.info.moleEmoticons); }

// 포인트 상점의 이용권 하나
function shopItemCard(item, info) {
  const disabled = info.balance < item.price ? 'disabled' : '';
  return `<div class="title-card"><span class="item-name">${escapeHtml(item.label)}</span>` +
    `<p class="item-desc">${escapeHtml(item.description)}</p><small>보유 ${info.items[item.id] || 0}장 · ${money(item.price)}P</small>` +
    `<button class="btn primary" data-action="buy-item" data-item="${escapeHtml(item.id)}" ${disabled}>${money(item.price)}P로 사기</button></div>`;
}

// 포인트 내역 한 줄 (이용권을 샀으면 그 이용권 이름을 보여 준다)
function pointHistoryItem(entry, info) {
  let reason = escapeHtml(pointReasons[entry.reason] || entry.reason);
  if (entry.reason === 'ITEM') {
    const item = info.shop.find(shopItem => entry.ref.startsWith(`${shopItem.id}:`));
    reason = `${escapeHtml((item && item.label) || '이용권')} 구매`;
  }
  const sign = entry.amount > 0 ? '+' : '';
  return `<li><span>${reason}</span>` +
    `<b class="${entry.amount < 0 ? 'minus' : 'plus'}">${sign}${money(entry.amount)}P</b>` +
    `<time>${new Date(entry.at).toLocaleDateString('ko-KR')} ${timeLabel(entry.at)}</time></li>`;
}

function renderPoints() {
  if (!account.user) {
    app.innerHTML = '<div class="page-title"><h1>포인트 상점</h1><p>포인트와 이용권을 보려면 로그인해 주세요.</p></div>' +
      '<button class="btn primary" data-action="auth-login">로그인</button>';
    return;
  }
  if (!myPoints.info) {
    app.innerHTML = `<div class="page-title"><h1>포인트 상점</h1><p>포인트 정보를 불러오는 중이에요.</p></div>`;
    loadPoints();
    return;
  }
  const info = myPoints.info;
  let history = '<p class="helper">아직 포인트 내역이 없어요.</p>';
  if (info.history.length) {
    history = `<ul class="point-history">${info.history.map(entry => pointHistoryItem(entry, info)).join('')}</ul>`;
  }
  app.innerHTML = `<div class="page-title"><h1>포인트 상점</h1><p>두더지 이벤트로 모은 포인트로 내 상품을 더 많은 사람에게 보여 주세요.</p>` +
    `</div>
    <section class="points-hero"><div><small>보유 포인트</small><strong>${money(info.balance)}<span>P</span>` +
    `</strong><p>두더지 이벤트를 처음 클리어하면 두더지 이모티콘, 그다음부터는 클리어할 때마다 300P를 받아요.</p></div><a class="btn" href="#/event">🎯 두더지 이벤트 하러 가기</a>` +
    `</section>
    <section class="mole-unlock ${info.moleEmoticons ? 'open' : ''}"><span>${info.moleEmoticons ? '🐹' : '🔒'}</span>` +
    `<div><b>두더지 이모티콘 6종</b><p>${info.moleEmoticons ? '열렸어요! 채팅의 이모티콘 버튼에서 보낼 수 있어요.' : '두더지 이벤트를 처음 클리어하면 무료로 열려요.'}</p>` +
    `</div></section>
    <section class="section"><div class="section-heading"><div><h2>이용권</h2><p>산 이용권은 내 상품 상세 화면에서 쓸 수 있어요.</p>` +
    `</div></div>
    <div class="title-grid">${info.shop.map(item => shopItemCard(item, info)).join('')}</div></section>
    <section class="section"><div class="section-heading"><div><h2>포인트 내역</h2></div></div>${history}</section>`;
}

function promoteButtons(product) {
  if (!myPoints.info) {
    loadPoints();
    return '<div class="promote-row"><small>이용권 정보를 불러오는 중이에요.</small></div>';
  }
  const count = id => (myPoints.info.items && myPoints.info.items[id]) || 0;
  const hot = isHot(product);
  let buttons = `<button class="btn" data-action="use-item" data-item="bump" data-product="${product.databaseId}">` +
    `⬆️ 끌어올리기 <small>보유 ${count('bump')}장</small></button>`;
  if (product.type === 'auction') {
    const label = hot ? '강조 24시간 연장' : '경매 강조 표시';
    buttons += `<button class="btn" data-action="use-item" data-item="highlight" data-product="${product.databaseId}">` +
      `🔥 ${label} <small>보유 ${count('highlight')}장</small></button>`;
  }
  let hotNote = '';
  if (hot) {
    const until = new Date(product.highlightUntil).toLocaleString('ko-KR', { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' });
    hotNote = `<p class="helper">🔥 HOT 표시 중 · ${until}까지</p>`;
  }
  return `<div class="promote-row">${buttons}</div>${hotNote}`;
}

async function useItem(itemId, productId) {
  if (!requireLogin('이용권을 쓰려면 먼저 로그인해 주세요.')) return;
  try {
    const response = await fetch(`/api/items/${itemId}/use`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ productId })
    });
    const result = await response.json().catch(() => ({}));
    if (!response.ok) {
      toast(result.error || '이용권을 쓰지 못했어요.');
      if (response.status === 409 && /이용권이 없어요/.test(result.error || '')) navigate('#/points');
      return;
    }
    applyPromotion(result);
    toast(itemId === 'bump' ? '상품을 목록 맨 위로 올렸어요.' : '경매에 24시간 동안 HOT 표시를 달았어요.');
  } catch (e) { toast('경매 서버에 연결할 수 없어요.'); }
  myPoints.info = null;
  await loadPoints();
  render();
}

function applyPromotion(event) {
  const product = state.products.find(item => item.databaseId === Number(event.productId));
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
    if (!response.ok) {
      toast(result.error || '처리하지 못했어요.');
      return;
    }
    toast(done);
  } catch (e) { toast('경매 서버에 연결할 수 없어요.'); }
  myPoints.info = null;
  await loadPoints();
}

function requireLogin(message) {
  if (account.user) return true;
  openModal(`<div class="login-confirm"><p>로그인이 필요한 서비스입니다</p>
    <div class="login-confirm-actions"><button type="button" data-action="login-cancel">취소</button>
    <button type="button" data-action="login-confirm" data-message="${escapeHtml(message)}">확인</button></div></div>`);
  dialog.classList.add('compact');
  dialog.querySelector('[data-action="login-confirm"]').focus();
  return false;
}

// 다른 탭에서 로그인/로그아웃 했는지 확인
async function syncAccount() {
  try {
    const response = await fetch('/api/auth/me', { cache: 'no-store' });
    if (!response.ok) return;
    const result = await response.json();
    const user = result.user;
    if ((user ? user.id : undefined) !== myUserId()) setAccount(user);
  } catch (e) {
    console.warn('Could not check the account:', e.message);
  }
}
