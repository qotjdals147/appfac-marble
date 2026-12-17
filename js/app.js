// 앱팩마블 — 프론트엔드 앱 (로비 · 대기실 · 게임 보드 · 온라인 실시간)
import {
  TILES, GROUPS, GROUP_ORDER, GROUP_TILES, MODES, AVATARS, PLAYER_COLORS, REACTIONS,
  LEVEL_NAMES, TOLL_RATE, START_CASH, SALARY, JAIL_FINE, JAIL_TURNS, SPEED_TURNS, THREE_COLOR_GOAL, MAX_PLAYERS, TILE_COUNT,
  LOAN_MIN, LOAN_MAX, LOAN_DEFAULT, LOAN_TURNS, CARDS, SKIP_RATE, SKIP_CARDS, POT_RATE,
  TOLL_BOOST_CARDS, BOOST_KINDS,
  costOf, valueOf, tollOf, tollFor, boostOf, investCostOf, sellValue, sellBuildingValue, won,
  findPlayer, tileOwner, ownsTile, ownsGroup, groupOwner, groupOwnedCount, monopolyCount, totalAssets, propCount, rankedPlayers, currentPlayer,
  createGame, applyAction, aiChooseAction,
} from './rules.js';

// ── 설정 ─────────────────────────────────────────────────
const API = (() => {
  const q = new URLSearchParams(location.search).get('api');
  if (q) return q.replace(/\/+$/, '');
  if (location.protocol === 'file:') return 'http://127.0.0.1:8787';
  if (/^(localhost|127\.0\.0\.1|\[::1\])$/.test(location.hostname)) return `http://${location.hostname}:8787`;
  return 'https://appfac-marble-rt.simhyeonu8.workers.dev';
})();
const WS_BASE = API.replace(/^http/, 'ws');
const FAST = new URLSearchParams(location.search).has('fast');
const PROFILE_KEY = 'appfac_marble_profile_v1';

const AI_PRESETS = [
  { name: '지우', avatar: '🐶', aiType: 'aggressive' },
  { name: '도윤', avatar: '🐱', aiType: 'balanced' },
  { name: '서연', avatar: '🐻', aiType: 'collector' },
];

// ── 작은 도구 ─────────────────────────────────────────────
const $ = (sel, root = document) => root.querySelector(sel);
const $$ = (sel, root = document) => Array.from(root.querySelectorAll(sel));
function esc(s) {
  return String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}
function toast(msg, ms = 2200) {
  const root = $('#toastRoot');
  const el = document.createElement('div');
  el.className = 'toast';
  el.textContent = msg;
  root.appendChild(el);
  setTimeout(() => { el.style.opacity = '0'; el.style.transition = 'opacity .25s'; setTimeout(() => el.remove(), 300); }, ms);
}
async function copyText(text) {
  try {
    if (navigator.clipboard && window.isSecureContext) { await navigator.clipboard.writeText(text); return true; }
  } catch (e) { /* fallback */ }
  try {
    const ta = document.createElement('textarea');
    ta.value = text; ta.style.position = 'fixed'; ta.style.opacity = '0';
    document.body.appendChild(ta); ta.focus(); ta.select();
    const ok = document.execCommand('copy'); ta.remove(); return ok;
  } catch (e) { return false; }
}
function newPid() {
  return 'p_' + Math.random().toString(36).slice(2, 10) + Date.now().toString(36).slice(-4);
}

// ── 앱 상태 ──────────────────────────────────────────────
const S = {
  profile: null,
  draftName: '',
  draftAvatar: AVATARS[0],
  view: 'lobby',
  create: { vis: 'public', lock: 'pin', pin: '', mode: 'classic' },
  lobbyRooms: [],
  lobbyWS: null,
  lobbyRetry: null,
  online: { ws: null, code: null, room: null, joined: false, gotRoom: false, leaving: false, retry: null, attempts: 0 },
  local: { state: null, mode: null, gameMode: null, players: null, timer: null },
  setup: { code: null, avatar: AVATARS[0] },
  lastDecisionKey: '',
  lastQrUrl: '',
  pendingPassword: null,
  boostPick: null,   // 통행료 인상 쿠폰 사용 — 보드에서 내 상권 칸을 고르는 모드 { kind }
  autoEnd: { key: '', doneKey: '', timer: null },
  serverSkew: 0,
};

function loadProfile() {
  try {
    const p = JSON.parse(localStorage.getItem(PROFILE_KEY) || 'null');
    if (p && p.pid && p.name && AVATARS.includes(p.avatar)) return p;
  } catch (e) { /* ignore */ }
  return null;
}
function persistProfile(p) {
  try { localStorage.setItem(PROFILE_KEY, JSON.stringify(p)); } catch (e) { /* ignore */ }
}
// 프로필을 확정한다(없으면 자동 저장). 이름이 비어 있으면 '플레이어'.
function resolveProfile(requireName = false) {
  const typed = (S.draftName || '').trim().slice(0, 12);
  if (requireName && !typed) return null;
  const name = typed || (S.profile && S.profile.name) || '플레이어';
  const avatar = AVATARS.includes(S.draftAvatar) ? S.draftAvatar : AVATARS[0];
  if (S.profile && S.profile.name === name && S.profile.avatar === avatar) return S.profile;
  const p = { pid: (S.profile && S.profile.pid) || newPid(), name, avatar };
  S.profile = p; persistProfile(p);
  return p;
}
function meProfile() {
  if (S.profile) return S.profile;
  return resolveProfile(false);
}

// ═════════════════════════════════════════════════════════
//  화면 전환
// ═════════════════════════════════════════════════════════
function showView(name) {
  S.view = name;
  for (const v of ['lobby', 'setup', 'room', 'game']) {
    const el = document.getElementById('view-' + v);
    if (el) el.classList.toggle('hidden', v !== name);
  }
  if (name === 'lobby') connectLobbyWS(); else disconnectLobbyWS();
}

function goLobby() {
  clearTimeout(S.local.timer); S.local.timer = null;
  resetAnim();
  S.local.state = null; S.local.mode = null; S.local.players = null;
  closeModal(); $('#decisionRoot').innerHTML = ''; S.lastDecisionKey = '';
  const sb = document.getElementById('specBar'); if (sb) sb.classList.add('hidden');
  try { history.replaceState(null, '', location.pathname); } catch (e) { /* ignore */ }
  renderLobbyStatic();
  showView('lobby');
  fetchRooms();
}

// ═════════════════════════════════════════════════════════
//  로비
// ═════════════════════════════════════════════════════════
function renderAvatarGrids() {
  const mk = (selected) => AVATARS.map((a) => `<button type="button" class="ava ${a === selected ? 'on' : ''}" data-avatar="${a}" aria-label="아바타 ${a}" aria-pressed="${a === selected}">${a}</button>`).join('');
  const g1 = $('#avatarGrid'); if (g1) g1.innerHTML = mk(S.draftAvatar);
  const g2 = $('#avatarGrid2'); if (g2) g2.innerHTML = mk(S.setup.avatar);
}

function renderLobbyStatic() {
  if (S.profile) {
    S.draftName = S.profile.name; S.draftAvatar = S.profile.avatar;
  }
  const nick = $('#nickInput'); if (nick && !nick.dataset.touched) nick.value = S.draftName || '';
  renderAvatarGrids();
  syncCreateUI();
}

function syncCreateUI() {
  const c = S.create;
  $('#visPublic').classList.toggle('active', c.vis === 'public');
  $('#visPrivate').classList.toggle('active', c.vis === 'private');
  $('#lockOpts').classList.toggle('hidden', c.vis !== 'private');
  $('#optPin').classList.toggle('active', c.lock === 'pin');
  $('#optPin').setAttribute('aria-checked', String(c.lock === 'pin'));
  $('#optInvite').classList.toggle('active', c.lock === 'invite');
  $('#optInvite').setAttribute('aria-checked', String(c.lock === 'invite'));
  $('#pinInput').disabled = !(c.vis === 'private' && c.lock === 'pin');
  if ($('#pinInput').value !== c.pin) $('#pinInput').value = c.pin;
  $$('#modeCards .mode').forEach((b) => {
    const on = b.dataset.mode === c.mode;
    b.classList.toggle('active', on);
    b.setAttribute('aria-checked', String(on));
  });
  const visTxt = c.vis === 'public' ? '공개방' : (c.lock === 'pin' ? '비밀번호 방' : '초대 전용');
  $('#setPreview').textContent = `${visTxt} · ${MODES[c.mode].short}`;
}

// ── 로비 WS: 열린 공개방 실시간 목록 ──────────────────────
function connectLobbyWS() {
  if (S.lobbyWS && (S.lobbyWS.readyState === 0 || S.lobbyWS.readyState === 1)) return;
  try {
    const ws = new WebSocket(`${WS_BASE}/api/lobby`);
    S.lobbyWS = ws;
    ws.onopen = () => { if (S.lobbyWS === ws) { ws.send(JSON.stringify({ t: 'ping' })); } };
    ws.onmessage = (e) => {
      let m; try { m = JSON.parse(e.data); } catch (err) { return; }
      if (m.t === 'rooms') { S.lobbyRooms = Array.isArray(m.rooms) ? m.rooms : []; renderRooms(); }
    };
    ws.onclose = () => {
      if (S.lobbyWS !== ws) return;
      S.lobbyWS = null;
      if (S.view === 'lobby') {
        clearTimeout(S.lobbyRetry);
        S.lobbyRetry = setTimeout(() => { if (S.view === 'lobby') connectLobbyWS(); }, 2500);
      }
    };
    ws.onerror = () => { /* onclose 가 처리 */ };
  } catch (e) { /* ignore */ }
}
function disconnectLobbyWS() {
  clearTimeout(S.lobbyRetry);
  if (S.lobbyWS) { const ws = S.lobbyWS; S.lobbyWS = null; try { ws.close(); } catch (e) { /* ignore */ } }
}
async function fetchRooms() {
  try {
    const res = await fetch(`${API}/api/rooms`, { cache: 'no-store' });
    const data = await res.json();
    if (data && data.ok) { S.lobbyRooms = data.rooms || []; renderRooms(); }
  } catch (e) { /* ignore */ }
}

function renderRooms() {
  const list = $('#roomsList'); if (!list) return;
  const rooms = S.lobbyRooms || [];
  $('#roomsCount').textContent = String(rooms.length);
  $('#roomsEmpty').classList.toggle('hidden', rooms.length > 0);
  list.innerHTML = rooms.map((r, idx) => {
    const mode = MODES[r.mode] || MODES.classic;
    const waiting = r.status === 'waiting';
    const playing = r.status === 'playing';
    const st = waiting ? '대기 중' : (playing ? '관전 가능' : '종료');
    const lock = r.visibility === 'password' ? '<span class="lock-chip">🔒 비밀방</span>' : '';
    const avas = (r.avatars || []).join(' ');
    const icon = mode.icon || '🎲';
    const label = waiting ? '입장' : (playing ? '👀 관전' : '종료');
    const canEnter = waiting || playing;
    return `<li class="room" data-code="${esc(r.code)}">
      <div class="room-ic c${(idx % 4) + 1}">${icon}</div>
      <div class="room-info">
        <div class="room-name"><span class="rn-title">${esc(r.title)}</span>${lock}</div>
        <div class="room-meta">${esc(mode.short)} · ${r.count}/${r.capacity}명 · ${st}${avas ? ' · ' + esc(avas) : ''}</div>
      </div>
      <button class="enter ${waiting ? '' : 'playing'}" type="button" data-enter="${esc(r.code)}" ${canEnter ? '' : 'disabled'}>${label}</button>
    </li>`;
  }).join('');
}

async function onEnterRoom(code) {
  const r = (S.lobbyRooms || []).find((x) => x.code === code);
  if (!r) return;
  if (r.status === 'finished') { toast('이미 끝난 방이에요.'); return; }
  if (r.visibility === 'password') { openPinModal(code); return; }
  const p = resolveProfile(false);
  S.lastDecisionKey = '';
  connectRoom(code, { fromLink: false, profile: p });
}

function openPinModal(code) {
  const html = `<div class="modal-overlay" data-ui="bg"><div class="modal narrow">
    <div class="m-top"><span class="m-kicker">🔒 비밀번호 방</span><button class="m-close" type="button" data-ui="close">✕</button></div>
    <div class="m-title">비밀번호 4자리를 입력해 주세요</div>
    <p class="m-desc" id="pinErr">방장이 정한 숫자 4자리예요.</p>
    <div class="m-field"><input class="pin4" id="pinModalInput" type="text" inputmode="numeric" maxlength="4" placeholder="••••" autocomplete="off" aria-label="비밀번호 4자리"></div>
    <div class="m-actions"><button class="m-btn primary" type="button" id="pinModalGo">입장하기</button></div>
  </div></div>`;
  $('#modalRoot').innerHTML = html;
  const input = $('#pinModalInput'); input.focus();
  const go = () => {
    const pw = input.value.replace(/\D/g, '');
    if (pw.length !== 4) { $('#pinErr').textContent = '숫자 4자리를 입력해 주세요.'; return; }
    closeModal();
    const p = resolveProfile(false);
    connectRoom(code, { fromLink: false, password: pw, profile: p });
  };
  $('#pinModalGo').addEventListener('click', go);
  input.addEventListener('keydown', (e) => { if (e.key === 'Enter') go(); });
  input.addEventListener('input', () => { input.value = input.value.replace(/\D/g, '').slice(0, 4); });
}

// ── 방 만들기 ─────────────────────────────────────────────
async function onCreateRoom() {
  if (!S.draftName.trim()) {
    S.draftName = S.profile ? S.profile.name : '플레이어';
    $('#nickInput').value = S.draftName;
  }
  const p = resolveProfile(false);
  const c = S.create;
  let visibility = 'public', password = '';
  if (c.vis === 'private') {
    if (c.lock === 'pin') {
      const pin = ($('#pinInput').value || '').replace(/\D/g, '');
      if (pin.length !== 4) { toast('비밀번호 4자리를 입력해 주세요.'); $('#pinInput').focus(); return; }
      visibility = 'password'; password = pin;
    } else {
      visibility = 'invite';
    }
  }
  const title = ($('#roomTitle').value || '').trim().slice(0, 24) || `${p.name}의 한판`;
  const btn = $('#btnCreateRoom');
  btn.disabled = true;
  try {
    const res = await fetch(`${API}/api/create`, {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ title, mode: c.mode, visibility, password }),
    });
    const data = await res.json();
    if (!data || !data.ok) { toast(data && data.message ? data.message : '방을 만들지 못했어요. 잠시 후 다시 시도해 주세요.'); return; }
    S.lastDecisionKey = '';
    connectRoom(data.code, { fromLink: true, profile: p });
  } catch (e) {
    toast('서버에 연결할 수 없어요. 네트워크를 확인해 주세요.');
  } finally {
    btn.disabled = false;
  }
}

// ═════════════════════════════════════════════════════════
//  온라인 방 연결
// ═════════════════════════════════════════════════════════
function closeRoomWS() {
  clearTimeout(S.online.retry);
  if (S.online.ws) { const ws = S.online.ws; S.online.ws = null; try { ws.close(); } catch (e) { /* ignore */ } }
}

function connectRoom(code, opts = {}) {
  closeRoomWS();
  const o = S.online;
  o.code = code; o.joined = false; o.gotRoom = false; o.leaving = false; o.attempts = (opts.reconnect ? (o.attempts || 0) + 1 : 0);
  if (!opts.reconnect) o.room = null;
  const prof = opts.profile || meProfile();
  let ws;
  try { ws = new WebSocket(`${WS_BASE}/api/room?code=${encodeURIComponent(code)}`); } catch (e) { toast('서버에 연결할 수 없어요.'); return; }
  o.ws = ws;
  const joinPayload = () => {
    const p = opts.profile || meProfile();
    try { ws.send(JSON.stringify({ t: 'join', pid: p.pid, name: p.name, avatar: p.avatar, password: opts.password || '', fromLink: opts.fromLink !== false })); } catch (e) { /* ignore */ }
  };
  ws.onopen = () => { if (o.ws === ws) joinPayload(); };
  ws.onmessage = (e) => {
    if (o.ws !== ws) return;
    let m; try { m = JSON.parse(e.data); } catch (err) { return; }
    if (m.t === 'room') {
      o.room = m.room; o.gotRoom = true; o.attempts = 0;
      if (m.room && m.room.now) S.serverSkew = Date.now() - m.room.now;
      dbg('msg room', m.room && m.room.status, m.room && m.room.game && m.room.game.phase, 'seq=' + (m.room && m.room.game && m.room.game.rollSeq));
      renderOnline();
    } else if (m.t === 'joined') {
      o.joined = true;
    } else if (m.t === 'error') {
      handleRoomError(m);
    } else if (m.t === 'toast') {
      toast(m.message || '할 수 없는 동작이에요.');
    } else if (m.t === 'closed') {
      toast(m.message || '방이 정리되었어요.');
      leaveRoomToLobby(true);
    }
  };
  ws.onclose = () => {
    if (o.ws !== ws) return;
    o.ws = null;
    if (o.leaving || !o.code) return;
    if (!o.gotRoom && !o.joined) {
      // 연결 자체가 실패(방 없음·네트워크)
      if (o.attempts < 1 && S.view === 'room') {
        o.retry = setTimeout(() => { if (S.view === 'room' || S.view === 'game') connectRoom(code, { ...opts, reconnect: true }); }, 900);
      } else if (S.view === 'room') {
        toast('방에 연결하지 못했어요.');
        leaveRoomToLobby(true);
      }
      return;
    }
    if (S.view === 'room' || S.view === 'game') {
      o.retry = setTimeout(() => {
        if (o.code === code && (S.view === 'room' || S.view === 'game')) connectRoom(code, { ...opts, reconnect: true });
      }, 1500);
    }
  };
  ws.onerror = () => { /* onclose 처리 */ };
}

function handleRoomError(m) {
  const code = m.code;
  if (code === 'bad_password') {
    const roomCode = S.online.code;
    closeRoomWS(); S.online.code = null;
    openPinModal(roomCode);
    setTimeout(() => { const err = $('#pinErr'); if (err) err.textContent = '비밀번호가 맞지 않아요. 다시 입력해 주세요.'; }, 60);
    return;
  }
  toast(m.message || '입장할 수 없어요.');
  if (code === 'started' || code === 'full' || code === 'no_room' || code === 'kicked') {
    if (S.view !== 'lobby') leaveRoomToLobby(true);
  }
}

function leaveRoomToLobby(silent) {
  S.online.leaving = true;
  closeRoomWS();
  S.online.code = null; S.online.room = null; S.online.joined = false; S.online.gotRoom = false;
  goLobby();
}

const DBG = location.search.includes('dbg=1');
function playSfx(name) { try { if (window.MB_Sound) window.MB_Sound.play(name); } catch (e) { /* ignore */ } }
function dbg(...a) {
  if (!DBG) return;
  window.__dbg = window.__dbg || [];
  window.__dbg.push(Math.round(performance.now()) + ' ' + a.join(' '));
  if (window.__dbg.length > 400) window.__dbg.shift();
}

