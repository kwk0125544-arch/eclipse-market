'use strict';

// 상품: 목록, 상세, 등록/수정, 찜, 조회수, 내 상점

// 서버에서 받은 상품 한 줄을 화면에서 쓰기 편한 모양으로 바꾼다.
function fromApiProduct(row) {
  const auctionData = Array.isArray(row.auctions) ? row.auctions[0] : row.auctions;
  const sellerProfile = Array.isArray(row.profiles) ? row.profiles[0] : row.profiles;
  const auction = row.sale_type === 'AUCTION';
  const auctionInfo = auctionData || {};
  return {
    id: `db-${row.id}`,
    databaseId: row.id,
    title: row.title,
    category: row.category,
    condition: conditionLabels[row.condition_grade] || row.condition_grade,
    description: row.description,
    price: Number(valueOr(auctionInfo.current_price, row.price)),
    startPrice: Number(valueOr(auctionInfo.start_price, row.price)),
    buyNow: auctionInfo.buy_now_price == null ? null : Number(auctionInfo.buy_now_price),
    increment: Number(valueOr(auctionInfo.bid_increment, 5000)),
    type: auction ? 'auction' : 'sale',
    image: row.image_url || 'assets/placeholder.svg',
    sellerId: row.seller_id,
    seller: row.seller_id === myUserId() ? '나' : ((sellerProfile && sellerProfile.nickname) || '이클립스 판매자'),
    sellerRating: row.seller_rating || null,
    bumpedAt: row.bumped_at ? new Date(row.bumped_at).getTime() : null,
    highlightUntil: row.highlight_until ? new Date(row.highlight_until).getTime() : null,
    status: String(valueOr(auctionInfo.status, row.status)).toLowerCase(),
    createdAt: new Date(row.created_at).getTime(),
    endsAt: auctionInfo.ends_at ? new Date(auctionInfo.ends_at).getTime() : null,
    bids: [], count: Number(valueOr(auctionInfo.version, 0)), version: Number(valueOr(auctionInfo.version, 0)),
    views: Number(row.view_count || 0), likes: 0, antiSniping: true,
    buyer: row.is_buyer ? '나' : null
  };
}

const announcedEndings = new Set();

function isLiked(id) {
  return Boolean(account.user) && account.likedIds.has(String(id));
}

function likeCount(product) {
  return product.likes || 0;
}

async function loadFavorites() {
  const reply = await fetch('/api/favorites').then(response => response.ok ? response.json() : null).catch(() => null);
  if (!reply) return;
  account.likedIds = new Set((reply.mine || []).map(id => `db-${id}`));
  for (const product of state.products) product.likes = Number((reply.counts && reply.counts[product.databaseId]) || 0);
}

// 찜 버튼: 화면을 먼저 바꾸고, 서버 저장이 실패하면 원래대로 되돌린다.
async function toggleLike(product) {
  if (!requireLogin('찜하려면 먼저 로그인해 주세요.')) return;
  const id = product.id;
  const wasLiked = account.likedIds.has(id);
  const show = (liked, count) => {
    if (liked) account.likedIds.add(id); else account.likedIds.delete(id);
    product.likes = Math.max(0, count);
    if (route()[0] === 'likes') render(); else updateLikeUI(id);
  };
  show(!wasLiked, (product.likes || 0) + (wasLiked ? -1 : 1));
  toast(wasLiked ? '찜한 상품에서 해제했어요.' : '찜한 상품에 담았어요.');
  try {
    const response = await fetch(`/api/favorites/${product.databaseId}`, { method: 'POST' });
    if (!response.ok) throw new Error('favorite failed');
    const result = await response.json();
    show(result.liked, Number(result.count));
  } catch (e) {
    show(wasLiked, (product.likes || 0) + (wasLiked ? 1 : -1));
    toast('찜을 저장하지 못했어요.');
  }
}

// 상품 목록 다시 받기
async function loadProducts() {
  let result;
  try {
    const response = await fetch('/api/products');
    if (!response.ok) throw new Error('Products request failed');
    result = await response.json();
  } catch (error) {
    if (ui.productsStatus !== 'ready') {
      ui.productsStatus = 'failed';
      if (route()[0] !== 'sell') render();
    }
    throw error;
  }
  const loaded = result.products.map(fromApiProduct);
  if (account.user) {
    const mine = await fetch('/api/me/products').then(reply => reply.ok ? reply.json() : null).catch(() => null);
    for (const row of (mine && mine.products) || []) {
      if (!loaded.some(product => product.databaseId === row.id)) loaded.push(fromApiProduct(row));
    }
  }
  state.products = loaded;
  ui.productsStatus = 'ready';
  await loadFavorites();
  save();
  if (route()[0] !== 'sell') render();
}

