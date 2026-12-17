// 앱팩마블 — 게임 규칙 엔진 (브라우저 · Cloudflare Worker 공용 ES 모듈)
// 이 파일이 유일한 원본이다. 사이트 배포용 js/rules.js 는 tools/sync_rules.py 로 복사한다.
// 모든 금액 단위는 '만원'(정수).

export const START_CASH = 1000;
export const SALARY = 200;        // 월급날 통과·도착
export const JAIL_FINE = 50;      // 야근지옥 보석금
export const JAIL_TURNS = 3;      // 야근지옥 기본 휴식 턴
export const SELL_RATE = 0.8;     // 매각 환급률 (자산가치 기준)
export const BUYOUT_MULT = 1.5;   // 인수 가격 = 자산가치 × 1.5
export const MAX_PLAYERS = 4;
export const SPEED_TURNS = 15;
export const THREE_COLOR_GOAL = 3;
export const TILE_COUNT = 32;

// ── 8색 상권 그룹 ──────────────────────────────────────────
export const GROUP_ORDER = ['pink', 'amber', 'red', 'blue', 'teal', 'lime', 'violet', 'brown'];
export const GROUPS = {
  pink:   { name: '성수·홍대',   color: '#FF4D8D' },
  amber:  { name: '을지로·종로', color: '#F59E0B' },
  red:    { name: '명동·잠실',   color: '#E5484D' },
  blue:   { name: '강남·판교',   color: '#3B82F6' },
  teal:   { name: '해운대·서면', color: '#0D9488' },
  lime:   { name: '동성로·둔산', color: '#65A30D' },
  violet: { name: '제주',        color: '#9333EA' },
  brown:  { name: '전주·경주',   color: '#8B5E34' },
};

// ── 9×9 테두리 32칸 (진행 순서: 월급날 → 하단 → 오른쪽 → 위 → 왼쪽 → 월급날) ──
export const TILES = [
  // 하단 0~8
  { i: 0,  kind: 'corner', variant: 'start',    emoji: '💰', name: '월급날',   sub: '출발' },
  { i: 1,  kind: 'prop',   name: '성수동', g: 'pink',  price: 280 },
  { i: 2,  kind: 'prop',   name: '홍대',   g: 'pink',  price: 240 },
  { i: 3,  kind: 'prop',   name: '연남동', g: 'pink',  price: 200 },
  { i: 4,  kind: 'card',   emoji: '🎁', name: '복지 카드' },
  { i: 5,  kind: 'prop',   name: '경리단', g: 'amber', price: 220 },
  { i: 6,  kind: 'prop',   name: '을지로', g: 'amber', price: 190 },
  { i: 7,  kind: 'prop',   name: '종로',   g: 'amber', price: 180 },
  { i: 8,  kind: 'corner', variant: 'overtime', emoji: '🌙', name: '야근지옥', sub: '3턴휴식' },
  // 오른쪽 9~16
  { i: 9,  kind: 'prop',   name: '명동',   g: 'red',   price: 260 },
  { i: 10, kind: 'prop',   name: '여의도', g: 'red',   price: 350 },
  { i: 11, kind: 'prop',   name: '잠실',   g: 'red',   price: 320 },
  { i: 12, kind: 'tax',    emoji: '🧾', name: '세금 납부' },
  { i: 13, kind: 'prop',   name: '애월',   g: 'violet', price: 270 },
  { i: 14, kind: 'prop',   name: '중문',   g: 'violet', price: 230 },
  { i: 15, kind: 'card',   emoji: '🎁', name: '복지 카드' },
  { i: 16, kind: 'corner', variant: 'dinner', emoji: '🍖', name: '회식비', sub: '적립' },
  // 위쪽 17~24
  { i: 17, kind: 'prop',   name: '강남',   g: 'blue',  price: 400 },
  { i: 18, kind: 'prop',   name: '테헤란', g: 'blue',  price: 360 },
  { i: 19, kind: 'prop',   name: '판교',   g: 'blue',  price: 340 },
  { i: 20, kind: 'card',   emoji: '🎁', name: '복지 카드' },
  { i: 21, kind: 'prop',   name: '해운대', g: 'teal',  price: 300 },
  { i: 22, kind: 'prop',   name: '광안리', g: 'teal',  price: 250 },
  { i: 23, kind: 'prop',   name: '서면',   g: 'teal',  price: 210 },
  { i: 24, kind: 'corner', variant: 'train', emoji: '🚄', name: '고속열차', sub: '워프' },
  // 왼쪽 25~31
  { i: 25, kind: 'prop',   name: '동성로', g: 'lime',  price: 150 },
  { i: 26, kind: 'prop',   name: '충장로', g: 'lime',  price: 130 },
  { i: 27, kind: 'prop',   name: '둔산동', g: 'lime',  price: 140 },
  { i: 28, kind: 'tax',    emoji: '🧾', name: '세금 납부' },
  { i: 29, kind: 'prop',   name: '전주',   g: 'brown', price: 160 },
  { i: 30, kind: 'prop',   name: '황리단', g: 'brown', price: 170 },
  { i: 31, kind: 'card',   emoji: '🎁', name: '복지 카드' },
];