function renderOnline() {
  const room = S.online.room; if (!room) return;
  if (room.status === 'waiting') {
    const meP = S.profile && S.profile.pid;
    const inRoom = meP && room.players.some((x) => x.id === meP);
    const inSpec = meP && (room.spectators || []).some((x) => x.id === meP);
    if (S.view === 'game' && meP && !inRoom && !inSpec) {
      // 잠수(AI 대행)로 강제 퇴장된 사람은 다음 판 대기실에 남지 못하고 로비로 나간다
      toast('잠수(AI 대행)로 강제 퇴장되어 로비로 이동했어요.');
      leaveRoomToLobby(true);
      return;
    }
    // 게임이 끝난 뒤 "다시 하기" 로 대기실에 돌아온 경우 결과 모달을 치운다
    if (S.view !== 'room') { $('#decisionRoot').innerHTML = ''; S.lastDecisionKey = ''; closeModal(); resetAnim(); }
    showView('room');
    renderWaiting(room);
  } else if (room.game) {
    showView('game');
    renderGame();
  } else {
    showView('room'); renderWaiting(room);
  }
}

// ── 초대 링크(?r=CODE) 입장 ────────────────────────────────
async function handleInvite(codeRaw) {
  const code = String(codeRaw || '').toUpperCase();
  if (!/^[A-Z]{2}-\d{4}$/.test(code)) { goLobbySilently(); return; }
  let info = null;
  try { info = await (await fetch(`${API}/api/room-info?code=${encodeURIComponent(code)}`, { cache: 'no-store' })).json(); } catch (e) { info = null; }
  if (!info || !info.exists) {
    toast('존재하지 않거나 정리된 방이에요.');
    goLobbySilently();
    return;
  }
  // 이미 프로필이 있으면 곧바로 입장
  if (S.profile && S.profile.name) {
    joinFromLink(code);
    return;
  }
  // 첫 방문자 — 닉네임·아바타 선택 화면
  S.setup.code = code; S.setup.avatar = S.draftAvatar || AVATARS[0];
  $('#setupTitle').textContent = `「${info.title}」 방에 입장`;
  const modeName = (MODES[info.mode] && MODES[info.mode].name) || '앱팩마블';
  const stTxt = info.status === 'waiting' ? `${info.count}/${MAX_PLAYERS}명 대기 중` : (info.status === 'playing' ? '게임 진행 중' : '게임 종료');
  $('#setupSub').textContent = `${modeName} · ${stTxt} — 닉네임과 이모티콘 아바타를 고르면 바로 이 방으로 들어가요.`;
  $('#nickInput2').value = '';
  renderAvatarGrids();
  showView('setup');
}

function goLobbySilently() {
  try { history.replaceState(null, '', location.pathname); } catch (e) { /* ignore */ }
  showView('lobby');
  renderLobbyStatic();
  fetchRooms();
}

function joinFromLink(code) {
  const p = resolveProfile(false);
  S.lastDecisionKey = '';
  connectRoom(code, { fromLink: true, profile: p });
  // 연결되는 즉시 renderOnline 이 view 를 바꾼다. 그때까지는 대기실 화면에 안내를 띄운다.
  showView('room');
  $('#wrTitle').textContent = '방에 입장하는 중…';
}

// ═════════════════════════════════════════════════════════
//  대기실 (온라인 방 waiting)
// ═════════════════════════════════════════════════════════
function inviteUrl(code) { return `${location.origin}/?r=${code}`; }

function renderWaiting(room) {
  const me = meProfile();
  $('#wrMode').textContent = MODES[room.mode] ? MODES[room.mode].name : '클래식 오리지널';
  $('#wrVis').textContent = room.visibility === 'public' ? '🌐 공개방' : (room.visibility === 'password' ? '🔒 비밀번호 방' : '🔗 초대 전용');
  $('#wrCode').textContent = room.code;
  $('#wrTitle').textContent = room.title;
  const url = inviteUrl(room.code);
  $('#wrUrl').textContent = url;
  $('#wrCount').textContent = `${room.players.length}/${MAX_PLAYERS}`;
  $('#wrSub').textContent = room.players.length < 2 ? '친구들이 입장하길 기다리는 중이에요.' : '모두 모였어요! 방장이 시작하면 게임이 열려요.';
  $('#wrNote').textContent = room.visibility === 'password'
    ? '🔒 비밀번호 방이에요. 링크를 열거나 QR을 찍으면 비밀번호 없이 바로 입장해요.'
    : room.visibility === 'invite'
      ? '이 방은 초대 전용이라 로비 목록에 보이지 않아요. 링크를 연 사람이나 QR을 찍은 사람만 들어올 수 있어요.'
      : 'QR을 찍거나 링크를 열면 닉네임·아바타만 고르고 바로 입장해요. 로그인 없이 OK.';

  const rows = [];
  for (let i = 0; i < MAX_PLAYERS; i++) {
    const p = room.players[i];
    if (!p) { rows.push(`<li class="wr-empty">친구를 기다리는 중…</li>`); continue; }
    const pc = p.color || PLAYER_COLORS[i % PLAYER_COLORS.length];
    rows.push(`<li class="wr-row">
      <span class="wr-ava" style="--pc:${esc(pc)}">${esc(p.avatar)}</span>
      <div><div class="wr-name">${esc(p.name)}${p.id === me.pid ? '<span class="wr-me">나</span>' : ''}${p.id === room.hostId ? '<span class="wr-host">방장</span>' : ''}${p.isAI ? '<span class="wr-ai">🤖 AI</span>' : ''}</div></div>
      ${p.isAI || p.connected ? '' : '<span class="wr-off">오프라인</span>'}
    </li>`);
  }
  $('#wrPlayers').innerHTML = rows.join('');

  const isHost = room.hostId === me.pid;
  const canStart = isHost && room.players.length >= 2;
  $('#wrStart').classList.toggle('hidden', !isHost);
  $('#wrStart').disabled = !canStart;
  $('#wrWait').classList.toggle('hidden', isHost);
  $('#wrStartHint').classList.toggle('hidden', !isHost || canStart);
  $('#wrStartHint').textContent = '2명 이상 모이면 시작할 수 있어요. AI를 추가해도 돼요.';
  $('#wrStart').textContent = canStart ? `🎲 게임 시작 (${room.players.length}명)` : '🎲 게임 시작';
  const aiCount = room.players.filter((p) => p.isAI).length;
  const aiCtrls = $('#wrAiCtrls');
  if (aiCtrls) {
    aiCtrls.classList.toggle('hidden', !isHost);
    const addBtn = $('#wrAddAi'), rmBtn = $('#wrRemoveAi');
    if (addBtn) addBtn.disabled = room.players.length >= MAX_PLAYERS;
    if (rmBtn) rmBtn.disabled = aiCount === 0;
  }
  const iAmSpectator = (room.spectators || []).some((s) => s.id === me.pid);
  if (iAmSpectator) {
    $('#wrWait').classList.remove('hidden');
    $('#wrWait').textContent = '👀 관전 자리예요. 방장이 다음 판을 시작하면 합류해요.';
  } else {
    $('#wrWait').textContent = '방장이 시작하길 기다리는 중이에요…';
  }

  // 대기실 채팅
  const chat = room.chat || [];
  const box = $('#wrChatMsgs');
  box.innerHTML = chat.length ? chat.map((m) => msgHTML(m, me.pid)).join('') : '<div class="empty">첫 인사를 건네 보세요.</div>';
  box.scrollTop = box.scrollHeight;
}

function msgHTML(m, myPid) {
  const mine = myPid && m.pid === myPid;
  const isReact = m.kind === 'react';
  return `<div class="msg ${mine ? 'mine' : ''} ${isReact ? 'reaction' : ''}" style="--pc:${esc(m.color || '#3182F6')}">
    <span class="mava">${esc(m.avatar || '🙂')}</span>
    <div class="mbody"><div class="mname">${esc(m.name || '')}</div><div class="bubble">${esc(m.text)}</div></div>
  </div>`;
}

// ═════════════════════════════════════════════════════════
//  로컬 게임 (AI 대전 · 한 기기로 같이하기)
// ═════════════════════════════════════════════════════════
function openSoloModal() {
  const mode = S.create.mode;
  let aiCount = 2;
  const modal = `
    <div class="modal-overlay" data-ui="bg"><div class="modal">
      <div class="m-top"><span class="m-kicker">🤖 혼자 AI와 한 판</span><button class="m-close" type="button" data-ui="close">✕</button></div>
      <div class="m-title">AI 상대를 고르세요</div>
      <p class="m-desc">내가 먼저 시작하고, 성향이 다른 AI가 상대가 돼요. AI는 매입·건설·통행료·워프까지 스스로 판단해요.</p>
      <div class="m-field"><label>AI 인원</label><div class="opt-row" id="soloAiRow">
        <button type="button" class="opt-btn" data-ai="1">1명</button>
        <button type="button" class="opt-btn" data-ai="2">2명</button>
        <button type="button" class="opt-btn" data-ai="3">3명</button>
      </div></div>
      <div class="m-field"><label>게임 모드</label><div class="opt-row" id="soloModeRow">
        ${Object.values(MODES).map((m) => `<button type="button" class="opt-btn" data-mode="${m.id}">${m.icon} ${m.short.replace(' 오리지널', '')}</button>`).join('')}
      </div></div>
      <div class="m-actions"><button class="m-btn primary" type="button" id="soloGo">🎲 시작하기</button></div>
    </div></div>`;
  showModal(modal);
  let pickedMode = mode;
  const paint = () => {
    $$('#soloAiRow .opt-btn').forEach((b) => b.classList.toggle('on', Number(b.dataset.ai) === aiCount));
    $$('#soloModeRow .opt-btn').forEach((b) => b.classList.toggle('on', b.dataset.mode === pickedMode));
  };
  $('#soloAiRow').addEventListener('click', (e) => { const b = e.target.closest('[data-ai]'); if (!b) return; aiCount = Number(b.dataset.ai); paint(); });
  $('#soloModeRow').addEventListener('click', (e) => { const b = e.target.closest('[data-mode]'); if (!b) return; pickedMode = b.dataset.mode; paint(); });
  paint();
  $('#soloGo').addEventListener('click', () => {
    closeModal();
    const p = resolveProfile(false);
    const players = [{ id: p.pid, name: p.name, avatar: p.avatar }];
    for (let i = 0; i < aiCount; i++) {
      const a = AI_PRESETS[i];
      players.push({ id: 'ai-' + (i + 1), name: a.name, avatar: a.avatar, isAI: true, aiType: a.aiType });
    }
    startLocalGame('solo', pickedMode, players);
  });
}

function openLocalModal() {
  const p = resolveProfile(false);
  let count = 2;
  let pickedMode = S.create.mode;
  // 참가자 초안
  const draft = [
    { name: p.name, avatar: p.avatar },
    { name: '플레이어 2', avatar: '🐶' },
    { name: '플레이어 3', avatar: '🐱' },
    { name: '플레이어 4', avatar: '🐻' },
  ];
  const modal = `
    <div class="modal-overlay" data-ui="bg"><div class="modal">
      <div class="m-top"><span class="m-kicker">📱 한 기기로 같이하기</span><button class="m-close" type="button" data-ui="close">✕</button></div>
      <div class="m-title">같이 할 사람을 정해 주세요</div>
      <p class="m-desc">기기 한 대를 돌려 가며 2~4명이 함께 플레이해요. 아바타를 누르면 바뀌어요.</p>
      <div class="m-field"><label>인원</label><div class="opt-row" id="localCountRow">
        <button type="button" class="opt-btn" data-n="2">2명</button>
        <button type="button" class="opt-btn" data-n="3">3명</button>
        <button type="button" class="opt-btn" data-n="4">4명</button>
      </div></div>
      <div class="m-field"><label>참가자</label><div id="localRows"></div></div>
      <div class="m-field"><label>게임 모드</label><div class="opt-row" id="localModeRow">
        ${Object.values(MODES).map((m) => `<button type="button" class="opt-btn" data-mode="${m.id}">${m.icon} ${m.short.replace(' 오리지널', '')}</button>`).join('')}
      </div></div>
      <div class="m-actions"><button class="m-btn primary" type="button" id="localGo">🎲 시작하기</button></div>
    </div></div>`;
  showModal(modal);
  const paint = () => {
    $$('#localCountRow .opt-btn').forEach((b) => b.classList.toggle('on', Number(b.dataset.n) === count));
    $$('#localModeRow .opt-btn').forEach((b) => b.classList.toggle('on', b.dataset.mode === pickedMode));
    const rows = [];
    for (let i = 0; i < count; i++) {
      rows.push(`<div class="local-player-row" style="--pc:${PLAYER_COLORS[i]}">
        <span class="lp-tag">P${i + 1}</span>
        <button type="button" class="lp-ava" data-c="${i}" aria-label="P${i + 1} 아바타 바꾸기">${draft[i].avatar}</button>
        <input class="lp-name" type="text" maxlength="12" data-i="${i}" value="${esc(draft[i].name)}" aria-label="P${i + 1} 닉네임">
      </div>`);
    }
    $('#localRows').innerHTML = rows.join('');
  };
  const syncNames = () => {
    $$('#localRows .lp-name').forEach((inp) => { draft[Number(inp.dataset.i)].name = inp.value; });
  };
  $('#localCountRow').addEventListener('click', (e) => { const b = e.target.closest('[data-n]'); if (!b) return; syncNames(); count = Number(b.dataset.n); paint(); });
  $('#localModeRow').addEventListener('click', (e) => { const b = e.target.closest('[data-mode]'); if (!b) return; pickedMode = b.dataset.mode; paint(); });
  $('#localRows').addEventListener('click', (e) => {
    const b = e.target.closest('.lp-ava'); if (!b) return;
    syncNames();
    const i = Number(b.dataset.c);
    const cur = AVATARS.indexOf(draft[i].avatar);
    draft[i].avatar = AVATARS[(cur + 1) % AVATARS.length];
    paint();
  });
  paint();
  $('#localGo').addEventListener('click', () => {
    syncNames();
    closeModal();
    const players = [];
    for (let i = 0; i < count; i++) {
      players.push({ id: 'lp-' + (i + 1), name: (draft[i].name || '').trim().slice(0, 12) || `플레이어 ${i + 1}`, avatar: draft[i].avatar });
    }
    startLocalGame('local', pickedMode, players);
  });
}

function startLocalGame(kind, mode, players) {
  closeModal();
  $('#modalRoot').innerHTML = '';
  resetAnim();
  S.local.mode = kind;
  S.local.gameMode = mode;
  S.local.players = players.map((p) => ({ ...p }));
  S.local.state = createGame(mode, players);
  S.lastDecisionKey = '';
  showView('game');
  renderGame();
}

function againLocal() {
  if (!S.local.players || !S.local.gameMode) { goLobby(); return; }
  resetAnim();
  S.local.state = createGame(S.local.gameMode, S.local.players);
  S.lastDecisionKey = '';
  renderGame();
}

function maybeAI() {
  clearTimeout(S.local.timer); S.local.timer = null;
  const st = S.local.state;
  if (!st || S.local.mode !== 'solo' || st.status !== 'playing' || S.view !== 'game') return;
  if (ANIM.busy) return; // 연출이 끝나면 renderGame → scheduleFollowUps 가 다시 부른다
  const cur = currentPlayer(st);
  if (!cur || !cur.isAI) return;
  const action = aiChooseAction(st, cur);
  if (!action) return;
  const delay = timings().aiGap;
  S.local.timer = setTimeout(() => {
    const st2 = S.local.state;
    if (!st2 || S.view !== 'game' || S.local.mode !== 'solo' || st2.status !== 'playing') return;
    if (ANIM.busy) { maybeAI(); return; }
    const c2 = currentPlayer(st2);
    if (!c2 || !c2.isAI) return;
    const res = applyAction(st2, c2.id, action);
    if (!res.ok) {
      // 안전판: 막히면 기본 동작으로 진행해 게임이 멈추지 않게 한다
      if (st2.phase === 'end') applyAction(st2, c2.id, { type: 'end_turn' });
      else if (st2.phase === 'idle') applyAction(st2, c2.id, { type: 'roll' });
      else if (st2.phase === 'buy') applyAction(st2, c2.id, { type: 'pass' });
      else if (st2.phase === 'card') applyAction(st2, c2.id, { type: 'card_ok' });
      else if (st2.phase === 'toll') applyAction(st2, c2.id, { type: 'pay_toll' });
    }
    renderGame();
  }, delay);
}

// ═════════════════════════════════════════════════════════
//  모달 (범용)
// ═════════════════════════════════════════════════════════
function showModal(html) { $('#modalRoot').innerHTML = html; }
function closeModal() { $('#modalRoot').innerHTML = ''; S.pendingPassword = null; }

// ═════════════════════════════════════════════════════════
//  게임 렌더
// ═════════════════════════════════════════════════════════
function activeGame() {
  if (S.view !== 'game') return null;
  if (S.online.room && S.online.room.game) return { state: S.online.room.game, online: true, room: S.online.room, myId: S.profile ? S.profile.pid : null };
  if (S.local.state) return { state: S.local.state, online: false, room: null, myId: S.profile ? S.profile.pid : null };
  return null;
}

function handCount(p) {
  return (p.releaseCards || 0) + (p.skip100 || 0) + (p.skip50 || 0) + (p.skip30 || 0)
    + BOOST_KINDS.reduce((n, k) => n + (p[k] || 0), 0);
}
function lvShort(lv) { return lv === 0 ? '땅' : `${lv}단계`; }
function lvFull(lv) { return lv === 0 ? '땅 (건물 없음)' : `${lv}단계 ${LEVEL_NAMES[lv]}`; }

const PIPS = {
  1: [[20, 20]],
  2: [[12, 12], [28, 28]],
  3: [[12, 12], [20, 20], [28, 28]],
  4: [[12, 12], [28, 12], [12, 28], [28, 28]],
  5: [[12, 12], [28, 12], [20, 20], [12, 28], [28, 28]],
  6: [[12, 12], [12, 20], [12, 28], [28, 12], [28, 20], [28, 28]],
};
function dieSVG(n, dim, extra) {
  const pips = (PIPS[n] || []).map(([cx, cy]) => `<circle cx="${cx}" cy="${cy}" r="3.3" fill="#191F28"/>`).join('');
  return `<svg class="die ${dim ? 'dim' : ''}${extra ? ' ' + extra : ''}" viewBox="0 0 40 40" aria-label="주사위 ${n}"><rect x="1.5" y="1.5" width="37" height="37" rx="9" fill="#FFFFFF" stroke="#DCD2BB" stroke-width="2"/>${pips}</svg>`;
}
function diceHTML(state) {
  const d = (ANIM.busy && ANIM.dice) ? ANIM.dice : state.dice;
  const cls = ANIM.busy && ANIM.rolling ? 'rolling' : (ANIM.busy && ANIM.settle ? 'settle' : '');
  if (!d) return dieSVG(0, true) + dieSVG(0, true);
  return dieSVG(d[0], false, cls) + dieSVG(d[1], false, cls);
}

function gridPos(i) {
  if (i <= 8) return [9, 1 + i];
  if (i <= 16) return [9 - (i - 8), 9];
  if (i <= 24) return [1, 9 - (i - 16)];
  return [1 + (i - 24), 1];
}

