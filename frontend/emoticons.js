// Chat emoticons. A message stores only a short code such as [EMOTICON:win];
// each browser draws the matching picture from this table.
const EMOTICON_COLORS = { red: '#ec4146', ink: '#202126', white: '#fff', soft: '#fff1f1' };

function emoticonLine(path, color = EMOTICON_COLORS.white, width = 3.2) {
  return `<path d="${path}" fill="none" stroke="${color}" stroke-width="${width}" stroke-linecap="round" stroke-linejoin="round"/>`;
}

const emoticonEyes = (() => {
  const { white, ink } = EMOTICON_COLORS;
  const dots = `<circle cx="-13" cy="-3" r="3.6" fill="${white}"/><circle cx="13" cy="-3" r="3.6" fill="${white}"/>`;
  return {
    dot: dots,
    happy: emoticonLine('M-18-2q5-6 10 0M8-2q5-6 10 0'),
    sad: dots + emoticonLine('M-18-10l8-3M18-10l-8-3', white, 2.6),
    fierce: dots + emoticonLine('M-19-11l10 4M19-11l-10 4', white, 2.8),
    look: `<circle cx="-13" cy="-3" r="5" fill="${white}"/><circle cx="13" cy="-3" r="5" fill="${white}"/><circle cx="-11.5" cy="-4.5" r="2.2" fill="${ink}"/><circle cx="14.5" cy="-4.5" r="2.2" fill="${ink}"/>`
  };
})();

const emoticonMouths = {
  smile: emoticonLine('M-6 7q6 6 12 0'),
  open: `<path d="M-7 6h14q-1 9-7 9t-7-9z" fill="${EMOTICON_COLORS.white}"/>`,
  frown: emoticonLine('M-6 12q6-6 12 0'),
  small: `<circle cx="0" cy="9" r="2.6" fill="${EMOTICON_COLORS.white}"/>`,
  flat: emoticonLine('M-5 9h10')
};

const emoticonProps = (() => {
  const { red, ink, white, soft } = EMOTICON_COLORS;
  const heart = 'M0 15C-20 2-15-13-7-13c4 0 6 2 7 5 1-3 3-5 7-5 8 0 13 15-7 28z';
  return {
    nego: `<path d="M-15-3L-3-15h14a3 3 0 013 3v14L2 14a3 3 0 01-4 0L-15 1a3 3 0 010-4z" fill="${soft}" stroke="${ink}" stroke-width="2.4" stroke-linejoin="round"/>${emoticonLine('M-2-4q3-4 6-1c1 3-3 3-3 6', ink, 2.4)}<circle cx="1" cy="6" r="1.5" fill="${ink}"/>`,
    reserve: `<circle r="15" fill="${soft}" stroke="${ink}" stroke-width="2.4"/>${emoticonLine('M0-8V0l6 4', red, 2.8)}`,
    done: `<circle r="15" fill="${red}"/>${emoticonLine('M-7 0l5 5 9-10', white, 3.2)}`,
    thanks: `<path d="${heart}" fill="${red}"/>`,
    bid: `<g transform="rotate(-40)"><rect x="-12" y="-14" width="24" height="11" rx="2.5" fill="${soft}" stroke="${ink}" stroke-width="2.4"/>${emoticonLine('M0-3V16', ink, 3)}</g>`,
    win: `<path d="M-16 11L-18-9l10 7L0-14l8 12 10-7-2 20z" fill="${red}" stroke="${red}" stroke-width="2" stroke-linejoin="round"/><circle cx="0" cy="3" r="2.6" fill="${white}"/>`,
    lose: `<path d="${heart}" fill="${soft}" stroke="${ink}" stroke-width="2.4" stroke-linejoin="round"/>${emoticonLine('M0-8l-4 7 7 3-4 7', red, 2.4)}`,
    again: emoticonLine('M-11 3L0-8l11 11', red, 3.6) + emoticonLine('M-11 14L0 3l11 11', ink, 2.8)
  };
})();

