// 앱팩마블 실시간 서버 — Cloudflare Worker + Durable Objects
// 라우트
//   GET  /api/health
//   GET  /api/rooms                → 공개(비밀번호 포함) 방 목록
//   POST /api/create               → 방 생성 { title, mode, visibility, password } → { code }
//   GET  /api/room-info?code=XX    → 방 존재/상태 확인
//   WS   /api/lobby                → 로비 방 목록 실시간 구독
//   WS   /api/room?code=XX         → 게임 방 (입장 · 행동 · 채팅)
import {
  applyAction, aiChooseAction, createGame, MODES, AVATARS, REACTIONS, MAX_PLAYERS, PLAYER_COLORS, roomSummary,
  AFK_MS, markAfk, addSystemLog,
} from './rules.js';

const ROOM_TTL_MS = 6 * 60 * 60 * 1000; // 마지막 활동 후 6시간이면 방 정리
const GHOST_GRACE_MS = 20000;      // 사람 접속이 0명이 된 방 — 20초 유예(새로고침·재접속) 뒤 유령방 정리
const PLAYING_GHOST_MS = 10 * 60 * 1000; // 게임 중이던 방은 재접속 여지를 더 준다(10분) — 대기방만 20초 즉시 정리
const MAX_CHAT = 80;
const AI_STEP_MS = 800;    // AI 차례 한 행동 사이 간격
const AI_ROLL_WAIT = 7600; // AI 주사위 연출(한 단계 더 여유: 주사위 1.1초 + 배지 0.95초 + 최대 12칸 3.4초 + 도착 0.8초)을 기다리는 간격
const AUTO_END_MS = 1200;  // 사람 차례 행동 완료(end) 후 서버가 대신 턴을 넘기는 대비 타이머 (클라이언트는 0.85초에 보냄)

const AI_PRESETS = [
  { name: '지우', avatar: '🐶', aiType: 'aggressive' },
  { name: '도윤', avatar: '🐱', aiType: 'balanced' },
  { name: '서연', avatar: '🐻', aiType: 'collector' },
];

const CORS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
  'Access-Control-Allow-Headers': 'content-type',
  'Access-Control-Max-Age': '86400',
};

function json(data, status = 200) {
  return new Response(JSON.stringify(data), {
    status,
    headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store', ...CORS },
  });
}

function cleanText(s, max) {
  return String(s == null ? '' : s).replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, max);
}

function genCode() {
  const L = 'ABCDEFGHJKLMNPQRSTUVWXYZ';
  const r = (n) => Math.floor(Math.random() * n);
  return L[r(L.length)] + L[r(L.length)] + '-' + String(1000 + r(9000));
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    const path = url.pathname;

    if (request.method === 'OPTIONS') return new Response(null, { status: 204, headers: CORS });

    try {
      if (path === '/' || path === '/api/health') {
        return json({ ok: true, name: 'appfac-marble-rt', time: Date.now() });
      }

      if (path === '/api/rooms' && request.method === 'GET') {
        const stub = env.LOBBY.get(env.LOBBY.idFromName('main'));
        const res = await stub.fetch('https://lobby/list');
        const data = await res.json();
        return json({ ok: true, rooms: data.rooms || [] });
      }

      if (path === '/api/lobby') {
        if (request.headers.get('Upgrade') !== 'websocket') return json({ ok: false, error: 'upgrade_required' }, 400);
        const stub = env.LOBBY.get(env.LOBBY.idFromName('main'));
        return stub.fetch('https://lobby/ws', { headers: request.headers });
      }

      if (path === '/api/room') {
        const code = String(url.searchParams.get('code') || '').toUpperCase();
        if (!/^[A-Z]{2}-\d{4}$/.test(code)) return json({ ok: false, error: 'bad_code' }, 400);
        if (request.headers.get('Upgrade') !== 'websocket') return json({ ok: false, error: 'upgrade_required' }, 400);
        const stub = env.ROOM.get(env.ROOM.idFromName(code));
        return stub.fetch(`https://room/ws?code=${encodeURIComponent(code)}`, { headers: request.headers });
      }

      if (path === '/api/room-info') {
        const code = String(url.searchParams.get('code') || '').toUpperCase();
        if (!/^[A-Z]{2}-\d{4}$/.test(code)) return json({ ok: true, exists: false });
        const stub = env.ROOM.get(env.ROOM.idFromName(code));
        const res = await stub.fetch('https://room/info');
        const data = await res.json();
        return json({ ok: true, ...data });
      }

      if (path === '/api/create' && request.method === 'POST') {
        let body;
        try { body = await request.json(); } catch (e) { return json({ ok: false, error: 'bad_json' }, 400); }
        const mode = MODES[body.mode] ? body.mode : 'classic';
        const title = cleanText(body.title, 24) || '앱팩마블 한 판';
        let visibility = ['public', 'password', 'invite'].includes(body.visibility) ? body.visibility : 'public';
        let password = '';
        if (visibility === 'password') {
          password = String(body.password || '').replace(/\D/g, '').slice(0, 4);
          if (password.length !== 4) return json({ ok: false, error: 'bad_password', message: '비밀번호는 숫자 4자리로 정해 주세요.' }, 400);
        }
        let code = '';
        for (let i = 0; i < 6; i++) {
          code = genCode();
          const stub = env.ROOM.get(env.ROOM.idFromName(code));
          const ex = await (await stub.fetch('https://room/exists')).json();
          if (!ex.exists) break;
          code = '';
        }
        if (!code) return json({ ok: false, error: 'no_code' }, 503);
        const stub = env.ROOM.get(env.ROOM.idFromName(code));
        const initRes = await stub.fetch('https://room/init', {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ code, title, mode, visibility, password, createdAt: Date.now() }),
        });
        if (!initRes.ok) return json({ ok: false, error: 'init_failed' }, 500);
        return json({ ok: true, code, title, mode, visibility });
      }

      return json({ ok: false, error: 'not_found' }, 404);
    } catch (err) {
      return json({ ok: false, error: 'server_error', message: String(err && err.message || err) }, 500);
    }
  },
};