// 판매자 후기 한 개
function reviewItem(review) {
  const date = new Date(review.at).toLocaleDateString('ko-KR');
  return `<li><b class="stars">${stars(review.rating)}</b><p>${escapeHtml(review.content || '(내용 없음)')}</p>` +
    `<small>${escapeHtml(review.buyer)} · ${escapeHtml(review.product)} · ${date}</small></li>`;
}

async function loadSellerReviews(product) {
  const box = document.querySelector('#seller-reviews');
  if (!box) return;
  try {
    const response = await fetch(`/api/sellers/${product.sellerId}/reviews`);
    const result = response.ok ? await response.json() : { reviews: [] };
    if (!box.isConnected) return;
    const rating = product.sellerRating;
    let title = '판매자 후기 ';
    if (rating) {
      title += `<span class="stars">★ ${Number(rating.average).toFixed(1)}</span> <small>(${rating.count})</small>`;
    }
    let list = '<p class="helper">아직 후기가 없어요. 거래가 끝나면 구매자가 후기를 남길 수 있어요.</p>';
    if (result.reviews.length) {
      list = `<ul class="review-list">${result.reviews.map(reviewItem).join('')}</ul>`;
    }
    box.innerHTML = `<h2>${title}</h2>${list}`;
  } catch (e) {
    console.warn('Could not load seller reviews:', e.message);
  }
}

// 상품 등록/수정 (사진이 있으면 FormData로 보낸다)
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
  if (sellDraft.file) payload.set('image', sellDraft.file, sellDraft.file.name);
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
    sellDraft.image = '';
    sellDraft.file = null;
    await loadProducts();
    navigate(`#/product/db-${editing || result.id}`);
    toast(editing ? '상품 정보를 수정했어요.' : '상품이 Supabase에 등록되었어요.');
  } catch (e) {
    toast('서버에 연결할 수 없어요. 다시 시도해 주세요.');
  } finally {
    submit.disabled = false;
    submit.innerHTML = `상품 등록하기 ${icon('arrow')}`;
  }
}

function categoryButtons() {
  return categories.map(([name, symbol]) => `<button class="category ${ui.category === name ? 'selected' : ''}" data-action="category"` +
    ` data-category="${name}" aria-pressed="${ui.category === name}">` +
    `<span class="category-icon">${icon(symbol)}</span>${name}</button>`).join('');
}

function showViews(product) {
  document.querySelectorAll('[data-view-count]').forEach(count => {
    if (count.dataset.viewCount === String(product.id)) count.textContent = product.views;
  });
}

function recordView(product) {
  fetch(`/api/products/${product.databaseId}/view`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ visitorId: visitorId() })
  })
    .then(response => response.ok ? response.json() : null)
    .then(result => {
      if (result) {
        product.views = Number(result.count);
        showViews(product);
      }
    })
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

const freshProducts = new Set();

// 사진 위에 붙는 표시 (경매 / 판매완료 / 경매 종료 / NEW / HOT)
function photoTags(product) {
  const auction = product.type === 'auction';
  let label = '';
  if (product.status === 'open') {
    if (auction) {
      label = '경매';
    }
  } else if (product.status === 'sold') {
    label = '판매완료';
  } else {
    label = '경매 종료';
  }
  const fresh = freshProducts.has(product.databaseId);
  if (!label && !fresh) {
    return '';
  }
  let tags = '';
  if (label) {
    tags += `<span class="photo-tag ${auction ? 'auction' : ''}">${label}</span>`;
  }
  if (fresh) {
    tags += '<span class="photo-tag new">NEW</span>';
  }
  if (isHot(product)) {
    tags += '<span class="photo-tag hot">🔥 HOT</span>';
  }
  return `<div class="photo-tags">${tags}</div>`;
}

// 상품 목록의 카드 하나
function card(product) {
  const auction = product.type === 'auction';
  const liked = isLiked(product.id);
  const title = escapeHtml(product.title);
  let ribbon = ''; // 경매 카드에만 남은 시간 띠를 붙인다.
  let delivery = `${icon('truck')} 택배 거래`;
  if (auction) {
    const when = product.status === 'open' ? '마감까지' : '종료된 경매';
    ribbon = `<div class="time-ribbon"><span>${icon('clock')} ${when}</span><b data-timer="${product.id}">${remaining(product)}</b></div>`;
    delivery = `${icon('hammer')} 입찰 ${product.count}회`;
  }
  return `<article class="card${isHot(product) ? ' hot' : ''}${freshProducts.has(product.databaseId) ? ' fresh' : ''}">
    <a href="#/product/${product.id}" aria-label="${title} 상세 보기"><div class="card-photo">
      <img src="${escapeHtml(product.image)}" alt="${title}" loading="lazy">
      ${photoTags(product)}
      ${ribbon}
    </div><div class="card-content"><h3 class="card-title">${title}</h3>
    <div class="price">${auction ? '<small>현재가</small>' : ''}${money(product.price)}<span class="unit">원</span></div>
    <div class="card-meta"><span class="delivery">${delivery}</span>` +
    `<span>${icon('heart')} <span data-like-count="${product.id}">${likeCount(product)}</span></span></div></div></a>
    <button class="like-button ${liked ? 'liked' : ''}" data-action="like" data-id="${product.id}"` +
    ` aria-label="${title} ${liked ? '찜 해제' : '찜하기'}" aria-pressed="${liked}">${icon('heart')}</button>
  </article>`;
}