function tokenHTML(p, isCur, hop) {
  return `<span class="token ${isCur ? 'cur' : ''}${hop ? ' hop' : ''}" style="--tc:${p.color}" title="${esc(p.name)}">${p.avatar}</span>`;
}

function tilesHTML(state, cur, pick, boostPick) {
  const parts = [];
  const hopping = ANIM.busy && ANIM.stage === 'move' && ANIM.pid;
  const pickable = pick && cur ? (i) => (i !== cur.pos ? ' warp-pick' : '') : () => '';
  for (const t of TILES) {
    const [r, c] = gridPos(t.i);
    const area = `grid-area:${r}/${c}`;
    const here = cur && cur.pos === t.i ? ' here' : '';
    const wp = pickable(t.i);
    const arrived = ANIM.highlight === t.i ? ' arrived' : '';
    const tokens = state.players.filter((p) => !p.bankrupt && p.pos === t.i).map((p) => tokenHTML(p, cur && p.id === cur.id, hopping && p.id === ANIM.pid)).join('');
    if (t.kind === 'corner') {
      const pot = Math.max(0, Math.round(state.dinnerPot || 0));
      const sub = t.variant === 'dinner'
        ? `<span class="c-pot${pot > 0 ? ' on' : ''}" title="회식비 적립금 ${won(pot)}">${pot > 0 ? won(pot) : '0원'}</span>`
        : `<span class="c-sub">${t.sub}</span>`;
      parts.push(`<div class="tile corner corner-${t.variant}${here}${arrived}${wp}" data-tile="${t.i}" style="${area}"><span class="c-emoji">${t.emoji}</span><b class="c-name">${t.name}</b>${sub}${tokens ? `<span class="abs-tokens">${tokens}</span>` : ''}</div>`);
    } else if (t.kind === 'special') {
      parts.push(`<div class="tile special sp-${t.variant}${here}${arrived}${wp}" data-tile="${t.i}" style="${area}"><span class="s-emoji">${t.emoji}</span><b class="s-name">${t.name}</b>${tokens ? `<span class="abs-tokens">${tokens}</span>` : ''}</div>`);
    } else if (t.kind === 'card') {
      parts.push(`<div class="tile special sp-card${here}${arrived}${wp}" data-tile="${t.i}" style="${area}"><span class="s-emoji">${t.emoji}</span><b class="s-name">${t.name}</b>${tokens ? `<span class="abs-tokens">${tokens}</span>` : ''}</div>`);
    } else if (t.kind === 'tax') {
      parts.push(`<div class="tile special sp-tax${here}${arrived}${wp}" data-tile="${t.i}" style="${area}"><span class="s-emoji">${t.emoji}</span><b class="s-name">${t.name}</b>${tokens ? `<span class="abs-tokens">${tokens}</span>` : ''}</div>`);
    } else {
      const owner = tileOwner(state, t.i);
      const g = GROUPS[t.g];
      const popOn = !!(FX.pop && FX.pop.tile === t.i && Date.now() < FX.pop.until);
      // 통행료 인상 쿠폰 사용 모드 — 내 상권 칸만 고를 수 있게 강조하고 나머지는 흐리게
      const mineTile = !!(owner && cur && owner.id === cur.id);
      const bp = boostPick ? (mineTile ? ' boost-pick' : ' boost-dim') : '';
      let cls = 'tile prop' + here + arrived + wp + bp + (popOn ? ' pop-build' : '');
      let style = `${area}; --g:${g.color}`;
      let foot, ownerTag = '';
      if (owner) {
        const lv = owner.props[t.i];
        const boost = boostOf(state, t.i);
        cls += ' owned';
        style += `; --o:${owner.color}`;
        const icons = Array.from({ length: lv }).map(() => `<svg class="bi"><use href="#b${lv}"/></svg>`).join('');
        const popDeco = popOn ? `<span class="t-pop-badge" aria-hidden="true">${popOn && FX.pop.kind === 'buy' ? owner.avatar : '+1'}</span><span class="t-pop-spark" aria-hidden="true">✨</span>` : '';
        // 누구 땅인지 소유자 색 뱃지로 — 땅만 사 둔 0단계에도 칸 안에서 바로 보이고,
        // 통행료 인상률이 걸려 있으면 뱃지 옆에 +30% 처럼 함께 보여 준다
        ownerTag = `<span class="t-badges"><span class="t-owner" title="${esc(owner.name)} 땅">${esc(owner.name)}</span>${boost > 0 ? `<span class="t-boost" title="통행료 +${boost}% 인상">+${boost}%</span>` : ''}</span>`;
        foot = `<div class="t-foot"><div class="t-icons">${icons}</div>${tokens ? `<div class="t-tokens">${tokens}</div>` : ''}</div>${popDeco}`;
      } else {
        foot = `<div class="t-foot"><span class="t-price">${t.price}만</span>${tokens ? `<div class="t-tokens">${tokens}</div>` : ''}</div>`;
      }
      parts.push(`<div class="${cls}" data-tile="${t.i}" style="${style}"><b class="t-name">${t.name}</b>${ownerTag}${foot}</div>`);
    }
  }
  return parts.join('');
}

function currentTileChipHTML(state, cur) {
  const t = TILES[cur.pos];
  if (t.kind === 'prop') {
    const g = GROUPS[t.g];
    const owner = tileOwner(state, t.i);
    let ownBadge = '', fee = '';
    if (owner) {
      const lv = owner.props[t.i];
      const mono = ownsGroup(state, owner, t.g);
      const boost = boostOf(state, t.i);
      ownBadge = `<span class="cc-own ${owner.id === cur.id ? 'mine' : ''}">${owner.avatar} ${lvShort(lv)}</span>`;
      fee = `${mono ? '독점! ' : ''}${boost > 0 ? `인상 +${boost}% ` : ''}통행료 <b>${won(tollFor(state, t.i))}</b>`;
    } else {
      fee = `매입가 <b>${won(costOf(t.i, 0))}</b>`;
    }
    return `<i class="cc-band" style="background:${g.color}"></i><b class="cc-name">${t.name}</b>${ownBadge}<span class="cc-fee">${fee}</span>`;
  }
  if (t.kind === 'corner') {
    const map = {
      start: ['#F5B300', `월급 <b>${won(SALARY)}</b>`],
      overtime: ['#2B2F55', cur.jail > 0 ? `휴식 <b>${cur.jail}턴</b>` : '3턴 휴식'],
      dinner: ['#F59E0B', `적립금 <b>${won(state.dinnerPot)}</b>`],
      train: ['#3182F6', '원하는 칸으로 워프'],
    };
    const [col, fee] = map[t.variant] || ['#C8CDD4', ''];
    return `<i class="cc-band" style="background:${col}"></i><b class="cc-name">${t.name}</b><span class="cc-fee">${fee}</span>`;
  }
  if (t.kind === 'card') return `<i class="cc-band" style="background:#F5B300"></i><b class="cc-name">랜덤 카드</b><span class="cc-fee">카드 <b>뽑기</b></span>`;
  if (t.kind === 'tax') return `<i class="cc-band" style="background:#E5484D"></i><b class="cc-name">세금 납부</b><span class="cc-fee">현금 10% · 적립 ${Math.round(POT_RATE * 100)}%</span>`;
  return `<b class="cc-name">${t.name}</b>`;
}

function currentTilePCHTML(state, cur) {
  const t = TILES[cur.pos];
  if (t.kind === 'prop') {
    const g = GROUPS[t.g];
    const owner = tileOwner(state, t.i);
    if (owner) {
      const lv = owner.props[t.i];
      const mono = ownsGroup(state, owner, t.g);
      const mine = owner.id === cur.id;
      const boost = boostOf(state, t.i);
      return `<div class="ct-name">${t.name} <span class="ti-own ${mine ? 'mine' : ''}">${owner.avatar} ${mine ? '내 상권' : owner.name + ' 상권'} · ${lvShort(lv)}</span></div>
        <div class="ct-meta"><span class="ct-group"><i style="background:${g.color}"></i>${g.name} 그룹</span><span class="ct-lv">${LEVEL_NAMES[lv]}</span>${boost > 0 ? `<span class="ct-boost">📈 +${boost}%</span>` : ''}<span class="ct-fee">통행료 <b>${won(tollFor(state, t.i))}</b></span></div>`;
    }
    return `<div class="ct-name">${t.name}</div>
      <div class="ct-meta"><span class="ct-group"><i style="background:${g.color}"></i>${g.name} 그룹</span><span class="ct-lv">주인 없음</span><span class="ct-fee">매입가 <b>${won(costOf(t.i, 0))}</b></span></div>`;
  }
  if (t.kind === 'corner') {
    const desc = { start: '출발 · 월급날을 지나거나 도착하면 월급', overtime: '3턴 휴식 · 더블·보석금·면제권으로 탈출', dinner: '세금·카드로 쌓인 회식비 적립금 수령', train: '원하는 칸 하나로 바로 이동' }[t.variant] || '';
    return `<div class="ct-name">${t.emoji} ${t.name}</div><div class="ct-meta"><span class="ct-lv">${desc}</span></div>`;
  }
  if (t.kind === 'card') return `<div class="ct-name">🃏 랜덤 카드</div><div class="ct-meta"><span class="ct-lv">${CARDS.length}종 덱 — 즉시 발동 · 보유 후 사용</span></div>`;
  if (t.kind === 'tax') return `<div class="ct-name">🧾 세금 납부</div><div class="ct-meta"><span class="ct-lv">보유 현금의 10% (최소 ${won(50)}) 납부 → 그중 ${Math.round(POT_RATE * 100)}%만 회식비 적립</span></div>`;
  return `<div class="ct-name">${t.name}</div>`;
}

function groupChipsHTML(state) {
  return GROUP_ORDER.map((g) => {
    const owner = groupOwner(state, g);
    return `<span class="cg ${owner ? 'mono' : ''}" title="${GROUPS[g].name}${owner ? ' · ' + esc(owner.name) + ' 독점' : ''}"><i style="background:${GROUPS[g].color}"></i>${groupOwnedCount(state, g)}/${GROUP_TILES[g].length}</span>`;
  }).join('');
}

function logItemHTML(l, kind) {
  const cls = kind === 'row' ? 'log-row' : 'log-line';
  let amt = '';
  if (l.amt !== null && l.amt !== undefined) {
    const sign = l.amt > 0 ? '+' : '-';
    amt = `<em class="amt ${l.amt > 0 ? 'plus' : 'minus'}">${sign}${won(Math.abs(l.amt))}</em>`;
  }
  const who = l.who ? `<b>${esc(l.who)}</b> · ` : '';
  return `<div class="${cls}"><span class="em">${esc(l.em || '•')}</span>${who}${esc(l.text)}${amt}</div>`;
}
function logsHTML(state, n, kind) {
  return (state.log || []).slice(-n).reverse().map((l) => logItemHTML(l, kind)).join('');
}

function turnBadgeText(state) {
  return state.mode === 'speed15' ? `${Math.min(state.turnCount, SPEED_TURNS)} / ${SPEED_TURNS}턴` : `${state.turnCount}턴`;
}

function iControl(ctx, cur) { return ctx.online ? (cur && cur.id === ctx.myId) : true; }

// ═════════════════════════════════════════════════════════
//  연출 — 주사위 굴림 · 중앙 숫자 배지 · 1칸씩 이동 · 도착 강조
// ═════════════════════════════════════════════════════════
const ANIM = {
  busy: false, seq: 0, stage: '', pid: null, pos: null, turnCount: 0,
  dice: null, rolling: false, settle: false, badge: null, notice: null, highlight: null,
  timers: [], noticeTimer: null, guard: null, lastRollSeq: 0, lastWarpSeq: 0, lastDoubleKey: '',
};
// 보드 칸 변화 연출 — 매입·건설 직후 해당 칸이 아래에서 위로 톡 솟아오르는 pop-build
const FX = { pop: null, popTimer: null, boardMap: null, cash: null, pot: null, logLen: 0, ids: '', cardKey: '', boostSeq: 0 };

function timings() {
  return FAST
    ? { roll: 50, tick: 12, badge: 30, step: 10, highlight: 40, aiGap: 30, autoEnd: 40 }
    : { roll: 1100, tick: 90, badge: 950, step: 280, highlight: 800, aiGap: 1000, autoEnd: 850 };
}
function animWait(ms) {
  return new Promise((res) => { const id = setTimeout(res, ms); ANIM.timers.push(id); });
}
function clearAnimTimers() {
  for (const id of ANIM.timers) clearTimeout(id);
  ANIM.timers = [];
  if (ANIM.guard) { clearTimeout(ANIM.guard); ANIM.guard = null; }
}
// 중앙 알림(더블! 한 번 더 등)을 즉시 지운다 — 새 주사위를 굴리기 시작할 때 확실히 초기화
function clearCenterNotice() {
  clearTimeout(ANIM.noticeTimer);
  ANIM.noticeTimer = null;
  ANIM.notice = null;
  const n = document.getElementById('fxNotice');
  if (n) { n.dataset.key = ''; n.innerHTML = ''; }
}
function cancelAutoEnd() { clearTimeout(S.autoEnd.timer); S.autoEnd.timer = null; }
function resetAnim() {
  ANIM.seq++;
  clearAnimTimers();
  clearCenterNotice();
  cancelAutoEnd();
  Object.assign(ANIM, {
    busy: false, stage: '', pid: null, pos: null, turnCount: 0, dice: null, rolling: false, settle: false,
    badge: null, notice: null, highlight: null, lastRollSeq: 0, lastDoubleKey: '',
  });
  S.autoEnd.key = ''; S.autoEnd.doneKey = '';
  FX.pop = null; FX.boardMap = null; FX.pot = null; FX.cardKey = ''; FX.boostSeq = 0;
  hideCardReveal();
  if (FX.popTimer) { clearTimeout(FX.popTimer); FX.popTimer = null; }
  const b = document.getElementById('fxBadge'); if (b) { b.dataset.key = ''; b.innerHTML = ''; }
  const n = document.getElementById('fxNotice'); if (n) { n.dataset.key = ''; n.innerHTML = ''; }
  const f = document.getElementById('fxFloats'); if (f) f.innerHTML = '';
}
function rnd6() { return 1 + Math.floor(Math.random() * 6); }

// 연출 중에는 화면이 '직전 프레임'을 그린다 — 엔진 상태는 이미 도착 결과다
function viewGameState(st) {
  if (!ANIM.busy || !ANIM.pid) return st;
  const prevCash = FX.cash;
  // 말이 아직 이동 중이면 현금 숫자도 도착 전 값으로 유지한다 (도착 연출이 끝난 뒤 새 금액 + ±금액 표시가 함께 뜬다)
  const players = st.players.map((p) => {
    let q = (p.id === ANIM.pid) ? { ...p, pos: ANIM.pos != null ? ANIM.pos : p.pos } : p;
    if (prevCash && prevCash[p.id] != null && prevCash[p.id] !== p.cash) q = { ...q, cash: prevCash[p.id] };
    return q;
  });
  const idx = players.findIndex((p) => p.id === ANIM.pid);
  return {
    ...st, players,
    // 회식비 적립금도 도착 전 값으로 — 이동이 끝난 뒤에만 보드 칸 금액이 올라간다
    dinnerPot: FX.pot != null ? FX.pot : st.dinnerPot,
    turn: idx >= 0 ? idx : st.turn,
    turnCount: ANIM.turnCount || st.turnCount,
    dice: ANIM.dice || st.dice,
    lastDouble: false, doublesStreak: 0, phase: 'anim',
  };
}

function badgeHTML(b) {
  const main = b.double
    ? `<span class="rb-em">🔥</span>더블! ${b.a} + ${b.b}`
    : `<span class="rb-em">🎲</span>${b.a} + ${b.b} = <b>${b.sum}</b>`;
  return `<div class="roll-badge ${b.double ? 'double' : ''}"><span class="rb-main">${main}</span>${b.note ? `<span class="rb-note">${esc(b.note)}</span>` : ''}</div>`;
}
function renderFx() {
  const b = document.getElementById('fxBadge');
  if (b) {
    const key = ANIM.badge ? JSON.stringify(ANIM.badge) : '';
    if (b.dataset.key !== key) { b.dataset.key = key; b.innerHTML = ANIM.badge ? badgeHTML(ANIM.badge) : ''; }
  }
  const n = document.getElementById('fxNotice');
  if (n) {
    const key = ANIM.notice || '';
    if (n.dataset.key !== key) { n.dataset.key = key; n.innerHTML = key ? `<div class="center-notice">${esc(key)}</div>` : ''; }
  }
}
function showCenterNotice(text, ms) {
  ANIM.notice = text;
  renderFx();
  clearTimeout(ANIM.noticeTimer);
  ANIM.noticeTimer = setTimeout(() => { ANIM.notice = null; renderFx(); }, ms || (FAST ? 180 : 1000));
}
function spawnSalaryFloat() {
  const fx = document.getElementById('fxFloats');
  const brd = document.getElementById('board');
  const tl = document.getElementById('tilesLayer') && document.querySelector('#tilesLayer [data-tile="0"]');
  if (!fx || !brd || !tl) return;
  const b = brd.getBoundingClientRect(), t = tl.getBoundingClientRect();
  if (!b.width) return;
  playSfx('salary');
  const el = document.createElement('div');
  el.className = 'salary-pop';
  el.textContent = `+${won(SALARY)}`;
  el.style.left = (t.left - b.left + t.width / 2) + 'px';
  el.style.top = (t.top - b.top + 2) + 'px';
  fx.appendChild(el);
  setTimeout(() => el.remove(), FAST ? 180 : 1000);
}