// ─────────────────────────────────────────────────────────────
// 로비 — 공개 방 목록을 모아 실시간으로 뿌린다
// ─────────────────────────────────────────────────────────────
export class MarbleLobby {
  constructor(ctx, env) {
    this.ctx = ctx;
    this.env = env;
    this.registry = {};
    this.revalidatedAt = 0;
    this.ctx.blockConcurrencyWhile(async () => {
      const saved = await this.ctx.storage.get('registry');
      if (saved && typeof saved === 'object') this.registry = saved;
    });
  }

  async fetch(request) {
    const url = new URL(request.url);
    if (url.pathname === '/ws') {
      if (request.headers.get('Upgrade') !== 'websocket') return json({ ok: false }, 400);
      const pair = new WebSocketPair();
      const [client, server] = Object.values(pair);
      this.ctx.acceptWebSocket(server);
      this.prune(Date.now());
      await this.revalidate();
      server.send(JSON.stringify({ t: 'rooms', rooms: this.list() }));
      return new Response(null, { status: 101, webSocket: client });
    }
    if (url.pathname === '/list') {
      if (this.prune(Date.now())) await this.save();
      await this.revalidate();
      return json({ ok: true, rooms: this.list() });
    }
    if (url.pathname === '/update' && request.method === 'POST') {
      const s = await request.json();
      this.prune(Date.now());
      if (s && s.code) {
        if (s.visibility === 'invite') delete this.registry[s.code];
        else this.registry[s.code] = s;
        await this.save();
        this.broadcast();
      }
      return json({ ok: true });
    }
    if (url.pathname === '/remove' && request.method === 'POST') {
      const s = await request.json();
      if (s && s.code && this.registry[s.code]) {
        delete this.registry[s.code];
        await this.save();
        this.broadcast();
      }
      return json({ ok: true });
    }
    return json({ ok: false, error: 'not_found' }, 404);
  }

  list() {
    const now = Date.now();
    const arr = Object.values(this.registry).filter((r) => {
      if (!r || now - (r.updatedAt || r.createdAt || 0) >= ROOM_TTL_MS) return false;
      // 사람 접속이 0명인 방(유령방)은 20초 유예 뒤 목록에서 감춘다
      if (!(Number(r.connected) > 0) && now - (r.updatedAt || r.createdAt || 0) >= GHOST_GRACE_MS) return false;
      // 진행 중·종료된 방에 접속자가 아무도 없으면 목록에서 숨긴다(재접속하면 다시 노출)
      if (r.status !== 'waiting' && !(r.connected > 0)) return false;
      return true;
    });
    arr.sort((a, b) => {
      const w = (a.status === 'waiting' ? 0 : 1) - (b.status === 'waiting' ? 0 : 1);
      if (w !== 0) return w;
      return (b.createdAt || 0) - (a.createdAt || 0);
    });
    return arr.map((r) => ({ ...r, count: r.count, status: r.status }));
  }

  // 등록부의 오래된 방(사람 0명 의심)을 실제 RoomDO 에 물어 확인하고, 접속자가 0명이면 정리한다.
  // 예전 버전에서 끊김을 못 알린 유령방도 배포 후 첫 목록 호출에서 함께 사라진다. (30초에 한 번만 확인)
  async revalidate() {
    const now = Date.now();
    if (this.revalidatedAt && now - this.revalidatedAt < 30000) return false;
    this.revalidatedAt = now;
    let changed = false;
    const codes = Object.keys(this.registry).filter((c) => {
      const r = this.registry[c];
      return r && now - (r.updatedAt || r.createdAt || 0) >= GHOST_GRACE_MS;
    });
    for (const code of codes) {
      try {
        const stub = this.env.ROOM.get(this.env.ROOM.idFromName(code));
        const d = await (await stub.fetch('https://room/info')).json();
        if (!d.exists || !(Number(d.alive) > 0)) {
          try { await stub.fetch('https://room/gc'); } catch (e) { /* ignore */ }
          delete this.registry[code];
          changed = true;
        } else if (d.status && this.registry[code] && d.status !== this.registry[code].status) {
          this.registry[code].status = d.status;
          changed = true;
        }
      } catch (e) { /* 확인 실패한 방은 그대로 둔다 */ }
    }
    if (changed) { await this.save(); this.broadcast(); }
    return changed;
  }

  async save() {
    await this.ctx.storage.put('registry', this.registry);
  }

  // 유령방·만료방을 등록 목록에서 지운다 — 접속자 0명인 방이 20초 넘게 그대로면 정리(배포 직후 기존 유령방도 함께 사라진다)
  prune(now) {
    let changed = false;
    for (const code of Object.keys(this.registry)) {
      const r = this.registry[code];
      const at = r && (r.updatedAt || r.createdAt || 0);
      if (!r || now - at >= ROOM_TTL_MS) { delete this.registry[code]; changed = true; continue; }
      if (!(Number(r.connected) > 0) && now - at >= GHOST_GRACE_MS) { delete this.registry[code]; changed = true; }
    }
    return changed;
  }