const EMOTICONS = [
  { id: 'nego', group: '거래', label: '네고 되나요?', eyes: 'look', mouth: 'small' },
  { id: 'reserve', group: '거래', label: '예약할게요', eyes: 'dot', mouth: 'smile' },
  { id: 'done', group: '거래', label: '거래 완료', eyes: 'happy', mouth: 'open' },
  { id: 'thanks', group: '거래', label: '감사합니다', eyes: 'happy', mouth: 'smile' },
  { id: 'bid', group: '경매', label: '입찰!', eyes: 'fierce', mouth: 'flat' },
  { id: 'win', group: '경매', label: '낙찰!', eyes: 'happy', mouth: 'open' },
  { id: 'lose', group: '경매', label: '아깝다', eyes: 'sad', mouth: 'frown' },
  { id: 'again', group: '경매', label: '한 번 더', eyes: 'fierce', mouth: 'open' },
  // Unlocked by clearing the mole event once (the Java server checks this before saving the message).
  { id: 'mole-hello', group: '두더지', label: '안녕~', face: 'hello' },
  { id: 'mole-like', group: '두더지', label: '좋아요!', face: 'like' },
  { id: 'mole-thanks', group: '두더지', label: '고마워요♡', face: 'thanks' },
  { id: 'mole-sorry', group: '두더지', label: '미안해요ㅠ', face: 'sorry' },
  { id: 'mole-wow', group: '두더지', label: '헉?!', face: 'wow' },
  { id: 'mole-lol', group: '두더지', label: 'ㅋㅋㅋ', face: 'lol' }
];

const emoticonCode = emoticon => `[EMOTICON:${emoticon.id}]`;
// Only an exact, known code becomes a picture; anything else stays plain text.
const findEmoticon = text => EMOTICONS.find(emoticon => emoticonCode(emoticon) === text) || null;

// The event's mole, with a face for each emoticon.
function moleEmoticonArt(emoticon) {
  const ink = '#231711', fur = '#7a5238', muzzle = '#e9c6a3';
  const arc = (d, w = 3) => `<path d="${d}" fill="none" stroke="${ink}" stroke-width="${w}" stroke-linecap="round"/>`;
  const dots = '<circle cx="38" cy="44" r="4" fill="#231711"/><circle cx="62" cy="44" r="4" fill="#231711"/><circle cx="39.4" cy="42.6" r="1.3" fill="#fff"/><circle cx="63.4" cy="42.6" r="1.3" fill="#fff"/>';
  const happy = arc('M32 45q6-7 12 0M56 45q6-7 12 0');
  const faces = {
    hello: { eyes: happy, mouth: arc('M43 63q7 6 14 0', 2.4), extra: '<g transform="translate(84 40) rotate(20)"><ellipse rx="9" ry="11" fill="#e9c6a3"/><path d="M-5-8v-5M0-9v-6M5-8v-5" stroke="#fff" stroke-width="1.6" stroke-linecap="round"/></g>' + arc('M90 22q6 4 4 10M95 16q9 6 6 16', 2) },
    like: { eyes: dots, mouth: arc('M42 62q8 8 16 0', 2.6), extra: '<path d="M84 18l2.6 5.4 5.9.7-4.4 4 1.2 5.9-5.3-3-5.3 3 1.2-5.9-4.4-4 5.9-.7z" fill="#ffc94a"/><path d="M12 30l1.8 3.7 4 .5-3 2.8.8 4-3.6-2-3.6 2 .8-4-3-2.8 4-.5z" fill="#ffc94a"/>' },
    thanks: { eyes: happy, mouth: arc('M44 63q6 5 12 0', 2.4), extra: '<path d="M86 34c-11-7-8-16-3-16 2 0 3 1 3 3 1-2 2-3 4-3 5 0 7 9-4 16z" fill="#ec4146"/>' },
    sorry: { eyes: arc('M32 42l11 3M68 42l-11 3', 2.6) + '<circle cx="38" cy="48" r="3.2" fill="#231711"/><circle cx="62" cy="48" r="3.2" fill="#231711"/><path d="M33 52q-3 7 0 10q3-3 0-10z" fill="#6cc4f5"/><path d="M67 52q-3 7 0 10q3-3 0-10z" fill="#6cc4f5"/>', mouth: arc('M44 68q6-5 12 0', 2.4), extra: '' },
    wow: { eyes: '<circle cx="38" cy="43" r="6" fill="#fff" stroke="#231711" stroke-width="2"/><circle cx="62" cy="43" r="6" fill="#fff" stroke="#231711" stroke-width="2"/><circle cx="38" cy="43" r="2.6" fill="#231711"/><circle cx="62" cy="43" r="2.6" fill="#231711"/>', mouth: '<ellipse cx="50" cy="66" rx="4.5" ry="5.5" fill="#5b3a28"/>', extra: '<path d="M80 24q-4 7 0 10q4-3 0-10z" fill="#6cc4f5"/>' },
    lol: { eyes: arc('M32 46l6-5 6 5M56 46l6-5 6 5', 2.8), mouth: '<path d="M40 60h20q-2 12-10 12t-10-12z" fill="#5b3a28"/><path d="M44 66q6 4 12 0" fill="#f2899a"/>', extra: '' }
  }[emoticon.face];
  return `<svg class="emoticon-art" viewBox="0 0 100 118" role="img" aria-label="${emoticon.label}">`
    + `<ellipse cx="50" cy="58" rx="36" ry="34" fill="${fur}"/><path d="M45 24q5-8 10 0" fill="none" stroke="${fur}" stroke-width="3.5" stroke-linecap="round"/>`
    + '<g fill="#e9c6a3"><ellipse cx="27" cy="91" rx="11" ry="6.5"/><ellipse cx="73" cy="91" rx="11" ry="6.5"/></g><path d="M21 87v3M26 86v4M31 87v3M69 87v3M74 86v4M79 87v3" stroke="#fff" stroke-width="1.5" stroke-linecap="round"/>'
    + `<ellipse cx="50" cy="64" rx="22" ry="16" fill="${muzzle}"/>`
    + '<circle cx="28" cy="58" r="4.5" fill="#f4a3a3" opacity=".7"/><circle cx="72" cy="58" r="4.5" fill="#f4a3a3" opacity=".7"/>'
    + faces.eyes + faces.mouth
    + '<ellipse cx="50" cy="55.5" rx="7.5" ry="5.8" fill="#f2899a"/><ellipse cx="48" cy="53.8" rx="2.4" ry="1.5" fill="#fff" opacity=".6"/>'
    + faces.extra
    + `<text x="50" y="114" text-anchor="middle" font-size="12.5" font-weight="700" fill="${EMOTICON_COLORS.ink}">${emoticon.label}</text></svg>`;
}