if (TILES.length !== TILE_COUNT) throw new Error('TILES length');

export const GROUP_TILES = {};
for (const g of GROUP_ORDER) GROUP_TILES[g] = TILES.filter((t) => t.g === g).map((t) => t.i);

export const LEVEL_NAMES = ['', '팝업 매대', '직영 매장', '본사 타워'];
export const TOLL_RATE = [0, 0.20, 0.32, 0.50];
export const VALUE_MULT = [0, 1.0, 1.5, 2.0];
export const BUILD_MULT = [0, 0.5, 0.5, 1.0]; // 1단계 매입 0.5P, 2단계 0.5P, 3단계 1.0P

export const MODES = {
  classic: { id: 'classic', name: '클래식 오리지널', short: '클래식 오리지널', desc: '끝까지 남는 1인 승리', icon: '🏙️' },
  speed15: { id: 'speed15', name: '15턴 스피드전', short: '15턴 스피드전', desc: '15턴 뒤 총자산 1위 승리', icon: '⚡' },
  three:   { id: 'three',   name: '3색 독점 승리', short: '3색 독점 승리', desc: '파산 또는 3색 독점 즉시 승리', icon: '🎯' },
};

export const AVATARS = ['🦊', '🐶', '🐱', '🐻', '🐰', '🐼', '🦁', '🐸', '🐯', '🐨', '🐵', '🐷', '🐹', '🐺', '🦄', '🐥'];
export const PLAYER_COLORS = ['#FF7A1A', '#2F6FED', '#16A34A', '#8B5CF6'];
export const REACTIONS = ['👍', '😂', '😱', '🔥', '🎉', '😭'];

export const AI_TYPES = {
  aggressive: { id: 'aggressive', name: '공격형', reserve: 80,  buyout: 0.9, build: 0.75 },
  balanced:   { id: 'balanced',   name: '안정형', reserve: 220, buyout: 0.65, build: 0.7 },
  collector:  { id: 'collector',  name: '수집가', reserve: 150, buyout: 0.8, build: 0.9 },
};

// ── 복지 카드 덱 (16장) ─────────────────────────────────────
export const CARDS = [
  { id: 'c01', icon: '💰', title: '복지 포인트 적립',   text: '회사 복지 포인트가 들어왔습니다. +100만', fx: { cash: 100 } },
  { id: 'c02', icon: '🎁', title: '성과급 지급',         text: '분기 성과급이 지급됩니다. +200만', fx: { cash: 200 } },
  { id: 'c03', icon: '☕', title: '간식비 지원',         text: '팀 간식비가 지원됩니다. +50만', fx: { cash: 50 } },
  { id: 'c04', icon: '🧾', title: '세금 환급',           text: '연말정산 환급금이 들어옵니다. +80만', fx: { cash: 80 } },
  { id: 'c05', icon: '🖥️', title: '장비 교체',           text: '모니터를 새로 바꿨습니다. -60만', fx: { cash: -60 } },
  { id: 'c06', icon: '📦', title: '소모품 구매',         text: '사무실 소모품을 샀습니다. -40만', fx: { cash: -40 } },
  { id: 'c07', icon: '🎫', title: '야근 면제권',         text: '야근지옥에서 한 번 탈출할 수 있는 면제권을 받았습니다.', fx: { release: 1 } },
  { id: 'c08', icon: '🎟️', title: '통행료 면제권',       text: '다음에 내는 통행료 한 번을 면제합니다.', fx: { skip: 1 } },
  { id: 'c09', icon: '🌙', title: '야근 특근 배정',       text: '갑자기 특근이 잡혔습니다. 야근지옥으로 이동합니다.', fx: { jail: true } },
  { id: 'c10', icon: '💵', title: '월급 조기 지급',       text: '월급날로 이동해 월급을 받습니다.', fx: { gotoStart: true } },
  { id: 'c11', icon: '🤝', title: '복지 기금 배분',       text: '다른 참가자 모두에게서 50만씩 받습니다.', fx: { collectEach: 50 } },
  { id: 'c12', icon: '🍻', title: '회식비 보태기',       text: '다른 참가자 모두에게 20만씩 냅니다.', fx: { payEach: 20 } },
  { id: 'c13', icon: '🍖', title: '회식비 적립',         text: '회식비 적립금에 100만이 쌓입니다.', fx: { pot: 100 } },
  { id: 'c14', icon: '📈', title: '매출 보너스',         text: '이번 달 매출이 좋았습니다. +120만', fx: { cash: 120 } },
  { id: 'c15', icon: '🚕', title: '출장 교통비',         text: '출장 교통비가 나갑니다. -30만', fx: { cash: -30 } },
  { id: 'c16', icon: '🎊', title: '창립기념 복지',       text: '창립기념 복지 포인트가 지급됩니다. +60만', fx: { cash: 60 } },
];
export const CARD_BY_ID = Object.fromEntries(CARDS.map((c) => [c.id, c]));