function emptyState(title, description, action = '상품 둘러보기', href = '#/') {
  return `<div class="empty">${icon('search')}<h3>${title}</h3><p>${description}</p><a class="btn" href="${href}">${action} ${icon('arrow')}</a>` +
    `</div>`;
}

function productsNotice() {
  return ui.productsStatus === 'failed'
    ? `<div class="empty">${icon('search')}<h3>상품을 불러올 수 없어요</h3><p>서버 연결을 확인한 뒤 새로고침해 주세요.</p></div>`
    : `<div class="empty">${icon('search')}<h3>상품을 불러오는 중이에요</h3><p>잠시만 기다려 주세요.</p></div>`;
}

// 경매 정렬: HOT 표시가 붙은 경매 먼저, 그다음 마감이 가까운 순
function hotThenEnding(a, b) {
  return Number(isHot(b)) - Number(isHot(a)) || a.endsAt - b.endsAt;
}

// 홈 소개 영역에 보이는 상품 하나
function heroProduct(product) {
  const kind = product.type === 'auction' ? 'LIVE AUCTION' : 'SECOND HAND';
  return `<a class="hero-product" href="#/product/${product.id}"><img src="${escapeHtml(product.image)}" alt="${escapeHtml(product.title)}">` +
    `<small>${kind}</small><strong>${money(product.price)}<small style="display:inline;color:inherit"> 원</small></strong></a>`;
}

// 홈 맨 위의 소개 영역 (경매 상품을 먼저, 최대 2개 보여 준다)
function hero() {
  const open = state.products.filter(product => product.status === 'open');
  const auctions = open.filter(product => product.type === 'auction').sort(hotThenEnding);
  const sales = open.filter(product => product.type !== 'auction').sort((a, b) => listTime(b) - listTime(a));
  const art = auctions.concat(sales).slice(0, 2).map(heroProduct).join('');
  return `<section class="hero" aria-label="이클립스 마켓 소개"><div class="hero-copy">` +
    `<div class="eyebrow">NEW WAY TO FIND YOUR FAVORITES</div>` +
    `<h1>좋아하는 물건을,<br><em>나만의 가격으로.</em></h1>` +
    `<p>취향을 발견하는 중고거래부터<br>설레는 실시간 경매까지, 이클립스 마켓.</p>` +
    `<a class="text-link" href="#/auction">지금 경매 둘러보기 ${icon('arrow')}</a></div>` +
    `<div class="hero-art"><span class="hero-stamp">지금, 새로운 취향을 발견하세요</span>${art}</div>` +
    `<span class="hero-counter">ECLIPSE MARKET &nbsp; / &nbsp; <b>01</b></span></section>`;
}

function filteredProducts(type) {
  let products = state.products.filter(product => {
    if (product.status !== 'open') return false;
    const matchType = type === 'all' || product.type === type;
    const matchCategory = ui.category === '전체' || product.category === ui.category;
    const matchSearch = `${product.title} ${product.category} ${product.seller}`.toLowerCase().includes(ui.search.toLowerCase());
    return matchType && matchCategory && matchSearch;
  });
  if (ui.sort === 'low') products.sort((a, b) => a.price - b.price);
  if (ui.sort === 'high') products.sort((a, b) => b.price - a.price);
  if (ui.sort === 'recommended') products.sort((a, b) => Number(isHot(b)) - Number(isHot(a)) || listTime(b) - listTime(a));
  if (ui.sort === 'latest') products.sort((a, b) => listTime(b) - listTime(a));
  if (ui.sort === 'ending') products.sort((a, b) => (a.endsAt || Infinity) - (b.endsAt || Infinity));
  return products;
}

// 주소에 맞는 상품 종류 (전체 / 일반 거래 / 경매)
function listTypeOf(page) {
  if (page === 'auction') return 'auction';
  if (page === 'market') return 'sale';
  if (page === 'search') return ui.listType;
  return 'all';
}

// 찜 목록의 탭 (전체 / 판매·경매 중 / 판매완료)
function likesTabs(likedAll) {
  const openCount = likedAll.filter(product => product.status === 'open').length;
  const tabs = [['all', `전체 ${likedAll.length}`], ['open', `판매·경매 중 ${openCount}`], ['closed', `판매완료 ${likedAll.length - openCount}`]];
  const buttons = tabs.map(([value, label]) =>
    `<button class="chip ${ui.likesFilter === value ? 'active' : ''}" data-action="likes-filter" data-filter="${value}">${label}</button>`);
  return `<div class="filter-row"><div class="browse-tabs">${buttons.join('')}</div></div>`;
}