function emoticonArt(emoticon) {
  if (emoticon.group === '두더지') return moleEmoticonArt(emoticon);
  return `<svg class="emoticon-art" viewBox="0 0 100 118" role="img" aria-label="${emoticon.label}"><path d="M41.99 14.2A40 40 0 1 0 83.63 67.56A34.8 34.8 0 0 1 41.99 14.2Z" fill="${EMOTICON_COLORS.red}"/><g transform="translate(30 64) rotate(42)">${emoticonEyes[emoticon.eyes]}${emoticonMouths[emoticon.mouth]}</g><g transform="translate(69 34)">${emoticonProps[emoticon.id]}</g><text x="50" y="112" text-anchor="middle" font-size="12.5" font-weight="700" fill="${EMOTICON_COLORS.ink}">${emoticon.label}</text></svg>`;
}

// A code this version does not know yet (sent from a newer version) still reads as an emoticon.
const isEmoticonCode = text => /^\[EMOTICON:[\w-]{1,40}\]$/.test(text);
function emoticonPreview(text) {
  const emoticon = findEmoticon(text);
  return emoticon ? `(이모티콘) ${emoticon.label}` : isEmoticonCode(text) ? '(이모티콘)' : text;
}

function emoticonTray(open) {
  // The mole group stays locked (🔒) until the account clears the mole event once.
  const unlocked = typeof moleEmoticonsUnlocked === 'function' && moleEmoticonsUnlocked();
  const groups = ['거래', '경매', '두더지'].map(group => {
    const locked = group === '두더지' && !unlocked;
    return `<div class="emoticon-group${locked ? ' locked' : ''}"><p>${group}${locked ? ' <small>🔒 두더지 이벤트를 클리어하면 열려요</small>' : ''}</p><div class="emoticon-grid">${EMOTICONS.filter(emoticon => emoticon.group === group).map(emoticon => `<button type="button" data-action="send-emoticon" data-emoticon="${emoticon.id}" aria-label="${emoticon.label} 보내기${locked ? ' (잠김)' : ''}">${emoticonArt(emoticon)}</button>`).join('')}</div></div>`;
  });
  return `<div class="emoticon-tray" id="emoticon-tray" ${open ? '' : 'hidden'}>${groups.join('')}</div>`;
}