// ── 금액 · 계산 ─────────────────────────────────────────────
export function costOf(tileIdx, toLevel) {
  const t = TILES[tileIdx];
  return Math.round(t.price * BUILD_MULT[toLevel]);
}
export function valueOf(tileIdx, level) {
  return Math.round(TILES[tileIdx].price * VALUE_MULT[level]);
}
export function tollOf(tileIdx, level, monopoly) {
  return Math.round(TILES[tileIdx].price * TOLL_RATE[level] * (monopoly ? 2 : 1));
}
export function sellValue(tileIdx, level) {
  return Math.round(valueOf(tileIdx, level) * SELL_RATE);
}
export function buyoutCost(tileIdx, level) {
  return Math.round(valueOf(tileIdx, level) * BUYOUT_MULT);
}
export function won(n) {
  return '₩' + Math.abs(Math.round(n)).toLocaleString('ko-KR') + '만';
}

// ── 조회 ───────────────────────────────────────────────────
export function findPlayer(state, id) {
  return state.players.find((p) => p.id === id) || null;
}
export function tileOwner(state, tileIdx) {
  for (const p of state.players) {
    if (p.props && Object.prototype.hasOwnProperty.call(p.props, tileIdx)) return p;
  }
  return null;
}
export function ownsGroup(state, player, g) {
  if (!player || !player.props) return false;
  const tiles = GROUP_TILES[g];
  return tiles.every((i) => Object.prototype.hasOwnProperty.call(player.props, i));
}
export function groupOwner(state, g) {
  for (const p of state.players) {
    if (!p.bankrupt && ownsGroup(state, p, g)) return p;
  }
  return null;
}
export function groupOwnedCount(state, g) {
  let n = 0;
  for (const p of state.players) for (const i of GROUP_TILES[g]) if (p.props && Object.prototype.hasOwnProperty.call(p.props, i)) n++;
  return n;
}
export function monopolyCount(state, player) {
  let n = 0;
  for (const g of GROUP_ORDER) if (ownsGroup(state, player, g)) n++;
  return n;
}
export function assetValue(player) {
  let v = 0;
  for (const k of Object.keys(player.props || {})) v += valueOf(Number(k), player.props[k]);
  return v;
}
export function totalAssets(state, player) {
  return player.cash + assetValue(player);
}
export function propCount(player) {
  return Object.keys(player.props || {}).length;
}
export function rankedPlayers(state) {
  return state.players.slice().sort((a, b) => {
    if (a.bankrupt !== b.bankrupt) return a.bankrupt ? 1 : -1;
    const d = totalAssets(state, b) - totalAssets(state, a);
    if (d !== 0) return d;
    return b.cash - a.cash;
  });
}
export function activePlayers(state) {
  return state.players.filter((p) => !p.bankrupt);
}
export function currentPlayer(state) {
  return state.players[state.turn] || null;
}

// ── 상태 생성 ───────────────────────────────────────────────
function shuffle(arr) {
  const a = arr.slice();
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    const t = a[i]; a[i] = a[j]; a[j] = t;
  }
  return a;
}

export function createGame(mode, players) {
  if (!MODES[mode]) throw new Error('mode');
  if (!Array.isArray(players) || players.length < 2 || players.length > MAX_PLAYERS) throw new Error('players');
  const state = {
    v: 1,
    mode,
    status: 'playing',
    turn: 0,
    turnCount: 1,
    dice: null,
    lastDouble: false,
    doublesStreak: 0,
    phase: 'idle',
    pending: null,
    currentCard: null,
    players: players.map((p, i) => ({
      id: String(p.id),
      name: String(p.name || '플레이어').slice(0, 12),
      avatar: p.avatar || AVATARS[i % AVATARS.length],
      seat: i,
      color: PLAYER_COLORS[i % PLAYER_COLORS.length],
      isAI: !!p.isAI,
      aiType: p.isAI ? (p.aiType || ['aggressive', 'balanced', 'collector'][i % 3]) : null,
      cash: START_CASH,
      pos: 0,
      jail: 0,
      releaseCards: 0,
      skipToll: 0,
      props: {},
      bankrupt: false,
      connected: true,
    })),
    deck: shuffle(CARDS.map((c) => c.id)),
    discard: [],
    dinnerPot: 0,
    log: [],
    chat: [],
    winnerId: null,
    endReason: '',
    ranking: null,
    createdAt: Date.now(),
    updatedAt: Date.now(),
  };
  addLog(state, '🎲', '', `${MODES[mode].name} 시작 · 참가 ${state.players.length}명 · 각자 ${won(START_CASH)}`);
  return state;
}

// ── 로그 ────────────────────────────────────────────────────
export function addLog(state, em, who, text, amt = null) {
  state.log.push({ em, who: who || '', text: text || '', amt: amt === null || amt === undefined ? null : amt, ts: Date.now() });
  if (state.log.length > 60) state.log.splice(0, state.log.length - 60);
}

// ── 내부 흐름 ───────────────────────────────────────────────
function sendToJail(state, p) {
  p.pos = 8;
  p.jail = JAIL_TURNS;
  p.doublesStreak = 0;
  state.doublesStreak = 0;
  state.lastDouble = false;
}