// 상품 목록의 종류 탭과 정렬 선택
function listFilters(type) {
  const tabs = [['all', '전체'], ['sale', '일반 거래'], ['auction', '경매']].map(([value, label]) =>
    `<button class="chip ${type === value ? 'active' : ''}" data-action="filter-type" data-type="${value}">${label}</button>`);
  const sorts = [['recommended', '추천순'], ['latest', '최신순'], ['low', '낮은 가격순'], ['high', '높은 가격순'], ['ending', '마감 임박순']];
  const options = sorts.map(([value, label]) => `<option value="${value}" ${ui.sort === value ? 'selected' : ''}>${label}</option>`);
  return `<div class="filter-row"><div class="browse-tabs">${tabs.join('')}</div>` +
    `<select aria-label="상품 정렬" id="sort">${options.join('')}</select></div>`;
}

// 상품 목록 칸: 상품 카드, 불러오는 중 안내, 또는 빈 목록 안내
function gridContent(products, isLikes) {
  if (products.length) {
    return products.slice(0, ui.shown).map(card).join('');
  }
  if (!state.products.length && ui.productsStatus !== 'ready') {
    return productsNotice();
  }
  if (isLikes) {
    return emptyState('아직 찜한 상품이 없어요', '상품의 하트를 눌러 마음에 드는 물건을 모아보세요.');
  }
  return emptyState('조건에 맞는 상품이 없어요', '다른 검색어 또는 카테고리로 찾아보세요.');
}

// 홈 화면의 "곧 마감되는 경매" 칸
function endingSoonSection(auctionItems) {
  return `<section class="section"><div class="section-heading"><div><h2>곧 마감되는 경매 <span class="label-live">` +
    `<i class="live-dot"></i> LIVE</span></h2><p>망설이는 사이, 누군가의 취향이 될지도 몰라요.</p></div><a href="#/auction">전체 보기 ${icon('chevron')}</a>` +
    `</div><div class="grid auction-grid">${auctionItems.map(card).join('')}</div></section><hr class="divider">`;
}

function renderHome(page) {
  const type = listTypeOf(page);
  const isHome = !page && !ui.search && ui.category === '전체';
  const isLikes = page === 'likes';
  if (isLikes && !account.user) {
    app.innerHTML = `<section class="page-title"><h1>찜한 상품</h1></section><div class="empty">${icon('heart')}<h3>로그인이 필요해요</h3>` +
      `<p>로그인하면 찜한 상품을 볼 수 있어요.</p><button class="btn primary" type="button" data-action="auth-login">로그인</button>` +
      `</div>`;
    return;
  }
  let products;
  let likedAll = [];
  if (!isLikes) {
    products = filteredProducts(type);
  } else {
    likedAll = state.products.filter(product => isLiked(product.id));
    products = openFirst(likedAll.filter(product => ui.likesFilter === 'all' || (ui.likesFilter === 'open') === (product.status === 'open')));
  }
  const auctionItems = state.products.filter(product => product.type === 'auction' && product.status === 'open')
    .sort(hotThenEnding).slice(0, 4);

  // 화면 제목과 설명
  let title = '취향을 발견하는 오늘의 상품';
  if (isLikes) {
    title = '찜한 상품';
  } else if (ui.search) {
    title = `‘${escapeHtml(ui.search)}’ 검색 결과`;
  } else if (page === 'auction') {
    title = '실시간 경매';
  } else if (page === 'market') {
    title = '중고거래';
  }
  let subtitle = '마음에 드는 상품을 찾아보세요.';
  if (isLikes) {
    subtitle = '마음에 담아둔 물건을 다시 만나보세요.';
  } else if (page === 'auction') {
    subtitle = '지금의 입찰이, 새로운 취향의 시작.';
  } else if (page === 'market') {
    subtitle = '전국 어디서든, 좋은 물건과 새로운 만남.';
  }
  let heading = ui.category;
  if (isHome) {
    heading = title;
  } else if (isLikes) {
    heading = '나의 위시리스트';
  } else if (ui.category === '전체') {
    heading = '지금 만나볼 수 있는 상품';
  }

  const top = isHome ? hero() : `<div class="page-title"><h1>${title}</h1><p>${subtitle}</p></div>`;
  const categoryRow = isLikes ? '' : `<div class="categories" id="categories">${categoryButtons()}</div>`;
  const endingSoon = isHome && auctionItems.length ? endingSoonSection(auctionItems) : '';
  const moreButton = products.length > ui.shown ? '<button class="btn load-more" data-action="more">상품 더 보기</button>' : '';
  let banner = '';
  if (!isLikes) {
    banner = `<aside class="intro-banner"><div><h3>잠들어 있던 물건에, 새로운 시작을.</h3><p>정해진 가격으로 판매하거나, 경매로 새로운 가치를 발견하세요.</p>` +
      `</div><a href="#/sell">내 상품 판매하기 &nbsp; →</a></aside>`;
  }
  app.innerHTML = `${top}
    ${categoryRow}
    ${endingSoon}
    <section class="section"><div class="section-heading"><div><h2>${heading}</h2>${isHome ? '<p>지금 이클립스에서 찾은, 당신을 위한 발견.</p>' : ''}</div>` +
    `<span class="result-count">${products.length}개 상품</span></div>
    ${isLikes ? likesTabs(likedAll) : ''}
    ${isLikes ? '' : listFilters(type)}
    <div class="grid">${gridContent(products, isLikes)}</div>
    ${moreButton}</section>
    ${banner}`;
}

