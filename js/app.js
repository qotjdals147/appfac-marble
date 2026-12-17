// 앱팩마블 — 프론트엔드 앱 (로비 · 대기실 · 게임 보드 · 온라인 실시간)
import {
  TILES, GROUPS, GROUP_ORDER, GROUP_TILES, MODES, AVATARS, PLAYER_COLORS, REACTIONS,
  LEVEL_NAMES, START_CASH, SALARY, JAIL_FINE, JAIL_TURNS, SPEED_TURNS, THREE_COLOR_GOAL, MAX_PLAYERS, TILE_COUNT,
  costOf, valueOf, tollOf, sellValue, buyoutCost, won,
  findPlayer, tileOwner, ownsGroup, groupOwner, groupOwnedCount, monopolyCount, totalAssets, propCount, rankedPlayers, currentPlayer,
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
  S.local.state = null; S.local.mode = null; S.local.players = null;
  closeModal(); $('#decisionRoot').innerHTML = ''; S.lastDecisionKey = '';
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
    const st = waiting ? '대기 중' : (r.status === 'playing' ? '진행 중' : '종료');
    const lock = r.visibility === 'password' ? '<span class="lock-chip">🔒 비밀방</span>' : '';
    const avas = (r.avatars || []).join(' ');
    const icon = mode.icon || '🎲';
    return `<li class="room" data-code="${esc(r.code)}">
      <div class="room-ic c${(idx % 4) + 1}">${icon}</div>
      <div class="room-info">
        <div class="room-name"><span class="rn-title">${esc(r.title)}</span>${lock}</div>
        <div class="room-meta">${esc(mode.short)} · ${r.count}/${r.capacity}명 · ${st}${avas ? ' · ' + esc(avas) : ''}</div>
      </div>
      <button class="enter ${waiting ? '' : 'playing'}" type="button" data-enter="${esc(r.code)}" ${waiting ? '' : 'disabled'}>${waiting ? '입장' : '진행 중'}</button>
    </li>`;
  }).join('');
}