  broadcast() {
    const msg = JSON.stringify({ t: 'rooms', rooms: this.list() });
    for (const ws of this.ctx.getWebSockets()) {
      try { ws.send(msg); } catch (e) { /* closed */ }
    }
  }

  webSocketMessage(ws, message) {
    // 로비 클라이언트는 수신 전용. 가끔 오는 ping 형태는 무시한다.
    try {
      const m = JSON.parse(message);
      if (m && m.t === 'ping') ws.send(JSON.stringify({ t: 'pong' }));
    } catch (e) { /* ignore */ }
  }
  webSocketClose(ws) { try { ws.close(); } catch (e) { /* ignore */ } }
  webSocketError(ws) { try { ws.close(); } catch (e) { /* ignore */ } }
}

// ─────────────────────────────────────────────────────────────
// 방 — 대기실 + 게임 상태 + 채팅
// ─────────────────────────────────────────────────────────────
export class MarbleRoom {
  constructor(ctx, env) {
    this.ctx = ctx;
    this.env = env;
    this.room = null;
    this.ctx.blockConcurrencyWhile(async () => {
      this.room = (await this.ctx.storage.get('room')) || null;
    });
  }

  async fetch(request) {
    const url = new URL(request.url);

    if (url.pathname === '/exists') return json({ exists: !!this.room });
    if (url.pathname === '/info') {
      if (!this.room) return json({ exists: false });
      return json({
        exists: true,
        code: this.room.code,
        title: this.room.title,
        mode: this.room.mode,
        status: this.room.status,
        count: this.room.players.length,
        alive: this.humanConnections(),
        locked: this.room.visibility === 'password',
        inviteOnly: this.room.visibility === 'invite',
      });
    }
    // 유령방 정리 요청 — 실제 접속자가 0명이면 방 상태를 없앤다(로비가 오래된 방을 검증할 때 부른다)
    if (url.pathname === '/gc') {
      if (!this.room) return json({ ok: true, exists: false });
      const alive = this.humanConnections();
      if (alive > 0) return json({ ok: false, alive });
      await this.disposeGhost();
      return json({ ok: true, disposed: true });
    }
    if (url.pathname === '/init' && request.method === 'POST') {
      if (this.room) return json({ ok: false, error: 'exists' }, 409);
      const b = await request.json();
      this.room = {
        code: b.code,
        title: cleanText(b.title, 24) || '앱팩마블 한 판',
        mode: MODES[b.mode] ? b.mode : 'classic',
        visibility: ['public', 'password', 'invite'].includes(b.visibility) ? b.visibility : 'public',
        password: b.visibility === 'password' ? String(b.password || '') : '',
        status: 'waiting',
        hostId: null,
        players: [],
        spectators: [],
        chat: [],
        game: null,
        createdAt: Date.now(),
        updatedAt: Date.now(),
      };
      await this.save();
      await this.notifyLobby();
      return json({ ok: true });
    }

    if (url.pathname === '/ws') {
      if (request.headers.get('Upgrade') !== 'websocket') return json({ ok: false }, 400);
      if (!this.room) {
        // 방이 없으면 소켓을 열지 않고 오류를 보낸다
        return json({ ok: false, error: 'no_room' }, 404);
      }
      const pair = new WebSocketPair();
      const [client, server] = Object.values(pair);
      this.ctx.acceptWebSocket(server);
      return new Response(null, { status: 101, webSocket: client });
    }

    return json({ ok: false, error: 'not_found' }, 404);
  }

  async save(aiDelay = 0) {
    if (!this.room) return;
    this.room.updatedAt = Date.now();
    await this.ctx.storage.put('room', this.room);
    await this.armAlarm(aiDelay);
  }

  // 현재 차례 기준으로 잠수(AFK) 카운트다운 마감 시각을 갱신한다.
  // 주사위를 굴릴 차례(phase 'idle')의 사람만 5초 마감 — 매입·건설·통행료·카드 등 모달(phase !== 'idle')에서는
  // 고민할 시간을 뺏지 않도록 타이머를 걸지 않는다. AI·AFK 대행 차례도 마감 없음.
  touchTurnDeadline() {
    const room = this.room;
    const g = room && room.game;
    if (!g) return;
    if (room.status === 'playing' && g.status === 'playing') {
      const cur = g.players[g.turn];
      if (cur && !cur.isAI && !cur.afk && g.phase === 'idle') g.afkDeadline = Date.now() + AFK_MS;
      else g.afkDeadline = null;
    } else {
      g.afkDeadline = null;
    }
  }

  // 방 정리 알람(6시간) · AI/대행 차례 알람 · 사람 잠수 마감 알람 중 가장 이른 시각으로 건다
  async armAlarm(aiDelay = 0) {
    if (!this.room) return;
    let when = (this.room.updatedAt || Date.now()) + ROOM_TTL_MS;
    if (this.room.ghostAt) when = Math.min(when, this.room.ghostAt);
    const g = this.room.game;
    if (this.room.status === 'playing' && g && g.status === 'playing') {
      const cur = g.players[g.turn];
      if (cur && (cur.isAI || cur.afk)) {
        when = Math.min(when, Date.now() + (aiDelay || AI_STEP_MS));
      } else if (cur && !cur.isAI) {
        // 사람 차례 — 주사위 대기(idle)면 5초 잠수 마감, 행동 완료(end)면 자동 넘김 대비 타이머
        if (g.afkDeadline) when = Math.min(when, g.afkDeadline);
        if (g.phase === 'end') when = Math.min(when, Date.now() + AUTO_END_MS);
      }
    }
    try { await this.ctx.storage.setAlarm(when); } catch (e) { /* ignore */ }
  }

