'use strict';

// 경매: 입찰, 입찰 기록, 남은 시간, 보는 사람 수

function remaining(product) {
  const seconds = Math.max(0, Math.ceil((product.endsAt - Date.now()) / 1000));
  if (product.status !== 'open' || seconds === 0) return '경매 종료';
  const hours = Math.floor(seconds / 3600);
  return `${String(hours).padStart(2, '0')}:${String(Math.floor(seconds % 3600 / 60)).padStart(2, '0')}:${String(seconds % 60).padStart(2, '0')}`;
}

// 최소 입찰 단위 (서버 JdbcBidding.minimumStep과 같은 규칙)
function bidStep(product) {
  const price = Number(product.price) || 0;
  let tier = 10000000;
  if (price < 1e6) tier = 1000;
  else if (price < 1e7) tier = 10000;
  else if (price < 1e8) tier = 100000;
  else if (price < 1e9) tier = 1000000;
  return Math.max(Number(product.increment) || 0, tier);
}

const bidHistory = new Map();
const loadingHistory = new Set();

function bidsOf(product) {
  const history = bidHistory.get(product.databaseId);
  return (history && history.bids) || [];
}

function bidsTable(product) {
  const bids = bidsOf(product);
  if (!bids.length) {
    const loading = (product.count || 0) > 0 && !bidHistory.has(product.databaseId);
    return `<p class="helper">${loading ? '입찰 기록을 불러오는 중이에요.' : '아직 입찰이 없어요. 첫 번째 입찰자가 되어보세요.'}</p>`;
  }
  return `<table class="bid-table"><thead><tr><th>입찰자</th><th>입찰 금액</th><th>시간</th></tr></thead><tbody>${bids.slice(0, 7).map(bid => `<tr>` +
    `<td>${escapeHtml(bid.name)}${bid.mine ? ' <span class="tag red">나</span>' : ''}</td><td>${money(bid.amount)}원</td>` +
    `<td>${timeLabel(bid.time)}</td></tr>`).join('')}</tbody>` +
    `</table>`;
}

function bidPanel(product) {
  const history = bidHistory.get(product.databaseId);
  const people = history ? history.bidderCount : undefined;
  const peopleText = people ? `<small class="bid-people">참여 ${people}명</small>` : '';
  return `<h2>입찰 내역 <span class="tag red">${product.count}</span>${peopleText}</h2>${bidsTable(product)}`;
}

function showBidPanel(product) {
  const panel = document.querySelector(`#bid-panel[data-id="${product.id}"]`);
  if (panel) panel.innerHTML = bidPanel(product);
}

// 입찰 기록 (가린 닉네임으로 보인다)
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
  } catch (e) {
    console.warn('Could not load bid history:', e.message);
  }
  finally { loadingHistory.delete(product.databaseId); }
}

function addBidToHistory(event) {
  const product = getProduct(`db-${event.auctionId}`);
  const history = product && bidHistory.get(product.databaseId);
  if (!history || event.bidId == null || history.bids.some(bid => bid.id === Number(event.bidId))) return;
  history.bids.unshift({
    id: Number(event.bidId), name: event.bidder, mine: Boolean(event.mine),
    amount: Number(event.currentPrice), time: new Date(event.at).getTime()
  });
  history.bids.sort((a, b) => b.amount - a.amount || b.id - a.id);
  if (route()[0] === 'product' && route()[1] === product.id) loadBidHistory(product);
}

const viewerCounts = new Map();

function viewerText(count) {
  return `<span class="live-dot"></span> ${count > 1 ? `지금 ${count}명이 이 경매를 보고 있어요` : '지금 이 경매를 보고 있는 사람은 나뿐이에요'}`;
}

// "이 경매를 보고 있어요"를 서버에 알린다. (보는 사람 수 표시용)
function sendWatch() {
  if (live.socket && live.socket.readyState === WebSocket.OPEN) {
    live.socket.send(JSON.stringify({ type: 'WATCH', productId: live.watchingId, viewer: visitorId() }));
  }
}

function watchAuction(productId) {
  if (live.watchingId === productId) return;
  live.watchingId = productId;
  sendWatch();
}

function showViewerCount(event) {
  const productId = Number(event.productId), count = Number(event.count);
  if (!Number.isSafeInteger(productId) || !Number.isSafeInteger(count) || count < 0) return;
  viewerCounts.set(productId, count);
  document.querySelectorAll(`[data-viewers="${productId}"]`).forEach(line => {
    line.innerHTML = viewerText(count);
    line.hidden = false;
  });
}

function showAuctionDot() {
  document.querySelector('#auction-dot').hidden = !state.products.some(product =>
    product.type === 'auction' && product.status === 'open' && product.endsAt > Date.now());
}

function placeBid(id, amount) {
  const product = getProduct(id);
  if (!requireLogin('입찰하려면 먼저 로그인해 주세요.')) return;
  if (!product || product.status !== 'open') {
    toast('이미 종료된 경매예요.');
    return;
  }
  if (product.buyNow && amount >= product.buyNow) {
    showCheckout(id);
    return;
  }
  sendBid(product, amount);
}

// 입찰 요청. 결과(새 가격)는 WebSocket 이벤트로 모든 화면에 함께 반영된다.
async function sendBid(product, amount) {
  if (!requireLogin('입찰하려면 먼저 로그인해 주세요.')) return;
  const button = document.querySelector('#bid-form [type="submit"]');
  if (button) button.disabled = true;
  try {
    const response = await fetch(`/api/auctions/${product.databaseId}/bids`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ amount })
    });
    const result = await response.json();
    if (!response.ok) {
      toast(result.error || '입찰에 실패했어요.');
      return;
    }
    applyBidEvent(result.bid);
    toast(result.bid.extended ? '입찰 성공! 마감 시간이 10초 연장됐어요.' : '최고가 입찰에 성공했어요.');
  } catch (e) { toast('경매 서버에 연결할 수 없어요.'); }
  finally { if (button && button.isConnected) button.disabled = false; }
}

function applyAuctionClosed(event) {
  const product = getProduct(`db-${event.auctionId}`);
  if (!product || product.status !== 'open') return;
  product.status = String(event.status).toLowerCase();
  if (event.finalPrice != null) product.price = Number(event.finalPrice);
  product.endsAt = Math.min(product.endsAt || Date.now(), Date.now());
  if (event.youWon) product.buyer = '나';
  save();
  render();
  if ((event.youWon || event.youSold) && account.user) loadMyActivity(account.user.id);
  if (event.youSold && product.status === 'expired') toast('입찰 없이 경매가 마감되었어요.');
  else if (!event.youWon && !event.youSold && route()[1] === product.id) toast('경매가 종료되었어요.');
}

// 다른 사람의 입찰을 화면에 바로 반영 (새로고침 없이)
function applyBidEvent(event) {
  addBidToHistory(event);
  const product = getProduct(`db-${event.auctionId}`);
  if (!product || Number(event.version) <= (product.version || 0)) return;
  product.price = Number(event.currentPrice);
  product.version = Number(event.version);
  product.count = Number(event.version);
  product.endsAt = new Date(event.endsAt).getTime();
  save();
  render();
  showBidEffect(event);
}

function showBidEffect(event) {
  const id = `db-${event.auctionId}`;
  const pop = element => {
    element.classList.remove('bid-flash');
    element.offsetWidth;
    element.classList.add('bid-flash');
  };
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
