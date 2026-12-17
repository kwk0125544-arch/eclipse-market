'use strict';

// 거래: 채팅방 위 거래 바, 결제(모의), 배송지, 후기

function reviewText() {
  const box = document.querySelector('#review-text');
  if (!box) return '';
  return box.value || '';
}

const tradeInfo = new Map();
const loadingTrade = new Map();

async function loadTradeInfo(room, again = false) {
  if (!room || (loadingTrade.has(room.databaseId) && !again)) return;
  const request = {};
  loadingTrade.set(room.databaseId, request);
  try {
    const response = await fetch(`/api/chat/rooms/${room.databaseId}/trade`);
    if (!response.ok) return;
    const info = await response.json();
    if (loadingTrade.get(room.databaseId) !== request) return;
    tradeInfo.set(room.databaseId, info);
    const bar = document.querySelector('#trade-bar');
    if (bar && openRoomId() === room.id) bar.innerHTML = tradeBar(room);
    const shippingView = dialog.querySelector('#shipping-view');
    if (dialog.open && shippingView && shippingView.dataset.room === room.id) showShipping(room.id);
  } catch (e) {
    console.warn('Could not load trade info:', e.message);
  }
  finally { if (loadingTrade.get(room.databaseId) === request) loadingTrade.delete(room.databaseId); }
}

const stars = rating => '★'.repeat(rating) + '☆'.repeat(5 - rating);

function autoCompleteNote(iso, buyer) {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return '';
  const when = date.toLocaleString('ko-KR', { month: 'long', day: 'numeric', hour: 'numeric', minute: '2-digit' });
  return buyer ? `<br><small class="auto-complete">누르지 않으면 ${when}에 자동으로 거래 완료돼요.</small>`
    : `<br><small class="auto-complete">구매자가 누르지 않아도 ${when}에 자동으로 거래 완료돼요.</small>`;
}

// 배송지를 넣는 단계의 거래 바 (구매자: 배송지 입력·거래 완료, 판매자: 배송지 보기)
function shippingStepBar(room, trade, product, paid) {
  const saved = trade.shipping;
  const auto = saved && trade.autoCompleteAt ? autoCompleteNote(trade.autoCompleteAt, trade.isBuyer) : '';
  if (!trade.isBuyer) {
    if (!saved) {
      return `<p>${paid}구매자가 배송지를 입력하면 여기에서 볼 수 있어요.</p>`;
    }
    return `<p>${paid}배송지를 확인하고 상품을 보내 주세요.${auto}</p>` +
      `<button class="btn primary" data-action="shipping" data-id="${room.id}">배송지 보기</button>`;
  }
  let message = '배송지를 저장하면 거래 완료를 누를 수 있어요.';
  if (saved) {
    message = `물건을 받은 뒤 거래 완료를 눌러 주세요.${auto}`;
  }
  const shipButton = `<button class="btn ${saved ? '' : 'primary'}" data-action="shipping" data-id="${room.id}">${saved ? '배송지 수정' : '배송지 입력'}</button>`;
  const completeButton = `<button class="btn ${saved ? 'primary' : ''}" data-action="complete-trade" data-product="${product}"` +
    ` data-room="${room.databaseId}" ${saved ? '' : 'disabled'}>거래 완료</button>`;
  return `<p>${paid}${message}</p><div class="trade-buttons">${shipButton}${completeButton}</div>`;
}