const isHot = product => product.status === 'open' && (product.highlightUntil || 0) > Date.now();
const listTime = product => Math.max(product.createdAt || 0, product.bumpedAt || 0);

// 상세 화면의 판매자 평점
function sellerRatingText(product) {
  if (!product.sellerRating) {
    return '<span class="seller-rating" style="color:#aaa">아직 후기가 없어요</span>';
  }
  const average = Number(product.sellerRating.average).toFixed(1);
  return `<span class="seller-rating">★ ${average} <span style="color:#aaa">(후기 ${product.sellerRating.count})</span></span>`;
}

// 상세 화면 가격 위의 설명
function priceCaption(product) {
  if (product.status === 'sold') return '판매완료 금액';
  if (product.status !== 'open') return '마지막 입찰가';
  if (product.type === 'auction') return hasBids(product) ? '현재 최고 입찰가' : '시작가';
  return '판매 가격';
}

// 경매 상세: 남은 시간과 보고 있는 사람 수
function auctionClock(product, id) {
  const closed = product.status !== 'open';
  let html = `<div class="auction-clock"><span>${icon('clock')} ${closed ? '경매가 종료되었어요' : '경매 마감까지'}</span>` +
    `<b data-timer="${id}">${remaining(product)}</b></div>`;
  if (!closed) {
    const hidden = viewerCounts.has(product.databaseId) ? '' : ' hidden';
    html += `<p class="viewer-count" data-viewers="${product.databaseId}"${hidden}>${viewerText(viewerCounts.get(product.databaseId))}</p>`;
  }
  return html;
}

// 상세 화면의 상품 정보 표
function factsList(product) {
  let facts = '';
  if (product.type === 'auction') {
    const buyNow = product.buyNow ? `${money(product.buyNow)}원` : '없음';
    facts = `<dt>즉시구매가</dt><dd>${buyNow}</dd><dt>입찰 단위</dt><dd>${money(bidStep(product))}원 이상</dd>`;
  }
  return `<dl class="facts">${facts}<dt>상품 상태</dt>` +
    `<dd>${product.condition}</dd><dt>배송 방법</dt><dd>전국 택배 · 배송비는 판매자와 협의</dd></dl>`;
}

// 끝난 상품: 거래 결과 안내와 이동 버튼
function closedActions(product, id, eligible) {
  let message = '입찰 없이 경매가 마감되었어요.';
  if (product.status === 'sold' && eligible) {
    message = '거래가 확정되었어요.<br>전용 채팅방에서 배송과 거래 일정을 이야기하세요.';
  } else if (product.status === 'sold') {
    message = '다른 구매자와 거래가 확정되었어요.<br>다른 상품을 둘러보세요.';
  }
  let button = `<a class="btn" href="${product.type === 'auction' ? '#/auction' : '#/market'}">다른 상품 둘러보기</a>`;
  if (product.status === 'sold' && eligible) {
    button = `<button class="btn primary" data-action="chat" data-id="${id}">거래 채팅방으로 이동 ${icon('arrow')}</button>`;
  }
  return `<div class="success-box">${message}</div>${button}`;
}

// 경매 상품: 입찰 입력 칸
function bidForm(product, id, minimum) {
  const max = product.buyNow ? `max="${product.buyNow}"` : '';
  const shortcuts = [1, 2, 10].map(times =>
    `<button type="button" data-action="increment" data-amount="${bidStep(product) * times}">+${money(bidStep(product) * times)}원</button>`);
  const buyButton = product.buyNow ? `<button type="button" class="btn" data-action="buy" data-id="${id}">즉시구매</button>` : '';
  return `<form class="bid-form" id="bid-form" data-id="${id}"><label for="bid-amount">입찰 금액 · 최소 ${money(minimum)}원</label>` +
    `<div class="money-input"><input type="number" id="bid-amount" min="${minimum}" ${max} step="1" value="${minimum}" required inputmode="numeric">` +
    `<span>원</span></div><div class="bid-shortcuts">${shortcuts.join('')}</div>` +
    `<div class="action-row"><button type="button" class="btn heart-btn" data-action="like" data-id="${id}" aria-label="찜하기">${icon('heart')}</button>` +
    `${buyButton}<button type="submit" class="btn primary">입찰하기 ${icon('hammer')}</button>` +
    `</div><p class="helper">마감 3초 이내 입찰 시 남은 시간이 10초로 연장돼요.<br>낙찰되면 판매자와의 거래 채팅방에서 결제해 주세요.</p>` +
    `</form>`;
}

