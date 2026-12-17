'use strict';

// 이클립스 마켓 화면 코드
// 주소(#/...)가 바뀔 때마다 render()가 그 화면을 다시 그린다.
// 데이터는 웹 서버 API(fetch)로 받고, 실시간 변화는 WebSocket(/api/ws)으로 받는다.
//
// 여러 화면이 함께 쓰는 것: 화면 상태, 저장, 알림창(toast), 모달, 주소 이동, 작은 도우미 함수
// 화면 코드는 common → products → auction → chat → trade → account → live → main 순서로 불러온다.
// (index.html의 script 순서)

// 화면에 쓰는 아이콘 그림(SVG)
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
  grid: '<rect x="3" y="3" width="7" height="7" rx="1"/><rect x="14" y="3" width="7" height="7" rx="1"/>' +
    '<rect x="3" y="14" width="7" height="7" rx="1"/><rect x="14" y="14" width="7" height="7" rx="1"/>',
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
const htmlEscapes = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };

// 사용자가 쓴 글을 화면에 넣기 전에 <, > 같은 글자를 바꾼다. (남이 쓴 글에 숨긴 코드가 실행되지 않게)
function escapeHtml(value) {
  if (value === undefined || value === null) value = '';
  return String(value).replace(/[&<>"']/g, char => htmlEscapes[char]);
}

function valueOr(value, fallback) {
  if (value === undefined || value === null) return fallback;
  return value;
}

function removeElement(parent, selector) {
  const element = parent.querySelector(selector);
  if (element) element.remove();
}

function myUserId() {
  if (!account.user) return undefined;
  return account.user.id;
}

function formToObject(form) {
  const result = {};
  for (const [key, value] of new FormData(form)) result[key] = value;
  return result;
}

const timeLabel = value => new Date(value).toLocaleTimeString('ko-KR', { hour: '2-digit', minute: '2-digit', hour12: false });

const categories = [
  ['전체', 'grid'], ['디지털·가전', 'headphones'], ['의류', 'shirt'], ['신발', 'shoe'],
  ['가방·잡화', 'bag'], ['가구·리빙', 'chair'], ['스포츠', 'ball'], ['취미·컬렉션', 'star'],
];

const conditionCodes = { '거의 새 상품': 'LIKE_NEW', '사용감 적음': 'GOOD', '사용감 있음': 'USED' };
const conditionLabels = { LIKE_NEW: '거의 새 상품', GOOD: '사용감 적음', USED: '사용감 있음' };
const storageKey = 'eclipse-market-v2';
const app = document.querySelector('#app');
const dialog = document.querySelector('#modal');

// 화면 상태 (지금 고른 카테고리, 검색어, 정렬, 탭 등)
const ui = {
  category: '전체',
  search: '',
  sort: 'recommended',
  shown: 10,
  listType: 'all',
  profileTab: 'own',
  likesFilter: 'all',
  productsStatus: 'loading',
  pendingView: route()[0] === 'product' ? route()[1] : null,
  chatChanges: 0,
  emoticonTrayOpen: false,
  reviewRating: 5,
  alertsShown: false,
  toastTimer: null,
  postcodeScript: null,
  checkout: null
};

// 로그인한 계정과 그 계정의 데이터
const account = {
  user: null,
  activity: { bidProductIds: [], wonProductIds: [] },
  likedIds: new Set(),
  alerts: { items: [], unread: 0 }
};

// 상품 등록 화면에서 고른 사진
const sellDraft = { image: '', file: null };

// 내 포인트 정보 (포인트 화면에 들어갈 때 불러온다)
const myPoints = { info: null, loading: false };

// 실시간 연결(WebSocket) 상태
const live = { socket: null, reconnectTimer: null, watchingId: null };

// 브라우저에 저장해 둔 상품, 채팅 목록 (새로고침해도 바로 보이게)
function readState() {
  try {
    const saved = JSON.parse(localStorage.getItem(storageKey));
    if (saved && saved.version === 1 && Array.isArray(saved.products) && Array.isArray(saved.chats)) {
      return { version: 1, products: saved.products, chats: saved.chats };
    }
  } catch (e) {
    console.warn('Saved data was broken, starting fresh:', e.message);
  }
  return { version: 1, products: [], chats: [] };
}

let state = readState();

function save() {
  try { localStorage.setItem(storageKey, JSON.stringify(state)); }
  catch (e) { toast('브라우저 저장 공간이 부족해 이번 변경은 새로고침 시 사라질 수 있어요.'); }
}

function toast(message) {
  const element = document.querySelector('#toast');
  element.textContent = message;
  element.classList.add('show');
  clearTimeout(ui.toastTimer);
  ui.toastTimer = setTimeout(() => element.classList.remove('show'), 3200);
}

function openModal(content) {
  dialog.classList.remove('compact');
  document.querySelector('#modal-content').innerHTML = `<div class="modal-body">${content}</div>`;
  if (!dialog.open) dialog.showModal();
  dialog.focus();
}

const modalHeading = title => `<div class="modal-heading"><h2>${title}</h2><button data-action="close" aria-label="닫기">${icon('close')}</button>` +
  `</div>`;

function getProduct(id) { return state.products.find(product => product.id === id); }

function route() { return location.hash.slice(2).split('/'); }

function navigate(hash) {
  if (location.hash === hash) render();
  else location.hash = hash;
}

function newId() {
  if (typeof crypto.randomUUID === 'function') return crypto.randomUUID();
  const bytes = crypto.getRandomValues(new Uint8Array(16));
  bytes[6] = (bytes[6] & 0x0f) | 0x40;
  bytes[8] = (bytes[8] & 0x3f) | 0x80;
  const hex = Array.from(bytes).map(byte => byte.toString(16).padStart(2, '0')).join('');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

// 조회수와 '보는 사람 수'를 셀 때 쓰는 이 브라우저의 번호 (로그인 안 해도 있음)
function visitorId() {
  let id = localStorage.getItem('eclipse-visitor');
  if (!id) {
    id = newId();
    localStorage.setItem('eclipse-visitor', id);
  }
  return id;
}