async function playRollAnimation(ctx, roll) {
  const token = ++ANIM.seq;
  clearAnimTimers();
  clearCenterNotice(); // 직전 더블 알림 문구가 남지 않게 새 굴림 시작 시 즉시 제거
  const T = timings();
  const st = ctx.state;
  const roller = st.players.find((p) => p.id === roll.pid);
  if (!roller) { paintGame(ctx); return; }
  dbg('anim-start seq=' + roll.seq, 'token=' + token);
  ANIM.busy = true;
  // 안전장치 — 탭 지연 등으로 타이머가 끊겨도 연출이 영원히 잠기지 않게 최대 시간 뒤 강제 종료
  // (여유 있는 템포에서 12칸 이동도 중간에 잘리지 않게 ~8초)
  ANIM.guard = setTimeout(() => {
    dbg('anim-guard token=' + token, 'seq=' + ANIM.seq, 'busy=' + ANIM.busy);
    if (ANIM.seq === token && ANIM.busy) {
      ANIM.busy = false; ANIM.stage = ''; ANIM.pid = null; ANIM.rolling = false; ANIM.settle = false;
      ANIM.badge = null; ANIM.highlight = null; ANIM.pos = null; ANIM.dice = null;
      clearCenterNotice();
      renderGame();
    }
  }, FAST ? 1600 : 10000);
  ANIM.stage = 'roll';
  ANIM.pid = roll.pid;
  ANIM.pos = roll.from;
  playSfx('dice');
  ANIM.turnCount = roll.turnCount || st.turnCount;
  ANIM.rolling = true;
  ANIM.settle = false;
  ANIM.dice = [rnd6(), rnd6()];
  ANIM.badge = null;
  ANIM.highlight = null;
  paintGame(ctx);
  // 1) 주사위 2개가 구르며 눈이 바뀐다 (~0.85초)
  const t0 = Date.now();
  while (Date.now() - t0 < T.roll) {
    ANIM.dice = [rnd6(), rnd6()];
    paintGame(ctx);
    await animWait(T.tick);
    if (ANIM.seq !== token) return;
  }
  ANIM.rolling = false; ANIM.settle = true; ANIM.dice = [roll.a, roll.b];
  paintGame(ctx);
  // 2) 중앙 큰 숫자 배지 (~0.75초)
  ANIM.stage = 'badge';
  const note = roll.mode === 'stay' ? '🌙 야근지옥 탈출 실패'
    : (roll.mode === 'jail' ? '🌙 3연속 더블 · 야근지옥행' : (roll.escaped ? '🎲 더블로 야근지옥 탈출!' : ''));
  ANIM.badge = { a: roll.a, b: roll.b, sum: roll.a + roll.b, double: !!roll.double, note };
  if (roll.double) playSfx('double');
  paintGame(ctx);
  await animWait(T.badge);
  if (ANIM.seq !== token) return;
  ANIM.badge = null;
  ANIM.stage = 'move';
  ANIM.settle = false;
  // 온라인: 긴 이동 연출(최대 12칸) 중 5초 잠수(AFK) 타이머가 먼저 끝나지 않게 이동 시작 시점에 활동 신호를 보낸다
  if (ctx.online) sendActivity(true);
  // 3) 한 칸씩 톡톡 튀며 이동 (칸당 ~0.22초)
  if (roll.mode === 'move' && roll.steps > 0) {
    let pos = roll.from;
    for (let s = 0; s < roll.steps; s++) {
      pos = (pos + 1) % TILE_COUNT;
      ANIM.pos = pos;
      playSfx('step');
      if (pos === 0) spawnSalaryFloat();
      paintGame(ctx);
      await animWait(T.step);
      if (ANIM.seq !== token) return;
    }
  } else if (roll.mode === 'jail') {
    ANIM.pos = roll.to;
    paintGame(ctx);
    await animWait(T.step * 2);
    if (ANIM.seq !== token) return;
  }
  // 4) 도착 칸 반짝 강조 → 그 뒤에 모달
  ANIM.stage = 'arrive';
  ANIM.pos = null;
  ANIM.dice = null;
  const nowP = st.players.find((p) => p.id === roll.pid);
  ANIM.highlight = nowP ? nowP.pos : (roll.mode === 'stay' ? roll.from : (roll.landing != null ? roll.landing : roll.from));
  paintGame(ctx);
  await animWait(T.highlight);
  if (ANIM.seq !== token) return;
  ANIM.highlight = null;
  ANIM.busy = false; ANIM.stage = ''; ANIM.pid = null;
  dbg('anim-end token=' + token);
  if (ctx.online) sendActivity(true); // 연출이 끝나 결정 화면이 뜬 시점부터 잠수 5초를 다시 센다
  renderGame();
}

// 고속열차 워프 — 보드에서 고른 칸까지 시계방향으로 한 칸씩 경쾌하게 호핑
async function playWarpAnimation(ctx, w) {
  const token = ++ANIM.seq;
  clearAnimTimers();
  const T = timings();
  ANIM.busy = true;
  ANIM.guard = setTimeout(() => {
    if (ANIM.seq === token && ANIM.busy) {
      ANIM.busy = false; ANIM.stage = ''; ANIM.pid = null; ANIM.pos = null; ANIM.highlight = null;
      renderGame();
    }
  }, FAST ? 1600 : 10000);
  ANIM.stage = 'move';
  ANIM.pid = w.pid;
  ANIM.pos = w.from;
  ANIM.highlight = null;
  playSfx('card');
  paintGame(ctx);
  const hop = FAST ? 24 : 100; // 워프는 칸 수가 많아 살짝 경쾌하게
  let pos = w.from;
  for (let s = 0; s < w.steps; s++) {
    pos = (pos + 1) % TILE_COUNT;
    ANIM.pos = pos;
    paintGame(ctx);
    await animWait(hop);
    if (ANIM.seq !== token) return;
  }
  ANIM.stage = 'arrive';
  ANIM.pos = null;
  ANIM.highlight = w.to;
  paintGame(ctx);
  await animWait(T.highlight);
  if (ANIM.seq !== token) return;
  ANIM.highlight = null;
  ANIM.busy = false; ANIM.stage = ''; ANIM.pid = null;
  if (ctx.online) sendActivity(true); // 워프 연출이 끝난 뒤부터 잠수 5초를 센다
  renderGame();
}

function maybeDoubleNotice(state) {
  if (state.status !== 'playing' || state.phase !== 'idle' || !state.lastDouble || !(state.doublesStreak > 0)) return;
  const cur = currentPlayer(state);
  if (!cur || cur.jail > 0 || cur.bankrupt) return;
  const key = `${state.turn}|${state.turnCount}|${state.doublesStreak}`;
  if (ANIM.lastDoubleKey === key) return;
  ANIM.lastDoubleKey = key;
  showCenterNotice('🔥 더블! 한 번 더', FAST ? 220 : 1100);
}

// phase 'end' 는 행동이 끝난 뒤 잠깐 보여 주는 단계 — 수동 [턴 종료] 없이
// 언제나 하나의 자동 타이머(0.6초)가 무조건 end_turn 을 실행한다 (더블로 한 번 더 굴릴 때는 phase 'idle' 이라 해당 없음)
function scheduleAutoEnd(ctx) {
  const st = ctx.state;
  const cur = currentPlayer(st);
  const eligible = st.status === 'playing' && st.phase === 'end' && cur && !cur.isAI && !cur.afk && iControl(ctx, cur);
  const key = eligible ? `${st.turnCount}|${st.turn}|${st.rollSeq || 0}` : '';
  if (!eligible) { cancelAutoEnd(); S.autoEnd.key = ''; return; }
  if (S.autoEnd.doneKey && S.autoEnd.doneKey !== key) S.autoEnd.doneKey = '';
  if (S.autoEnd.key === key || S.autoEnd.doneKey === key) return;
  cancelAutoEnd();
  S.autoEnd.key = key;
  const delay = timings().autoEnd;
  const tick = () => {
    if (S.autoEnd.key !== key) return;
    const ctx2 = activeGame();
    if (!ctx2) { S.autoEnd.key = ''; return; }
    const st2 = ctx2.state; const cur2 = currentPlayer(st2);
    if (st2.status !== 'playing' || st2.phase !== 'end' || !cur2 || cur2.id !== cur.id || st2.turnCount !== st.turnCount) { S.autoEnd.key = ''; return; }
    if (ANIM.busy) { S.autoEnd.timer = setTimeout(tick, 60); return; }
    S.autoEnd.key = '';
    S.autoEnd.doneKey = key;
    S.autoEnd.timer = null;
    if (document.querySelector('#modalRoot .modal-overlay')) closeModal();
    act({ type: 'end_turn' });
  };
  S.autoEnd.timer = setTimeout(tick, delay);
}

function scheduleFollowUps(ctx) {
  if (ANIM.busy) return;
  const state = ctx.state;
  if (state.status !== 'playing' || S.view !== 'game') { cancelAutoEnd(); S.autoEnd.key = ''; return; }
  maybeDoubleNotice(state);
  if (!ctx.online) maybeAI();
  scheduleAutoEnd(ctx);
}

function loanBtnHTML(state, ctx, cur) {
  if (ANIM.busy || state.status !== 'playing' || !cur) return '';
  if (!iControl(ctx, cur) || cur.isAI) return '';
  if (cur.loan > 0) {
    const canRepay = cur.cash >= cur.loan;
    return `<button class="loan-btn repay" type="button" data-act="loan_repay" ${canRepay ? '' : 'disabled'}>🏦 상환 ${won(cur.loan)} <span class="cnt">${cur.loanTurns}턴</span></button>`;
  }
  if (!cur.loanUsed) {
    return `<button class="loan-btn" type="button" data-loan-open>🏦 대출</button>`;
  }
  return '';
}

// 금액 입력형 은행 대출 상자 — 부족하면 부족액, 여유 있으면 200만 기본값
function loanDefaultAmount(need) {
  if (need && need > 0) return Math.min(LOAN_MAX, Math.max(LOAN_MIN, Math.ceil(need)));
  return LOAN_DEFAULT;
}
// opts.collapsed !== false → 컴팩트한 [🏦 은행 대출] 버튼만 두고 입력 박스는 접어 둔다 (매입·건설·통행료 모달)
// opts.hideUsed → 이미 대출을 사용한 판이면 아무것도 표시하지 않는다 (대출 전용 모달·현금 부족 모달)
function loanBoxHTML(cur, need, opts = {}) {
  if (!cur || cur.isAI) return '';
  const collapsed = opts.collapsed !== false;
  if (cur.loan > 0) {
    return `<div class="loan-active"><span>🏦 대출 ${won(cur.loan)}</span><span>${cur.loanTurns}턴 남음</span></div>`;
  }
  if (cur.loanUsed) {
    if (opts.hideUsed) return '';
    return `<div class="loan-done" data-loan-done><span class="ld-title">🏦 대출 완료</span><span class="ld-sub">이번 판에 이미 사용했어요</span></div>`;
  }
  const def = loanDefaultAmount(need);
  const box = `<div class="loan-box" data-loan-box${collapsed ? ' hidden' : ''}>
    <div class="lb-head"><span class="lb-title">🏦 은행 대출</span><span class="lb-sub">${LOAN_MIN}~${LOAN_MAX}만</span></div>
    <div class="lb-rule">한 게임에 <b>단 1회</b>만 가능 · <b>${LOAN_TURNS}턴 뒤 자동 상환</b></div>
    <div class="lb-row">
      <div class="lb-input"><input class="lb-num" type="text" inputmode="numeric" maxlength="4" value="${def}" aria-label="대출 금액 (만원)" autocomplete="off"><span class="lb-unit">만</span></div>
      <button class="lb-quick" type="button" data-loan-add="50">+50만</button>
      <button class="lb-quick" type="button" data-loan-add="100">+100만</button>
      <button class="lb-quick" type="button" data-loan-add="300">+300만</button>
    </div>
    <button class="m-btn yellow lb-go" type="button" data-loan-go>🏦 ${won(def)} 대출받기</button>
  </div>`;
  if (!collapsed) return box;
  return `<div class="loan-collapsible" data-loan-collapsed>
    <button class="loan-toggle" type="button" data-loan-toggle aria-expanded="false"><span class="lt-ic">🏦</span><span class="lt-label">은행 대출</span><span class="lt-hint">한 판 1회 · ${LOAN_TURNS}턴 자동 상환</span><span class="lt-caret" aria-hidden="true">▾</span></button>
    ${box}
  </div>`;
}
function loanModalHTML(cur) {
  return `<div class="modal-overlay" data-ui="bg"><div class="modal narrow loan-modal">
    <div class="m-top"><span class="m-kicker">🏦 은행 대출</span><button class="m-close" type="button" data-ui="close">✕</button></div>
    <div class="m-title">얼마를 빌릴까요?</div>
    ${loanBoxHTML(cur, 0, { collapsed: false, hideUsed: true })}
    <div class="m-actions"><button class="m-btn ghost" type="button" data-ui="close">닫기</button></div>
  </div></div>`;
}
function openLoanModal() {
  if (ANIM.busy) return;
  const ctx = activeGame(); if (!ctx) return;
  const cur = currentPlayer(ctx.state);
  if (!cur || cur.isAI || !iControl(ctx, cur) || cur.loan > 0 || cur.loanUsed) return;
  showModal(loanModalHTML(cur));
}

// ── 온라인 잠수(AFK) 방지 UI ───────────────────────────────
function afkCountHTML(state, ctx) {
  // 주사위를 굴릴 차례(idle)에만 5초 잠수 카운트다운 — 모달(매입·건설·통행료 등)에서 고민할 때는 숨긴다
  if (!ctx.online || state.status !== 'playing' || state.phase !== 'idle' || !state.afkDeadline) return '';
  if (ANIM.busy) return ''; // 주사위·이동·워프 연출 중에는 5초 잠수 카운트를 보여 주지 않는다
  const cur = currentPlayer(state);
  if (!cur || cur.isAI || cur.afk) return '';
  const remain = Math.max(0, state.afkDeadline - (Date.now() - S.serverSkew));
  const sec = Math.max(1, Math.ceil(remain / 1000));
  return `<span class="afk-count" data-afk-at="${Date.now() + remain}">⏱️ <b>${sec}초</b> 뒤 AI 대행</span>`;
}
function afkResumeHTML(ctx, cur) {
  if (!ctx.online || !cur || cur.isAI || !cur.afk) return '';
  if (ctx.myId !== cur.id) return '';
  return `<button class="afk-resume-btn" type="button" data-afk-resume>🙋 직접 플레이 복귀</button>`;
}
let lastActivitySent = 0;
function sendActivity(force) {
  if (!S.online || !S.online.ws || !S.online.room || S.view !== 'game') return;
  if (S.online.room.status !== 'playing') return;
  const now = Date.now();
  if (!force && now - lastActivitySent < 500) return;
  lastActivitySent = now;
  try { sendRoom({ t: 'activity' }); } catch (e) { /* ignore */ }
}
function updateAfkClocks() {
  for (const el of document.querySelectorAll('[data-afk-at]')) {
    const at = Number(el.dataset.afkAt);
    const sec = Math.max(0, Math.ceil((at - Date.now()) / 1000));
    const b = el.querySelector('b'); if (b) b.textContent = sec + '초';
    if (sec <= 2) el.classList.add('urgent');
  }
}
setInterval(updateAfkClocks, 200);
['pointerdown', 'keydown'].forEach((ev) => document.addEventListener(ev, () => sendActivity(false), true));

function primaryBtnHTML(state, ctx, cur) {
  if (ANIM.busy) {
    const txt = ANIM.stage === 'roll' ? '🎲 주사위 굴리는 중…' : (ANIM.stage === 'move' ? '🚶 이동 중…' : (ANIM.stage === 'badge' ? '🎲 주사위 결과' : '✨ 도착'));
    return `<button class="roll-btn" type="button" disabled><span class="em">⏳</span>${txt}</button>`;
  }
  if (state.status === 'finished') return `<button class="roll-btn" type="button" disabled><span class="em">🏁</span>게임 종료</button>`;
  if (cur.afk && !cur.isAI) {
    return `<button class="roll-btn afk-run" type="button" disabled><span class="em">🤖</span>${esc(cur.name)} AI 대행 중…</button>`;
  }
  if (cur.isAI || !iControl(ctx, cur)) {
    const label = cur.isAI ? `🤖 ${esc(cur.name)} 생각 중…` : `${cur.avatar} ${esc(cur.name)} 차례…`;
    return `<button class="roll-btn" type="button" disabled><span class="em">⏳</span>${label}</button>`;
  }
  if (state.phase === 'idle') {
    if (S.boostPick) {
      const card = TOLL_BOOST_CARDS[S.boostPick.kind] || { name: '통행료 인상 쿠폰', pct: 0 };
      return `<div class="boost-pick-hint"><span class="bph-main">📈 인상할 내 상권 칸을 눌러 주세요</span><span class="bph-sub">${esc(card.name)} · 통행료 +${card.pct}%</span></div><button class="boost-cancel" type="button" data-boost-cancel>취소</button>`;
    }
    if (cur.jail > 0) return `<button class="roll-btn" type="button" data-act="roll"><span class="em">🎲</span>더블 도전 (탈출)</button>`;
    return `<button class="roll-btn" type="button" data-act="roll"><span class="em">🎲</span>주사위 굴리기</button>`;
  }
  if (state.phase === 'end') {
    // 수동 [턴 종료] 버튼 없음 — 0.6초 뒤 자동으로 다음 차례로 넘어간다
    return `<button class="roll-btn auto-end" type="button" disabled><span class="em">⏳</span>다음 차례로 넘어가는 중…</button>`;
  }
  if (state.phase === 'warp') {
    // 고속열차는 팝업 대신 보드에서 칸을 직접 고른다
    return `<div class="warp-pick-hint">🚄 이동할 칸을 보드에서 눌러 주세요<span class="wph-sub">월급날을 지나면 +${won(SALARY)}</span></div>`;
  }
  const txt = { buy: '매입 여부를 골라 주세요', toll: '통행료 정산 중…', card: '랜덤 카드 확인', debt: '매각·납부 정산 중…' }[state.phase] || '진행 중…';
  return `<button class="roll-btn" type="button" disabled><span class="em">⏳</span>${txt}</button>`;
}

function jailBtnsHTML(state, ctx, cur) {
  if (!cur || cur.jail <= 0 || state.phase !== 'idle' || !iControl(ctx, cur) || cur.isAI || ANIM.busy) return '';
  return `<button class="jail-btn" type="button" data-act="jail_pay" ${cur.cash < JAIL_FINE ? 'disabled' : ''}>💰 보석금 ${won(JAIL_FINE)}</button>
    <button class="jail-btn" type="button" data-act="jail_card" ${cur.releaseCards <= 0 ? 'disabled' : ''}>🛌 야근 면제권 ${cur.releaseCards}장</button>`;
}

function centerMHTML(state, ctx) {
  const cur = currentPlayer(state);
  const badge = turnBadgeText(state);
  let h = `<div class="turnline"><span class="em">${cur.avatar}</span><b>${esc(cur.name)}</b>${cur.isAI ? ' (AI)' : ''}${cur.afk && !cur.isAI ? ' <span class="afk-tag">🤖 AI 대행</span>' : ''} 차례 <span class="turncnt">${badge}</span></div>`;
  const afkC = afkCountHTML(state, ctx);
  if (afkC) h += `<div class="afk-line">${afkC}</div>`;
  h += `<div class="curchip">${currentTileChipHTML(state, cur)}</div>`;
  h += `<div class="dice-row">${diceHTML(state)}</div>`;
  h += `<div class="center-actions">${primaryBtnHTML(state, ctx, cur)}`;
  const jb = jailBtnsHTML(state, ctx, cur);
  if (jb) h += `<div class="jail-row">${jb}</div>`;
  h += `</div>`;
  const lb = loanBtnHTML(state, ctx, cur);
  h += `<div class="center-subrow"><button class="card-btn" type="button" data-act="hand">🃏 랜덤 카드 <span class="cnt">${handCount(cur)}장</span></button>${lb}${afkResumeHTML(ctx, cur)}</div>`;
  h += `<div class="log-m">${logsHTML(state, 2, 'line') || '<div class="log-line">아직 기록이 없어요</div>'}</div>`;
  return h;
}