// 채팅방 위쪽 거래 진행 바 (결제 → 배송지 → 거래 완료 → 후기)
function tradeBar(room) {
  const info = tradeInfo.get(room.databaseId);
  if (!info) {
    loadTradeInfo(room);
    return '';
  }
  const trade = info.trade;
  const product = info.productId;

  // 1. 아직 거래가 없음: 판매자는 이 사람에게 판매 확정을 할 수 있다.
  if (!trade) {
    if (!info.canSell) {
      return '';
    }
    return '<p>이 분과 거래하기로 했나요?</p>' +
      `<button class="btn primary" data-action="sell-to" data-room="${room.databaseId}">이 분에게 판매 확정</button>`;
  }

  // 2. 낙찰 후 결제 전
  if (trade.needsPayment) {
    if (trade.isBuyer) {
      return '<p>낙찰을 축하해요! 결제하면 판매자에게 바로 알려 드려요.</p>' +
        `<button class="btn primary" data-action="pay-trade" data-id="${room.id}">${money(trade.price)}원 결제하기</button>`;
    }
    return `<p>낙찰됐어요! 구매자의 <b>${money(trade.price)}원</b> 결제를 기다리고 있어요. 결제가 끝난 뒤에 상품을 보내 주세요.</p>`;
  }

  // 3. 결제 후 배송지 단계
  const paid = trade.paidBy ? `<b class="paid-mark">결제 완료 ${money(trade.price)}원</b> ` : '';
  if (trade.canShip) {
    return shippingStepBar(room, trade, product, paid);
  }

  // 4. 거래 완료 전 (판매 확정한 직거래)
  if (trade.status !== 'COMPLETED') {
    if (trade.isBuyer) {
      return `<p>${paid}물건을 받으셨나요? 받은 뒤에 눌러 주세요.</p>` +
        `<button class="btn primary" data-action="complete-trade" data-product="${product}" data-room="${room.databaseId}">거래 완료</button>`;
    }
    return `<p>${paid || '거래가 확정됐어요. '}구매자가 물건을 받고 <b>거래 완료</b>를 누르면 끝나요.</p>`;
  }

  // 5. 거래 완료 후: 후기
  if (trade.review) {
    const content = trade.review.content ? ` "${escapeHtml(trade.review.content)}"` : '';
    return `<p>거래 완료 · 후기 <b class="stars">${stars(trade.review.rating)}</b>${content}</p>`;
  }
  if (trade.isBuyer) {
    return '<p>거래가 끝났어요. 판매자는 어땠나요?</p>' +
      `<button class="btn primary" data-action="write-review" data-product="${product}" data-room="${room.databaseId}">후기 남기기</button>`;
  }
  return '<p>거래 완료! 구매자의 후기를 기다리고 있어요.</p>';
}

async function tradeAction(url, body, done, roomId) {
  try {
    const response = await fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body || {}) });
    const result = await response.json().catch(() => ({}));
    if (!response.ok) {
      toast(result.error || '처리하지 못했어요.');
      return false;
    }
    toast(done);
    return true;
  } catch (e) {
    toast('서버에 연결할 수 없어요.');
    return false;
  }
  finally { reloadTrade(roomId); }
}

function reloadTrade(roomId) {
  tradeInfo.delete(roomId);
  const room = state.chats.find(chat => chat.databaseId === roomId);
  if (room) loadTradeInfo(room, true);
}

const phoneText = digits => /^01\d{8,9}$/.test(digits) ? digits.replace(/^(\d{3})(\d{3,4})(\d{4})$/, '$1-$2-$3') : digits;

// 판매자가 보는 배송지 정보
function shippingView(saved, roomId) {
  let address = `(${escapeHtml(saved.postcode)}) ${escapeHtml(saved.address)}`;
  if (saved.detail) {
    address += `<br>${escapeHtml(saved.detail)}`;
  }
  let request = '';
  if (saved.request) {
    request = `<dt>요청사항</dt><dd>${escapeHtml(saved.request)}</dd>`;
  }
  return `${modalHeading('배송지')}<div id="shipping-view" data-room="${escapeHtml(roomId)}"><dl class="shipping-info">` +
    `<dt>받는 분</dt><dd>${escapeHtml(saved.recipient)}</dd><dt>연락처</dt><dd>${escapeHtml(phoneText(saved.phone))}</dd>` +
    `<dt>주소</dt><dd>${address}</dd>${request}</dl>` +
    `</div><p class="note">상품을 보낼 때만 사용해 주세요. 거래가 완료되면 배송지는 더 이상 보이지 않아요.</p>`;
}

// 배송지 입력 칸 하나
function shippingInput(label, name, extra, value) {
  return `<label class="field">${label}<input name="${name}" value="${escapeHtml(value || '')}" ${extra}></label>`;
}