  async finishGame() {
    const room = this.room;
    const g = room.game;
    room.status = 'finished';
    if (!g) { await this.save(0); this.broadcast(); await this.notifyLobby(); return; }
    g.afkDeadline = null;
    // 판이 끝날 때까지 AI 대행(afk) 중이던 사람은 강제 퇴장 — 다음 판 멤버에서 빠진다
    const kicked = [];
    for (const gp of g.players) {
      if (gp.afk && !gp.isAI) { gp.kicked = true; kicked.push(gp.id); }
    }
    if (kicked.length) {
      for (const gp of g.players) if (gp.kicked) addSystemLog(g, '⏱️', `${gp.name} — 잠수(AI 대행)로 강제 퇴장 · 다음 판 불참`);
      room.players = room.players.filter((p) => !kicked.includes(p.id));
      const humans = room.players.filter((p) => !p.isAI);
      if (humans.length === 0) {
        // 남은 사람이 아무도 없으면 방 정리
        const code = room.code;
        await this.removeFromLobby(code);
        for (const ws of this.ctx.getWebSockets()) {
          try { ws.send(JSON.stringify({ t: 'closed', message: '잠수로 모두 퇴장되어 방이 정리되었어요.' })); } catch (e) { /* ignore */ }
          try { ws.close(1000, 'closed'); } catch (e) { /* ignore */ }
        }
        this.room = null;
        await this.ctx.storage.deleteAll();
        return;
      }
      if (!room.players.some((p) => p.id === room.hostId)) {
        room.hostId = (room.players.find((p) => p.connected && !p.isAI) || humans[0]).id;
      }
    }
    await this.save(0);
    this.broadcast();
    await this.notifyLobby();
  }

  async alarm() {
    if (!this.room) return;
    const now = Date.now();
    // 0) 유령방 정리 예약 — 유예가 끝났는데도 사람 접속이 0명이면 방을 없앤다
    if (this.room.ghostAt) {
      if (this.humanConnections() > 0) {
        this.room.ghostAt = 0;
      } else if (now >= this.room.ghostAt - 30) {
        await this.disposeGhost();
        return;
      }
    }
    if (now - (this.room.updatedAt || 0) < ROOM_TTL_MS - 1000) {
      const g = this.room.game;
      if (this.room.status === 'playing' && g && g.status === 'playing') {
        const cur = g.players[g.turn];
        // 1) 주사위 대기(idle) 사람 차례에서 5초 무입력 → AI 대행(afk) 전환
        if (cur && !cur.isAI && !cur.afk && g.phase === 'idle' && g.afkDeadline && now >= g.afkDeadline - 30) {
          markAfk(g, cur.id, true);
          g.afkDeadline = null;
          this.broadcast();
          await this.save(AI_STEP_MS);
          return;
        }
        // 1-b) 사람 차례가 행동 완료(end) 상태로 남아 있으면 서버가 자동으로 턴을 넘긴다 (클라이언트 타이머 누락 대비)
        if (cur && !cur.isAI && !cur.afk && g.phase === 'end') {
          const res = applyAction(g, cur.id, { type: 'end_turn' });
          if (res.ok) {
            if (g.status === 'finished') { await this.finishGame(); return; }
            this.touchTurnDeadline();
            this.broadcast();
            const cur2 = g.players[g.turn];
            await this.save(cur2 && (cur2.isAI || cur2.afk) ? AI_STEP_MS : 0);
            return;
          }
        }
        // 2) AI 플레이어 또는 AFK 대행 중인 사람 차례 → 서버가 AI 판단으로 대신 진행
        if (cur && (cur.isAI || cur.afk)) {
          let action = aiChooseAction(g, cur);
          if (!action) {
            // 안전판 — 알 수 없는 상태면 기본 동작으로 진행해 멈추지 않게 한다
            if (g.phase === 'end') action = { type: 'end_turn' };
            else if (g.phase === 'idle') action = { type: 'roll' };
            else if (g.phase === 'buy') action = { type: 'pass' };
            else if (g.phase === 'build') action = { type: 'build_pass' };
            else if (g.phase === 'invest') action = { type: 'invest_pass' };
            else if (g.phase === 'card') action = { type: 'card_ok' };
            else if (g.phase === 'toll') action = { type: 'pay_toll' };
          }
          if (action) {
            let res = applyAction(g, cur.id, action);
            if (!res.ok) {
              if (g.phase === 'end') applyAction(g, cur.id, { type: 'end_turn' });
              else if (g.phase === 'idle') applyAction(g, cur.id, { type: 'roll' });
              else if (g.phase === 'buy') applyAction(g, cur.id, { type: 'pass' });
              else if (g.phase === 'build') applyAction(g, cur.id, { type: 'build_pass' });
              else if (g.phase === 'invest') applyAction(g, cur.id, { type: 'invest_pass' });
              else if (g.phase === 'card') applyAction(g, cur.id, { type: 'card_ok' });
              else if (g.phase === 'toll') applyAction(g, cur.id, { type: 'pay_toll' });
            }
            if (g.status === 'finished') { await this.finishGame(); return; }
            this.touchTurnDeadline();
            this.broadcast();
            await this.save(action.type === 'roll' ? AI_ROLL_WAIT : AI_STEP_MS);
            return;
          }
        }
        await this.armAlarm();
        return;
      }
      await this.armAlarm();
      return;
    }
    const code = this.room.code;
    for (const ws of this.ctx.getWebSockets()) {
      try { ws.send(JSON.stringify({ t: 'closed', message: '오래 사용하지 않아 방이 정리되었어요.' })); } catch (e) { /* ignore */ }
      try { ws.close(1000, 'expired'); } catch (e) { /* ignore */ }
    }
    await this.removeFromLobby(code);
    this.room = null;
    await this.ctx.storage.deleteAll();
  }