function centerPCHTML(state, ctx) {
  const cur = currentPlayer(state);
  const badge = turnBadgeText(state);
  const d = state.dice;
  let h = `<div class="cp-turn"><span class="em">${cur.avatar}</span><b>${esc(cur.name)}</b>${cur.isAI ? ' (AI)' : ''}${cur.afk && !cur.isAI ? ' <span class="afk-tag">🤖 AI 대행</span>' : ''} 차례 <span class="turncnt">${badge}</span> ${afkCountHTML(state, ctx)}</div>`;
  h += `<div class="cp-dice">${diceHTML(state)}<span class="dice-sum">${ANIM.busy && ANIM.rolling ? '🎲 굴리는 중…' : (d ? `${d[0]} + ${d[1]} = <b>${d[0] + d[1]}</b>` : '주사위를 굴려 주세요')}</span></div>`;
  h += `<div class="cp-actions">${primaryBtnHTML(state, ctx, cur)}<button class="card-btn" type="button" data-act="hand">🃏 랜덤 카드 <span class="cnt">${handCount(cur)}장</span></button>${loanBtnHTML(state, ctx, cur)}${afkResumeHTML(ctx, cur)}</div>`;
  const jb = jailBtnsHTML(state, ctx, cur);
  if (jb) h += `<div class="cp-jail-row">${jb}</div>`;
  h += `<div class="cp-tile"><div class="ct-cap">현재 칸</div>${currentTilePCHTML(state, cur)}</div>`;
  h += `<div class="cp-groups"><span class="cg-cap">색 그룹 독점</span>${groupChipsHTML(state)}</div>`;
  h += `<div class="cp-log"><div class="log-cap">최근 로그</div>${logsHTML(state, 6, 'line')}</div>`;
  return h;
}

function playersMHTML(state, ctx) {
  const cur = currentPlayer(state);
  return state.players.map((p) => {
    const isCur = cur && p.id === cur.id && !p.bankrupt;
    const isMe = ctx.online ? p.id === ctx.myId : false;
    let badges = '';
    if (p.bankrupt) badges += '<span class="pbadge out">파산</span>';
    else if (isCur) badges += `<span class="pbadge myturn">${ctx.online ? (isMe ? '내 차례' : '차례') : '차례'}</span>`;
    if (p.isAI) badges += '<span class="pbadge ai">AI</span>';
    if (p.afk && !p.isAI && !p.bankrupt) badges += '<span class="pbadge afk">🤖 대행</span>';
    if (p.jail > 0 && !p.bankrupt) badges += `<span class="pbadge jail">🌙 ${p.jail}</span>`;
    const loanChip = p.loan > 0 && !p.bankrupt ? `<span class="ploan">🏦 대출 ${p.loanTurns}턴 남음</span>` : '';
    return `<div class="pcard ${isCur ? 'cur' : ''} ${p.bankrupt ? 'out' : ''}" data-pid="${p.id}" style="--pc:${p.color}">
      <div class="pava">${p.avatar}</div>
      <div class="pinfo">
        <div class="pname">${esc(p.name)} ${badges}<span class="pprops">상권 ${propCount(p)}곳</span></div>
        <div class="pstats">현금 <b>${won(p.cash)}</b><em>·</em>총자산 <b>${won(totalAssets(state, p))}</b>${loanChip}</div>
      </div>
    </div>`;
  }).join('');
}

function playersPCHTML(state, ctx) {
  const cur = currentPlayer(state);
  const ranked = rankedPlayers(state);
  const maxAssets = Math.max(1, ...ranked.map((p) => totalAssets(state, p)));
  return ranked.map((p, idx) => {
    const isCur = cur && p.id === cur.id && !p.bankrupt;
    const isMe = ctx.online ? (p.id === ctx.myId && isCur) : false;
    let badges = '';
    if (p.bankrupt) badges += '<span class="badge-out">파산</span>';
    else if (isCur) badges += `<span class="badge-turn">${ctx.online ? (isMe ? '내 차례' : '차례') : '차례'}</span>`;
    if (p.isAI) badges += '<span class="badge-ai">AI</span>';
    if (p.afk && !p.isAI && !p.bankrupt) badges += '<span class="badge-afk">🤖 AI 대행</span>';
    if (p.jail > 0 && !p.bankrupt) badges += `<span class="badge-jail">🌙 ${p.jail}턴</span>`;
    if (p.loan > 0 && !p.bankrupt) badges += `<span class="badge-loan">🏦 대출 ${won(p.loan)} · ${p.loanTurns}턴</span>`;
    const pct = Math.max(4, Math.round((totalAssets(state, p) / maxAssets) * 100));
    return `<div class="pl-row ${isCur ? 'me' : ''} ${p.bankrupt ? 'out' : ''}" data-pid="${p.id}" style="--pc:${p.color}">
      <span class="pl-rank r${idx + 1 <= 2 ? idx + 1 : ''}">${idx + 1}</span>
      <div class="pl-ava">${p.avatar}</div>
      <div class="pl-main">
        <div class="pl-name">${esc(p.name)} ${badges}</div>
        <div class="pl-stats"><span>현금 <b>${won(p.cash)}</b></span><span>총자산 <b>${won(totalAssets(state, p))}</b></span></div>
        <div class="pl-bar"><i style="width:${pct}%"></i></div>
      </div>
      <span class="pl-props">상권 <b>${propCount(p)}</b></span>
    </div>`;
  }).join('');
}

function buildLegendHTML(pc) {
  const tiers = pc
    ? `<div class="lg-p-tiers">
        <span class="lg-p-tier"><svg class="bi"><use href="#b1"/></svg><span><em>1단계</em><b>팝업 매대</b></span></span>
        <span class="lg-p-tier"><svg class="bi"><use href="#b2"/></svg><span><em>2단계</em><b>직영 매장</b></span></span>
        <span class="lg-p-tier"><svg class="bi"><use href="#b3"/></svg><span><em>3단계</em><b>본사 타워</b></span></span>
      </div>`
    : `<div class="lg-row lg-tiers">
        <span class="lg-item"><svg class="bi"><use href="#b1"/></svg>1단계 팝업 매대</span><span class="lg-arrow">›</span>
        <span class="lg-item"><svg class="bi"><use href="#b2"/></svg>2단계 직영 매장</span><span class="lg-arrow">›</span>
        <span class="lg-item"><svg class="bi"><use href="#b3"/></svg>3단계 본사 타워</span>
      </div>`;
  const keys = GROUP_ORDER;
  let rows = '';
  for (let r = 0; r < 2; r++) {
    const part = keys.slice(r * 4, r * 4 + 4);
    if (pc) {
      rows += `<div class="lg-p-row">${part.map((k) => `<span class="lg-p-chip"><i style="background:${GROUPS[k].color}"></i>${GROUPS[k].name}</span>`).join('')}</div>`;
    } else {
      rows += `<div class="lg-row lg-groups">${part.map((k) => `<span class="lg-chip"><i style="background:${GROUPS[k].color}"></i>${GROUPS[k].name}</span>`).join('')}</div>`;
    }
  }
  return tiers + rows;
}

function renderInvitePanel(room) {
  const url = inviteUrl(room.code);
  $('#inviteUrlPC').textContent = url;
  const lock = room.visibility === 'password'
    ? '<span class="lock-chip">🔒 비밀방</span> 비밀번호 방'
    : room.visibility === 'invite'
      ? '<span class="lock-chip">🔗 초대 전용</span> 링크·QR 전용'
      : '<span class="lock-chip" style="background:#E8F3FF;color:#1B64DA">🌐 공개방</span> 공개방';
  $('#inviteRoomPC').innerHTML = lock;
  if (S.lastQrUrl !== url) {
    const cvs = $('#qrCanvasPC');
    if (cvs && window.MB_QR) {
      try { window.MB_QR.draw(cvs, url, { size: 208, quiet: 3 }); S.lastQrUrl = url; } catch (e) { /* ignore */ }
    }
  }
}

function renderChat(room) {
  const myId = S.profile ? S.profile.pid : null;
  const chat = room.chat || [];
  const box = $('#chatMsgs');
  if (box) {
    box.innerHTML = chat.slice(-40).map((m) => msgHTML(m, myId)).join('');
    box.scrollTop = box.scrollHeight;
  }
  const onlineCount = (room.players || []).filter((p) => p.connected).length;
  const meta = $('#chatMeta'); if (meta) meta.textContent = `${onlineCount}명 접속`;
  const flash = $('#chatFlash');
  if (flash) {
    const last = chat[chat.length - 1];
    if (last) {
      flash.hidden = false;
      flash.innerHTML = last.kind === 'react'
        ? `<span class="cf-re">${esc(last.text)}</span> <b>${esc(last.name)}</b>`
        : `<b>${esc(last.avatar)} ${esc(last.name)}</b> · ${esc(last.text)}`;
    } else { flash.hidden = true; flash.innerHTML = ''; }
  }
}

// ── 결정(모달) ───────────────────────────────────────────
function renderDecision(ctx) {
  const { state } = ctx;
  const cur = currentPlayer(state);
  const root = $('#decisionRoot');
  const kind = decisionKind(state, ctx);
  dbg('rd kind=' + kind, 'ph=' + state.phase, 'busy=' + ANIM.busy, 'cur=' + (cur && cur.id.slice(-4)), 'my=' + (ctx.myId || '').slice(-4));
  if (!kind) {
    if (S.lastDecisionKey) { root.innerHTML = ''; S.lastDecisionKey = ''; }
    return;
  }
  const key = JSON.stringify({
    k: kind, st: state.status, ph: state.phase, t: state.turn, pend: state.pending, card: state.currentCard,
    cash: state.players.map((p) => [p.cash, p.releaseCards, p.skip100, p.skip50, p.skip30, p.loan, p.loanTurns, p.loanUsed]), props: state.players.map((p) => p.props),
    jail: cur ? cur.jail : 0, host: ctx.room ? ctx.room.hostId : null, mode: state.mode, reason: state.endReason,
  });
  if (key === S.lastDecisionKey) { dbg('rd same-key skip'); return; }
  dbg('rd render kind=' + kind);
  let html = '';
  if (kind === 'result') html = resultModalHTML(state, ctx);
  else if (kind === 'buy') html = buyModalHTML(state, cur);
  else if (kind === 'toll') html = tollModalHTML(state, cur);
  else if (kind === 'card') html = cardModalHTML(state);
  else if (kind === 'debt') html = debtModalHTML(state, cur);
  else if (kind === 'build') html = buildModalHTML(state, cur);
  else if (kind === 'invest') html = investModalHTML(state, cur);
  if (kind === 'card') playSfx('card');
  if (kind === 'result') playSfx('win');
  // 모달을 만든 뒤에 키를 저장한다 — 생성 중 오류가 나도 모달이 영영 막히지 않게
  S.lastDecisionKey = key;
  root.innerHTML = html;
}

function decisionKind(state, ctx) {
  if (ANIM.busy) return null;
  if (state.status === 'finished') return 'result';
  const cur = currentPlayer(state);
  if (!cur) return null;
  if (cur.isAI) return null; // AI 차례에는 결정 모달을 띄우지 않는다
  if (cur.afk) return null;  // AI 대행 중인 사람에게도 모달 대신 중앙 '🤖 AI 대행 중' + 복귀 버튼만
  if (!iControl(ctx, cur)) return null;
  if (state.phase === 'buy' || state.phase === 'toll' || state.phase === 'card' || state.phase === 'debt' || state.phase === 'build' || state.phase === 'invest') return state.phase;
  return null;
}

function cashLineHTML(cur, short) {
  return `<div class="cash-line ${short ? 'short' : ''}"><span>내 현금</span><b>${won(cur.cash)}</b></div>`;
}

function buyModalHTML(state, cur) {
  const tile = state.pending.tile;
  const t = TILES[tile];
  const g = GROUPS[t.g];
  const c0 = costOf(tile, 0), c1 = costOf(tile, 1), c2 = costOf(tile, 2), c3 = costOf(tile, 3);
  const t0 = tollOf(tile, 0, false), t0m = tollOf(tile, 0, true);
  const canLand = cur.cash >= c0;
  return `<div class="modal-overlay"><div class="modal buy-modal">
    <div class="m-top"><span class="m-kicker">빈 땅 도착</span><span class="m-grp"><i style="background:${g.color}"></i>${g.name}</span></div>
    <div class="m-title">🏞️ ${t.name}</div>
    <div class="tier-row four">
      <div class="tier-card on"><span class="tc-lv">0단계</span><span class="tc-ic">🏞️</span><b>땅</b><span class="tc-cost">${won(c0)}</span></div>
      <div class="tier-card"><span class="tc-lv">1단계</span><span class="tc-ic">🏪</span><b>팝업 매대</b><span class="tc-cost">+${won(c1)}</span></div>
      <div class="tier-card"><span class="tc-lv">2단계</span><span class="tc-ic">🏬</span><b>직영 매장</b><span class="tc-cost">+${won(c2)}</span></div>
      <div class="tier-card"><span class="tc-lv">3단계</span><span class="tc-ic">🏢</span><b>본사 타워</b><span class="tc-cost">+${won(c3)}</span></div>
    </div>
    <div class="toll-chips">
      <span class="toll-chip">땅 통행료 <b>${won(t0)}</b></span>
      <span class="toll-chip mono">독점 <b>${won(t0m)}</b></span>
    </div>
    ${cashLineHTML(cur, !canLand)}
    ${loanBoxHTML(cur, Math.max(0, c0 - cur.cash))}
    <div class="m-actions row">
      <button class="m-btn ghost" type="button" data-act="pass">넘기기</button>
      <button class="m-btn primary" type="button" data-act="buy" ${canLand ? '' : 'disabled'}>🏞️ 땅 매입 ${won(c0)}</button>
    </div>
  </div></div>`;
}

function tollModalHTML(state, cur) {
  const tile = state.pending.tile;
  const t = TILES[tile];
  const owner = tileOwner(state, tile);
  if (!owner) return '';
  const lv = owner.props[tile];
  const mono = ownsGroup(state, owner, t.g);
  const boost = boostOf(state, tile);
  const toll = tollFor(state, tile);
  const skipBtns = ['skip100', 'skip50', 'skip30'].map((kind) => {
    const n = cur[kind] || 0;
    if (n <= 0) return '';
    const pay = Math.round(toll * (1 - SKIP_RATE[kind]));
    const amt = pay <= 0 ? '전액 면제' : `−${won(pay)}`;
    return `<button class="m-btn yellow skip-btn" type="button" data-act="use_skip" data-kind="${kind}">${SKIP_CARDS[kind].icon} ${SKIP_CARDS[kind].name.replace('통행료 ', '')} <span class="cnt">${n}</span> · ${amt}</button>`;
  }).join('');
  return `<div class="modal-overlay"><div class="modal">
    <div class="m-top"><span class="m-kicker">통행료</span><span class="m-grp"><i style="background:${GROUPS[t.g].color}"></i>${GROUPS[t.g].name}</span></div>
    <div class="m-title">💸 ${t.name}</div>
    <div class="owner-row">
      <span class="owner-chip" style="--pc:${owner.color}"><span class="oc-ava">${owner.avatar}</span><b>${esc(owner.name)}</b></span>
      <span class="lv-chip">${lvFull(lv)}</span>
      ${mono ? '<span class="mono-chip">독점 ×2</span>' : ''}
      ${boost > 0 ? `<span class="boost-chip">📈 인상 +${boost}%</span>` : ''}
    </div>
    <div class="amount-cards">
      <div class="amt-card due"><span>통행료</span><b>-${won(toll)}</b></div>
      <div class="amt-card"><span>통행료율</span><b>${Math.round(TOLL_RATE[lv] * 100)}%${mono ? ' ×2' : ''}${boost > 0 ? ' +' + boost + '%' : ''}</b></div>
    </div>
    ${cashLineHTML(cur, cur.cash < toll)}
    ${loanBoxHTML(cur, Math.max(0, toll - cur.cash))}
    <div class="m-actions">
      ${skipBtns}
      <button class="m-btn primary" type="button" data-act="pay_toll">통행료 납부 ${won(toll)}</button>
    </div>
  </div></div>`;
}

function cardModalHTML(state) {
  const c = state.currentCard || { icon: '🃏', title: '랜덤 카드', text: '', timing: 'instant' };
  const keep = c.timing === 'keep';
  const badge = keep
    ? '<span class="timing-badge keep">🎒 보유 후 사용</span>'
    : '<span class="timing-badge instant">⚡ 즉시 발동</span>';
  return `<div class="modal-overlay"><div class="modal narrow">
    <div class="m-top"><span class="m-kicker">🃏 랜덤 카드</span>${badge}</div>
    <div class="m-card"><span class="m-emoji">${esc(c.icon)}</span><div><div class="m-ctitle">${esc(c.title)}</div><div class="m-ctext">${esc(c.text)}</div></div></div>
    ${c.note ? `<div class="m-note">${esc(c.note)}</div>` : ''}
    <div class="m-actions"><button class="m-btn yellow" type="button" data-act="card_ok">확인</button></div>
  </div></div>`;
}

function debtModalHTML(state, cur) {
  const { amount, creditor, reason } = state.pending;
  let toWhom = '🏦 은행';
  if (creditor === 'pot') toWhom = '🍖 회식비 적립금';
  else if (creditor !== 'bank') {
    const c = findPlayer(state, creditor);
    if (c) toWhom = `${c.avatar} ${esc(c.name)}`;
  }
  const owned = Object.keys(cur.props).map(Number).sort((a, b) => sellValue(b, cur.props[b]) - sellValue(a, cur.props[a]));
  const rows = owned.map((tile) => {
    const t = TILES[tile]; const lv = cur.props[tile];
    const bSell = lv >= 1 ? sellBuildingValue(tile, lv) : 0;
    return `<div class="sell-row">
      <i style="background:${GROUPS[t.g] ? GROUPS[t.g].color : '#C8CDD4'}"></i>
      <div class="sr-main"><span class="sr-name">${t.name}</span><span class="sr-meta">${lvFull(lv)}</span></div>
      <div class="sr-btns">
        ${lv >= 1 ? `<button type="button" class="bsell" data-act="sell_building" data-tile="${tile}">건물만 +${won(bSell)}</button>` : ''}
        <button type="button" data-act="sell" data-tile="${tile}">전체 +${won(sellValue(tile, lv))}</button>
      </div>
    </div>`;
  }).join('');
  const enough = cur.cash >= amount;
  const totalAll = owned.reduce((s, tile) => s + sellValue(tile, cur.props[tile]), 0);
  return `<div class="modal-overlay"><div class="modal debt-modal">
    <div class="m-top"><span class="m-kicker">⚠️ 현금 부족</span></div>
    <div class="m-title">${esc(reason)} ${won(amount)}</div>
    <div class="chip-row">
      <span class="mini-chip">→ ${toWhom}</span>
      <span class="mini-chip">매각가 80%</span>
      <span class="mini-chip">현금 ${won(cur.cash)}</span>
      ${enough ? '' : `<span class="mini-chip due">부족 ${won(amount - cur.cash)}</span>`}
    </div>
    ${loanBoxHTML(cur, Math.max(0, amount - cur.cash), { collapsed: false, hideUsed: true })}
    <div class="sell-list">${rows || '<div class="sell-empty">보유 상권 없음</div>'}</div>
    ${owned.length ? `<button class="m-btn ghost small sell-all-btn" type="button" data-act="sell_all">🏷️ 보유 상권 모두 매각 +${won(totalAll)}</button>` : ''}
    <div class="m-actions">
      <button class="m-btn primary" type="button" data-act="debt_pay" ${enough ? '' : 'disabled'}>${won(amount)} 납부</button>
      <button class="m-btn danger" type="button" data-act="bankrupt">💥 파산</button>
    </div>
  </div></div>`;
}

