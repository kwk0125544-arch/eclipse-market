/* Event mini-game. Rewards shown here are demo codes until a coupon API exists. */
(() => {
  const STAGE_CONFIG = Object.freeze([
    { seconds: 15, target: 10, interval: 1000, visible: 900 },
    { seconds: 15, target: 12, interval: 850, visible: 750 },
    { seconds: 15, target: 15, interval: 700, visible: 600 },
    { seconds: 15, target: 18, interval: 550, visible: 500 },
    { seconds: 15, target: 20, interval: 450, visible: 400 }
  ]);
  let root, stage = 0, score = 0, remaining = 0, mode = 'intro', active = -1, bomb = false, hit = false, checking = false;
  let tick, spawn, hide, flash, sequence = 0;
  const clearTimers = () => { [tick, spawn, hide, flash].forEach(clearTimeout); tick = spawn = hide = flash = null; sequence++; };
  const notice = message => { const el = root?.querySelector('.mole-notice'); if (el) { el.textContent = message; el.hidden = false; flash = setTimeout(() => { if (el.isConnected) el.hidden = true; }, 900); } };
  const view = () => {
    if (!root?.isConnected) return;
    const config = STAGE_CONFIG[stage];
    if (mode !== 'playing') {
      const intro = mode === 'intro', won = mode === 'won', cleared = mode === 'clear', blocked = mode === 'blocked';
      root.innerHTML = `<section class="mole-panel mole-center"><span class="mole-icon">${won ? '🎟️' : cleared ? '🎉' : mode === 'over' ? '😵' : '🐹'}</span><p class="mole-eyebrow">ECLIPSE MARKET EVENT</p><h1>${intro ? '5단계 두더지 잡고<br>3,000원 쿠폰 받자!' : blocked ? '오늘은 이미 참여했어요' : won ? '5단계 모두 클리어!' : cleared ? `Stage ${stage + 1} 클리어!` : `Stage ${stage + 1} 실패`}</h1><p>${intro ? '한국 시간 기준 하루 한 번 참여할 수 있어요. 시작하면 오늘의 참여권을 사용합니다.' : blocked ? '내일 다시 도전해 주세요.' : won ? '대단해요! 아래는 이벤트 데모 쿠폰입니다.' : cleared ? '다음 단계는 두더지가 더 빠르게 등장해요.' : '오늘의 도전이 끝났어요. 내일 다시 만나요!'}</p>${won ? '<div class="mole-coupon"><b>3,000원 할인 쿠폰</b><code>ECLIPSE-MOLE-3000</code><small>데모 코드 · 실제 결제에는 적용되지 않습니다</small></div><button class="btn primary" data-mole="copy">코드 복사</button>' : intro || cleared ? `<button class="btn primary" data-mole="${intro ? 'start' : 'next'}">${intro ? '게임 시작' : '다음 단계 도전'}</button>` : ''}<div class="mole-notice" role="status" hidden></div></section>`;
      return;
    }
    root.innerHTML = `<section class="mole-panel"><div class="mole-hud"><span>STAGE <b>${stage + 1}/5</b></span><span>잡은 수 <b>${score}/${config.target}</b></span><span>남은 시간 <b class="mole-time">${remaining}초</b></span></div><div class="mole-progress"><span style="width:${remaining / config.seconds * 100}%"></span></div><p class="mole-help">두더지를 클릭하거나 터치하세요. 💣 폭탄은 피하세요!</p><div class="mole-board" aria-label="두더지 구멍 9개">${Array.from({length:9}, (_,i) => `<button type="button" class="mole-hole${i===active ? ' up' : ''}${i===active && hit ? ' hit' : ''}" data-hole="${i}" aria-label="${i===active ? bomb ? '폭탄' : '두더지' : '빈 구멍'}">${i===active ? bomb ? '💣' : hit ? '😵' : '🐹' : ''}</button>`).join('')}</div><div class="mole-notice" role="status" hidden></div></section>`;
  };
  const endStage = success => { clearTimers(); active = -1; mode = success ? stage === 4 ? 'won' : 'clear' : 'over'; view(); if (mode === 'won') window.dispatchEvent(new CustomEvent('mole:complete', { detail: { stages: 5, couponCode: 'ECLIPSE-MOLE-3000', demo: true } })); };
  const showMole = token => {
    if (token !== sequence || mode !== 'playing') return;
    const previous = active;
    let next = Math.floor(Math.random() * 8); if (next >= previous) next++;
    active = next; bomb = stage >= 2 && Math.random() < .13; hit = false; view();
    hide = setTimeout(() => { if (token !== sequence || mode !== 'playing') return; active = -1; view(); }, STAGE_CONFIG[stage].visible);
    spawn = setTimeout(() => showMole(token), STAGE_CONFIG[stage].interval);
  };
  const start = nextStage => {
    clearTimers(); stage = nextStage; score = 0; remaining = STAGE_CONFIG[stage].seconds; active = -1; mode = 'playing'; view();
    const token = sequence; showMole(token);
    tick = setInterval(() => { if (token !== sequence || mode !== 'playing') return; remaining--; if (remaining <= 0) endStage(false); else { const time = root?.querySelector('.mole-time'); const bar = root?.querySelector('.mole-progress span'); if (time) time.textContent = `${remaining}초`; if (bar) bar.style.width = `${remaining / STAGE_CONFIG[stage].seconds * 100}%`; } }, 1000);
  };
  const click = async event => {
    const action = event.target.closest('[data-mole]')?.dataset.mole;
    if (action === 'start') {
      if (checking) return;
      checking = true;
      try {
        const response = await fetch('/api/event/mole/start', { method: 'POST' });
        if (response.status === 401) return notice('로그인 후 참여해 주세요.');
        if (response.status === 409) { mode = 'blocked'; view(); return; }
        if (!response.ok) return notice('참여 상태를 확인할 수 없어요. 잠시 후 다시 시도해 주세요.');
        start(0);
      } catch { notice('서버에 연결할 수 없어요.'); }
      finally { checking = false; }
      return;
    }
    if (action === 'next') return start(stage + 1);
    if (action === 'copy') { try { await navigator.clipboard.writeText('ECLIPSE-MOLE-3000'); notice('복사되었습니다'); } catch { notice('복사할 수 없어요'); } return; }
    const hole = event.target.closest('[data-hole]');
    if (!hole || mode !== 'playing' || Number(hole.dataset.hole) !== active || hit) return;
    hit = true;
    if (bomb) { score = Math.max(0, score - 2); notice('-2 💣'); } else { score++; notice('+1!'); }
    if (score >= STAGE_CONFIG[stage].target) return endStage(true);
    view(); notice(bomb ? '-2 💣' : '+1!');
  };
  window.MoleGame = {
    STAGE_CONFIG,
    mount(container) { clearTimers(); root = container; stage = 0; mode = 'intro'; root.addEventListener('click', click); view(); fetch('/api/event/mole/status').then(async response => { if (response.ok && (await response.json()).playedToday && root === container && mode === 'intro') { mode = 'blocked'; view(); } }).catch(() => {}); },
    cleanup() { clearTimers(); root?.removeEventListener('click', click); root = null; }
  };
})();