async function onEnterRoom(code) {
  const r = (S.lobbyRooms || []).find((x) => x.code === code);
  if (!r) return;
  if (r.status !== 'waiting') { toast('이미 시작한 방이에요.'); return; }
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

function renderOnline() {
  const room = S.online.room; if (!room) return;
  if (room.status === 'waiting') {
    // 게임이 끝난 뒤 "다시 하기" 로 대기실에 돌아온 경우 결과 모달을 치운다
    if (S.view !== 'room') { $('#decisionRoot').innerHTML = ''; S.lastDecisionKey = ''; closeModal(); }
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
      <div><div class="wr-name">${esc(p.name)}${p.id === me.pid ? '<span class="wr-me">나</span>' : ''}${p.id === room.hostId ? '<span class="wr-host">방장</span>' : ''}</div></div>
      ${p.connected ? '' : '<span class="wr-off">오프라인</span>'}
    </li>`);
  }
  $('#wrPlayers').innerHTML = rows.join('');

  const isHost = room.hostId === me.pid;
  const canStart = isHost && room.players.length >= 2;
  $('#wrStart').classList.toggle('hidden', !isHost);
  $('#wrStart').disabled = !canStart;
  $('#wrWait').classList.toggle('hidden', isHost);
  $('#wrStartHint').classList.toggle('hidden', !isHost || canStart);
  $('#wrStartHint').textContent = '2명 이상 모이면 시작할 수 있어요.';
  $('#wrStart').textContent = canStart ? `🎲 게임 시작 (${room.players.length}명)` : '🎲 게임 시작';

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
      <p class="m-desc">내가 먼저 시작하고, 성향이 다른 AI가 상대가 돼요. AI는 매입·건설·인수·워프까지 스스로 판단해요.</p>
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
  S.local.mode = kind;
  S.local.gameMode = mode;
  S.local.players = players.map((p) => ({ ...p }));
  S.local.state = createGame(mode, players);
  showView('game');
  renderGame();
  maybeAI();
}

function againLocal() {
  if (!S.local.players || !S.local.gameMode) { goLobby(); return; }
  S.local.state = createGame(S.local.gameMode, S.local.players);
  S.lastDecisionKey = '';
  renderGame();
  maybeAI();
}

function maybeAI() {
  clearTimeout(S.local.timer); S.local.timer = null;
  const st = S.local.state;
  if (!st || S.local.mode !== 'solo' || st.status !== 'playing' || S.view !== 'game') return;
  const cur = currentPlayer(st);
  if (!cur || !cur.isAI) return;
  const action = aiChooseAction(st, cur);
  if (!action) return;
  const delay = FAST ? 25 : 620;
  S.local.timer = setTimeout(() => {
    const st2 = S.local.state;
    if (!st2 || S.view !== 'game' || S.local.mode !== 'solo' || st2.status !== 'playing') return;
    const c2 = currentPlayer(st2);
    if (!c2 || !c2.isAI) return;
    let res = applyAction(st2, c2.id, action);
    if (!res.ok) {
      // 안전판: 막히면 턴을 넘겨 게임이 멈추지 않게 한다
      if (st2.phase === 'end') applyAction(st2, c2.id, { type: 'end_turn' });
      else if (st2.phase === 'idle') applyAction(st2, c2.id, { type: 'roll' });
    }
    renderGame();
    maybeAI();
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

function handCount(p) { return (p.releaseCards || 0) + (p.skipToll || 0); }

const PIPS = {
  1: [[20, 20]],
  2: [[12, 12], [28, 28]],
  3: [[12, 12], [20, 20], [28, 28]],
  4: [[12, 12], [28, 12], [12, 28], [28, 28]],
  5: [[12, 12], [28, 12], [20, 20], [12, 28], [28, 28]],
  6: [[12, 12], [12, 20], [12, 28], [28, 12], [28, 20], [28, 28]],
};
function dieSVG(n, dim) {
  const pips = (PIPS[n] || []).map(([cx, cy]) => `<circle cx="${cx}" cy="${cy}" r="3.3" fill="#191F28"/>`).join('');
  return `<svg class="die ${dim ? 'dim' : ''}" viewBox="0 0 40 40" aria-label="주사위 ${n}"><rect x="1.5" y="1.5" width="37" height="37" rx="9" fill="#FFFFFF" stroke="#DCD2BB" stroke-width="2"/>${pips}</svg>`;
}
function diceHTML(state) {
  const d = state.dice;
  if (!d) return dieSVG(0, true) + dieSVG(0, true);
  return dieSVG(d[0]) + dieSVG(d[1]);
}

function gridPos(i) {
  if (i <= 8) return [9, 1 + i];
  if (i <= 16) return [9 - (i - 8), 9];
  if (i <= 24) return [1, 9 - (i - 16)];
  return [1 + (i - 24), 1];
}

function tokenHTML(p, isCur) {
  return `<span class="token ${isCur ? 'cur' : ''}" style="--tc:${p.color}" title="${esc(p.name)}">${p.avatar}</span>`;
}

function tilesHTML(state, cur) {
  const parts = [];
  for (const t of TILES) {
    const [r, c] = gridPos(t.i);
    const area = `grid-area:${r}/${c}`;
    const here = cur && cur.pos === t.i ? ' here' : '';
    const tokens = state.players.filter((p) => !p.bankrupt && p.pos === t.i).map((p) => tokenHTML(p, cur && p.id === cur.id)).join('');
    if (t.kind === 'corner') {
      parts.push(`<div class="tile corner corner-${t.variant}${here}" data-tile="${t.i}" style="${area}"><span class="c-emoji">${t.emoji}</span><b class="c-name">${t.name}</b><span class="c-sub">${t.sub}</span>${tokens ? `<span class="abs-tokens">${tokens}</span>` : ''}</div>`);
    } else if (t.kind === 'special') {
      parts.push(`<div class="tile special sp-${t.variant}${here}" data-tile="${t.i}" style="${area}"><span class="s-emoji">${t.emoji}</span><b class="s-name">${t.name}</b>${tokens ? `<span class="abs-tokens">${tokens}</span>` : ''}</div>`);
    } else if (t.kind === 'card') {
      parts.push(`<div class="tile special sp-card${here}" data-tile="${t.i}" style="${area}"><span class="s-emoji">${t.emoji}</span><b class="s-name">${t.name}</b>${tokens ? `<span class="abs-tokens">${tokens}</span>` : ''}</div>`);
    } else if (t.kind === 'tax') {
      parts.push(`<div class="tile special sp-tax${here}" data-tile="${t.i}" style="${area}"><span class="s-emoji">${t.emoji}</span><b class="s-name">${t.name}</b>${tokens ? `<span class="abs-tokens">${tokens}</span>` : ''}</div>`);
    } else {
      const owner = tileOwner(state, t.i);
      const g = GROUPS[t.g];
      let cls = 'tile prop' + here;
      let style = `${area}; --g:${g.color}`;
      let foot;
      if (owner) {
        const lv = owner.props[t.i];
        cls += ' owned';
        style += `; --o:${owner.color}`;
        const icons = Array.from({ length: lv }).map(() => `<svg class="bi"><use href="#b${lv}"/></svg>`).join('');
        foot = `<div class="t-foot"><div class="t-icons">${icons}</div>${tokens ? `<div class="t-tokens">${tokens}</div>` : ''}</div>`;
      } else {
        foot = `<div class="t-foot"><span class="t-price">${t.price}만</span>${tokens ? `<div class="t-tokens">${tokens}</div>` : ''}</div>`;
      }
      parts.push(`<div class="${cls}" data-tile="${t.i}" style="${style}"><b class="t-name">${t.name}</b>${foot}</div>`);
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
      ownBadge = `<span class="cc-own ${owner.id === cur.id ? 'mine' : ''}">${owner.avatar} ${lv}단계</span>`;
      fee = `${mono ? '독점! ' : ''}통행료 <b>${won(tollOf(t.i, lv, mono))}</b>`;
    } else {
      fee = `매입가 <b>${won(costOf(t.i, 1))}</b>`;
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
  if (t.kind === 'card') return `<i class="cc-band" style="background:#F5B300"></i><b class="cc-name">복지 카드</b><span class="cc-fee">카드 <b>뽑기</b></span>`;
  if (t.kind === 'tax') return `<i class="cc-band" style="background:#E5484D"></i><b class="cc-name">세금 납부</b><span class="cc-fee">현금의 10%</span>`;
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
      return `<div class="ct-name">${t.name} <span class="ti-own ${mine ? 'mine' : ''}">${owner.avatar} ${mine ? '내 상권' : owner.name + ' 상권'} · ${lv}단계</span></div>
        <div class="ct-meta"><span class="ct-group"><i style="background:${g.color}"></i>${g.name} 그룹</span><span class="ct-lv">${LEVEL_NAMES[lv]}</span><span class="ct-fee">통행료 <b>${won(tollOf(t.i, lv, mono))}</b></span></div>`;
    }
    return `<div class="ct-name">${t.name}</div>
      <div class="ct-meta"><span class="ct-group"><i style="background:${g.color}"></i>${g.name} 그룹</span><span class="ct-lv">주인 없음</span><span class="ct-fee">매입가 <b>${won(costOf(t.i, 1))}</b></span></div>`;
  }
  if (t.kind === 'corner') {
    const desc = { start: '출발 · 월급날을 지나거나 도착하면 월급', overtime: '3턴 휴식 · 더블·보석금·면제권으로 탈출', dinner: '세금·카드로 쌓인 회식비 적립금 수령', train: '원하는 칸 하나로 바로 이동' }[t.variant] || '';
    return `<div class="ct-name">${t.emoji} ${t.name}</div><div class="ct-meta"><span class="ct-lv">${desc}</span></div>`;
  }
  if (t.kind === 'card') return `<div class="ct-name">🎁 복지 카드</div><div class="ct-meta"><span class="ct-lv">16종 효과 카드 중 한 장을 뽑습니다</span></div>`;
  if (t.kind === 'tax') return `<div class="ct-name">🧾 세금 납부</div><div class="ct-meta"><span class="ct-lv">보유 현금의 10% (최소 ${won(50)}) → 회식비 적립금</span></div>`;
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

function primaryBtnHTML(state, ctx, cur) {
  if (state.status === 'finished') return `<button class="roll-btn" type="button" disabled><span class="em">🏁</span>게임 종료</button>`;
  if (!iControl(ctx, cur)) {
    const label = cur.isAI ? `🤖 ${esc(cur.name)} 생각 중…` : `${cur.avatar} ${esc(cur.name)} 차례…`;
    return `<button class="roll-btn" type="button" disabled><span class="em">⏳</span>${label}</button>`;
  }
  if (state.phase === 'idle') {
    if (cur.jail > 0) return `<button class="roll-btn" type="button" data-act="roll"><span class="em">🎲</span>더블 도전 (탈출)</button>`;
    return `<button class="roll-btn" type="button" data-act="roll"><span class="em">🎲</span>주사위 굴리기</button>`;
  }
  if (state.phase === 'end') return `<button class="roll-btn" type="button" data-act="end_turn"><span class="em">➡️</span>턴 종료</button>`;
  const txt = { buy: '매입 여부를 골라 주세요', toll: '통행료 정산 중…', warp: '이동할 칸을 골라 주세요', card: '복지 카드 확인', debt: '매각·납부 정산 중…' }[state.phase] || '진행 중…';
  return `<button class="roll-btn" type="button" disabled><span class="em">⏳</span>${txt}</button>`;
}

function jailBtnsHTML(state, ctx, cur) {
  if (!cur || cur.jail <= 0 || state.phase !== 'idle' || !iControl(ctx, cur)) return '';
  return `<button class="jail-btn" type="button" data-act="jail_pay" ${cur.cash < JAIL_FINE ? 'disabled' : ''}>💰 보석금 ${won(JAIL_FINE)}</button>
    <button class="jail-btn" type="button" data-act="jail_card" ${cur.releaseCards <= 0 ? 'disabled' : ''}>🎫 야근 면제권 ${cur.releaseCards}장</button>`;
}

function centerMHTML(state, ctx) {
  const cur = currentPlayer(state);
  const badge = turnBadgeText(state);
  let h = `<div class="turnline"><span class="em">${cur.avatar}</span><b>${esc(cur.name)}</b>${cur.isAI ? ' (AI)' : ''} 차례 <span class="turncnt">${badge}</span></div>`;
  h += `<div class="curchip">${currentTileChipHTML(state, cur)}</div>`;
  h += `<div class="dice-row">${diceHTML(state)}</div>`;
  h += `<div class="center-actions">${primaryBtnHTML(state, ctx, cur)}`;
  const jb = jailBtnsHTML(state, ctx, cur);
  if (jb) h += `<div class="jail-row">${jb}</div>`;
  h += `</div>`;
  h += `<button class="card-btn" type="button" data-act="hand">🎁 복지 카드 <span class="cnt">${handCount(cur)}장</span></button>`;
  h += `<div class="log-m">${logsHTML(state, 2, 'line') || '<div class="log-line">아직 기록이 없어요</div>'}</div>`;
  return h;
}

function centerPCHTML(state, ctx) {
  const cur = currentPlayer(state);
  const badge = turnBadgeText(state);
  const d = state.dice;
  let h = `<div class="cp-turn"><span class="em">${cur.avatar}</span><b>${esc(cur.name)}</b>${cur.isAI ? ' (AI)' : ''} 차례 <span class="turncnt">${badge}</span></div>`;
  h += `<div class="cp-dice">${diceHTML(state)}<span class="dice-sum">${d ? `${d[0]} + ${d[1]} = <b>${d[0] + d[1]}</b>` : '주사위를 굴려 주세요'}</span></div>`;
  h += `<div class="cp-actions">${primaryBtnHTML(state, ctx, cur)}<button class="card-btn" type="button" data-act="hand">🎁 복지 카드 <span class="cnt">${handCount(cur)}장</span></button></div>`;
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
    if (p.jail > 0 && !p.bankrupt) badges += `<span class="pbadge jail">🌙 ${p.jail}</span>`;
    return `<div class="pcard ${isCur ? 'cur' : ''} ${p.bankrupt ? 'out' : ''}" style="--pc:${p.color}">
      <div class="pava">${p.avatar}</div>
      <div class="pinfo">
        <div class="pname">${esc(p.name)} ${badges}<span class="pprops">상권 ${propCount(p)}곳</span></div>
        <div class="pstats">현금 <b>${won(p.cash)}</b><em>·</em>총자산 <b>${won(totalAssets(state, p))}</b></div>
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
    if (p.jail > 0 && !p.bankrupt) badges += `<span class="badge-jail">🌙 ${p.jail}턴</span>`;
    const pct = Math.max(4, Math.round((totalAssets(state, p) / maxAssets) * 100));
    return `<div class="pl-row ${isCur ? 'me' : ''} ${p.bankrupt ? 'out' : ''}" style="--pc:${p.color}">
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
  if (!kind) {
    if (S.lastDecisionKey) { root.innerHTML = ''; S.lastDecisionKey = ''; }
    return;
  }
  const key = JSON.stringify({
    k: kind, st: state.status, ph: state.phase, t: state.turn, pend: state.pending, card: state.currentCard,
    cash: state.players.map((p) => [p.cash, p.releaseCards, p.skipToll]), props: state.players.map((p) => p.props),
    jail: cur ? cur.jail : 0, host: ctx.room ? ctx.room.hostId : null, mode: state.mode, reason: state.endReason,
  });
  if (key === S.lastDecisionKey) return;
  S.lastDecisionKey = key;
  let html = '';
  if (kind === 'result') html = resultModalHTML(state, ctx);
  else if (kind === 'buy') html = buyModalHTML(state, cur);
  else if (kind === 'toll') html = tollModalHTML(state, cur);
  else if (kind === 'warp') html = warpModalHTML(state, cur);
  else if (kind === 'card') html = cardModalHTML(state);
  else if (kind === 'debt') html = debtModalHTML(state, cur);
  root.innerHTML = html;
}

function decisionKind(state, ctx) {
  if (state.status === 'finished') return 'result';
  const cur = currentPlayer(state);
  if (!cur) return null;
  if (!iControl(ctx, cur)) return null;
  if (state.phase === 'buy' || state.phase === 'toll' || state.phase === 'warp' || state.phase === 'card' || state.phase === 'debt') return state.phase;
  return null;
}

function buyModalHTML(state, cur) {
  const tile = state.pending.tile;
  const t = TILES[tile];
  const g = GROUPS[t.g];
  const c1 = costOf(tile, 1), c2 = costOf(tile, 2), c3 = costOf(tile, 3);
  const t1 = tollOf(tile, 1, false), t1m = tollOf(tile, 1, true);
  const can = cur.cash >= c1;
  return `<div class="modal-overlay"><div class="modal">
    <div class="m-top"><span class="m-kicker">상권 매입</span></div>
    <div class="m-title">🏪 ${t.name} <span style="font-size:12px;font-weight:700;color:${g.color}">● ${g.name}</span></div>
    <p class="m-desc">주인 없는 상권이에요. 매입하면 <b>1단계 팝업 매대</b>가 열리고, 이 칸에 멈춘 사람에게 통행료를 받아요.</p>
    <div class="m-info">
      <div class="m-info-row"><span>매입가 (1단계 팝업 매대)</span><b class="minus">-${won(c1)}</b></div>
      <div class="m-info-row"><span>2단계 직영 매장 건설</span><b>${won(c2)}</b></div>
      <div class="m-info-row"><span>3단계 본사 타워 건설</span><b>${won(c3)}</b></div>
      <div class="m-info-row"><span>통행료 (1단계 · 독점 시 2배)</span><b>${won(t1)} / ${won(t1m)}</b></div>
      <div class="m-info-row"><span>내 현금</span><b>${won(cur.cash)}</b></div>
    </div>
    <div class="m-actions row">
      <button class="m-btn ghost" type="button" data-act="pass">넘기기</button>
      <button class="m-btn primary" type="button" data-act="buy" ${can ? '' : 'disabled'}>매입하기 ${won(c1)}</button>
    </div>
    ${can ? '' : '<p class="m-note">현금이 부족해 매입할 수 없어요.</p>'}
  </div></div>`;
}

function tollModalHTML(state, cur) {
  const tile = state.pending.tile;
  const t = TILES[tile];
  const owner = tileOwner(state, tile);
  if (!owner) return '';
  const lv = owner.props[tile];
  const mono = ownsGroup(state, owner, t.g);
  const toll = tollOf(tile, lv, mono);
  const bcost = buyoutCost(tile, lv);
  const canBuyout = cur.cash >= bcost;
  return `<div class="modal-overlay"><div class="modal">
    <div class="m-top"><span class="m-kicker">상대 상권 도착</span></div>
    <div class="m-title">💸 ${t.name} <span style="font-size:12px;font-weight:700;color:${GROUPS[t.g].color}">● ${GROUPS[t.g].name}</span></div>
    <p class="m-desc"><b>${owner.avatar} ${esc(owner.name)}</b>의 <b>${lv}단계 ${LEVEL_NAMES[lv]}</b>${mono ? ' · <b>그룹 독점</b>이라 통행료가 2배예요!' : ''}</p>
    <div class="m-info">
      <div class="m-info-row"><span>통행료</span><b class="minus">-${won(toll)}</b></div>
      <div class="m-info-row"><span>인수 가격 (자산가치 × 1.5)</span><b>${won(bcost)}</b></div>
      <div class="m-info-row"><span>인수하면</span><b>${lv}단계 ${t.name}이 내 상권으로</b></div>
      <div class="m-info-row"><span>내 현금</span><b>${won(cur.cash)}</b></div>
    </div>
    <div class="m-actions">
      ${cur.skipToll > 0 ? `<button class="m-btn yellow" type="button" data-act="use_skip">🎟️ 통행료 면제권 사용 (${cur.skipToll}장)</button>` : ''}
      <button class="m-btn primary" type="button" data-act="pay_toll">통행료 납부 ${won(toll)}</button>
      <button class="m-btn ghost" type="button" data-act="buyout" ${canBuyout ? '' : 'disabled'}>🤝 인수하기 ${won(bcost)}</button>
    </div>
    ${canBuyout ? '' : '<p class="m-note">현금이 부족해 인수는 어려워요. 통행료를 못 내면 매각이나 파산을 고르게 돼요.</p>'}
  </div></div>`;
}

function warpModalHTML(state, cur) {
  const btns = TILES.filter((t) => t.i !== cur.pos).map((t) => {
    let sub = '', cls = '', dot = '';
    if (t.kind === 'prop') {
      dot = `<i style="background:${GROUPS[t.g].color}"></i>`;
      const owner = tileOwner(state, t.i);
      if (owner) {
        sub = owner.id === cur.id ? `${owner.props[t.i]}단계 내 상권` : `${owner.avatar} ${owner.props[t.i]}단계`;
        cls = owner.id === cur.id ? 'mine' : 'foe';
      } else { sub = `매입 ${won(costOf(t.i, 1))}`; }
    } else if (t.kind === 'corner') {
      sub = t.variant === 'start' ? `월급 ${won(SALARY)}` : t.variant === 'dinner' ? `적립 ${won(state.dinnerPot)}` : t.variant === 'overtime' ? '3턴 휴식' : '워프';
    } else if (t.kind === 'card') sub = '카드 뽑기';
    else if (t.kind === 'tax') sub = '현금의 10%';
    return `<button class="warp-btn ${cls}" type="button" data-act="warp" data-tile="${t.i}"><span class="wb-top">${dot}${t.kind === 'corner' || t.kind === 'card' || t.kind === 'tax' ? t.emoji + ' ' : ''}${t.name}</span><span class="wb-sub">${sub}</span></button>`;
  }).join('');
  return `<div class="modal-overlay"><div class="modal wide">
    <div class="m-top"><span class="m-kicker">🚄 고속열차</span></div>
    <div class="m-title">이동할 칸을 하나 고르세요</div>
    <p class="m-desc">고른 칸에 바로 도착하고, 그 칸의 효과가 적용돼요. 월급날을 골라도 월급은 나오지 않아요.</p>
    <div class="warp-grid">${btns}</div>
  </div></div>`;
}

function cardModalHTML(state) {
  const c = state.currentCard || { icon: '🎁', title: '복지 카드', text: '' };
  return `<div class="modal-overlay"><div class="modal narrow">
    <div class="m-top"><span class="m-kicker">🎁 복지 카드</span></div>
    <div class="m-card"><span class="m-emoji">${esc(c.icon)}</span><div><div class="m-ctitle">${esc(c.title)}</div><div class="m-ctext">${esc(c.text)}</div></div></div>
    <div class="m-actions"><button class="m-btn yellow" type="button" data-act="card_ok">확인</button></div>
  </div></div>`;
}

function debtModalHTML(state, cur) {
  const { amount, creditor, reason } = state.pending;
  let toWhom = '은행으로';
  if (creditor === 'pot') toWhom = '회식비 적립금으로';
  else if (creditor !== 'bank') {
    const c = findPlayer(state, creditor);
    if (c) toWhom = `${c.avatar} ${esc(c.name)}에게`;
  }
  const owned = Object.keys(cur.props).map(Number).sort((a, b) => sellValue(b, cur.props[b]) - sellValue(a, cur.props[a]));
  const rows = owned.map((tile) => {
    const t = TILES[tile]; const lv = cur.props[tile];
    return `<div class="sell-row"><i style="background:${GROUPS[t.g] ? GROUPS[t.g].color : '#C8CDD4'}"></i><span class="sr-name">${t.name}</span><span class="sr-meta">${lv}단계 ${LEVEL_NAMES[lv]}</span><span class="sr-val">+${won(sellValue(tile, lv))}</span><button type="button" data-act="sell" data-tile="${tile}">매각</button></div>`;
  }).join('');
  const enough = cur.cash >= amount;
  return `<div class="modal-overlay"><div class="modal">
    <div class="m-top"><span class="m-kicker">⚠️ 현금 부족</span></div>
    <div class="m-title">${esc(reason)} ${won(amount)}</div>
    <p class="m-desc">${toWhom} 납부해야 해요. 내 상권을 팔아서 마련할 수 있어요. <b>매각가 = 자산가치의 80%</b>.</p>
    <div class="m-info">
      <div class="m-info-row"><span>낼 금액</span><b class="minus">-${won(amount)}</b></div>
      <div class="m-info-row"><span>내 현금</span><b>${won(cur.cash)}</b></div>
      <div class="m-info-row"><span>${enough ? '납부 가능!' : `부족분 ${won(amount - cur.cash)}`}</span><b></b></div>
    </div>
    <div class="sell-list">${rows || '<p class="m-note">가진 상권이 없어요.</p>'}</div>
    <div class="m-actions">
      <button class="m-btn primary" type="button" data-act="debt_pay" ${enough ? '' : 'disabled'}>${won(amount)} 납부하기</button>
      <button class="m-btn danger" type="button" data-act="bankrupt">💥 파산 선언</button>
    </div>
    <p class="m-note">파산하면 내 상권과 현금이 전부 채권자에게 넘어가고 게임에서 탈락해요.</p>
  </div></div>`;
}

function resultModalHTML(state, ctx) {
  const winner = state.players.find((p) => p.id === state.winnerId);
  const me = S.profile ? S.profile.pid : null;
  const rows = (state.ranking || []).map((r) => `<div class="rank-row ${r.id === me ? 'me' : ''}" style="--pc:${r.color}">
    <span class="rk r${r.rank <= 3 ? r.rank : ''}">${r.rank}</span>
    <span class="ra">${r.avatar}</span>
    <span class="rn">${esc(r.name)}${r.isAI ? ' <small style="color:#8B95A1;font-weight:700">AI</small>' : ''}${r.bankrupt ? ' <small style="color:#B42318;font-weight:700">파산</small>' : ''}</span>
    <span class="rs"><b>총자산 ${won(r.assets)}</b>현금 ${won(r.cash)} · 상권 ${r.props}곳</span>
  </div>`).join('');
  let actions = '';
  if (ctx.online) {
    const isHost = ctx.room && ctx.room.hostId === me;
    if (isHost) {
      actions = `<div class="m-actions"><button class="m-btn primary" type="button" data-act="restart_online">🔁 같은 멤버로 다시 하기</button><button class="m-btn ghost" type="button" data-act="to_lobby">로비로 돌아가기</button></div>`;
    } else {
      actions = `<div class="m-actions"><button class="m-btn ghost" type="button" data-act="to_lobby">로비로 돌아가기</button></div><p class="m-note">방장이 다시 시작하면 같은 멤버로 한 판 더 할 수 있어요.</p>`;
    }
  } else {
    actions = `<div class="m-actions row"><button class="m-btn ghost" type="button" data-act="to_lobby">로보로</button><button class="m-btn primary" type="button" data-act="again_local">🔁 한 판 더</button></div>`.replace('로보로', '로비로');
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

function handModalHTML(cur) {
  const rc = cur.releaseCards || 0, sc = cur.skipToll || 0;
  return `<div class="modal-overlay" data-ui="bg"><div class="modal narrow">
    <div class="m-top"><span class="m-kicker">🎁 내 복지 카드</span><button class="m-close" type="button" data-ui="close">✕</button></div>
    <div class="m-title">${esc(cur.name)}의 보유 카드</div>
    <div class="m-info">
      <div class="m-info-row"><span>🎫 야근 면제권</span><b>${rc}장</b></div>
      <div class="m-info-row"><span>🎟️ 통행료 면제권</span><b>${sc}장</b></div>
    </div>
    <p class="m-note">야근 면제권은 야근지옥에서 탈출할 때, 통행료 면제권은 상대 상권에 도착했을 때 쓸 수 있어요.</p>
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
    const lv = owner ? owner.props[idx] : 0;
    const mono = owner ? ownsGroup(state, owner, t.g) : false;
    body += `<div class="m-title">${t.name} <span style="font-size:12px;font-weight:700;color:${g.color}">● ${g.name}</span></div>`;
    body += `<div class="m-info">
      <div class="m-info-row"><span>소유자</span><b>${owner ? `${owner.avatar} ${esc(owner.name)}` : '없음'}</b></div>
      <div class="m-info-row"><span>단계</span><b>${owner ? `${lv}단계 ${LEVEL_NAMES[lv]}` : '-'}</b></div>
      <div class="m-info-row"><span>상권 가격</span><b>${won(t.price)}</b></div>
      ${owner ? `<div class="m-info-row"><span>자산 가치</span><b>${won(valueOf(idx, lv))}</b></div>
      <div class="m-info-row"><span>통행료</span><b>${won(tollOf(idx, lv, mono))}${mono ? ' (독점 2배)' : ''}</b></div>` : `<div class="m-info-row"><span>매입가 (1단계)</span><b>${won(costOf(idx, 1))}</b></div>
      <div class="m-info-row"><span>통행료 (1단계)</span><b>${won(tollOf(idx, 1, false))}</b></div>`}
      ${owner && lv < 3 ? `<div class="m-info-row"><span>${lv + 1}단계 ${LEVEL_NAMES[lv + 1]} 건설비</span><b>${won(costOf(idx, lv + 1))}</b></div>` : ''}
    </div>`;
    if (owner && mine && owner.id === cur.id && !cur.bankrupt && (state.phase === 'idle' || state.phase === 'end') && state.status === 'playing') {
      const cost = lv < 3 ? costOf(idx, lv + 1) : 0;
      body += `<div class="m-actions">
        ${lv < 3 ? `<button class="m-btn yellow" type="button" data-property-build="${idx}" ${cur.cash >= cost ? '' : 'disabled'}>🏗️ ${lv + 1}단계 ${LEVEL_NAMES[lv + 1]} 건설 ${won(cost)}</button>` : '<p class="m-note">이미 3단계 본사 타워예요.</p>'}
        <button class="m-btn ghost" type="button" data-property-sell="${idx}">🏷️ 매각 +${won(sellValue(idx, lv))}</button>
      </div>`;
    }
  } else if (t.kind === 'corner') {
    const desc = {
      start: `출발 칸. 월급날을 지나거나 도착하면 월급 ${won(SALARY)}을 받아요.`,
      overtime: `3턴 쉬는 칸. 내 차례에 더블을 굴리거나 보석금 ${won(JAIL_FINE)}, 야근 면제권으로 탈출해요.`,
      dinner: `세금 납부와 복지 카드로 쌓인 회식비 적립금을 전부 받아요. 지금 적립금은 ${won(state.dinnerPot)}이에요.`,
      train: '원하는 칸 하나를 골라 바로 이동해요. 도착한 칸의 효과가 바로 적용돼요.',
    }[t.variant] || '';
    body += `<div class="m-title">${t.emoji} ${t.name}</div><p class="m-desc">${desc}</p>`;
  } else if (t.kind === 'card') {
    body += `<div class="m-title">🎁 복지 카드</div><p class="m-desc">도착하면 16종의 복지 카드 중 한 장을 뽑아요. 현금, 면제권, 이동 등 다양한 효과가 있어요.</p>`;
  } else if (t.kind === 'tax') {
    body += `<div class="m-title">🧾 세금 납부</div><p class="m-desc">보유 현금의 10%(최소 ${won(50)})를 냅니다. 낸 세금은 회식비 적립금에 쌓여, 회식비 칸에 먼저 도착한 사람이 가져가요. 지금 적립금은 ${won(state.dinnerPot)}이에요.</p>`;
  }
  return `<div class="modal-overlay" data-ui="bg"><div class="modal narrow">
    <div class="m-top"><span class="m-kicker">칸 정보</span><button class="m-close" type="button" data-ui="close">✕</button></div>
    ${body}
    <div class="m-actions"><button class="m-btn ghost" type="button" data-ui="close">닫기</button></div>
  </div></div>`;
}

function openPropertyModal(idx) {
  const ctx = activeGame(); if (!ctx) return;
  showModal(propertyModalHTML(ctx.state, ctx, idx));
}

// ── 메인 렌더 ────────────────────────────────────────────
function renderGame() {
  const ctx = activeGame(); if (!ctx) return;
  const { state, online, room } = ctx;
  const view = $('#view-game');
  view.classList.toggle('no-chat', !online);
  const cur = currentPlayer(state);
  const mode = MODES[state.mode] || MODES.classic;

  const title = online ? room.title : (S.local.mode === 'solo' ? '🤖 AI 대전' : '📱 한 기기로 같이하기');
  $('#gTitle').textContent = title;
  $('#gMode').textContent = mode.name;
  $('#gTurn').textContent = turnBadgeText(state);
  $('#gCount').textContent = online ? `${room.players.length}/${MAX_PLAYERS}명` : `${state.players.length}명`;

  $('#tilesLayer').innerHTML = tilesHTML(state, cur);
  $('#centerM').innerHTML = centerMHTML(state, ctx);
  $('#centerP').innerHTML = centerPCHTML(state, ctx);
  $('#playersM').innerHTML = playersMHTML(state, ctx);
  $('#playersPC').innerHTML = playersPCHTML(state, ctx);
  $('#logPC').innerHTML = logsHTML(state, 14, 'row');
  $('#plMeta').textContent = `${state.players.length}명 참가`;

  if (online) {
    renderInvitePanel(room);
    renderChat(room);
  } else {
    $('#infoBody').innerHTML = infoBodyHTML(state);
    $('#infoMeta').textContent = mode.short;
  }
  renderDecision(ctx);
}

function infoBodyHTML(state) {
  const mode = MODES[state.mode];
  return `<h4>${mode.icon} ${mode.name}</h4><p>${mode.desc}</p>
    <h4>진행 중</h4><p>턴 <b>${state.turnCount}</b>${state.mode === 'speed15' ? ` / ${SPEED_TURNS}` : ''} · 참가 <b>${state.players.length}</b>명</p>
    <h4>규칙 요약</h4>
    <p>주사위 2개를 굴려 나온 합만큼 이동하고, <b>더블</b>이면 한 번 더 굴립니다. <b>3연속 더블</b>은 야근지옥행.</p>
    <p>매입 <b>가격의 50%</b>(1단계) → 2단계 <b>+50%</b> → 3단계 <b>+100%</b>.</p>
    <p>통행료 1단계 <b>20%</b> · 2단계 <b>32%</b> · 3단계 <b>50%</b>, 같은 색 그룹 <b>독점 시 2배</b>.</p>
    <p>인수 <b>자산가치 × 1.5</b> · 매각 <b>자산가치 × 80%</b> · 월급 <b>${won(SALARY)}</b> · 보석금 <b>${won(JAIL_FINE)}</b>.</p>
    <p>보드에서 <b>내 상권 칸을 누르면</b> 건설하거나 매각할 수 있어요.</p>`;
}

// ═════════════════════════════════════════════════════════
//  액션 전송
// ═════════════════════════════════════════════════════════
function sendRoom(obj) {
  const ws = S.online.ws;
  if (!ws || ws.readyState !== 1) { toast('연결이 끊겼어요. 잠시 후 다시 시도해 주세요.'); return false; }
  try { ws.send(JSON.stringify(obj)); return true; } catch (e) { toast('전송하지 못했어요.'); return false; }
}

function act(action) {
  const ctx = activeGame(); if (!ctx) return;
  if (ctx.online) { sendRoom({ t: 'action', action }); return; }
  const st = S.local.state; const cur = currentPlayer(st);
  if (!cur) return;
  if (cur.isAI) return; // AI 차례에는 사람이 조작하지 않는다
  const res = applyAction(st, cur.id, action);
  if (!res.ok) { toast(res.error || '할 수 없는 동작이에요.'); return; }
  renderGame();
  maybeAI();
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
  $('#copyBtnPC').addEventListener('click', async () => {
    const room = S.online.room; if (!room) return;
    const ok = await copyText(inviteUrl(room.code));
    toast(ok ? '초대 링크를 복사했어요.' : '복사에 실패했어요.');
  });

  // 보드 칸 클릭 → 칸 정보
  $('#board').addEventListener('click', (e) => {
    const tile = e.target.closest('[data-tile]'); if (!tile) return;
    openPropertyModal(Number(tile.dataset.tile));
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
    const pb = e.target.closest('[data-property-build]');
    if (pb) {
      const idx = Number(pb.dataset.propertyBuild);
      closeModal();
      act({ type: 'build', tile: idx });
      renderGame();
      return;
    }
    const ps = e.target.closest('[data-property-sell]');
    if (ps) {
      const idx = Number(ps.dataset.propertySell);
      closeModal();
      act({ type: 'sell', tile: idx });
      renderGame();
      return;
    }
    const btn = e.target.closest('[data-act]');
    if (btn) {
      e.preventDefault();
      const name = btn.dataset.act;
      const ctx = activeGame(); if (!ctx) return;
      if (name === 'hand') {
        const cur = currentPlayer(ctx.state);
        if (cur) showModal(handModalHTML(cur));
        return;
      }
      if (name === 'again_local') { S.lastDecisionKey = ''; againLocal(); return; }
      if (name === 'restart_online') { sendRoom({ t: 'restart' }); return; }
      if (name === 'to_lobby') {
        if (ctx.online) { sendRoom({ t: 'leave' }); leaveRoomToLobby(); }
        else goLobby();
        return;
      }
      if (name === 'warp') { act({ type: 'warp', tile: Number(btn.dataset.tile) }); return; }
      if (name === 'sell') { act({ type: 'sell', tile: Number(btn.dataset.tile) }); return; }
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
  version: '1.0.0',
  state: () => { const c = activeGame(); return c ? c.state : null; },
  profile: () => S.profile,
  api: API,
};

if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init);
else init();