function resultModalHTML(state, ctx) {
  const winner = state.players.find((p) => p.id === state.winnerId);
  const me = S.profile ? S.profile.pid : null;
  const rows = (state.ranking || []).map((r) => {
    const gp = state.players.find((x) => x.id === r.id);
    return `<div class="rank-row ${r.id === me ? 'me' : ''}" style="--pc:${r.color}">
    <span class="rk r${r.rank <= 3 ? r.rank : ''}">${r.rank}</span>
    <span class="ra">${r.avatar}</span>
    <span class="rn">${esc(r.name)}${r.isAI ? ' <small style="color:#8B95A1;font-weight:700">AI</small>' : ''}${r.bankrupt ? ' <small style="color:#B42318;font-weight:700">파산</small>' : ''}${gp && gp.kicked ? ' <small style="color:#B42318;font-weight:700">⏱️ 잠수 퇴장</small>' : ''}</span>
    <span class="rs"><b>총자산 ${won(r.assets)}</b>현금 ${won(r.cash)} · 상권 ${r.props}곳</span>
  </div>`;
  }).join('');
  let actions = '';
  if (ctx.online) {
    const isHost = ctx.room && ctx.room.hostId === me;
    if (isHost) {
      actions = `<div class="m-actions"><button class="m-btn primary" type="button" data-act="restart_online">🔁 같은 멤버로 다시 하기</button><button class="m-btn ghost" type="button" data-act="to_lobby">로비로 돌아가기</button></div>`;
    } else {
      const watching = !state.players.some((p) => p.id === me);
      const kickedMe = state.players.some((p) => p.id === me && p.kicked);
      const note = kickedMe ? '⏱️ 잠수(AI 대행)로 강제 퇴장 · 다음 판 불참' : (watching ? '👀 관전 중 · 방장이 다시 시작하면 합류' : '방장만 다시 시작 가능');
      actions = `<div class="m-actions"><button class="m-btn ghost" type="button" data-act="to_lobby">로비로 돌아가기</button></div>`
        + `<div class="chip-row center"><span class="mini-chip${kickedMe ? ' due' : ''}">${note}</span></div>`;
    }
  } else {
    actions = `<div class="m-actions row"><button class="m-btn ghost" type="button" data-act="to_lobby">로비로</button><button class="m-btn primary" type="button" data-act="again_local">🔁 한 판 더</button></div>`;
  }
  return `<div class="modal-overlay"><div class="modal">
    <div class="result-hero">
      <div class="result-crown">🏆</div>
      <div class="result-winner">${winner ? `${winner.avatar} ${esc(winner.name)}${winner.isAI ? ' (AI)' : ''}` : '게임 종료'} 승리!</div>
      <div class="result-reason">${MODES[state.mode].name} · ${esc(state.endReason || '')}</div>
    </div>
    <div class="rank-list">${rows}</div>
    ${actions}
  </div></div>`;
}

function handModalHTML(cur, state, ctx) {
  const myTurn = !!(state && state.status === 'playing' && state.phase === 'idle' && cur && !cur.isAI && (!ctx || iControl(ctx, cur)));
  const canBoost = myTurn && Object.keys(cur.props || {}).length > 0;
  const rows = [
    { icon: '🛌', name: '야근 면제권', kw: '야근지옥 탈출', n: cur.releaseCards || 0 },
    { icon: SKIP_CARDS.skip100.icon, name: SKIP_CARDS.skip100.name, kw: '통행료 전액 면제', n: cur.skip100 || 0 },
    { icon: SKIP_CARDS.skip50.icon, name: SKIP_CARDS.skip50.name, kw: '통행료 절반만 납부', n: cur.skip50 || 0 },
    { icon: SKIP_CARDS.skip30.icon, name: SKIP_CARDS.skip30.name, kw: '통행료 70%만 납부', n: cur.skip30 || 0 },
  ];
  const boosts = BOOST_KINDS.map((k) => ({
    key: k, icon: TOLL_BOOST_CARDS[k].icon, name: TOLL_BOOST_CARDS[k].name,
    kw: `내 상권 1곳 통행료 +${TOLL_BOOST_CARDS[k].pct}%`, n: cur[k] || 0,
  }));
  const instant = CARDS.filter((c) => (c.timing || 'instant') === 'instant');
  return `<div class="modal-overlay" data-ui="bg"><div class="modal narrow">
    <div class="m-top"><span class="m-kicker">🃏 랜덤 카드 보유함</span><button class="m-close" type="button" data-ui="close">✕</button></div>
    <div class="m-title">${esc(cur.name)} 보유 카드</div>
    <div class="hand-sec"><span class="timing-badge keep">🎒 보유 후 사용</span><span class="hand-note">통행료 모달에서 골라 씁니다</span></div>
    <div class="hand-cards">
      ${rows.map((r) => `<div class="hand-card ${r.n ? '' : 'zero'}"><span class="hc-ic">${r.icon}</span><div><b>${r.name}</b><span class="hc-kw">${r.kw}</span></div><em class="hc-cnt">${r.n}장</em></div>`).join('')}
    </div>
    <div class="hand-sec"><span class="timing-badge boost">📈 통행료 인상 쿠폰</span><span class="hand-note">내 차례에 상권 1곳을 골라 인상률을 누적합니다</span></div>
    <div class="hand-cards hand-boosts">
      ${boosts.map((r) => `<div class="hand-card ${r.n ? '' : 'zero'}"><span class="hc-ic">${r.icon}</span><div><b>${r.name}</b><span class="hc-kw">${r.kw}</span></div><em class="hc-cnt">${r.n}장</em>${r.n ? `<button class="hc-use" type="button" data-boost-use="${r.key}" ${canBoost ? '' : 'disabled'}>사용</button>` : ''}</div>`).join('')}
    </div>
    ${boosts.some((r) => r.n) && !canBoost ? '<div class="m-note">인상 쿠폰은 <b>내 차례에 주사위를 굴리기 전</b>, 내 상권이 있을 때 쓸 수 있습니다.</div>' : ''}
    <details class="hand-more">
      <summary><span class="timing-badge instant">⚡ 즉시 발동</span><span class="hand-note">${instant.length}종 · 뽑는 즉시 적용</span><span class="hj-caret" aria-hidden="true">▾</span></summary>
      <div class="hand-instant">${instant.map((c) => `<span class="hi-chip">${c.icon} ${c.title}</span>`).join('')}</div>
    </details>
    <div class="m-actions"><button class="m-btn ghost" type="button" data-ui="close">닫기</button></div>
  </div></div>`;
}

function propertyModalHTML(state, ctx, idx) {
  const t = TILES[idx];
  const cur = currentPlayer(state);
  const mine = ctx.online ? (cur && cur.id === ctx.myId) : true;
  let body = '';
  if (t.kind === 'prop') {
    const g = GROUPS[t.g];
    const owner = tileOwner(state, idx);
    const hasOwner = !!owner;
    const lv = hasOwner ? owner.props[idx] : 0;
    const mono = owner ? ownsGroup(state, owner, t.g) : false;
    const boost = hasOwner ? boostOf(state, idx) : 0;
    body += `<div class="m-title">${t.name} <span class="m-grp" style="margin-left:6px"><i style="background:${g.color}"></i>${g.name}</span></div>`;
    body += `<div class="owner-row">${hasOwner
      ? `<span class="owner-chip" style="--pc:${owner.color}"><span class="oc-ava">${owner.avatar}</span><b>${esc(owner.name)}</b></span><span class="lv-chip">${lvFull(lv)}</span>${mono ? '<span class="mono-chip">독점 ×2</span>' : ''}${boost > 0 ? `<span class="boost-chip">📈 인상 +${boost}%</span>` : ''}`
      : '<span class="lv-chip none">주인 없음</span>'}</div>`;
    body += `<div class="amount-cards">${hasOwner
      ? `<div class="amt-card"><span>자산 가치</span><b>${won(valueOf(idx, lv))}</b></div><div class="amt-card${boost > 0 ? ' due' : ''}"><span>통행료</span><b>${won(tollFor(state, idx))}</b></div>${boost > 0 ? `<div class="amt-card"><span>통행료 인상률</span><b>+${boost}%</b></div>` : ''}${lv < 3 ? `<div class="amt-card"><span>${lv + 1}단계 ${LEVEL_NAMES[lv + 1]}</span><b>${won(costOf(idx, lv + 1))}</b></div>` : ''}`
      : `<div class="amt-card"><span>땅 매입가</span><b>${won(costOf(idx, 0))}</b></div><div class="amt-card"><span>땅 통행료</span><b>${won(tollOf(idx, 0, false))}</b></div><div class="amt-card"><span>독점 통행료</span><b>${won(tollOf(idx, 0, true))}</b></div>`}</div>`;
    if (hasOwner && mine && cur && !cur.isAI && owner.id === cur.id && !cur.bankrupt && state.phase === 'idle' && state.status === 'playing') {
      body += `<div class="m-actions">
        ${lv >= 1 ? `<button class="m-btn ghost" type="button" data-property-sell-building="${idx}">🏗️ 건물만 매각 +${won(sellBuildingValue(idx, lv))}</button>` : ''}
        <button class="m-btn ghost" type="button" data-property-sell="${idx}">🏷️ ${lv === 0 ? '땅 매각' : '상권 전체 매각'} +${won(sellValue(idx, lv))}</button>
      </div>`;
    }
  } else if (t.kind === 'corner') {
    const chips = {
      start: [`+${won(SALARY)}`, '월급날 통과·도착'],
      overtime: ['3턴 휴식', `보석금 ${won(JAIL_FINE)}`, '야근 면제권'],
      dinner: [`수령 ${won(state.dinnerPot)}`, '세금 30%·카드 적립'],
      train: ['원하는 칸 1곳', '즉시 이동'],
    }[t.variant] || [];
    body += `<div class="m-title">${t.emoji} ${t.name}</div><div class="chip-row">${chips.map((c) => `<span class="mini-chip">${c}</span>`).join('')}</div>`;
  } else if (t.kind === 'card') {
    body += `<div class="m-title">🃏 랜덤 카드</div><div class="chip-row"><span class="mini-chip">${CARDS.length}종 덱</span><span class="mini-chip">⚡ 즉시 발동 · 🎒 보유 후 사용</span><span class="mini-chip">통행료 100 · 50 · 30%</span><span class="mini-chip">최고가 상권 강제 매각</span></div>`;
  } else if (t.kind === 'tax') {
    body += `<div class="m-title">🧾 세금 납부</div><div class="chip-row"><span class="mini-chip">현금 10%</span><span class="mini-chip">최소 ${won(50)}</span><span class="mini-chip">회식비 적립 ${Math.round(POT_RATE * 100)}%</span><span class="mini-chip">→ 회식비 ${won(state.dinnerPot)}</span></div>`;
  }
  return `<div class="modal-overlay" data-ui="bg"><div class="modal narrow">
    <div class="m-top"><span class="m-kicker">칸 정보</span><button class="m-close" type="button" data-ui="close">✕</button></div>
    ${body}
    <div class="m-actions"><button class="m-btn ghost" type="button" data-ui="close">닫기</button></div>
  </div></div>`;
}

function buildModalHTML(state, cur) {
  // 내 땅·상권에 다시 도착 — 다음 단계(또는 원하는 단계) 건설 선택
  const tile = state.pending.tile;
  const t = TILES[tile];
  const g = GROUPS[t.g];
  const lv = cur.props[tile];
  const opts = [];
  for (let k = lv + 1; k <= 3; k++) {
    let cost = 0;
    for (let j = lv + 1; j <= k; j++) cost += costOf(tile, j);
    opts.push({ k, cost, can: cur.cash >= cost });
  }
  return `<div class="modal-overlay"><div class="modal build-modal">
    <div class="m-top"><span class="m-kicker">🏗️ 내 상권 도착</span><span class="m-grp"><i style="background:${g.color}"></i>${g.name}</span></div>
    <div class="m-title">${lv === 0 ? '🏞️' : (lv === 1 ? '🏪' : (lv === 2 ? '🏬' : '🏢'))} ${t.name} <span class="m-grp" style="margin-left:6px">${lvFull(lv)}</span></div>
    <div class="tier-row four">
      <div class="tier-card ${lv === 0 ? 'on' : 'done'}"><span class="tc-lv">0단계</span><span class="tc-ic">🏞️</span><b>땅</b>${lv === 0 ? `<span class="tc-cost">${won(costOf(tile, 0))}</span>` : '<span class="tc-cost">보유</span>'}</div>
      <div class="tier-card ${lv === 1 ? 'on' : (lv > 1 ? 'done' : '')}"><span class="tc-lv">1단계</span><span class="tc-ic">🏪</span><b>팝업 매대</b><span class="tc-cost">${lv < 1 ? '+' + won(costOf(tile, 1)) : (lv === 1 ? '현재' : '보유')}</span></div>
      <div class="tier-card ${lv === 2 ? 'on' : (lv > 2 ? 'done' : '')}"><span class="tc-lv">2단계</span><span class="tc-ic">🏬</span><b>직영 매장</b><span class="tc-cost">${lv < 2 ? '+' + won(costOf(tile, 2)) : (lv === 2 ? '현재' : '보유')}</span></div>
      <div class="tier-card ${lv === 3 ? 'on' : ''}"><span class="tc-lv">3단계</span><span class="tc-ic">🏢</span><b>본사 타워</b><span class="tc-cost">${lv < 3 ? '+' + won(costOf(tile, 3)) : '현재'}</span></div>
    </div>
    ${cashLineHTML(cur, !opts.some((o) => o.can))}
    ${loanBoxHTML(cur, Math.max(0, costOf(tile, lv + 1) - cur.cash))}
    <div class="m-actions">
      ${opts.map((o) => `<button class="m-btn ${o.k === lv + 1 ? 'primary' : 'yellow'}" type="button" data-act="build_to" data-level="${o.k}" ${o.can ? '' : 'disabled'}>🏗️ ${o.k}단계 ${LEVEL_NAMES[o.k]} ${won(o.cost)}</button>`).join('')}
      <button class="m-btn ghost" type="button" data-act="build_pass">건너뛰기</button>
    </div>
  </div></div>`;
}

// 3단계 본사 타워 재도착 — 현금 10%를 투자해 통행료 +5%
function investModalHTML(state, cur) {
  const tile = state.pending.tile;
  const t = TILES[tile];
  const g = GROUPS[t.g];
  const cost = Math.max(1, Math.round(cur.cash * 0.1));
  const boost = boostOf(state, tile);
  const mono = ownsGroup(state, cur, t.g);
  const nowToll = tollFor(state, tile);
  const afterToll = tollOf(tile, 3, mono, boost + 5);
  return `<div class="modal-overlay"><div class="modal invest-modal">
    <div class="m-top"><span class="m-kicker">🏢 3단계 재도착</span><span class="m-grp"><i style="background:${g.color}"></i>${g.name}</span></div>
    <div class="m-title">🏢 ${t.name} <span class="m-grp" style="margin-left:6px">본사 타워</span></div>
    <p class="m-desc">보유 현금의 <b>10%</b>를 투자해 이 땅의 통행료를 <b>+5%</b> 더 올립니다. 인상률은 단계·독점 통행료에 누적 적용되고, 나중에 건물을 더 짓거나 매각해도 그대로 자동 적용됩니다.</p>
    <div class="amount-cards">
      <div class="amt-card"><span>투자금 (현금 10%)</span><b>${won(cost)}</b></div>
      <div class="amt-card"><span>현재 인상률</span><b>${boost > 0 ? '+' + boost + '%' : '0%'}</b></div>
      <div class="amt-card due"><span>투자 후 통행료</span><b>${won(afterToll)}</b></div>
    </div>
    <div class="chip-row">
      <span class="mini-chip">지금 통행료 ${won(nowToll)}</span>
      <span class="mini-chip">${mono ? '독점 ×2 적용' : '같은 색 독점 아님'}</span>
      <span class="mini-chip">인상 후 누적 +${boost + 5}%</span>
    </div>
    ${cashLineHTML(cur, false)}
    <div class="m-actions row">
      <button class="m-btn ghost" type="button" data-act="invest_pass">건너뛰기</button>
      <button class="m-btn primary" type="button" data-act="invest_boost">📈 +5% 인상 투자 ${won(cost)}</button>
    </div>
  </div></div>`;
}

function openPropertyModal(idx) {
  const ctx = activeGame(); if (!ctx) return;
  showModal(propertyModalHTML(ctx.state, ctx, idx));
}

// 보드 소유·건물 변화 감지 — 새로 매입(buy)되거나 건물이 올라간(build) 칸에 pop-build 연출을 붙인다.
// 연출은 약 0.5초 — 자동 턴 넘김(0.6초) 직전에 건물이 톡 솟아오르는 걸 보고 넘어가게 한다.
function boardMapOf(state) {
  const m = {};
  for (const p of state.players || []) {
    for (const k of Object.keys(p.props || {})) m[k] = { owner: p.id, lv: p.props[k] };
  }
  return m;
}
function trackBoardPop(state) {
  const map = boardMapOf(state);
  if (FX.boardMap) {
    for (const k of Object.keys(map)) {
      const cur = map[k], prev = FX.boardMap[k];
      const bought = !prev;
      const built = !!prev && prev.owner === cur.owner && cur.lv > prev.lv;
      if (bought || built) {
        FX.pop = { tile: Number(k), kind: built ? 'build' : 'buy', until: Date.now() + 520 };
        if (FX.popTimer) clearTimeout(FX.popTimer);
        FX.popTimer = setTimeout(() => { FX.pop = null; FX.popTimer = null; if (S.view === 'game') renderGame(); }, 540);
        break;
      }
    }
  }
  FX.boardMap = map;
}