function moveBy(state, p, steps) {
  for (let s = 0; s < steps; s++) {
    p.pos = (p.pos + 1) % TILE_COUNT;
    if (p.pos === 0) {
      p.cash += SALARY;
      addLog(state, '💰', p.name, '월급날 통과 — 월급 지급', SALARY);
    }
  }
}

function afterResolve(state) {
  if (state.status !== 'playing') return;
  const p = currentPlayer(state);
  state.pending = null;
  state.currentCard = null;
  if (!p || p.bankrupt) { finishTurn(state); return; }
  if (state.lastDouble && p.jail <= 0) {
    state.phase = 'idle';
    addLog(state, '🎲', p.name, '더블! 한 번 더 굴립니다');
  } else {
    state.phase = 'end';
  }
}

function enterDebt(state, p, amount, creditor, reason) {
  state.phase = 'debt';
  state.pending = { playerId: p.id, amount, creditor, reason: reason || '납부', tile: state.pending && state.pending.tile !== undefined ? state.pending.tile : p.pos };
  addLog(state, '⚠️', p.name, `${reason || '납부'} ${won(amount)} — 현금 부족, 매각하거나 파산을 선택하세요`);
}

function finishTurn(state) {
  if (state.status !== 'playing') return;
  if (state.mode === 'speed15' && state.turnCount >= SPEED_TURNS) {
    endByAssets(state);
    return;
  }
  const n = state.players.length;
  let idx = state.turn;
  let found = false;
  for (let k = 0; k < n; k++) {
    idx = (idx + 1) % n;
    if (!state.players[idx].bankrupt) { found = true; break; }
  }
  if (!found) return;
  state.turn = idx;
  state.turnCount++;
  state.doublesStreak = 0;
  state.lastDouble = false;
  state.currentCard = null;
  state.pending = null;
  state.phase = 'idle';
  const np = state.players[idx];
  if (np.jail > 0) addLog(state, '🌙', np.name, `야근지옥 (남은 휴식 ${np.jail}턴)`);
}

function endByAssets(state) {
  const ranked = rankedPlayers(state);
  const best = ranked[0];
  finishGame(state, best ? best.id : null, '15턴 종료 · 총자산 1위');
}

function finishGame(state, winnerId, reason) {
  if (state.status === 'finished') return;
  state.status = 'finished';
  state.phase = 'over';
  state.winnerId = winnerId || null;
  state.endReason = reason || '';
  state.pending = null;
  state.currentCard = null;
  const ranked = rankedPlayers(state);
  state.ranking = ranked.map((p, i) => ({
    rank: i + 1,
    id: p.id,
    name: p.name,
    avatar: p.avatar,
    color: p.color,
    cash: p.cash,
    assets: totalAssets(state, p),
    props: propCount(p),
    bankrupt: p.bankrupt,
    isAI: !!p.isAI,
  }));
  const w = state.players.find((p) => p.id === winnerId);
  if (w) addLog(state, '🏆', w.name, `승리! (${reason})`);
  else addLog(state, '🏁', '', `게임 종료 (${reason})`);
}

function checkThreeColor(state, p) {
  if (state.status !== 'playing' || state.mode !== 'three' || !p) return false;
  if (monopolyCount(state, p) >= THREE_COLOR_GOAL) {
    finishGame(state, p.id, '3색 독점 달성');
    return true;
  }
  return false;
}

function checkLastStanding(state) {
  const alive = activePlayers(state);
  if (alive.length <= 1) {
    finishGame(state, alive[0] ? alive[0].id : null, '최후의 1인');
    return true;
  }
  return false;
}

function declareBankrupt(state, p, creditor) {
  p.bankrupt = true;
  let c = null;
  if (creditor !== 'bank' && creditor !== 'pot') {
    c = findPlayer(state, creditor);
  }
  if (c && !c.bankrupt) {
    c.cash += p.cash;
    for (const k of Object.keys(p.props)) c.props[k] = p.props[k];
    addLog(state, '💥', p.name, `${c.name}에게 전 재산을 넘기고 파산`, -p.cash);
  } else {
    if (creditor === 'pot') state.dinnerPot += p.cash;
    addLog(state, '💥', p.name, '파산', -p.cash);
  }
  p.cash = 0;
  p.props = {};
  p.releaseCards = 0;
  p.skipToll = 0;
  p.jail = 0;
  if (checkLastStanding(state)) return;
  if (c && checkThreeColor(state, c)) return;
}