// 일반 상품: 찜, 채팅, 즉시구매 버튼
function saleActions(id) {
  const liked = isLiked(id);
  return `<div class="action-row"><button class="btn heart-btn ${liked ? 'liked' : ''}" data-action="like" data-id="${id}"` +
    ` aria-label="${liked ? '찜 해제' : '찜하기'}" aria-pressed="${liked}">${icon('heart')}</button>` +
    `<button class="btn" data-action="chat" data-id="${id}">${icon('chat')} 채팅하기</button>` +
    `<button class="btn primary" data-action="buy" data-id="${id}">즉시구매</button></div>` +
    `<p class="helper">궁금한 점은 채팅으로 먼저 물어보세요.<br>즉시구매로 결제하면 판매가 완료되고 거래 채팅방으로 이동해요.</p>`;
}

// 상세 화면 오른쪽 아래의 버튼 영역 (상품 상태와 보는 사람에 따라 다르다)
function detailActions(product, id, minimum) {
  const own = product.seller === '나';
  if (product.status !== 'open') {
    return closedActions(product, id, product.buyer === '나' || own);
  }
  if (own) {
    return '<div class="notice-inline">내가 등록한 상품입니다. 내 상점에서 거래 현황을 확인할 수 있어요.</div>' +
      ownerButtons(product) + promoteButtons(product);
  }
  if (product.type === 'auction') {
    return bidForm(product, id, minimum);
  }
  return saleActions(id);
}

function renderDetail(id) {
  const product = getProduct(id);
  if (!product) {
    app.innerHTML = ui.productsStatus !== 'ready' ? productsNotice() : emptyState('판매가 끝났거나 찾을 수 없는 상품이에요', '홈에서 다른 상품을 둘러보세요.');
    return;
  }
  const auction = product.type === 'auction';
  const minimum = product.version > 0 ? product.price + bidStep(product) : product.startPrice;
  let bottomPanel = `<div class="panel"><h2>거래 안내</h2><p class="description">즉시구매로 결제하거나, 판매자와 채팅해 거래를 시작하세요.\n` +
    `상품 상태, 구성품과 배송 방법을 먼저 확인하면\n더 편안하게 거래할 수 있어요.</p></div>`;
  if (auction) {
    bottomPanel = `<div class="panel" id="bid-panel" data-id="${product.id}">${bidPanel(product)}</div>`;
  }
  app.innerHTML = `<div class="breadcrumb"><a href="#/">홈</a><span>›</span><span>${product.category}</span>` +
    `<span>›</span><span>${auction ? '실시간 경매' : '중고거래'}</span></div>
  <section class="detail-layout"><div><div class="detail-image"><img src="${escapeHtml(product.image)}" alt="${escapeHtml(product.title)}">` +
    `<span class="photo-tag ${auction ? 'auction' : ''}">${auction ? 'LIVE AUCTION' : 'SECOND HAND'}</span>` +
    `</div><div class="image-caption"><span>상품 사진 1 / 1</span><span>조회 <span data-view-count="${product.id}">${product.views}</span>` +
    ` · 찜 <span data-like-count="${product.id}">${likeCount(product)}</span></span></div></div>
  <div class="detail-info"><div class="detail-tags"><span class="tag ${auction ? 'red' : ''}">${auction ? '실시간 경매' : '일반 거래'}</span>` +
    `<span class="tag">${product.condition}</span><span class="tag">전국 택배</span></div><h1>${escapeHtml(product.title)}</h1>
  <div class="seller"><span class="avatar">${escapeHtml(product.seller.slice(0, 1))}</span><div><b>${escapeHtml(product.seller)}</b>` +
    `<small>이클립스의 취향을 나누는 상점</small></div>${sellerRatingText(product)}</div>
  <div class="price-caption">${priceCaption(product)}</div><div class="detail-price">${money(product.price)}<small>원</small></div>
  ${auction ? auctionClock(product, id) : ''}
  ${factsList(product)}
  ${detailActions(product, id, minimum)}
  </div></section>
  <section class="detail-bottom"><div class="panel"><h2>상품 이야기</h2><p class="description">${escapeHtml(product.description)}</p>` +
    `</div>${bottomPanel}<div class="panel seller-reviews" id="seller-reviews"><h2>판매자 후기</h2></div></section>`;
}