// 구매자가 쓰는 배송지 입력 창
function shippingForm(saved, productId, roomId) {
  const value = name => (saved ? saved[name] : undefined);
  const recipient = shippingInput('받는 분', 'recipient', 'required maxlength="40" autocomplete="name" placeholder="예) 홍길동"', value('recipient'));
  const phone = shippingInput('연락처', 'phone',
    'required type="tel" inputmode="tel" maxlength="20" autocomplete="tel" placeholder="예) 010-1234-5678"', phoneText(value('phone') || ''));
  const postcode = shippingInput('우편번호', 'postcode',
    'required inputmode="numeric" pattern="[0-9]{5}" maxlength="5" title="숫자 5자리" autocomplete="postal-code" placeholder="숫자 5자리"', value('postcode'));
  const address = shippingInput('주소', 'address', 'required maxlength="200" autocomplete="address-line1" placeholder="도로명 주소 또는 지번 주소"', value('address'));
  const detail = shippingInput('상세주소 (선택)', 'detail', 'maxlength="100" autocomplete="address-line2" placeholder="동·호수 등"', value('detail'));
  const request = shippingInput('배송 요청사항 (선택)', 'request', 'maxlength="100" autocomplete="off" placeholder="예) 문 앞에 놓아 주세요"', value('request'));
  const intro = saved ? '' : '<p>결제가 완료됐어요! 상품을 받을 곳을 알려 주세요.</p>';
  return `${modalHeading(saved ? '배송지 수정' : '배송지 입력')}${intro}` +
    `<form id="shipping-form" class="shipping-form" data-product="${productId}" data-room="${escapeHtml(roomId)}">
    <div class="form-grid">${recipient}${phone}</div>
    <div class="postcode-row">${postcode}` +
    `<button class="btn" type="button" data-action="find-postcode" aria-expanded="false" aria-controls="postcode-box">우편번호 검색</button></div>
    <div id="postcode-box" class="postcode-box" hidden></div>
    ${address}
    ${detail}
    ${request}
    <p class="note">배송지는 이 거래의 판매자와 나만 볼 수 있고, 채팅에는 주소가 표시되지 않아요.<br>거래 완료 전까지 수정할 수 있어요.</p>
    <p class="checkout-error" role="alert"></p>
    <div class="action-row"><button class="btn" type="button" data-action="close">${saved ? '취소' : '나중에 입력'}</button>` +
    `<button class="btn primary" type="submit">배송지 저장</button></div></form>`;
}

function showShipping(roomId, paidProductId = null) {
  const room = state.chats.find(chat => chat.id === roomId);
  const info = room && tradeInfo.get(room.databaseId);
  let saved = null;
  if (info && info.trade) saved = info.trade.shipping;
  if (!account.user) return;
  if (info && (!info.trade || !info.trade.canShip)) {
    if (dialog.querySelector('#shipping-view')) dialog.close();
    return;
  }
  if (info && !info.trade.isBuyer) {
    if (!saved) return;
    openModal(shippingView(saved, roomId));
    return;
  }
  const productId = (info && info.productId) || paidProductId;
  if (!productId) {
    toast('거래 정보를 불러오는 중이에요. 잠시 후 다시 눌러 주세요.');
    return;
  }
  openModal(shippingForm(saved, productId, roomId));
}

// 우편번호 찾기(카카오) 스크립트는 처음 쓸 때 한 번만 불러온다.
function loadPostcodeScript() {
  if (ui.postcodeScript) return ui.postcodeScript;
  ui.postcodeScript = new Promise((resolve, reject) => {
    const script = document.createElement('script');
    const timer = setTimeout(() => fail(), 10000);
    const fail = () => {
      clearTimeout(timer);
      script.remove();
      ui.postcodeScript = null;
      reject(new Error('Postcode search unavailable'));
    };
    script.src = 'https://t1.kakaocdn.net/mapjsapi/bundle/postcode/prod/postcode.v2.js';
    script.onerror = fail;
    script.onload = () => {
      if (!window.kakao || !window.kakao.Postcode) return fail();
      clearTimeout(timer);
      resolve();
    };
    document.head.append(script);
  });
  return ui.postcodeScript;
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
  if (!box.hidden) {
    closePostcode(form);
    return;
  }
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
      submitMode: false,
      oncomplete: data => {
        if (form.isConnected) {
          fillAddress(form, data);
          closePostcode(form);
          form.elements.detail.focus();
        }
      }
    }).embed(box, { autoClose: false });
  } catch (e) {
    if (!form.isConnected) return;
    closePostcode(form);
    error.textContent = '우편번호 검색을 불러오지 못했어요. 우편번호와 주소를 직접 입력해 주세요.';
  } finally { button.disabled = false; }
}