function resolveLanding(state, p) {
  const t = TILES[p.pos];
  if (t.kind === 'corner') {
    if (t.variant === 'overtime') {
      sendToJail(state, p);
      addLog(state, '🌙', p.name, '야근지옥에 갇혔습니다 (3턴 휴식)');
      afterResolve(state);
    } else if (t.variant === 'dinner') {
      const pot = state.dinnerPot;
      if (pot > 0) {
        p.cash += pot;
        state.dinnerPot = 0;
        addLog(state, '🍖', p.name, `회식비 적립금 수령`, pot);
      } else {
        addLog(state, '🍖', p.name, '회식비 적립금이 비어 있습니다');
      }
      afterResolve(state);
    } else if (t.variant === 'train') {
      state.phase = 'warp';
      state.pending = { playerId: p.id, tile: p.pos };
      addLog(state, '🚄', p.name, '고속열차 — 이동할 칸을 선택하세요');
    } else {
      // start: moveBy()가 도착 시 월급을 이미 지급
      afterResolve(state);
    }
    return;
  }
  if (t.kind === 'card') { drawCard(state, p); return; }
  if (t.kind === 'tax') {
    const tax = Math.max(50, Math.round((p.cash * 0.10) / 10) * 10);
    addLog(state, '🧾', p.name, '세금 납부', -tax);
    if (p.cash >= tax) {
      p.cash -= tax;
      state.dinnerPot += tax;
      addLog(state, '🍖', '', `회식비 적립금 ${won(state.dinnerPot)}`);
      afterResolve(state);
    } else {
      enterDebt(state, p, tax, 'pot', '세금 납부');
    }
    return;
  }
  if (t.kind === 'prop') {
    const owner = tileOwner(state, p.pos);
    if (!owner) {
      const cost = costOf(p.pos, 1);
      if (p.cash >= cost) {
        state.phase = 'buy';
        state.pending = { playerId: p.id, tile: p.pos, cost };
      } else {
        addLog(state, '💸', p.name, `${t.name} — 현금 부족으로 매입 불가`);
        afterResolve(state);
      }
    } else if (owner.id === p.id) {
      afterResolve(state);
    } else {
      const lv = owner.props[p.pos];
      const mono = ownsGroup(state, owner, t.g);
      const toll = tollOf(p.pos, lv, mono);
      state.phase = 'toll';
      state.pending = { playerId: p.id, tile: p.pos, ownerId: owner.id, toll };
    }
  }
}

function drawCard(state, p) {
  if (state.deck.length === 0) {
    state.deck = shuffle(state.discard);
    state.discard = [];
  }
  const id = state.deck.shift();
  state.discard.push(id);
  const card = CARD_BY_ID[id];
  state.currentCard = { id: card.id, icon: card.icon, title: card.title, text: card.text };
  state.phase = 'card';
  state.pending = { playerId: p.id, tile: p.pos };
  const fx = card.fx || {};
  if (fx.cash > 0) {
    p.cash += fx.cash;
    addLog(state, card.icon, p.name, `복지 카드 · ${card.title}`, fx.cash);
  } else if (fx.cash < 0) {
    const pay = Math.min(p.cash, -fx.cash);
    p.cash -= pay;
    addLog(state, card.icon, p.name, `복지 카드 · ${card.title}`, -pay);
  }
  if (fx.release) {
    p.releaseCards += fx.release;
    addLog(state, card.icon, p.name, `복지 카드 · ${card.title} (야근 면제권 ${p.releaseCards}장)`);
  }
  if (fx.skip) {
    p.skipToll += fx.skip;
    addLog(state, card.icon, p.name, `복지 카드 · ${card.title} (통행료 면제권 ${p.skipToll}장)`);
  }
  if (fx.jail) {
    sendToJail(state, p);
    addLog(state, card.icon, p.name, `복지 카드 · ${card.title} → 야근지옥`);
  }
  if (fx.gotoStart) {
    p.pos = 0;
    p.cash += SALARY;
    addLog(state, '💰', p.name, `복지 카드 · ${card.title} → 월급날`, SALARY);
  }
  if (fx.collectEach) {
    let total = 0;
    for (const o of state.players) {
      if (o.id === p.id || o.bankrupt) continue;
      const amt = Math.min(o.cash, fx.collectEach);
      o.cash -= amt; p.cash += amt; total += amt;
    }
    addLog(state, card.icon, p.name, `복지 카드 · ${card.title} (합계)`, total);
  }
  if (fx.payEach) {
    let total = 0;
    for (const o of state.players) {
      if (o.id === p.id || o.bankrupt) continue;
      const amt = Math.min(p.cash, fx.payEach);
      if (amt <= 0) break;
      p.cash -= amt; o.cash += amt; total += amt;
    }
    addLog(state, card.icon, p.name, `복지 카드 · ${card.title} (합계)`, -total);
  }
  if (fx.pot) {
    state.dinnerPot += fx.pot;
    addLog(state, card.icon, '', `회식비 적립금 ${won(state.dinnerPot)}`);
  }
}

// ── 플레이어 행동 ───────────────────────────────────────────
function fail(error) { return { ok: false, error }; }
function done() { return { ok: true }; }