function renderSell(edit = null) {
  if (edit && !editableProduct(edit)) {
    let reason = '내가 등록한 판매 중인 상품만 수정할 수 있어요.';
    if (hasBids(edit)) {
      reason = '입찰이 들어온 경매는 사기를 막기 위해 수정할 수 없어요.';
    }
    app.innerHTML = emptyState('수정할 수 없는 상품이에요', reason, '상품 보기');
    return;
  }
  const categoryOptions = categories.slice(1).map(([name]) => `<option>${name}</option>`).join('');
  app.innerHTML = `<div class="sell-form"><div class="page-title"><h1>어떤 물건을 판매하시나요?</h1>` +
    `<p>좋은 물건에 새로운 주인을 찾아주세요.</p></div><form id="sell-form">
  <section class="form-section"><h2>판매 방식</h2><div class="type-options">` +
    `<label class="type-option"><input type="radio" name="type" value="sale" checked>일반 거래<small>정해진 가격으로 판매해요</small></label>` +
    `<label class="type-option"><input type="radio" name="type" value="auction">실시간 경매<small>입찰을 통해 새로운 가치를 발견해요</small></label>` +
    `</div></section>
  <section class="form-section"><h2>상품 사진 <span class="helper">1장</span></h2>` +
    `<label class="upload-box" id="upload-preview">${icon('camera')}<span>사진 등록</span>` +
    `<input type="file" id="photo" accept="image/jpeg,image/png,image/webp" aria-label="상품 사진 업로드"></label>` +
    `<p class="helper">JPG, PNG, WEBP · 최대 5MB<br>사진 없이 등록하면 기본 상품 이미지가 표시돼요.</p></section>
  <section class="form-section"><h2>상품 정보</h2>` +
    `<label class="field">상품명<input name="title" required maxlength="80" placeholder="브랜드, 상품명, 모델명을 적어주세요"></label>` +
    `<div class="form-grid"><label class="field">카테고리<select name="category" required>` +
    `<option value="">카테고리 선택</option>${categoryOptions}</select></label>` +
    `<label class="field">상품 상태<select name="condition"><option>거의 새 상품</option><option>사용감 적음</option>` +
    `<option>사용감 있음</option></select></label></div>` +
    `<label class="field">상품 설명<textarea name="description" required maxlength="2000"` +
    ` placeholder="사용 기간, 구성품, 상태 등 구매자에게 알려줄 내용을 적어주세요."></textarea></label></section>
  <section class="form-section"><h2 id="price-title">판매 가격</h2><label class="field"><span id="price-label">가격 (원)</span>` +
    `<input type="number" name="price" required min="1000" max="10000000000" step="1000" placeholder="예) 50000" inputmode="numeric"></label>
  <div id="auction-fields" hidden><div class="form-grid"><label class="field">즉시구매가 (원)` +
    `<input type="number" name="buyNow" min="1000" max="10000000000" step="1000" placeholder="예) 150000"></label>` +
    `<label class="field">경매 진행 시간<select name="duration"><option value="86400">24시간</option>` +
    `<option value="259200">3일</option><option value="604800">7일</option><option value="60">1분</option></select></label></div>` +
    `<p class="helper">최소 입찰 단위는 5,000원부터 시작해 가격이 오를수록 커져요. 마감 3초 이내 입찰 시 남은 시간이 10초로 연장돼요.</p></div></section>
  <p class="notice-inline">상품 정보와 사진은 계정에 연결되어 Supabase에 안전하게 저장됩니다.</p>` +
    `<button type="submit" class="btn primary sell-submit">상품 등록하기 ${icon('arrow')}</button></form></div>`;
  if (edit) fillEditForm(edit);
}

const hasBids = product => (product.version || 0) > 0;
// 수정할 수 있는 상품: 내가 올렸고, 아직 판매 중이고, 입찰이 들어오지 않은 상품
function editableProduct(product) {
  if (!product || !account.user) {
    return false;
  }
  if (product.sellerId !== account.user.id || product.status !== 'open') {
    return false;
  }
  return !(product.type === 'auction' && hasBids(product));
}