  publicRoom() {
    if (!this.room) return null;
    const r = this.room;
    return {
      code: r.code,
      title: r.title,
      mode: r.mode,
      visibility: r.visibility,
      hasPassword: !!r.password,
      status: r.status,
      hostId: r.hostId,
      players: r.players,
      spectators: r.spectators || [],
      chat: r.chat,
      game: r.game,
      now: Date.now(),
      createdAt: r.createdAt,
    };
  }

  send(ws, obj) {
    try { ws.send(JSON.stringify(obj)); } catch (e) { /* ignore */ }
  }

  broadcast() {
    const msg = JSON.stringify({ t: 'room', room: this.publicRoom() });
    for (const ws of this.ctx.getWebSockets()) {
      try { ws.send(msg); } catch (e) { /* ignore */ }
    }
  }

  async notifyLobby() {
    if (!this.room) return;
    try {
      const lobby = this.env.LOBBY.get(this.env.LOBBY.idFromName('main'));
      await lobby.fetch('https://lobby/update', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(roomSummary(this.room)),
      });
    } catch (e) { /* lobby 알림 실패는 게임 진행에 영향 없음 */ }
  }

  async removeFromLobby(code) {
    try {
      const lobby = this.env.LOBBY.get(this.env.LOBBY.idFromName('main'));
      await lobby.fetch('https://lobby/remove', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ code }),
      });
    } catch (e) { /* ignore */ }
  }

  // 지금 이 방에 붙어 있는 '사람' 접속 수(관전자 포함 · AI 제외)
  humanConnections(exceptWs) {
    const room = this.room;
    if (!room) return 0;
    const pids = new Set();
    for (const ws of this.ctx.getWebSockets()) {
      if (exceptWs && ws === exceptWs) continue;
      const pid = this.wsPid(ws);
      if (pid) pids.add(pid);
    }
    let n = 0;
    for (const pid of pids) {
      const p = room.players.find((x) => x.id === pid);
      if (p && !p.isAI) { n++; continue; }
      if ((room.spectators || []).some((x) => x.id === pid)) n++;
    }
    return n;
  }

  // 사람 접속이 0명이 되면 유예(대기방 20초 · 게임 중 10분) 뒤 정리 예정 시각을 방에 기록한다.
  // 사람이 다시 들어오면 예약을 지운다(새로고침·끊김으로 방이 사라지지 않게).
  scheduleGhost(exceptWs) {
    const room = this.room;
    if (!room) return;
    if (this.humanConnections(exceptWs) > 0) { room.ghostAt = 0; return; }
    if (!room.ghostAt) room.ghostAt = Date.now() + (room.status === 'playing' ? PLAYING_GHOST_MS : GHOST_GRACE_MS);
  }

  // 유령방 정리 — 로비 목록에서 지우고 방 상태·소켓을 모두 없앤다
  async disposeGhost() {
    const code = this.room && this.room.code;
    if (code) await this.removeFromLobby(code);
    for (const ws of this.ctx.getWebSockets()) {
      try { ws.send(JSON.stringify({ t: 'closed', message: '접속이 끊긴 채로 남아 있어 방이 정리되었어요.' })); } catch (e) { /* ignore */ }
      try { ws.close(1000, 'ghost'); } catch (e) { /* ignore */ }
    }
    this.room = null;
    await this.ctx.storage.deleteAll();
  }

  wsPid(ws) {
    try {
      const a = ws.deserializeAttachment();
      return a && a.pid ? a.pid : null;
    } catch (e) { return null; }
  }

  async webSocketMessage(ws, raw) {
    let msg;
    try { msg = JSON.parse(raw); } catch (e) { return; }
    if (!msg || typeof msg.t !== 'string') return;
    if (!this.room) { this.send(ws, { t: 'error', code: 'no_room', message: '방을 찾을 수 없어요.' }); return; }

    if (msg.t === 'join') return this.handleJoin(ws, msg);
    if (msg.t === 'ping') { this.send(ws, { t: 'pong' }); return; }

    const pid = this.wsPid(ws);
    if (!pid) { this.send(ws, { t: 'error', code: 'not_joined', message: '먼저 방에 입장해 주세요.' }); return; }
    const player = this.room.players.find((p) => p.id === pid);
    const spectator = !player && (this.room.spectators || []).find((s) => s.id === pid);
    if (!player && !spectator) { this.send(ws, { t: 'error', code: 'kicked', message: '이 방에 참가되어 있지 않아요.' }); return; }

    if (!player) {
      // 관전자 — 채팅·리액션과 나가기만 가능
      if (msg.t === 'chat') return this.handleChat(spectator, msg);
      if (msg.t === 'leave') return this.handleSpectatorLeave(spectator);
      this.send(ws, { t: 'toast', message: '관전 중에는 플레이할 수 없어요. 다음 판부터 참여할 수 있어요.' });
      return;
    }

    if (msg.t === 'chat') return this.handleChat(player, msg);
    if (msg.t === 'action') return this.handleAction(ws, player, msg);
    if (msg.t === 'start') return this.handleStart(ws, player);
    if (msg.t === 'restart') return this.handleRestart(ws, player);
    if (msg.t === 'afk_resume') return this.handleAfkResume(player);
    if (msg.t === 'activity') return this.handleActivity(player);
    if (msg.t === 'add_ai') return this.handleAddAi(ws, player);
    if (msg.t === 'remove_ai') return this.handleRemoveAi(ws, player, msg);
    if (msg.t === 'leave') return this.handleLeave(ws, player);
    if (msg.t === 'rename') return this.handleRename(ws, player, msg);
  }

  async handleJoin(ws, msg) {
    const pid = cleanText(msg.pid, 40);
    if (!pid) { this.send(ws, { t: 'error', code: 'bad_pid', message: '잘못된 접속 정보예요.' }); return; }
    const name = cleanText(msg.name, 12) || '플레이어';
    const avatar = AVATARS.includes(msg.avatar) ? msg.avatar : AVATARS[0];
    const fromLink = !!msg.fromLink;
    const room = this.room;
    room.ghostAt = 0; // 사람이 들어오면 유령방 정리 예약을 빈다(새로고침 유예)
    const existing = room.players.find((p) => p.id === pid);

    // 같은 pid의 이전 소켓이 열려 있으면 정리
    for (const other of this.ctx.getWebSockets()) {
      if (other === ws) continue;
      try {
        const a = other.deserializeAttachment();
        if (a && a.pid === pid) other.close(4000, 'replaced');
      } catch (e) { /* ignore */ }
    }

    if (existing) {
      existing.name = name;
      existing.avatar = avatar;
      existing.connected = true;
      ws.serializeAttachment({ pid });
      await this.save();
      this.send(ws, { t: 'joined', you: pid });
      this.broadcast();
      await this.notifyLobby();
      return;
    }

    if (room.visibility === 'password' && !fromLink) {
      const pw = String(msg.password || '').replace(/\D/g, '');
      if (pw !== room.password) {
        this.send(ws, { t: 'error', code: 'bad_password', message: '비밀번호가 맞지 않아요.' });
        return;
      }
    }
    // 이미 진행 중·종료된 방이면 관전자로 입장 (다음 판에서 플레이어로 합류)
    if (room.status !== 'waiting') {
      room.spectators = room.spectators || [];
      const sp = room.spectators.find((s) => s.id === pid);
      if (sp) {
        sp.name = name; sp.avatar = avatar; sp.connected = true;
      } else {
        room.spectators.push({ id: pid, name, avatar, connected: true, joinedAt: Date.now() });
      }
      ws.serializeAttachment({ pid });
      await this.save();
      this.send(ws, { t: 'joined', you: pid, spectator: true });
      this.broadcast();
      await this.notifyLobby();
      return;
    }
    if (room.players.length >= MAX_PLAYERS) {
      this.send(ws, { t: 'error', code: 'full', message: '방이 가득 찼어요 (최대 4명).' });
      return;
    }
    const seat = room.players.length;
    room.players.push({
      id: pid, name, avatar, seat,
      color: PLAYER_COLORS[seat % PLAYER_COLORS.length],
      connected: true, joinedAt: Date.now(),
    });
    if (!room.hostId) room.hostId = pid;
    ws.serializeAttachment({ pid });
    await this.save();
    this.send(ws, { t: 'joined', you: pid });
    this.broadcast();
    await this.notifyLobby();
  }

  async handleAddAi(ws, player) {
    const room = this.room;
    if (room.status !== 'waiting') { this.send(ws, { t: 'toast', message: '대기실에서만 AI를 추가할 수 있어요.' }); return; }
    if (room.hostId !== player.id) { this.send(ws, { t: 'toast', message: '방장만 AI를 추가할 수 있어요.' }); return; }
    if (room.players.length >= MAX_PLAYERS) { this.send(ws, { t: 'toast', message: '방이 가득 찼어요 (최대 4명).' }); return; }
    const used = new Set(room.players.filter((p) => p.isAI).map((p) => p.aiType));
    const preset = AI_PRESETS.find((a) => !used.has(a.aiType)) || AI_PRESETS[room.players.length % AI_PRESETS.length];
    let n = 1;
    while (room.players.some((p) => p.id === 'ai-' + n)) n++;
    const seat = room.players.length;
    room.players.push({
      id: 'ai-' + n, name: preset.name, avatar: preset.avatar, seat,
      color: PLAYER_COLORS[seat % PLAYER_COLORS.length],
      connected: true, joinedAt: Date.now(), isAI: true, aiType: preset.aiType,
    });
    await this.save();
    this.broadcast();
    await this.notifyLobby();
  }

  async handleRemoveAi(ws, player, msg) {
    const room = this.room;
    if (room.status !== 'waiting') { this.send(ws, { t: 'toast', message: '대기실에서만 AI를 뺄 수 있어요.' }); return; }
    if (room.hostId !== player.id) { this.send(ws, { t: 'toast', message: '방장만 AI를 뺄 수 있어요.' }); return; }
    const ais = room.players.filter((p) => p.isAI);
    if (!ais.length) { this.send(ws, { t: 'toast', message: '뺄 AI가 없어요.' }); return; }
    const target = (msg && msg.id && ais.find((p) => p.id === msg.id)) || ais[ais.length - 1];
    room.players = room.players.filter((p) => p.id !== target.id);
    room.players.forEach((p, i) => { p.seat = i; p.color = PLAYER_COLORS[i % PLAYER_COLORS.length]; });
    await this.save();
    this.broadcast();
    await this.notifyLobby();
  }

  async handleSpectatorLeave(spectator) {
    const room = this.room;
    if (!room || !room.spectators) return;
    room.spectators = room.spectators.filter((s) => s.id !== spectator.id);
    await this.save();
    this.broadcast();
    await this.notifyLobby();
  }

  async handleRename(ws, player, msg) {
    const name = cleanText(msg.name, 12);
    const avatar = AVATARS.includes(msg.avatar) ? msg.avatar : player.avatar;
    if (name) player.name = name;
    player.avatar = avatar;
    if (this.room.game) {
      const gp = this.room.game.players.find((p) => p.id === player.id);
      if (gp) { if (name) gp.name = name; gp.avatar = avatar; }
    }
    await this.save();
    this.broadcast();
  }

  async handleStart(ws, player) {
    const room = this.room;
    if (room.status !== 'waiting') { this.send(ws, { t: 'error', code: 'bad_state', message: '이미 시작했어요.' }); return; }
    if (room.hostId !== player.id) { this.send(ws, { t: 'error', code: 'not_host', message: '방장만 시작할 수 있어요.' }); return; }
    if (room.players.length < 2) { this.send(ws, { t: 'error', code: 'need_players', message: '2명 이상 모여야 시작할 수 있어요.' }); return; }
    room.game = createGame(room.mode, room.players.map((p) => ({
      id: p.id, name: p.name, avatar: p.avatar, isAI: !!p.isAI, aiType: p.aiType || null,
    })));
    room.status = 'playing';
    room.chat = [];
    this.touchTurnDeadline();
    await this.save(AI_STEP_MS);
    this.broadcast();
    await this.notifyLobby();
  }

  async handleRestart(ws, player) {
    const room = this.room;
    if (room.status !== 'finished') { this.send(ws, { t: 'error', code: 'bad_state', message: '아직 게임이 끝나지 않았어요.' }); return; }
    if (room.hostId !== player.id) { this.send(ws, { t: 'error', code: 'not_host', message: '방장만 다시 시작할 수 있어요.' }); return; }
    room.status = 'waiting';
    room.game = null;
    room.chat = [];
    // 나간 사람 정리 (AI 는 연결 상태로 유지)
    room.players = room.players.filter((p) => p.connected);
    // 접속 중인 관전자를 빈 좌석에 자동 합류 (최대 4인)
    const sps = (room.spectators || []).filter((s) => s.connected).sort((a, b) => (a.joinedAt || 0) - (b.joinedAt || 0));
    const leftover = [];
    for (const s of sps) {
      if (room.players.length < MAX_PLAYERS) {
        room.players.push({
          id: s.id, name: s.name, avatar: s.avatar, seat: room.players.length,
          color: PLAYER_COLORS[room.players.length % PLAYER_COLORS.length],
          connected: true, joinedAt: Date.now(),
        });
      } else {
        leftover.push(s);
      }
    }
    room.spectators = leftover;
    room.players.forEach((p, i) => { p.seat = i; p.color = PLAYER_COLORS[i % PLAYER_COLORS.length]; });
    if (!room.players.find((p) => p.id === room.hostId)) room.hostId = (room.players.find((p) => p.connected) || room.players[0] || {}).id || null;
    await this.save();
    this.broadcast();
    await this.notifyLobby();
  }

  async handleAction(ws, player, msg) {
    const room = this.room;
    if (room.status !== 'playing' || !room.game) {
      this.send(ws, { t: 'error', code: 'bad_state', message: '지금은 게임 중이 아니에요.' });
      return;
    }
    const g = room.game;
    const before = g.players.find((p) => p.id === player.id);
    const wasAfk = !!(before && before.afk);
    const res = applyAction(g, player.id, msg.action);
    if (!res.ok) {
      // 자동 턴 넘김(end_turn)은 클라이언트·서버 대비 타이머가 겹칠 수 있다 — 이미 넘어갔으면 조용히 무시
      if (msg.action && msg.action.type === 'end_turn') return;
      this.send(ws, { t: 'toast', message: res.error || '할 수 없는 동작이에요.' });
      return;
    }
    if (wasAfk) markAfk(g, player.id, false); // 직접 조작하면 AI 대행에서 복귀
    if (g.status === 'finished') { await this.finishGame(); return; }
    this.touchTurnDeadline();
    // 주사위를 굴렸는데 더블이라 같은 사람이 한 번 더(phase 'idle') — 클라이언트가 주사위·이동 연출을
    // 재생하는 동안 5초 잠수 타이머가 흐르지 않도록 연출 예상 시간만큼 마감을 미룬다.
    // (연출이 끝나면 클라이언트가 activity 를 보내 그 시점부터 정확히 5초를 센다)
    if (msg.action && msg.action.type === 'roll' && g.phase === 'idle' && g.afkDeadline && g.lastRoll) {
      const est = 1300 + (g.lastRoll.steps || 0) * 280 + 900;
      g.afkDeadline = Math.max(g.afkDeadline, Date.now() + AFK_MS + est);
    }
    const cur2 = g.players[g.turn];
    const aiDelay = cur2 && (cur2.isAI || cur2.afk) ? ((msg.action && msg.action.type === 'roll') ? AI_ROLL_WAIT : AI_STEP_MS) : 0;
    await this.save(aiDelay);
    this.broadcast();
  }

  async handleAfkResume(player) {
    const room = this.room;
    const g = room && room.game;
    const gp = g && g.players.find((p) => p.id === player.id);
    if (!gp || !gp.afk) return;
    markAfk(g, player.id, false);
    if (room.status === 'playing' && g.status === 'playing') this.touchTurnDeadline();
    await this.save(0);
    this.broadcast();
  }

  // 현재 차례인 사람의 입력(조작) 신호 — 잠수 카운트다운을 지금부터 다시 5초로 늘린다.
  // 연출이 끝나 결정 화면이 뜬 직후나 버튼/키 조작 시 클라이언트가 보낸다.
  async handleActivity(player) {
    const room = this.room;
    const g = room && room.game;
    if (!g || room.status !== 'playing' || g.status !== 'playing') return;
    const cur = g.players[g.turn];
    if (!cur || cur.id !== player.id || cur.isAI || cur.afk) return;
    // 모달(매입·건설·통행료 등) 고민 중에는 잠수 타이머를 돌리지 않는다
    g.afkDeadline = g.phase === 'idle' ? Date.now() + AFK_MS : null;
    await this.save(0);
    this.broadcast();
  }

  async handleChat(player, msg) {
    const room = this.room;
    const kind = msg.kind === 'react' ? 'react' : 'text';
    let text = kind === 'react' ? String(msg.text || '') : cleanText(msg.text, 120);
    if (kind === 'react' && !REACTIONS.includes(text)) text = REACTIONS[0];
    if (!text) return;
    const action = room.game && room.game.players.find((p) => p.id === player.id);
    if (action && action.afk) {
      // 채팅·리액션도 조작으로 인정 → AI 대행 복귀
      markAfk(room.game, player.id, false);
      if (room.status === 'playing' && room.game.status === 'playing') this.touchTurnDeadline();
    }
    room.chat.push({
      id: 'm' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6),
      pid: player.id,
      name: player.name,
      avatar: player.avatar,
      color: (action && action.color) || player.color || PLAYER_COLORS[0],
      kind,
      text,
      ts: Date.now(),
    });
    if (room.chat.length > MAX_CHAT) room.chat.splice(0, room.chat.length - MAX_CHAT);
    await this.save();
    this.broadcast();
  }

  async handleLeave(ws, player) {
    const room = this.room;
    const idx = room.players.findIndex((p) => p.id === player.id);
    if (idx >= 0) room.players.splice(idx, 1);
    if (room.status === 'waiting') {
      if (room.players.filter((p) => !p.isAI).length === 0) {
        const code = room.code;
        await this.removeFromLobby(code);
        for (const other of this.ctx.getWebSockets()) { try { other.close(1000, 'closed'); } catch (e) { /* ignore */ } }
        this.room = null;
        await this.ctx.storage.deleteAll();
        return;
      }
      room.players.forEach((p, i) => { p.seat = i; p.color = PLAYER_COLORS[i % PLAYER_COLORS.length]; });
      if (room.hostId === player.id) room.hostId = (room.players.find((p) => p.connected && !p.isAI) || room.players.find((p) => !p.isAI) || room.players[0]).id;
      await this.save();
      this.broadcast();
      await this.notifyLobby();
      return;
    }
    // 게임 중 이탈: 좌석은 유지(재접속 가능), 접속 상태만 내린다
    if (idx >= 0) player.connected = false;
    if (room.game) {
      const gp = room.game.players.find((p) => p.id === player.id);
      if (gp) gp.connected = false;
    }
    this.scheduleGhost(ws);
    await this.save();
    this.broadcast();
    await this.notifyLobby();
  }

  async webSocketClose(ws) {
    try { ws.close(); } catch (e) { /* ignore */ }
    if (!this.room) return;
    const pid = this.wsPid(ws);
    if (!pid) return;
    // 같은 pid의 다른 소켓이 아직 살아 있으면 접속 유지
    for (const other of this.ctx.getWebSockets()) {
      if (other === ws) continue;
      try { const a = other.deserializeAttachment(); if (a && a.pid === pid) return; } catch (e) { /* ignore */ }
    }
    const p = this.room.players.find((x) => x.id === pid);
    if (p) {
      p.connected = false;
      if (this.room.game) {
        const gp = this.room.game.players.find((x) => x.id === pid);
        if (gp) gp.connected = false;
      }
      this.scheduleGhost(ws);
      await this.save();
      this.broadcast();
      await this.notifyLobby();
      return;
    }
    const sp = (this.room.spectators || []).find((x) => x.id === pid);
    if (sp) {
      sp.connected = false;
      this.scheduleGhost(ws);
      await this.save();
      this.broadcast();
      await this.notifyLobby();
    }
  }

  async webSocketError(ws) {
    try { ws.close(); } catch (e) { /* ignore */ }
  }
}