function fillAddress(form, data) {
  const road = data.userSelectedType === 'R';
  let address = (road ? data.roadAddress : data.jibunAddress) || data.address;
  if (road) {
    const extra = [/[동로가]$/.test(data.bname) && data.bname, data.apartment === 'Y' && data.buildingName].filter(Boolean).join(', ');
    if (extra) address += ` (${extra})`;
  }
  const { postcode, address: field, detail } = form.elements;
  if (postcode.value !== data.zonecode || field.value !== address) detail.value = '';
  postcode.value = data.zonecode;
  field.value = address;
}

async function saveShipping(form) {
  const button = form.querySelector('[type="submit"]');
  const error = form.querySelector('[role="alert"]');
  const address = formToObject(form);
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
    if (!response.ok) {
      if (response.status === 401) {
        error.textContent = '로그인이 만료됐어요. 다시 로그인한 뒤 입력해 주세요.';
      } else {
        error.textContent = result.error || '배송지를 저장하지 못했어요. 다시 시도해 주세요.';
      }
      return;
    }
    if (form.isConnected) dialog.close();
    let message = '배송지를 저장했어요. 판매자에게도 알렸어요.';
    if (result.result === 'SAME') {
      message = '바뀐 내용이 없어요.';
    } else if (result.result === 'EDITED') {
      message = '배송지를 수정했어요. 판매자에게도 알렸어요.';
    }
    toast(message);
    const room = state.chats.find(chat => chat.id === form.dataset.room);
    if (room) reloadTrade(room.databaseId);
  } catch (e) {
    error.textContent = '서버에 연결할 수 없어요. 다시 시도해 주세요.';
  } finally {
    if (button.isConnected) button.disabled = false;
  }
}

function showReviewForm(productId, roomId) {
  ui.reviewRating = 5;
  openModal(`${modalHeading('거래 후기 남기기')}<p>판매자와의 거래는 어땠나요? 후기는 판매자 별점에 반영돼요.</p>
    <div class="star-picker" role="radiogroup" aria-label="별점">${[1, 2, 3, 4, 5].map(n =>
    `<button type="button" data-action="review-star" data-star="${n}" aria-label="별 ${n}개" class="on">★</button>`).join('')}</div>
    <textarea id="review-text" class="review-text" maxlength="500" placeholder="친절했어요, 설명과 같았어요 등 (선택)">` +
    `</textarea>
    <div class="action-row"><button class="btn" data-action="close">나중에</button>` +
    `<button class="btn primary" data-action="submit-review" data-product="${productId}" data-room="${roomId}">후기 등록</button></div>`);
}

function showCheckout(id) {
  const product = getProduct(id);
  const auction = Boolean(product) && product.type === 'auction';
  if (!product || product.status !== 'open') {
    toast('이미 판매가 끝난 상품이에요.');
    return;
  }
  if (!requireLogin('구매하려면 먼저 로그인해 주세요.')) return;
  if (product.sellerId === account.user.id) {
    toast('내 상품은 구매할 수 없어요.');
    return;
  }
  const amount = auction ? product.buyNow : product.price;
  if (!amount) {
    toast('즉시구매가 없는 상품이에요.');
    return;
  }
  openCheckout({
    url: `/api/products/${product.databaseId}/purchase`, amount, title: product.title,
    image: product.image, seller: product.seller, label: '즉시구매'
  });
}

