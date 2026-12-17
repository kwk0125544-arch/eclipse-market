// 두더지 잡기 이벤트 화면
// 바깥 코드와 이름이 겹치지 않게 함수 하나로 감싸고, window.MoleGame으로 필요한 것만 내보낸다.
(() => {
  // 단계별 설정: 제한 시간(초), 잡아야 하는 수, 두더지 나오는 간격과 보이는 시간(ms)
  const STAGE_CONFIG = Object.freeze([
    { seconds: 15, target: 10, interval: 1000, visible: 900 },
    { seconds: 15, target: 12, interval: 850, visible: 750 },
    { seconds: 15, target: 15, interval: 700, visible: 600 },
    { seconds: 15, target: 18, interval: 550, visible: 500 },
    { seconds: 15, target: 20, interval: 450, visible: 400 }
  ]);
  let root, stage = 0, score = 0, remaining = 0, mode = 'intro', active = -1, bomb = false, hit = false, checking = false;
  let refusal = '', reward = null;
  // 두더지 그림 (맞으면 어지러운 얼굴)
  const mole = hit => `<svg class="mole-art${hit ? ' dizzy' : ''}" viewBox="0 0 100 100" aria-hidden="true">`
    + '<path d="M18 104V58C18 31 32 16 50 16S82 31 82 58v46z" fill="#7a5238"/>'
    + '<path d="M45 18q5-9 10 0" fill="none" stroke="#7a5238" stroke-width="3.5" stroke-linecap="round"/>'
    + '<ellipse cx="50" cy="62" rx="21" ry="16" fill="#e9c6a3"/>'
    + '<circle cx="29" cy="55" r="4.5" fill="#f4a3a3" opacity=".7"/><circle cx="71" cy="55" r="4.5" fill="#f4a3a3" opacity=".7"/>'
    + (hit
      ? '<path d="M33 38l8 8M41 38l-8 8M59 38l8 8M67 38l-8 8" stroke="#231711" stroke-width="3.2" stroke-linecap="round"/>'
      + '<ellipse cx="50" cy="66" rx="5" ry="4.2" fill="#5b3a28"/>'
      + '<path d="M16 14l2.2 4.6 5 .6-3.7 3.4 1 5-4.5-2.5-4.5 2.5 1-5-3.7-3.4 5-.6z" fill="#ffc94a"/>'
      + '<path d="M86 10l1.8 3.7 4 .5-3 2.8.8 4-3.6-2-3.6 2 .8-4-3-2.8 4-.5z" fill="#ffc94a"/>'
      : '<circle cx="38" cy="42" r="4" fill="#231711"/><circle cx="62" cy="42" r="4" fill="#231711"/>'
      + '<circle cx="39.4" cy="40.6" r="1.3" fill="#fff"/><circle cx="63.4" cy="40.6" r="1.3" fill="#fff"/>'
      + '<path d="M43 61q7 6 14 0" fill="none" stroke="#5b3a28" stroke-width="2.2" stroke-linecap="round"/>'
      + '<rect x="46" y="64" width="8" height="6.5" rx="1.6" fill="#fff"/><path d="M50 64v6.5" stroke="#e9c6a3" stroke-width="1.2"/>')
    + '<ellipse cx="50" cy="53.5" rx="7.5" ry="5.8" fill="#f2899a"/><ellipse cx="48" cy="51.8" rx="2.4" ry="1.5" fill="#fff" opacity=".6"/>'
    + '<g fill="#e9c6a3"><ellipse cx="29" cy="88" rx="12" ry="7.5"/><ellipse cx="71" cy="88" rx="12" ry="7.5"/></g>'
    + '<g stroke="#fff" stroke-width="1.6" stroke-linecap="round"><path d="M22 83v4M27 82v5M32 83v4M68 83v4M73 82v5M78 83v4"/></g>'
    + '</svg>';
  const REWARD_POINTS = 300;
  let tick = null;
  let spawn = null;
  let hide = null;
  let flash = null;
  let sequence = 0; // 게임을 다시 시작하면 1 늘려서, 이전 게임의 타이머가 화면을 건드리지 못하게 한다.
  const find = selector => (root ? root.querySelector(selector) : null);
  // 모든 타이머 정리 (화면을 나가거나 단계가 끝날 때)
  const clearTimers = () => {
    clearTimeout(tick);
    clearTimeout(spawn);
    clearTimeout(hide);
    clearTimeout(flash);
    tick = null;
    spawn = null;
    hide = null;
    flash = null;
    sequence++;
  };
  const notice = message => {
    const el = find('.mole-notice');
    if (el) {
      el.textContent = message;
      el.hidden = false;
      flash = setTimeout(() => { if (el.isConnected) el.hidden = true; }, 900);
    }
  };
  const wonText = () => {
    if (reward && reward.unlockedEmoticons) return '첫 클리어 보상으로 두더지 이모티콘 6종이 열렸어요! 모두에게 클리어 소식이 전해졌어요.';
    if (reward && reward.points) return '포인트가 지급되었어요. 포인트로 끌어올리기권과 경매 강조 표시권을 살 수 있어요.';
    return '오늘 보상은 이미 받았어요.';
  };
  const screenButton = () => {
    if (mode === 'won') {
      if (reward && reward.unlockedEmoticons) {
        return '<div class="mole-coupon"><b>🐹 두더지 이모티콘 6종 해금</b><small>채팅의 이모티콘 버튼에서 보낼 수 있어요</small></div>' +
          '<a class="btn primary" href="#/chat">채팅에서 써 보기</a>';
      }
      const points = (reward && reward.points) || 0;
      const balance = Number((reward && reward.balance) || 0).toLocaleString('ko-KR');
      return `<div class="mole-coupon"><b>+${points}P</b><small>보유 포인트 ${balance}P</small></div>` +
        '<a class="btn primary" href="#/points">포인트 상점 가기</a>';
    }
    if (mode === 'intro') return '<button class="btn primary" data-mole="start">게임 시작</button>';
    if (mode === 'clear') return '<button class="btn primary" data-mole="next">다음 단계 도전</button>';
    return '';
  };
  // 지금 상태(mode)에 맞게 게임 화면을 다시 그린다.
  // 구멍 하나: 지금 올라온 구멍이면 두더지나 폭탄을 보여 준다.
  const hole = i => {
    if (i !== active) {
      return `<button type="button" class="mole-hole" data-hole="${i}" aria-label="빈 구멍"></button>`;
    }
    let label = '두더지';
    let content = `<span class="mole-pit">${mole(hit)}</span>`;
    if (bomb) {
      label = '폭탄';
      content = '💣';
    }
    return `<button type="button" class="mole-hole up${hit ? ' hit' : ''}" data-hole="${i}" aria-label="${label}">${content}</button>`;
  };
  const view = () => {
    if (!root || !root.isConnected) return;
    const config = STAGE_CONFIG[stage];
    if (mode !== 'playing') {
      const screens = {
        intro: [mole(false), '5단계 두더지 잡고<br>두더지 이모티콘 받자!',
          `처음 클리어하면 두더지 이모티콘 6종을 무료로, 그다음부터는 클리어할 때마다 ${REWARD_POINTS}포인트를 줘요. ` +
          '한국 시간 기준 하루 한 번 참여할 수 있고, 시작하면 오늘의 참여권을 사용합니다.'],
        blocked: [mole(false), '오늘은 이미 참여했어요', '내일 다시 도전해 주세요.'],
        checking: ['⏳', '기록 확인 중…', '서버에서 이번 단계 기록을 확인하고 있어요.'],
        clear: ['🎉', `Stage ${stage + 1} 클리어!`, '다음 단계는 두더지가 더 빠르게 등장해요.'],
        over: [mole(true), `Stage ${stage + 1} 실패`, '오늘의 도전이 끝났어요. 내일 다시 만나요!'],
        refused: [mole(true), '기록이 인정되지 않았어요', refusal],
        won: ['🏆', '5단계 모두 클리어!', wonText()]
      };
      const [icon, title, text] = screens[mode] || screens.intro;
      const action = screenButton();
      const safeText = text.replace(/[&<>]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' })[c]);
      root.innerHTML = `<section class="mole-panel mole-center"><span class="mole-icon">${icon}</span>` +
        `<p class="mole-eyebrow">ECLIPSE MARKET EVENT</p><h1>${title}</h1><p>${safeText}</p>${action}` +
        '<div class="mole-notice" role="status" hidden></div></section>';
      return;
    }
    const holes = Array.from({ length: 9 }, (_, i) => hole(i)).join('');
    root.innerHTML = `<section class="mole-panel"><div class="mole-hud"><span>STAGE <b>${stage + 1}/5</b></span>` +
      `<span>잡은 수 <b>${score}/${config.target}</b></span><span>남은 시간 <b class="mole-time">${remaining}초</b></span></div>` +
      `<div class="mole-progress"><span style="width:${remaining / config.seconds * 100}%"></span></div>` +
      '<p class="mole-help">두더지를 클릭하거나 터치하세요. 💣 폭탄은 피하세요!</p>' +
      `<div class="mole-board" aria-label="두더지 구멍 9개">${holes}</div>` +
      '<div class="mole-notice" role="status" hidden></div></section>';
  };
  const endStage = async success => {
    clearTimers();
    active = -1;
    if (!success) {
      mode = 'over';
      view();
      return;
    }
    mode = 'checking';
    view();
    const token = sequence;
    try {
      // 단계를 깼다고 서버에 알린다. 너무 빨리 깨면 서버가 거절한다.
      const response = await fetch(`/api/event/mole/stage/${stage + 1}/clear`, { method: 'POST' });
      const result = await response.json().catch(() => ({}));
      if (token !== sequence || !root) return;
      if (!response.ok) {
        refusal = result.error || '결과를 저장하지 못했어요.';
        mode = 'refused';
        view();
        return;
      }
      if (stage === 4) {
        reward = result;
        mode = 'won';
        view();
        const detail = { stages: 5, unlockedEmoticons: result.unlockedEmoticons, points: result.points, balance: result.balance };
        window.dispatchEvent(new CustomEvent('mole:complete', { detail: detail }));
      } else {
        mode = 'clear';
        view();
      }
    } catch (e) {
      if (token !== sequence || !root) return;
      refusal = '서버에 연결할 수 없어요.';
      mode = 'refused';
      view();
    }
  };
  // 두더지를 빈 구멍 중 하나에 띄운다. (같은 구멍에 연속으로 안 나오게)
  const showMole = token => {
    if (token !== sequence || mode !== 'playing') return;
    const previous = active;
    let next = Math.floor(Math.random() * 8);
    if (next >= previous) next++;
    active = next;
    bomb = stage >= 2 && Math.random() < .13; // 3단계부터 가끔 폭탄 두더지 (잡으면 -2점)
    hit = false;
    view();
    hide = setTimeout(() => {
      if (token !== sequence || mode !== 'playing') return;
      active = -1;
      view();
    }, STAGE_CONFIG[stage].visible);
    spawn = setTimeout(() => showMole(token), STAGE_CONFIG[stage].interval);
  };
  const start = nextStage => {
    clearTimers();
    stage = nextStage;
    score = 0;
    remaining = STAGE_CONFIG[stage].seconds;
    active = -1;
    mode = 'playing';
    view();
    const token = sequence;
    showMole(token);
    tick = setInterval(() => {
      if (token !== sequence || mode !== 'playing') return;
      remaining--;
      if (remaining <= 0) {
        endStage(false);
        return;
      }
      const time = find('.mole-time');
      const bar = find('.mole-progress span');
      if (time) time.textContent = `${remaining}초`;
      if (bar) bar.style.width = `${remaining / STAGE_CONFIG[stage].seconds * 100}%`;
    }, 1000);
  };
  // 게임 화면 클릭 처리 (시작 버튼, 다음 단계 버튼, 두더지 구멍)
  const click = async event => {
    const button = event.target.closest('[data-mole]');
    const action = button ? button.dataset.mole : undefined;
    if (action === 'start') {
      if (typeof requireLogin === 'function' && !requireLogin('두더지 이벤트에 참여하려면 먼저 로그인해 주세요.')) return;
      if (checking) return;
      checking = true;
      try {
        const response = await fetch('/api/event/mole/start', { method: 'POST' });
        if (response.status === 401) {
          if (typeof requireLogin === 'function') requireLogin('다시 로그인해 주세요.');
          return;
        }
        if (response.status === 409) {
          mode = 'blocked';
          view();
          return;
        }
        if (!response.ok) return notice('참여 상태를 확인할 수 없어요. 잠시 후 다시 시도해 주세요.');
        start(0);
      } catch (e) {
        notice('서버에 연결할 수 없어요.');
      } finally {
        checking = false;
      }
      return;
    }
    if (action === 'next') {
      if (checking) return;
      checking = true;
      try {
        const response = await fetch(`/api/event/mole/stage/${stage + 2}/start`, { method: 'POST' });
        const result = await response.json().catch(() => ({}));
        if (!response.ok) {
          refusal = result.error || '다음 단계를 시작하지 못했어요.';
          mode = 'refused';
          view();
          return;
        }
        start(stage + 1);
      } catch (e) {
        notice('서버에 연결할 수 없어요.');
      } finally {
        checking = false;
      }
      return;
    }
    const hole = event.target.closest('[data-hole]');
    if (!hole || mode !== 'playing' || Number(hole.dataset.hole) !== active || hit) return;
    hit = true;
    if (bomb) {
      score = Math.max(0, score - 2);
      notice('-2 💣');
    } else {
      score++;
      notice('+1!');
    }
    if (score >= STAGE_CONFIG[stage].target) return endStage(true);
    view();
    notice(bomb ? '-2 💣' : '+1!');
  };
  // main.js의 render()가 이벤트 화면을 열 때 mount, 다른 화면으로 갈 때 cleanup을 부른다.
  window.MoleGame = {
    STAGE_CONFIG,
    mount(container) {
      if (root === container && container.querySelector('.mole-panel')) return;
      clearTimers();
      root = container;
      refusal = '';
      reward = null;
      stage = 0;
      mode = 'intro';
      root.addEventListener('click', click);
      view();
      fetch('/api/event/mole/status').then(async response => {
        if (response.ok && (await response.json()).playedToday && root === container && mode === 'intro') {
          mode = 'blocked';
          view();
        }
      }).catch(() => {});
    },
    cleanup() {
      clearTimers();
      if (root) root.removeEventListener('click', click);
      root = null;
    }
  };
})();