export function applyAction(state, actorId, action) {
  if (!state || !action || typeof action.type !== 'string') return fail('잘못된 요청입니다');
  if (state.status !== 'playing') return fail('게임이 이미 끝났습니다');
  const p = currentPlayer(state);
  if (!p) return fail('현재 차례가 없습니다');
  if (p.id !== String(actorId)) return fail('내 차례가 아닙니다');
  if (!p.bankrupt) { /* ok */ }
  const phase = state.phase;

  switch (action.type) {
    case 'roll': {
      if (phase !== 'idle') return fail('지금은 주사위를 굴릴 수 없습니다');
      const a = 1 + Math.floor(Math.random() * 6);
      const b = 1 + Math.floor(Math.random() * 6);
      state.dice = [a, b];
      if (p.jail > 0) {
        if (a === b) {
          p.jail = 0;
          state.doublesStreak = 0;
          state.lastDouble = false;
          addLog(state, '🎲', p.name, `더블 ${a}+${b}로 야근지옥 탈출! ${a + b}칸 이동`);
          moveBy(state, p, a + b);
          resolveLanding(state, p);
        } else {
          p.jail--;
          state.lastDouble = false;
          state.doublesStreak = 0;
          addLog(state, '🌙', p.name, `야근지옥 더블 실패 (${a}+${b}) · 남은 휴식 ${p.jail}턴`);
          if (p.jail <= 0) addLog(state, '🌅', p.name, '야근지옥에서 풀려났습니다');
          finishTurn(state);
        }
        return done();
      }
      if (a === b) { state.doublesStreak++; state.lastDouble = true; }
      else { state.doublesStreak = 0; state.lastDouble = false; }
      if (state.doublesStreak >= 3) {
        addLog(state, '🌙', p.name, '3연속 더블! 욕심이 화를 부릅니다 — 야근지옥으로 이동');
        sendToJail(state, p);
        state.phase = 'end';
        state.pending = null;
        return done();
      }
      addLog(state, '🎲', p.name, `주사위 ${a}+${b}=${a + b} → ${a + b}칸 이동`);
      moveBy(state, p, a + b);
      resolveLanding(state, p);
      return done();
    }

    case 'jail_pay': {
      if (phase !== 'idle' || p.jail <= 0) return fail('지금은 보석금을 낼 수 없습니다');
      if (p.cash < JAIL_FINE) return fail('현금이 부족합니다');
      p.cash -= JAIL_FINE;
      p.jail = 0;
      addLog(state, '💰', p.name, '보석금 납부 — 야근지옥 탈출', -JAIL_FINE);
      return done();
    }
    case 'jail_card': {
      if (phase !== 'idle' || p.jail <= 0) return fail('지금은 면제권을 쓸 수 없습니다');
      if (p.releaseCards <= 0) return fail('야근 면제권이 없습니다');
      p.releaseCards--;
      p.jail = 0;
      addLog(state, '🎫', p.name, '야근 면제권 사용 — 야근지옥 탈출');
      return done();
    }

    case 'buy': {
      if (phase !== 'buy' || !state.pending || state.pending.playerId !== p.id) return fail('지금은 매입할 수 없습니다');
      const tile = state.pending.tile;
      const cost = costOf(tile, 1);
      if (p.cash < cost) return fail('현금이 부족합니다');
      p.cash -= cost;
      p.props[tile] = 1;
      addLog(state, '🏪', p.name, `${TILES[tile].name} 팝업 매대 오픈`, -cost);
      if (!checkThreeColor(state, p)) afterResolve(state);
      return done();
    }
    case 'pass': {
      if (phase !== 'buy' || !state.pending || state.pending.playerId !== p.id) return fail('지금은 넘길 수 없습니다');
      addLog(state, '➡️', p.name, `${TILES[state.pending.tile].name} 매입을 넘김`);
      afterResolve(state);
      return done();
    }

    case 'use_skip': {
      if (phase !== 'toll' || !state.pending || state.pending.playerId !== p.id) return fail('지금은 면제권을 쓸 수 없습니다');
      if (p.skipToll <= 0) return fail('통행료 면제권이 없습니다');
      p.skipToll--;
      addLog(state, '🎟️', p.name, `${TILES[state.pending.tile].name} 통행료 면제권 사용`);
      afterResolve(state);
      return done();
    }
    case 'pay_toll': {
      if (phase !== 'toll' || !state.pending || state.pending.playerId !== p.id) return fail('지금은 통행료를 낼 수 없습니다');
      const tile = state.pending.tile;
      const owner = tileOwner(state, tile);
      if (!owner || owner.id === p.id) { afterResolve(state); return done(); }
      const lv = owner.props[tile];
      const toll = tollOf(tile, lv, ownsGroup(state, owner, TILES[tile].g));
      if (p.cash >= toll) {
        p.cash -= toll;
        owner.cash += toll;
        addLog(state, '💸', p.name, `${owner.name}에게 통행료 지급 (${TILES[tile].name})`, -toll);
        afterResolve(state);
      } else {
        state.pending = { playerId: p.id, tile, ownerId: owner.id, toll };
        enterDebt(state, p, toll, owner.id, '통행료');
      }
      return done();
    }
    case 'buyout': {
      if (phase !== 'toll' || !state.pending || state.pending.playerId !== p.id) return fail('지금은 인수할 수 없습니다');
      const tile = state.pending.tile;
      const owner = tileOwner(state, tile);
      if (!owner || owner.id === p.id) return fail('인수할 상권이 없습니다');
      const lv = owner.props[tile];
      const cost = buyoutCost(tile, lv);
      if (p.cash < cost) return fail('현금이 부족합니다');
      p.cash -= cost;
      owner.cash += cost;
      p.props[tile] = lv;
      delete owner.props[tile];
      addLog(state, '🤝', p.name, `${owner.name}의 ${TILES[tile].name} 인수`, -cost);
      if (!checkThreeColor(state, p)) afterResolve(state);
      return done();
    }

    case 'warp': {
      if (phase !== 'warp' || !state.pending || state.pending.playerId !== p.id) return fail('지금은 이동할 수 없습니다');
      const tile = Number(action.tile);
      if (!Number.isInteger(tile) || tile < 0 || tile >= TILE_COUNT || tile === p.pos) return fail('이동할 수 없는 칸입니다');
      p.pos = tile;
      addLog(state, '🚄', p.name, `고속열차 워프 → ${TILES[tile].name}`);
      if (tile === 0) { p.cash += SALARY; addLog(state, '💰', p.name, '월급날 도착 — 월급 지급', SALARY); }
      resolveLanding(state, p);
      return done();
    }

    case 'card_ok': {
      if (phase !== 'card') return fail('지금은 카드를 닫을 수 없습니다');
      afterResolve(state);
      return done();
    }

    case 'build': {
      if (phase !== 'idle' && phase !== 'end') return fail('지금은 건설할 수 없습니다');
      const tile = Number(action.tile);
      const lv = p.props[tile];
      if (!lv) return fail('내 상권이 아닙니다');
      if (lv >= 3) return fail('이미 3단계입니다');
      const cost = costOf(tile, lv + 1);
      if (p.cash < cost) return fail('현금이 부족합니다');
      p.cash -= cost;
      p.props[tile] = lv + 1;
      addLog(state, '🏗️', p.name, `${TILES[tile].name} ${LEVEL_NAMES[lv + 1]} 건설`, -cost);
      return done();
    }

    case 'sell': {
      if (phase !== 'idle' && phase !== 'end' && phase !== 'debt') return fail('지금은 매각할 수 없습니다');
      const tile = Number(action.tile);
      const lv = p.props[tile];
      if (!lv) return fail('내 상권이 아닙니다');
      const price = sellValue(tile, lv);
      delete p.props[tile];
      p.cash += price;
      addLog(state, '🏷️', p.name, `${TILES[tile].name} 매각`, price);
      return done();
    }

    case 'debt_pay': {
      if (phase !== 'debt' || !state.pending || state.pending.playerId !== p.id) return fail('지금은 납부할 수 없습니다');
      const { amount, creditor, reason } = state.pending;
      if (p.cash < amount) return fail('현금이 아직 부족합니다');
      p.cash -= amount;
      if (creditor === 'pot') {
        state.dinnerPot += amount;
        addLog(state, '🍖', '', `회식비 적립금 ${won(state.dinnerPot)}`);
      } else if (creditor !== 'bank') {
        const c = findPlayer(state, creditor);
        if (c) c.cash += amount;
      }
      addLog(state, '💸', p.name, `${reason} 납부 완료`, -amount);
      afterResolve(state);
      return done();
    }
    case 'bankrupt': {
      if (phase !== 'debt' || !state.pending || state.pending.playerId !== p.id) return fail('지금은 파산할 수 없습니다');
      const { creditor } = state.pending;
      declareBankrupt(state, p, creditor);
      if (state.status === 'playing') finishTurn(state);
      return done();
    }

    case 'end_turn': {
      if (phase !== 'end') return fail('지금은 턴을 넘길 수 없습니다');
      finishTurn(state);
      return done();
    }

    default:
      return fail('알 수 없는 요청입니다');
  }
}