function showTradeCheckout(roomId) {
  const room = state.chats.find(chat => chat.id === roomId);
  const info = room && tradeInfo.get(room.databaseId);
  if (!account.user || !info || !info.trade || !info.trade.isBuyer || !info.trade.needsPayment) return;
  openCheckout({
    url: `/api/trades/${info.productId}/pay`, amount: info.trade.price, title: room.title,
    image: room.image, seller: room.otherName, label: '낙찰', room
  });
}

// 결제 수단 고르기 (첫 번째인 카드가 기본)
function payMethods() {
  const methods = [['CARD', '💳', '카드'], ['TRANSFER', '🏦', '계좌이체'], ['EASY_PAY', '📱', '간편결제']];
  return methods.map(([value, emoji, label], index) =>
    `<label><input type="radio" name="method" value="${value}" ${index ? '' : 'checked'}><span>${emoji}<b>${label}</b>` +
      `</span></label>`).join('');
}

function openCheckout({ url, amount, title, image, seller, label, room = null }) {
  if (ui.checkout && ui.checkout.paying) {
    toast('결제를 처리하고 있어요. 잠시만 기다려 주세요.');
    return;
  }
  if (!ui.checkout || ui.checkout.url !== url || ui.checkout.amount !== amount || ui.checkout.userId !== account.user.id)
    ui.checkout = { url, amount, userId: account.user.id, roomId: room ? room.databaseId : undefined, orderId: newId(), paying: false };
  openModal(`${modalHeading('결제하기')}<form id="checkout-form">
    <div class="checkout-product"><img src="${escapeHtml(image)}" alt=""><div><p>${escapeHtml(title)}</p>` +
    `<small>판매자 ${escapeHtml(seller)} · ${label}</small></div></div>
    <fieldset class="pay-methods"><legend>결제 수단</legend>${payMethods()}</fieldset>
    <div class="checkout-total"><span>총 결제 금액</span><strong>${money(amount)}<small>원</small></strong>` +
    `</div>
    <p class="note">모의 결제예요. 실제 돈은 나가지 않고, 카드번호나 계좌번호도 입력하지 않아요. 배송지는 결제한 뒤에 입력하고, 배송비는 판매자와 협의해 주세요.</p>
    <p class="checkout-error" role="alert"></p>
    <button class="btn primary checkout-pay" type="submit">${money(amount)}원 결제하기</button></form>`);
}

// 결제하기 (모의 결제). 주문 번호를 함께 보내서 두 번 눌러도 한 번만 결제된다.
async function payCheckout(form) {
  const order = ui.checkout;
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
    if (response.status === 401) {
      showAuthForm('login', '결제하려면 다시 로그인해 주세요.');
      return;
    }
    if (response.status === 409) {
      ui.checkout = null;
      reloadTrade(order.roomId);
      if (form.isConnected) dialog.close();
      toast(result.error || '결제할 수 없는 상품이에요.');
      await loadProducts().catch(() => {});
      return;
    }
    if (!response.ok) {
      error.textContent = result.error || '결제를 처리하지 못했어요. 다시 눌러도 두 번 결제되지 않아요.';
      return;
    }
    ui.checkout = null;
    reloadTrade(Number(result.roomId));
    if (form.isConnected) dialog.close();
    toast('결제가 완료됐어요! 판매자에게도 채팅으로 알렸어요.');
    await Promise.all([loadProducts().catch(() => {}), loadChats(), loadMyActivity(order.userId)]);
    if (myUserId() !== order.userId) return;
    const roomId = `server-room-${result.roomId}`;
    const openShipping = () => { if (route()[1] === roomId) showShipping(roomId, result.productId); };
    if (location.hash === `#/chat/${roomId}`) openShipping();
    else {
      window.addEventListener('hashchange', openShipping, { once: true });
      navigate(`#/chat/${roomId}`);
    }
  } catch (e) {
    error.textContent = '결제 결과를 확인하지 못했어요. 다시 눌러도 두 번 결제되지 않아요.';
  } finally {
    order.paying = false;
    if (button.isConnected) {
      button.disabled = false;
      button.textContent = `${money(order.amount)}원 결제하기`;
    }
  }
}