function fillEditForm(product) {
  const form = document.querySelector('#sell-form');
  const auction = product.type === 'auction';
  form.dataset.edit = product.databaseId;
  document.querySelector('.sell-form .page-title h1').textContent = '상품 정보 수정';
  document.querySelector('.sell-form .page-title p').textContent = auction ? '입찰이 들어오기 전까지만 수정할 수 있어요. 판매 방식과 경매 시간은 바꿀 수 없어요.' : '판매 방식은 바꿀 수 없어요.';
  form.querySelectorAll('[name="type"]').forEach(radio => {
    radio.checked = radio.value === (auction ? 'auction' : 'sale');
    radio.disabled = true;
  });
  document.querySelector('#auction-fields').hidden = !auction;
  form.querySelector('[name="buyNow"]').required = auction;
  document.querySelector('#price-title').textContent = auction ? '경매 설정' : '판매 가격';
  document.querySelector('#price-label').textContent = auction ? '시작가 (원)' : '가격 (원)';
  form.querySelector('[name="duration"]').closest('label').hidden = true;
  form.querySelector('[name="title"]').value = product.title;
  const category = form.querySelector('[name="category"]');
  if (!Array.from(category.options).some(option => option.value === product.category)) category.add(new Option(product.category, product.category));
  category.value = product.category;
  form.querySelector('[name="condition"]').value = product.condition;
  form.querySelector('[name="description"]').value = product.description;
  form.querySelector('[name="price"]').value = auction ? product.startPrice : product.price;
  if (auction && product.buyNow) form.querySelector('[name="buyNow"]').value = product.buyNow;
  sellDraft.image = '';
  sellDraft.file = null;
  if (product.image && !product.image.includes('placeholder')) {
    const label = document.querySelector('#upload-preview');
    label.querySelectorAll('svg,span').forEach(element => element.remove());
    const image = document.createElement('img');
    image.src = product.image;
    image.alt = '지금 상품 사진';
    label.prepend(image);
  }
  form.querySelector('.notice-inline').textContent = '새 사진을 고르지 않으면 지금 사진이 그대로 유지돼요.';
  form.querySelector('[type="submit"]').innerHTML = `수정 완료 ${icon('arrow')}`;
}

async function removeProduct(product) {
  dialog.close();
  if (!product || !requireLogin('상품을 내리려면 먼저 로그인해 주세요.')) return;
  try {
    const response = await fetch(`/api/products/${product.databaseId}`, { method: 'DELETE' });
    const result = await response.json().catch(() => ({}));
    if (!response.ok) {
      toast(result.error || '상품을 내리지 못했어요.');
      await loadProducts();
      return;
    }
    toast('상품을 내렸어요.');
    await loadProducts();
    navigate('#/my');
  } catch (e) { toast('서버에 연결할 수 없어요.'); }
}

function ownerButtons(product) {
  if (product.type === 'auction' && hasBids(product)) return '<p class="helper">입찰이 들어온 경매는 사기를 막기 위해 수정하거나 내릴 수 없어요.</p>';
  return `<div class="promote-row"><a class="btn" href="#/sell/edit/${product.id}">✏️ 상품 수정</a><button class="btn" data-action="remove-product"` +
    ` data-id="${product.id}">상품 내리기</button>` +
    `</div>`;
}

const openFirst = list => Array.from(list).sort((a, b) => (a.status === 'open' ? 0 : 1) - (b.status === 'open' ? 0 : 1) || b.createdAt - a.createdAt);

function renderMy() {
  if (!account.user) {
    app.innerHTML = '<div class="page-title"><h1>내 상점</h1><p>내 상품과 거래 내역을 보려면 로그인해 주세요.</p></div>' +
      '<button class="btn primary" data-action="auth-login">로그인</button>';
    return;
  }
  const own = state.products.filter(p => p.sellerId === account.user.id);
  const bids = state.products.filter(p => account.activity.bidProductIds.includes(Number(p.databaseId)));
  const won = state.products.filter(p => account.activity.wonProductIds.includes(Number(p.databaseId)));
  const lists = { bids: openFirst(bids), own: openFirst(own), won: openFirst(won) };
  const nickname = account.user.nickname || (account.user.email && account.user.email.split('@')[0]) || '사용자';
  if (!myPoints.info) loadPoints();

  const bidCount = account.activity.bidProductIds.length;
  const wonCount = account.activity.wonProductIds.length;
  let summary = `등록 ${own.length}개 · 참여 경매 ${bidCount}개 · 낙찰 ${wonCount}개`;
  if (myPoints.info) {
    summary += ` · 포인트 ${money(myPoints.info.balance)}P`;
  }
  const tabs = [['bids', `참여한 경매 ${bidCount}`], ['won', `낙찰·구매 ${wonCount}`], ['own', `판매 상품 ${own.length}`]];
  const tabButtons = tabs.map(([key, label]) =>
    `<button class="chip ${ui.profileTab === key ? 'active' : ''}" data-action="profile-tab" data-tab="${key}">${label}</button>`).join('');
  const shown = lists[ui.profileTab];
  let grid = emptyState('아직 거래 내역이 없어요', '이 계정의 상품과 거래 내역이 여기에 표시돼요.');
  if (shown.length) {
    grid = shown.map(card).join('');
  }
  app.innerHTML = `<div class="page-title"><h1>내 상점</h1><p>나의 상품과 거래 내역</p></div><div class="my-head">` +
    `<span class="avatar mine">${escapeHtml(nickname.slice(0, 1))}</span><div><h2>${escapeHtml(nickname)}님의 상점</h2>` +
    `<p>${summary}</p></div><a class="btn" href="#/points">포인트 상점</a>` +
    `<a class="btn primary" href="#/sell">${icon('plus')} 상품 판매하기</a></div>` +
    `<div class="browse-tabs">${tabButtons}</div>` +
    `<section class="section"><div class="grid">${grid}</div></section>`;
}