// ── 돈 흐름 연출 ─────────────────────────────────────
// 현금 변화(이전 → 다음)를 감지해 플레이어 카드에 ±금액을 띄우고, 로그에서 사유·칸 이름을 뽑아
// ‘누가 → 누구에게’ 배너와 카드 사이 💸 칩 비행을 보여 준다. (로컬·온라인·사람·AI 동일)
const MONEY_REASON = [
  [/통행료/, '통행료'],
  [/월급/, '월급'],
  [/세금/, '세금'],
  [/회식비/, '회식비'],
  [/건설/, '건설'],
  [/매입/, '땅 매입'],
  [/매각/, '매각'],
  [/상환/, '대출 상환'],
  [/대출/, '은행 대출'],
  [/파산/, '파산'],
  [/면제권|할인권|랜덤 카드/, '랜덤 카드'],
];
function moneyReasonOf(logs, amt) {
  const hit = logs.filter((l) => l && l.amt !== null && l.amt !== undefined && Math.abs(Math.abs(l.amt) - amt) < 1);
  const l = hit.length ? hit[hit.length - 1] : logs[logs.length - 1];
  if (!l) return { label: '', place: '' };
  const text = String(l.text || '');
  let label = '';
  for (const [re, name] of MONEY_REASON) { if (re.test(text)) { label = name; break; } }
  const paren = text.match(/\(([^)]+)\)/);
  return { label, place: paren ? paren[1] : '' };
}
function trackMoneyFlow(state) {
  FX.pot = state.dinnerPot || 0; // 연출 중에는 이 값(직전 적립금)으로 보드를 그린다
  const now = {};
  for (const p of state.players || []) now[p.id] = p.cash || 0;
  const prev = FX.cash;
  const logLenNow = (state.log || []).length;
  // 새 판(참가자 교체·로그 리셋)이면 이전 현금 기록을 버리고 기준만 잡는다
  const ids = (state.players || []).map((p) => p.id).join(',');
  if (!prev || state.status !== 'playing' || FX.ids !== ids || logLenNow < FX.logLen) {
    FX.cash = now; FX.logLen = logLenNow; FX.ids = ids; return;
  }
  FX.cash = now;
  const logs = (state.log || []).slice(FX.logLen);
  FX.logLen = logLenNow;
  const dec = [], inc = [];
  for (const p of state.players) {
    const d = (now[p.id] || 0) - (prev[p.id] || 0);
    if (d < 0) dec.push({ p, amt: -d });
    else if (d > 0) inc.push({ p, amt: d });
  }
  if (!dec.length && !inc.length) return;
  const flows = [];
  for (const d of dec) {
    const i = inc.findIndex((x) => x && x.amt === d.amt);
    if (i >= 0) { flows.push({ from: d.p, to: inc[i].p, amt: d.amt }); inc[i] = null; }
    else flows.push({ from: d.p, to: null, amt: d.amt });
  }
  for (const x of inc) if (x) flows.push({ from: null, to: x.p, amt: x.amt });
  flows.sort((a, b) => b.amt - a.amt);
  for (const f of flows) Object.assign(f, moneyReasonOf(logs, f.amt));
  playMoneyFx(state, flows);
}
function moneyLayer() {
  let el = document.getElementById('fxMoney');
  if (!el) { el = document.createElement('div'); el.id = 'fxMoney'; el.setAttribute('aria-hidden', 'true'); document.body.appendChild(el); }
  return el;
}
function cardElOf(pid) {
  for (const el of document.querySelectorAll(`[data-pid="${pid}"]`)) {
    const r = el.getBoundingClientRect();
    if (r.width && r.height) return el;
  }
  return null;
}
function rectCenter(el) { const r = el.getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; }
function moneyFloat(el, amt, plus, dur) {
  if (!el) return;
  const layer = moneyLayer();
  const r = el.getBoundingClientRect();
  const d = document.createElement('div');
  d.className = 'money-float ' + (plus ? 'plus' : 'minus');
  d.textContent = (plus ? '+' : '-') + won(Math.abs(amt));
  d.style.left = (r.left + r.width / 2) + 'px';
  d.style.top = (r.top + 4) + 'px';
  layer.appendChild(d);
  if (d.animate) {
    const a = d.animate([
      { transform: 'translate(-50%, 0) scale(.82)', opacity: 0 },
      { transform: 'translate(-50%, -10px) scale(1.06)', opacity: 1, offset: 0.18 },
      { transform: 'translate(-50%, -34px) scale(1)', opacity: 0 },
    ], { duration: dur, easing: 'ease-out', fill: 'both' });
    a.onfinish = () => d.remove();
  }
  setTimeout(() => d.remove(), dur + 400);
}
function flyMoneyChips(a, b, n, dur) {
  const layer = moneyLayer();
  const cx = (a.x + b.x) / 2 + (b.y - a.y) * 0.18;
  const cy = Math.min(a.y, b.y) - Math.max(36, Math.abs(b.x - a.x) * 0.16);
  for (let i = 0; i < n; i++) {
    const chip = document.createElement('div');
    chip.className = 'money-chip';
    chip.textContent = i % 2 ? '🪙' : '💸';
    layer.appendChild(chip);
    const frames = [];
    for (let t = 0; t <= 1.0001; t += 0.125) {
      const x = (1 - t) * (1 - t) * a.x + 2 * (1 - t) * t * cx + t * t * b.x;
      const y = (1 - t) * (1 - t) * a.y + 2 * (1 - t) * t * cy + t * t * b.y;
      frames.push({ transform: `translate(${x - 9}px, ${y - 9}px) scale(${1 - 0.2 * t})`, opacity: t < 0.08 ? 0 : (t > 0.92 ? 0.25 : 1) });
    }
    if (chip.animate) {
      const anim = chip.animate(frames, { duration: dur, delay: i * dur * 0.08, easing: 'cubic-bezier(.3,.1,.4,1)', fill: 'both' });
      anim.onfinish = () => chip.remove();
    }
    setTimeout(() => chip.remove(), dur + 800);
  }
}
function moneyBanner(f, center, dur) {
  const st = centerStack(center);
  const who = (p) => p ? `<span class="mb-who">${p.avatar} ${esc(p.name)}</span>` : '<span class="mb-who">🏦 은행</span>';
  const desc = [f.place, f.label].filter(Boolean).join(' ');
  const el = document.createElement('div');
  el.className = 'money-banner';
  el.innerHTML = `${who(f.from)}<span class="mb-arrow">→</span>${who(f.to)}`
    + `<span class="mb-sep">·</span><span class="mb-desc">${esc(desc || '자금 이동')}</span>`
    + `<b class="mb-amt ${f.to ? 'in' : 'out'}">${won(f.amt)}</b>`;
  stackPush(st, el, dur);
}
// 여러 건의 돈 이동·인상 알림이 겹치지 않게 세로로 싸아 올리는 공용 컨테이너
function centerStack(center) {
  const layer = moneyLayer();
  let st = document.getElementById('fxMoneyStack');
  if (!st) { st = document.createElement('div'); st.id = 'fxMoneyStack'; layer.appendChild(st); }
  if (center) { st.style.left = center.x + 'px'; st.style.top = center.y + 'px'; }
  return st;
}
function pruneStack() {
  const st = document.getElementById('fxMoneyStack');
  if (st && !st.children.length) st.remove();
}
function stackPush(st, el, dur) {
  st.appendChild(el);
  if (el.animate) {
    const a = el.animate([
      { opacity: 0, transform: 'translateY(9px) scale(.9)' },
      { opacity: 1, transform: 'none', offset: 0.14 },
      { opacity: 1, transform: 'none', offset: 0.78 },
      { opacity: 0, transform: 'translateY(-6px) scale(.98)' },
    ], { duration: dur * 2.2, easing: 'ease-out', fill: 'both' });
    a.onfinish = () => { el.remove(); pruneStack(); };
  }
  setTimeout(() => { el.remove(); pruneStack(); }, dur * 2.2 + 600);
}
// 통행료 인상 알림 — "📈 강남 · 통행료 +30% 인상! (누적 +35%)"
function showBoostBanner(lb, dur) {
  const st = centerStack(boardCenter());
  const el = document.createElement('div');
  el.className = 'boost-banner';
  el.innerHTML = `<span class="bb-ic">📈</span><b class="bb-tile">${esc(lb.name)}</b>`
    + `<span class="bb-sep">·</span><span class="bb-txt">통행료 <b>+${lb.add}%</b> 인상!</span>`
    + `<span class="bb-total">(누적 +${lb.total}%)</span>`;
  stackPush(st, el, dur);
}
function trackBoostBanner(state) {
  const lb = state.lastBoost;
  if (!lb || !lb.seq) return;
  if (FX.boostSeq === lb.seq) return;
  FX.boostSeq = lb.seq;
  const dur = FAST ? 260 : 950;
  setTimeout(() => { if (S.view === 'game') showBoostBanner(lb, dur); }, FAST ? 0 : 140);
}
function boardCenter() {
  const board = document.getElementById('board');
  const br = board ? board.getBoundingClientRect() : null;
  return br && br.width
    ? { x: br.left + br.width / 2, y: br.top + br.height * 0.46 }
    : { x: window.innerWidth / 2, y: window.innerHeight / 2 };
}
function playMoneyFx(state, flows) {
  if (!flows.length) return;
  const dur = FAST ? 260 : 950;
  const center = boardCenter();
  for (const f of flows) {
    if (f.from) moneyFloat(cardElOf(f.from.id), -f.amt, false, dur);
    if (f.to) moneyFloat(cardElOf(f.to.id), f.amt, true, dur);
  }
  // 동시 다발 이동 — 최대 4줄까지 세로로 쌓아 서로 가리지 않게 모두 보여 준다
  flows.slice(0, 4).forEach((f, i) => {
    const fromEl = f.from ? cardElOf(f.from.id) : null;
    const toEl = f.to ? cardElOf(f.to.id) : null;
    const a = fromEl ? rectCenter(fromEl) : center;
    const b = toEl ? rectCenter(toEl) : center;
    setTimeout(() => {
      if (S.view !== 'game') return;
      flyMoneyChips(a, b, FAST ? 2 : 4, dur);
      moneyBanner(f, center, dur);
    }, i * (FAST ? 90 : 380));
  });
}

// ── 랜덤 카드 공개 배너 ──────────────────────────────────
// 카드를 뽑은 사람 외의 화면(온라인 상대·같은 화면의 다른 사람·AI 차례를 보는 사람)에도
// 어떤 카드가 나왔는지 잠깐 보여 준다. 클릭을 막지 않고 3.3초 뒤 스스로 사라진다.
let cardRevealTimer = null, cardRevealOutTimer = null;
function hideCardReveal() {
  clearTimeout(cardRevealTimer); clearTimeout(cardRevealOutTimer);
  cardRevealTimer = null; cardRevealOutTimer = null;
  const l = document.getElementById('fxCard');
  if (l) l.innerHTML = '';
}
function showCardReveal(card, drawer) {
  const layer = (() => {
    let el = document.getElementById('fxCard');
    if (!el) { el = document.createElement('div'); el.id = 'fxCard'; el.setAttribute('aria-hidden', 'true'); document.body.appendChild(el); }
    return el;
  })();
  hideCardReveal();
  const keep = card.timing === 'keep';
  const who = drawer ? `${esc(drawer.avatar)} ${esc(drawer.name)}` : '플레이어';
  layer.innerHTML = `<div class="card-reveal ${keep ? 'hold' : 'instant'}">
      <div class="cr-head"><span class="cr-who">${who}</span><span class="cr-kick">🃏 랜덤 카드</span><span class="cr-badge">${keep ? '🎒 보유 후 사용' : '⚡ 즉시 발동'}</span></div>
      <div class="cr-main"><span class="cr-ic">${esc(card.icon || '🃏')}</span><div class="cr-txt"><b>${esc(card.title || '랜덤 카드')}</b><span>${esc(card.text || '')}</span></div></div>
      ${card.note ? `<div class="cr-note">${esc(card.note)}</div>` : ''}
    </div>`;
  playSfx('card');
  const box = layer.firstElementChild;
  cardRevealOutTimer = setTimeout(() => { if (box) box.classList.add('out'); }, 2900);
  cardRevealTimer = setTimeout(() => { if (layer.firstElementChild === box) layer.innerHTML = ''; }, 3320);
}
function trackCardReveal(state, ctx) {
  const card = state.currentCard;
  if (!card) { FX.cardKey = ''; return; }
  const pend = state.pending || {};
  const key = `${state.turnCount}|${state.turn}|${card.id}|${(state.log || []).length}`;
  if (FX.cardKey === key) return;
  FX.cardKey = key;
  // 이 화면에서 카드 모달로 직접 보여 주는 경우(내 차례)에는 배너를 겹쳐 띄우지 않는다
  if (decisionKind(state, ctx) === 'card') return;
  const drawer = (state.players || []).find((p) => p.id === pend.playerId) || currentPlayer(state);
  showCardReveal(card, drawer);
}

// ── 메인 렌더 ────────────────────────────────────────────
// paintGame — 현재 상태(+연출 프레임)를 그린다. 모달·후속 스케줄은 renderGame 이 담당.
function paintGame(ctx) {
  const { online, room } = ctx;
  const state = viewGameState(ctx.state);
  const view = $('#view-game');
  view.classList.toggle('no-chat', !online);
  const cur = currentPlayer(state);
  const mode = MODES[state.mode] || MODES.classic;

  const title = online ? room.title : (S.local.mode === 'solo' ? '🤖 AI 대전' : '📱 한 기기로 같이하기');
  $('#gTitle').textContent = title;
  $('#gMode').textContent = mode.name;
  $('#gTurn').textContent = turnBadgeText(state);
  $('#gCount').textContent = online ? `${room.players.length}/${MAX_PLAYERS}명` : `${state.players.length}명`;

  const warpPick = state.phase === 'warp' && cur && !cur.isAI && !cur.afk && state.status === 'playing' && iControl(ctx, cur);
  const boostCanPick = S.boostPick && state.phase === 'idle' && cur && !cur.isAI && !cur.afk && state.status === 'playing' && iControl(ctx, cur);
  if (S.boostPick && !boostCanPick) S.boostPick = null; // 차례·단계가 바뀌면 인상 모드 종료
  $('#tilesLayer').innerHTML = tilesHTML(state, cur, warpPick, boostCanPick);
  $('#centerM').innerHTML = centerMHTML(state, ctx);
  $('#centerP').innerHTML = centerPCHTML(state, ctx);
  $('#playersM').innerHTML = playersMHTML(state, ctx);
  $('#playersPC').innerHTML = playersPCHTML(state, ctx);
  $('#logPC').innerHTML = logsHTML(state, 14, 'row');
  $('#plMeta').textContent = `${state.players.length}명 참가`;

  // 관전자 배지 (진행 중인 방에 관전자로 합류한 경우)
  const spec = online && state.players && !state.players.some((p) => p.id === ctx.myId);
  const specBar = $('#specBar'); if (specBar) specBar.classList.toggle('hidden', !spec);

  if (online) {
    renderInvitePanel(room);
    renderChat(room);
  } else {
    $('#infoBody').innerHTML = infoBodyHTML(state);
    $('#infoMeta').textContent = mode.short;
  }
  renderFx();
}

function renderGame() {
  const ctx = activeGame(); if (!ctx) return;
  const st = ctx.state;
  if (!st.rollSeq && !st.lastRoll) ANIM.lastRollSeq = 0;
  dbg('rg busy=' + ANIM.busy, 'seq=' + (st.lastRoll && st.lastRoll.seq), 'last=' + ANIM.lastRollSeq, 'ph=' + st.phase, 'turn=' + st.turn, 'tc=' + st.turnCount);
  if (ANIM.busy) return; // 연출이 끝나면 renderGame 이 다시 불린다
  // 주사위·워프 연출이 시작될 차례면 먼저 연출(도착 강조)까지 끝낸다. 돈 흐름·보드 팝은
  // 연출이 끝나 busy=false 로 renderGame 이 다시 불릴 때 — 즉 말이 목적지 칸에 도착한 뒤에만 띄운다.
  if (st.status === 'playing' && st.lastRoll && st.lastRoll.seq !== ANIM.lastRollSeq) {
    ANIM.lastRollSeq = st.lastRoll.seq;
    playRollAnimation(ctx, st.lastRoll);
    return;
  }
  if (st.status === 'playing' && st.lastWarp && st.lastWarp.seq !== ANIM.lastWarpSeq) {
    ANIM.lastWarpSeq = st.lastWarp.seq;
    playWarpAnimation(ctx, st.lastWarp);
    return;
  }
  trackBoardPop(st);
  trackMoneyFlow(st);
  trackBoostBanner(st);
  trackCardReveal(st, ctx);
  paintGame(ctx);
  renderDecision(ctx);
  scheduleFollowUps(ctx);
}

function infoBodyHTML(state) {
  const mode = MODES[state.mode];
  const chips = [
    ['시작', won(START_CASH)],
    ['월급', won(SALARY)],
    ['땅 통행료', '10%'],
    ['독점 통행료', '×2'],
    ['매각', '80%'],
    ['은행 대출', '1회 자유'],
  ];
  return `<div class="rule-chips">${chips.map(([k, v]) => `<span class="rule-chip"><em>${k}</em><b>${v}</b></span>`).join('')}</div>
    <div class="rule-now"><span>${mode.icon} ${mode.short}</span><span>턴 <b>${state.turnCount}</b>${state.mode === 'speed15' ? `/${SPEED_TURNS}` : ''} · ${state.players.length}명</span></div>`;
}

// ═════════════════════════════════════════════════════════
//  액션 전송
// ═════════════════════════════════════════════════════════
function sendRoom(obj) {
  const ws = S.online.ws;
  if (!ws || ws.readyState !== 1) { toast('연결이 끊겼어요. 잠시 후 다시 시도해 주세요.'); return false; }
  try { ws.send(JSON.stringify(obj)); return true; } catch (e) { toast('전송하지 못했어요.'); return false; }
}

const ACTION_SFX = {
  buy: 'buy', build: 'build', build_to: 'build', invest_boost: 'build', use_boost: 'build',
  pay_toll: 'toll', use_skip: 'toll', warp: 'card',
  sell: 'salary', sell_building: 'salary', sell_all: 'salary', debt_pay: 'salary', end_turn: 'turn',
};
function act(action) {
  if (ANIM.busy) return;
  const ctx = activeGame(); if (!ctx) return;
  if (ctx.online) {
    sendRoom({ t: 'action', action });
    if (action && ACTION_SFX[action.type]) playSfx(ACTION_SFX[action.type]);
    return;
  }
  const st = S.local.state; const cur = currentPlayer(st);
  if (!cur) return;
  if (cur.isAI) return; // AI 차례에는 사람이 조작하지 않는다
  const res = applyAction(st, cur.id, action);
  if (!res.ok) { toast(res.error || '할 수 없는 동작이에요.'); return; }
  if (action && ACTION_SFX[action.type]) playSfx(ACTION_SFX[action.type]);
  renderGame();
}

function actFromUI(action) {
  // 결과 화면 등에서 버튼 잠금 방지용: 즉시 반영 전에 중복 클릭만 막는다
  act(action);
}

// ═════════════════════════════════════════════════════════
//  초대 링크 · QR 모달
// ═════════════════════════════════════════════════════════
function openInviteModal(kind) {
  const room = S.online.room; if (!room) { toast('온라인 방에서만 초대할 수 있어요.'); return; }
  const url = inviteUrl(room.code);
  if (kind === 'qr') {
    showModal(`<div class="modal-overlay" data-ui="bg"><div class="modal narrow">
      <div class="m-top"><span class="m-kicker">▦ QR 코드로 초대</span><button class="m-close" type="button" data-ui="close">✕</button></div>
      <div class="m-title">${esc(room.title)}</div>
      <p class="m-desc">QR을 찍거나 링크를 열면 닉네임·아바타만 고르고 바로 이 방으로 입장해요.</p>
      <div class="qr-modal-box"><canvas id="qrCanvasModal" width="432" height="432" role="img" aria-label="초대 QR 코드"></canvas></div>
      <div class="invite-modal-url">${esc(url)}</div>
      <div class="m-actions row">
        <button class="m-btn ghost" type="button" data-invite-copy="${esc(url)}">복사</button>
        <button class="m-btn primary" type="button" data-ui="close">닫기</button>
      </div>
    </div></div>`);
    const cvs = $('#qrCanvasModal');
    if (cvs && window.MB_QR) { try { window.MB_QR.draw(cvs, url, { size: 216, quiet: 4 }); } catch (e) { /* ignore */ } }
  } else {
    showModal(`<div class="modal-overlay" data-ui="bg"><div class="modal narrow">
      <div class="m-top"><span class="m-kicker">🔗 초대 링크</span><button class="m-close" type="button" data-ui="close">✕</button></div>
      <div class="m-title">링크를 복사해서 보내세요</div>
      <p class="m-desc">링크를 연 사람은 바로 이 방으로 입장해요.${room.visibility === 'password' ? ' 비밀번호 방도 링크로는 바로 들어와요.' : ''}</p>
      <div class="m-field"><div class="invite-modal-url">${esc(url)}</div></div>
      <div class="m-actions row">
        <button class="m-btn primary" type="button" data-invite-copy="${esc(url)}">링크 복사</button>
        <button class="m-btn ghost" type="button" data-ui="close">닫기</button>
      </div>
    </div></div>`);
  }
}

