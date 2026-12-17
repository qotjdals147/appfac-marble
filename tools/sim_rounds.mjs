#!/usr/bin/env node
/**
 * 앱팩마블 — AI 4인 완주 시뮬레이션 (결판까지 평균 턴/라운드)
 * 사용: node tools/sim_rounds.mjs [판수] [모드]
 *   예) node tools/sim_rounds.mjs 20 classic
 */
import { createGame, applyAction, aiChooseAction, totalAssets } from '../worker/src/rules.js';

const N = Number(process.argv[2] || 20);
const MODE = process.argv[3] || 'classic';
const AI = ['aggressive', 'balanced', 'collector', 'balanced'];

function playOne(seed) {
  const players = AI.map((t, i) => ({ id: 'a' + (i + 1), name: 'AI' + (i + 1), isAI: true, aiType: t }));
  const st = createGame(MODE, players);
  let guard = 0;
  while (st.status === 'playing' && guard++ < 8000) {
    const cur = st.players[st.turn];
    const act = aiChooseAction(st, cur);
    if (!act) break;
    const r = applyAction(st, cur.id, act);
    if (!r.ok) {
      if (!applyAction(st, cur.id, { type: 'end_turn' }).ok && !applyAction(st, cur.id, { type: 'roll' }).ok) break;
    }
  }
  const ranked = st.players.slice().sort((a, b) => (a.bankrupt !== b.bankrupt ? (a.bankrupt ? 1 : -1) : totalAssets(st, b) - totalAssets(st, a)));
  return {
    turns: st.turnCount,
    rounds: Math.round((st.turnCount / st.players.length) * 10) / 10,
    status: st.status,
    winner: ranked[0].name,
    winnerAssets: totalAssets(st, ranked[0]),
    bankrupt: st.players.filter((p) => p.bankrupt).length,
    guard,
  };
}

const rows = [];
for (let i = 0; i < N; i++) rows.push(playOne(i));

const avg = (k) => Math.round((rows.reduce((s, r) => s + r[k], 0) / rows.length) * 10) / 10;
const turnsSorted = rows.map((r) => r.turns).sort((a, b) => a - b);
console.log(JSON.stringify({
  mode: MODE,
  games: N,
  players: AI.length,
  avgTurns: avg('turns'),
  avgRounds: avg('rounds'),
  minTurns: turnsSorted[0],
  maxTurns: turnsSorted[turnsSorted.length - 1],
  avgWinnerAssets: avg('winnerAssets'),
  avgBankrupt: avg('bankrupt'),
  finished: rows.filter((r) => r.status === 'finished').length,
  stuck: rows.filter((r) => r.status !== 'finished').length,
}, null, 1));