// ── AI ─────────────────────────────────────────────────────
export function aiChooseAction(state, player) {
  if (!state || state.status !== 'playing' || !player || !player.isAI) return null;
  const cur = currentPlayer(state);
  if (!cur || cur.id !== player.id) return null;
  const cfg = AI_TYPES[player.aiType] || AI_TYPES.balanced;
  const phase = state.phase;

  if (phase === 'idle') {
    if (player.jail > 0) {
      if (player.releaseCards > 0) return { type: 'jail_card' };
      if (player.cash > JAIL_FINE + 350) return { type: 'jail_pay' };
      return { type: 'roll' };
    }
    return { type: 'roll' };
  }
  if (phase === 'buy') {
    const tile = state.pending.tile;
    const cost = costOf(tile, 1);
    const t = TILES[tile];
    if (player.cash < cost) return { type: 'pass' };
    const after = player.cash - cost;
    let want = after >= cfg.reserve;
    // 같은 그룹을 이미 갖고 있으면 적극 매입
    const gTiles = GROUP_TILES[t.g];
    const mine = gTiles.filter((i) => player.props[i]).length;
    const unowned = gTiles.filter((i) => !tileOwner(state, i)).length;
    if (unowned <= 1 && mine >= 1) want = after >= Math.min(cfg.reserve, 60); // 그룹 완성 기회
    if (!want && after >= 50 && mine >= 1) want = true;
    if (!want && after >= 0 && t.price >= 340 && cfg.id === 'aggressive' && after >= 40) want = true;
    return want ? { type: 'buy' } : { type: 'pass' };
  }
  if (phase === 'toll') {
    const tile = state.pending.tile;
    const owner = tileOwner(state, tile);
    const lv = owner ? owner.props[tile] : 1;
    const cost = buyoutCost(tile, lv);
    const t = TILES[tile];
    if (player.skipToll > 0 && player.cash < state.pending.toll + 100) return { type: 'use_skip' };
    if (player.skipToll > 0 && player.cash < state.pending.toll) return { type: 'use_skip' };
    let worth = false;
    const gTiles = GROUP_TILES[t.g];
    const mine = gTiles.filter((i) => player.props[i]).length;
    if (player.cash - cost >= cfg.reserve * 0.6) {
      if (mine >= 1 && gTiles.length - mine <= 2) worth = true;
      if (state.mode === 'three' && monopolyCount(state, player) >= 1 && mine >= 1) worth = true;
      if (cfg.id === 'aggressive' && t.price >= 250 && player.cash - cost >= cfg.reserve) worth = true;
    }
    if (player.cash < state.pending.toll) {
      // 통행료를 못 내면 인수할 수 있을 때만 인수
      return player.cash >= cost ? { type: 'buyout' } : { type: 'pay_toll' };
    }
    if (worth && player.cash >= cost) return { type: 'buyout' };
    return { type: 'pay_toll' };
  }
  if (phase === 'warp') {
    // 가장 이득인 칸 선택: 상대 상권·세금은 피하고, 미소유 상권(특히 그룹 완성)·회식비·월급날 선호
    let best = 1, bestScore = -1e9;
    for (const t of TILES) {
      if (t.i === player.pos) continue;
      let s = 0;
      if (t.kind === 'prop') {
        const owner = tileOwner(state, t.i);
        if (!owner) {
          const cost = costOf(t.i, 1);
          if (player.cash >= cost) {
            s += 20 + (player.cash - cost) / 50;
            const gTiles = GROUP_TILES[t.g];
            const mine = gTiles.filter((i) => player.props[i]).length;
            const free = gTiles.filter((i) => !tileOwner(state, i)).length;
            if (mine >= 1 && free === 1) s += 120;
            if (mine >= 1 && free === 2) s += 40;
          } else s -= 40;
        } else if (owner.id === player.id) {
          s += 5;
        } else {
          const lv = owner.props[t.i];
          const toll = tollOf(t.i, lv, ownsGroup(state, owner, t.g));
          s -= toll / 4 + 30;
        }
      } else if (t.kind === 'corner') {
        if (t.variant === 'dinner') s += state.dinnerPot / 3 + 10;
        else if (t.variant === 'start') s += 45;
        else if (t.variant === 'overtime') s -= 300;
        else if (t.variant === 'train') s -= 50;
      } else if (t.kind === 'card') {
        s += 15;
      } else if (t.kind === 'tax') {
        s -= Math.max(50, player.cash * 0.1) / 3 + 20;
      }
      if (s > bestScore) { bestScore = s; best = t.i; }
    }
    return { type: 'warp', tile: best };
  }
  if (phase === 'card') return { type: 'card_ok' };
  if (phase === 'debt') {
    const amount = state.pending.amount;
    if (player.cash >= amount) return { type: 'debt_pay' };
    // 가장 싼 상권부터 매각
    const owned = Object.keys(player.props).map(Number).sort((a, b) => sellValue(a, player.props[a]) - sellValue(b, player.props[b]));
    for (const tile of owned) {
      if (player.cash >= amount) break;
      return { type: 'sell', tile };
    }
    return { type: 'bankrupt' };
  }
  if (phase === 'end') {
    // 남는 현금으로 건설 (그룹 독점·고단계 우선)
    const owned = Object.keys(player.props).map(Number).filter((i) => player.props[i] < 3);
    let pick = null, pickScore = -1;
    for (const tile of owned) {
      const lv = player.props[tile];
      const cost = costOf(tile, lv + 1);
      if (player.cash - cost < cfg.reserve * cfg.build) continue;
      let score = (lv + 1) * 10 + (ownsGroup(state, player, TILES[tile].g) ? 50 : 0) + TILES[tile].price / 100;
      if (score > pickScore) { pickScore = score; pick = tile; }
    }
    if (pick !== null) return { type: 'build', tile: pick };
    return { type: 'end_turn' };
  }
  return null;
}

// ── 요약 (방 목록용) ────────────────────────────────────────
export function roomSummary(room) {
  return {
    code: room.code,
    title: room.title,
    mode: room.mode,
    visibility: room.visibility,
    status: room.status,
    count: room.players.length,
    capacity: MAX_PLAYERS,
    hostName: (room.players.find((p) => p.id === room.hostId) || {}).name || '',
    avatars: room.players.map((p) => p.avatar).slice(0, 4),
    connected: room.players.filter((p) => p.connected).length,
    createdAt: room.createdAt,
    updatedAt: room.updatedAt || room.createdAt,
  };
}