function openChatModal() {
  const room = S.online.room; if (!room) return;
  const chat = room.chat || [];
  const me = S.profile ? S.profile.pid : null;
  showModal(`<div class="modal-overlay" data-ui="bg"><div class="modal narrow">
    <div class="m-top"><span class="m-kicker">💬 채팅</span><button class="m-close" type="button" data-ui="close">✕</button></div>
    <div class="chat-modal-msgs" id="chatModalMsgs">${chat.length ? chat.slice(-60).map((m) => msgHTML(m, me)).join('') : '<p class="m-note">아직 채팅이 없어요.</p>'}</div>
    <div class="m-actions"><button class="m-btn ghost" type="button" data-ui="close">닫기</button></div>
  </div></div>`);
  const box = $('#chatModalMsgs'); if (box) box.scrollTop = box.scrollHeight;
}

function openLeaveConfirm() {
  const online = !!S.online.room;
  const msg = online
    ? '방에서 나가도 좌석은 남아 있어요. 초대 링크로 다시 들어오면 이어서 플레이할 수 있어요.'
    : '지금 나가면 이 판은 처음부터 다시 시작해야 해요.';
  showModal(`<div class="modal-overlay" data-ui="bg"><div class="modal narrow">
    <div class="m-top"><span class="m-kicker">나가기</span><button class="m-close" type="button" data-ui="close">✕</button></div>
    <div class="m-title">게임에서 나갈까요?</div>
    <p class="m-desc">${msg}</p>
    <div class="m-actions row"><button class="m-btn ghost" type="button" data-ui="close">계속 하기</button><button class="m-btn danger" type="button" id="leaveConfirmBtn">나가기</button></div>
  </div></div>`);
  $('#leaveConfirmBtn').addEventListener('click', () => {
    closeModal();
    if (S.online.room) { sendRoom({ t: 'leave' }); leaveRoomToLobby(); }
    else goLobby();
  });
}

// ═════════════════════════════════════════════════════════
//  이벤트 바인딩
// ═════════════════════════════════════════════════════════
function bindEvents() {
  // 아바타 선택 (로비)
  $('#avatarGrid').addEventListener('click', (e) => {
    const b = e.target.closest('[data-avatar]'); if (!b) return;
    S.draftAvatar = b.dataset.avatar;
    renderAvatarGrids();
  });
  $('#nickInput').addEventListener('input', (e) => { S.draftName = e.target.value; e.target.dataset.touched = '1'; });
  $('#btnSaveProfile').addEventListener('click', () => {
    const name = (S.draftName || '').trim().slice(0, 12);
    if (!name) { toast('닉네임을 입력해 주세요.'); $('#nickInput').focus(); return; }
    resolveProfile(false);
    toast('프로필을 저장했어요.');
  });

  // 방 만들기 설정
  $('#visPublic').addEventListener('click', () => { S.create.vis = 'public'; syncCreateUI(); });
  $('#visPrivate').addEventListener('click', () => { S.create.vis = 'private'; syncCreateUI(); });
  $('#optPin').addEventListener('click', () => { S.create.lock = 'pin'; syncCreateUI(); $('#pinInput').focus(); });
  $('#optInvite').addEventListener('click', () => { S.create.lock = 'invite'; syncCreateUI(); });
  $('#pinInput').addEventListener('input', (e) => {
    e.target.value = e.target.value.replace(/\D/g, '').slice(0, 4);
    S.create.pin = e.target.value;
  });
  $('#modeCards').addEventListener('click', (e) => {
    const b = e.target.closest('[data-mode]'); if (!b) return;
    S.create.mode = b.dataset.mode; syncCreateUI();
  });

  $('#btnCreateRoom').addEventListener('click', onCreateRoom);
  $('#btnSolo').addEventListener('click', openSoloModal);
  $('#btnLocal').addEventListener('click', openLocalModal);
  $('#btnRefreshRooms').addEventListener('click', () => { fetchRooms(); connectLobbyWS(); });

  $('#roomsList').addEventListener('click', (e) => {
    const b = e.target.closest('[data-enter]'); if (!b) return;
    onEnterRoom(b.dataset.enter);
  });

  // 초대 첫 방문 설정 화면
  $('#avatarGrid2').addEventListener('click', (e) => {
    const b = e.target.closest('[data-avatar]'); if (!b) return;
    S.setup.avatar = b.dataset.avatar;
    renderAvatarGrids();
  });
  $('#btnSetupGo').addEventListener('click', () => {
    const name = ($('#nickInput2').value || '').trim().slice(0, 12);
    if (!name) { toast('닉네임을 입력해 주세요.'); $('#nickInput2').focus(); return; }
    const p = { pid: newPid(), name, avatar: S.setup.avatar };
    S.profile = p; persistProfile(p); S.draftName = name; S.draftAvatar = S.setup.avatar;
    joinFromLink(S.setup.code);
  });
  $('#btnSetupBack').addEventListener('click', () => { goLobbySilently(); renderLobbyStatic(); });

  // 대기실
  $('#wrCopy').addEventListener('click', async () => {
    const room = S.online.room; if (!room) return;
    const ok = await copyText(inviteUrl(room.code));
    toast(ok ? '초대 링크를 복사했어요.' : '복사에 실패했어요. 링크를 길게 눌러 복사해 주세요.');
  });
  $('#wrCode').addEventListener('click', async () => {
    const room = S.online.room; if (!room) return;
    const ok = await copyText(room.code);
    toast(ok ? `방 코드 ${room.code} 복사 완료` : room.code);
  });
  $('#wrQr').addEventListener('click', () => openInviteModal('qr'));
  $('#wrStart').addEventListener('click', () => { sendRoom({ t: 'start' }); });
  const wrAddAi = $('#wrAddAi'); if (wrAddAi) wrAddAi.addEventListener('click', () => sendRoom({ t: 'add_ai' }));
  const wrRemoveAi = $('#wrRemoveAi'); if (wrRemoveAi) wrRemoveAi.addEventListener('click', () => sendRoom({ t: 'remove_ai' }));
  $('#btnRoomLeaveTop').addEventListener('click', () => {
    if (S.online.room) sendRoom({ t: 'leave' });
    leaveRoomToLobby();
  });
  const wrSend = () => {
    const inp = $('#wrChatInput'); const text = (inp.value || '').trim();
    if (!text) return;
    if (sendRoom({ t: 'chat', kind: 'text', text })) inp.value = '';
  };
  $('#wrChatSend').addEventListener('click', wrSend);
  $('#wrChatInput').addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); wrSend(); } });

  // 게임 상단 버튼
  $('#btnInviteLink').addEventListener('click', () => openInviteModal('link'));
  $('#btnInviteQr').addEventListener('click', () => openInviteModal('qr'));
  $('#btnLeave').addEventListener('click', openLeaveConfirm);
  const bBgm = $('#btnBgm'); if (bBgm) bBgm.addEventListener('click', () => { if (window.MB_Sound) window.MB_Sound.toggleBgm(); });
  const bSfx = $('#btnSfx'); if (bSfx) bSfx.addEventListener('click', () => { if (window.MB_Sound) window.MB_Sound.toggleSfx(); });
  if (window.MB_Sound) window.MB_Sound.updateButtons();
  $('#copyBtnPC').addEventListener('click', async () => {
    const room = S.online.room; if (!room) return;
    const ok = await copyText(inviteUrl(room.code));
    toast(ok ? '초대 링크를 복사했어요.' : '복사에 실패했어요.');
  });

  // 보드 칸 클릭 → 칸 정보
  $('#board').addEventListener('click', (e) => {
    const tile = e.target.closest('[data-tile]'); if (!tile) return;
    const idx = Number(tile.dataset.tile);
    const ctx = activeGame();
    if (ctx && !ANIM.busy && S.boostPick && ctx.state.phase === 'idle' && ctx.state.status === 'playing') {
      const cur = currentPlayer(ctx.state);
      if (cur && ownsTile(cur, idx) && TILES[idx].kind === 'prop') {
        const kind = S.boostPick.kind;
        S.boostPick = null;
        act({ type: 'use_boost', kind, tile: idx });
      } else {
        toast('내 상권 칸만 인상할 수 있어요.');
      }
      return;
    }
    if (ctx && !ANIM.busy && ctx.state.phase === 'warp') {
      const cur = currentPlayer(ctx.state);
      if (cur && !cur.isAI && !cur.afk && iControl(ctx, cur) && idx !== cur.pos) { act({ type: 'warp', tile: idx }); return; }
    }
    openPropertyModal(idx);
  });

  // 채팅 (PC)
  const pcSend = () => {
    const inp = $('#chatInputPC'); const text = (inp.value || '').trim();
    if (!text) return;
    if (sendRoom({ t: 'chat', kind: 'text', text })) inp.value = '';
  };
  $('#chatSendPC').addEventListener('click', pcSend);
  $('#chatInputPC').addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); pcSend(); } });
  $('#reactRowPC').innerHTML = REACTIONS.map((r) => `<button class="react-btn" type="button" data-react="${r}" aria-label="리액션 ${r}">${r}</button>`).join('');
  $('#reactRowPC').addEventListener('click', (e) => {
    const b = e.target.closest('[data-react]'); if (!b) return;
    sendRoom({ t: 'chat', kind: 'react', text: b.dataset.react });
  });

  // 채팅 (모바일 도크)
  const mSend = () => {
    const inp = $('#chatInputM'); const text = (inp.value || '').trim();
    if (!text) return;
    if (sendRoom({ t: 'chat', kind: 'text', text })) inp.value = '';
  };
  $('#chatSendM').addEventListener('click', mSend);
  $('#chatInputM').addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); mSend(); } });
  $('#dockM').addEventListener('click', (e) => {
    const b = e.target.closest('[data-react]');
    if (b) { sendRoom({ t: 'chat', kind: 'react', text: b.dataset.react }); return; }
  });
  $('#chatFlash').addEventListener('click', openChatModal);

  // 공용 클릭 위임 — 모달 UI / 게임 액션
  document.addEventListener('click', (e) => {
    // 모달 공용 UI
    const ui = e.target.closest('[data-ui]');
    if (ui) {
      if (ui.dataset.ui === 'close') { closeModal(); return; }
      if (ui.dataset.ui === 'bg' && e.target === ui) { closeModal(); return; }
    }
    const cp = e.target.closest('[data-invite-copy]');
    if (cp) {
      copyText(cp.dataset.inviteCopy).then((ok) => toast(ok ? '초대 링크를 복사했어요.' : '복사에 실패했어요.'));
      return;
    }
    // 칸 상세 모달의 건설/매각
    const psb = e.target.closest('[data-property-sell-building]');
    if (psb) {
      const idx = Number(psb.dataset.propertySellBuilding);
      closeModal();
      act({ type: 'sell_building', tile: idx });
      return;
    }
    const ps = e.target.closest('[data-property-sell]');
    if (ps) {
      const idx = Number(ps.dataset.propertySell);
      closeModal();
      act({ type: 'sell', tile: idx });
      return;
    }
    const afkR = e.target.closest('[data-afk-resume]');
    if (afkR) { if (S.online.ws) sendRoom({ t: 'afk_resume' }); return; }
    // 통행료 인상 쿠폰 — 보유함에서 [사용] → 보드에서 내 상권 칸 선택
    const bUse = e.target.closest('[data-boost-use]');
    if (bUse) {
      const ctx = activeGame(); if (!ctx) return;
      const cur = currentPlayer(ctx.state);
      if (!cur || cur.isAI || !iControl(ctx, cur) || ctx.state.phase !== 'idle' || ctx.state.status !== 'playing') {
        toast('내 차례에 주사위를 굴리기 전에 쓸 수 있어요.');
        return;
      }
      if (!Object.keys(cur.props || {}).length) { toast('인상할 내 상권이 없어요.'); return; }
      S.boostPick = { kind: bUse.dataset.boostUse };
      closeModal();
      renderGame();
      return;
    }
    if (e.target.closest('[data-boost-cancel]')) { S.boostPick = null; renderGame(); return; }
    const ltog = e.target.closest('[data-loan-toggle]');
    if (ltog) {
      const wrap = ltog.closest('[data-loan-collapsed]');
      const box = wrap && wrap.querySelector('[data-loan-box]');
      if (box) {
        const opening = box.hasAttribute('hidden');
        if (opening) box.removeAttribute('hidden'); else box.setAttribute('hidden', '');
        ltog.setAttribute('aria-expanded', opening ? 'true' : 'false');
        if (opening) { const inp = box.querySelector('.lb-num'); if (inp) { try { inp.focus(); inp.select(); } catch (err) { /* ignore */ } } }
      }
      return;
    }
    const lo = e.target.closest('[data-loan-open]');
    if (lo) { openLoanModal(); return; }
    const ladd = e.target.closest('[data-loan-add]');
    if (ladd) {
      const box = ladd.closest('[data-loan-box]');
      const inp = box && box.querySelector('.lb-num');
      if (inp) {
        const curV = Math.max(0, Number(inp.value.replace(/\D/g, '')) || 0);
        const next = Math.min(LOAN_MAX, curV + Number(ladd.dataset.loanAdd));
        inp.value = String(next);
        const go = box.querySelector('[data-loan-go]');
        if (go) go.textContent = `🏦 ${won(next)} 대출받기`;
      }
      return;
    }
    const lgo = e.target.closest('[data-loan-go]');
    if (lgo) {
      const box = lgo.closest('[data-loan-box]');
      const inp = box && box.querySelector('.lb-num');
      const amt = Number((inp ? inp.value : '').replace(/\D/g, ''));
      if (!Number.isFinite(amt) || amt < LOAN_MIN || amt > LOAN_MAX) {
        toast(`대출 금액은 ${LOAN_MIN}만~${LOAN_MAX}만 사이로 입력해 주세요.`);
        if (inp) inp.focus();
        return;
      }
      const inRoot = !!lgo.closest('#modalRoot');
      if (inRoot) closeModal();
      act({ type: 'loan_take', amount: amt });
      return;
    }
    const btn = e.target.closest('[data-act]');
    if (btn) {
      e.preventDefault();
      const name = btn.dataset.act;
      const ctx = activeGame(); if (!ctx) return;
      if (name === 'hand') {
        const cur = currentPlayer(ctx.state);
        if (cur) showModal(handModalHTML(cur, ctx.state, ctx));
        return;
      }
      if (name === 'again_local') { S.lastDecisionKey = ''; againLocal(); return; }
      if (name === 'restart_online') { sendRoom({ t: 'restart' }); return; }
      if (name === 'to_lobby') {
        if (ctx.online) { sendRoom({ t: 'leave' }); leaveRoomToLobby(); }
        else goLobby();
        return;
      }
      if (name === 'use_skip') { act({ type: 'use_skip', kind: btn.dataset.kind }); return; }
      if (name === 'warp') { act({ type: 'warp', tile: Number(btn.dataset.tile) }); return; }
      if (name === 'sell') { act({ type: 'sell', tile: Number(btn.dataset.tile) }); return; }
      if (name === 'sell_building') { act({ type: 'sell_building', tile: Number(btn.dataset.tile) }); return; }
      if (name === 'build_to') { act({ type: 'build_to', level: Number(btn.dataset.level) }); return; }
      if (ctx.online) {
        // 연타 방지: 서버 응답이 오면 다시 그려진다
        if (btn.dataset.busy === '1') return;
        btn.dataset.busy = '1';
        setTimeout(() => { delete btn.dataset.busy; }, 500);
      }
      act({ type: name });
      return;
    }
  });

  // 대출 금액 입력 (숫자만 · 버튼 라벨 갱신)
  document.addEventListener('input', (e) => {
    const inp = e.target.closest && e.target.closest('.lb-num');
    if (!inp) return;
    inp.value = inp.value.replace(/\D/g, '').slice(0, 4);
    const box = inp.closest('[data-loan-box]');
    const go = box && box.querySelector('[data-loan-go]');
    if (go) {
      const n = Number(inp.value || 0);
      go.textContent = `🏦 ${n > 0 ? won(n) : '금액 입력'} 대출받기`;
    }
  });

  // ESC 로 모달 닫기
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') { closeModal(); }
  });
  window.addEventListener('popstate', () => { /* 단순 SPA: 새로고침 없이 파라미터가 바뀌는 경우는 없음 */ });
}

// ═════════════════════════════════════════════════════════
//  광고 (미충전 슬롯은 숨김)
// ═════════════════════════════════════════════════════════
function setupAds() {
  if (document.documentElement.classList.contains('noads')) return;
  try {
    $$('ins.adsbygoogle').forEach((ins) => {
      if (!ins.getAttribute('data-adsbygoogle-status')) (window.adsbygoogle = window.adsbygoogle || []).push({});
    });
  } catch (e) { /* ignore */ }
  const check = () => {
    $$('.ad').forEach((ad) => {
      const ins = ad.querySelector('ins.adsbygoogle');
      if (!ins) { ad.classList.add('empty'); return; }
      const filled = ins.getAttribute('data-ad-status') === 'filled';
      const h = ins.getBoundingClientRect().height;
      ad.classList.toggle('empty', !(filled || h > 40));
    });
  };
  setTimeout(check, 2500);
  setTimeout(check, 5000);
}

// ═════════════════════════════════════════════════════════
//  시작
// ═════════════════════════════════════════════════════════
function init() {
  S.profile = loadProfile();
  if (S.profile) { S.draftName = S.profile.name; S.draftAvatar = S.profile.avatar; }
  $('#legendM').innerHTML = buildLegendHTML(false);
  $('#legendPC').innerHTML = buildLegendHTML(true);
  bindEvents();
  renderLobbyStatic();
  setupAds();

  // ?r=CODE 초대 링크
  const params = new URLSearchParams(location.search);
  const invite = params.get('r');
  if (invite) {
    // 로비를 먼저 깔아 두고 초대 흐름을 시작한다
    showView('lobby');
    fetchRooms();
    handleInvite(invite);
  } else {
    showView('lobby');
    fetchRooms();
  }
}

window.AppFacMarble = {
  version: '1.7.0',
  state: () => { const c = activeGame(); return c ? c.state : null; },
  profile: () => S.profile,
  api: API,
  anim: () => ({ busy: ANIM.busy, stage: ANIM.stage, rolling: ANIM.rolling, highlight: ANIM.highlight, notice: ANIM.notice, badge: ANIM.badge, pop: FX.pop }),
  refresh: () => { renderGame(); },
  setBusy: (v) => { ANIM.busy = !!v; const c = activeGame(); if (ANIM.busy && c) paintGame(c); else renderGame(); }, // 검증용 — 연출 잠금 상태를 흉내 낸다
};

if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init);
else init();
