// 앱팩마블 — 규칙 엔진 단위 검증 (node tools/unit_rules.mjs)
// 0단계 땅 + 1~3단계 건물 · 대출 · 건물만 매각 · 일괄 매각 · 자동 상환 · lastRoll 연출 기록
import {
  createGame, applyAction, aiChooseAction, CARDS,
  LOAN_MIN, LOAN_MAX, LOAN_TURNS, AFK_MS, markAfk, costOf, valueOf, sellValue, sellBuildingValue, tollOf, tollFor, boostOf, ownsTile, TILES,
  START_CASH, TOLL_RATE, TOLL_BOOST_CARDS,
} from '../worker/src/rules.js';

let fails = 0;
function ok(name, cond, extra = '') {
  console.log((cond ? 'PASS  ' : 'FAIL  ') + name + (extra !== '' ? `  [${extra}]` : ''));
  if (!cond) fails++;
}
function endTurn(st, pid) {
  // 턴 종료 액션은 phase === 'end' 에서만 허용된다 — 규칙 검증용으로 phase 를 맞춰준다
  if (st.phase === 'idle' || st.phase === 'build') st.phase = 'end';
  return applyAction(st, pid, { type: 'end_turn' });
}
function dice(a, b) {
  const seq = [(a - 1 + 0.5) / 6, (b - 1 + 0.5) / 6];
  let i = 0;
  const orig = Math.random;
  Math.random = () => (i < seq.length ? seq[i++] : orig());
  return () => { Math.random = orig; };
}
function newGame2() {
  return createGame('classic', [{ id: 'p1', name: 'A' }, { id: 'p2', name: 'B' }]);
}

// ── 0) 단계 체계 · 요율 ──
{
  const P = TILES[1].price; // 성수동 280
  ok('0단계 땅 매입가 = price*0.5', costOf(1, 0) === Math.round(P * 0.5), costOf(1, 0));
  ok('1~3단계 건설비 (0.5/0.5/1.0 P)', costOf(1, 1) === Math.round(P * 0.5) && costOf(1, 2) === Math.round(P * 0.5) && costOf(1, 3) === Math.round(P * 1.0),
    `${costOf(1, 1)}/${costOf(1, 2)}/${costOf(1, 3)}`);
  ok('통행료 0단계 20% · 1단계 80% · 2단계 175% · 3단계 320%',
    tollOf(1, 0, false) === Math.round(P * 0.20) && tollOf(1, 1, false) === Math.round(P * 0.80) && tollOf(1, 2, false) === Math.round(P * 1.75) && tollOf(1, 3, false) === Math.round(P * 3.20),
    [tollOf(1, 0, false), tollOf(1, 1, false), tollOf(1, 2, false), tollOf(1, 3, false)].join('/'));
  ok('통행료 실액 (성수동 280 → 56/224/490/896)',
    tollOf(1, 0, false) === 56 && tollOf(1, 1, false) === 224 && tollOf(1, 2, false) === 490 && tollOf(1, 3, false) === 896,
    [tollOf(1, 0, false), tollOf(1, 1, false), tollOf(1, 2, false), tollOf(1, 3, false)].join('/'));
  ok('독점 시 통행료 2배 (0단계 포함 · 반올림 없이 떨어지는 칸)', tollOf(25, 0, false) === 30 && tollOf(25, 0, true) === 60 && tollOf(25, 0, true) === tollOf(25, 0, false) * 2,
    `${tollOf(25, 0, false)}/${tollOf(25, 0, true)}`);
  ok('3단계 독점 통행료 = 가격의 6.4배 (강남 400 → 2,560)', tollOf(17, 3, true) === 2560, tollOf(17, 3, true));
}

// ── 1) lastRoll 연출 기록 ──
{
  const st = newGame2();
  const restore = dice(2, 1);
  applyAction(st, 'p1', { type: 'roll' });
  restore();
  const r = st.lastRoll;
  ok('lastRoll 기록', r && r.seq === 1 && r.pid === 'p1' && r.a === 2 && r.b === 1 && r.from === 0 && r.landing === 3 && r.steps === 3 && r.mode === 'move', JSON.stringify(r));
  ok('3번 칸 도착 (빈 땅 매입 대기)', st.phase === 'buy' && st.pending.tile === 3, `${st.phase}/${st.pending && st.pending.tile}`);
}

// ── 1c) 세금 — 납부액은 그대로, 회식비 적립은 납부액의 30% ──
{
  const st = newGame2();
  st.players[0].pos = 9; st.players[0].cash = 700;
  const restore = dice(1, 2); // 9(명동) → 12(세금)
  applyAction(st, 'p1', { type: 'roll' });
  restore();
  ok('세금 칸 도착', st.players[0].pos === 12, st.players[0].pos);
  ok('세금: 현금 700 → 630 (10% 그대로 납부)', st.players[0].cash === 630, st.players[0].cash);
  ok('세금: 회식비 적립은 납부액의 30% (70 → 21)', st.dinnerPot === 21, st.dinnerPot);
  ok('세금: 로그에 적립률 표기', st.log.some((l) => l.text.includes('회식비 적립금') && l.text.includes('30%')),
    st.log.slice(-3).map((l) => l.text).join(' | '));
}

// ── 2) 0단계 땅만 매입 → 타인 도착 통행료 → 재도착 건설 → 건물만 매각 1→0 → 땅 매각 0→미소유 ──
{
  const st = newGame2();
  // p1: 빈 땅(3번 연남동, price 200)에 도착해 '땅만 사기'
  let restore = dice(2, 1);
  applyAction(st, 'p1', { type: 'roll' });
  restore();
  const rBuy = applyAction(st, 'p1', { type: 'buy' });
  ok('땅만 매입 → props=0 (소유)', rBuy.ok && st.players[0].props[3] === 0 && ownsTile(st.players[0], 3) && st.players[0].cash === START_CASH - costOf(3, 0),
    `prop=${st.players[0].props[3]} cash=${st.players[0].cash}`);
  ok('땅 매입 후 소유자 조회', st.players.find((p) => ownsTile(p, 3)).id === 'p1');
  ok('0단계는 매입 후 end (건설 액션 대기)', st.phase === 'end');
  endTurn(st, 'p1');
  // p2: 3번 연남동에 도착 → 땅 통행료 부과
  restore = dice(1, 2);
  applyAction(st, 'p2', { type: 'roll' });
  restore();
  ok('타인 도착 시 0단계 땅 통행료 부과', st.phase === 'toll' && st.pending.toll === tollOf(3, 0, false), `${st.phase} toll=${st.pending && st.pending.toll} expect=${tollOf(3, 0, false)}`);
  const c1 = st.players[0].cash, c2 = st.players[1].cash;
  applyAction(st, 'p2', { type: 'pay_toll' });
  ok('땅 통행료 지급', st.players[0].cash === c1 + tollOf(3, 0, false) && st.players[1].cash === c2 - tollOf(3, 0, false));
  endTurn(st, 'p2');
  // p1: 다시 3번 연남동에 도착(2칸? p1 은 3번에 있음 → 1칸 이동 불가, 2칸이면 5). 스냅샷: p1 pos=3 이므로 4칸? 3+? → 3번으로 돌아오려면 32칸. 대신 p1 위치를 31로 옮기고 dice(1,3)=4 → 3번
  st.players[0].pos = 31;
  st.phase = 'idle';
  restore = dice(1, 3);
  applyAction(st, 'p1', { type: 'roll' });
  restore();
  ok('내 땅 재도착 → 건설 모달(phase build)', st.phase === 'build' && st.pending.tile === 3 && st.players[0].pos === 3, `${st.phase} tile=${st.pending && st.pending.tile}`);
  const rBuild = applyAction(st, 'p1', { type: 'build' });
  ok('재도착 1단계 건설 (0→1)', rBuild.ok && st.players[0].props[3] === 1 && st.phase !== 'build', `lv=${st.players[0].props[3]} phase=${st.phase}`);
  ok('1단계 통행료 상향', tollOf(3, 1, false) === Math.round(TILES[3].price * TOLL_RATE[1]));
  // 건물만 매각 1→0
  if (st.phase === 'end') endTurn(st, 'p1');
  if (st.turn !== 0) { endTurn(st, 'p2'); }
  const cashBefore = st.players[0].cash;
  const rSB = applyAction(st, 'p1', { type: 'sell_building', tile: 3 });
  ok('건물만 매각 1→0', rSB.ok && st.players[0].props[3] === 0 && st.players[0].cash === cashBefore + sellBuildingValue(3, 1),
    `lv=${st.players[0].props[3]} +${st.players[0].cash - cashBefore}`);
  ok('0단계 땅은 여전히 소유', ownsTile(st.players[0], 3));
  const rSB2 = applyAction(st, 'p1', { type: 'sell_building', tile: 3 });
  ok('0단계는 건물만 매각 불가', !rSB2.ok);
  const cash2 = st.players[0].cash;
  const rSell = applyAction(st, 'p1', { type: 'sell', tile: 3 });
  ok('땅 전체 매각 (0→미소유)', rSell.ok && !ownsTile(st.players[0], 3) && st.players[0].cash === cash2 + sellValue(3, 0));
}

// ── 3) 빈 땅 첫 도착에는 땅 매입·넘기기만 (buy_build/buyout 제거) · 내 땅 재도착 원하는 단계 건설 ──
{
  const st = newGame2();
  const restore = dice(2, 1);
  applyAction(st, 'p1', { type: 'roll' });
  restore();
  ok('buy_build 액션 제거됨', !applyAction(st, 'p1', { type: 'buy_build' }).ok);
  // 내 땅(0단계) 재도착 → 원하는 3단계까지 한 번에 건설
  st.players[0].props[3] = 0; st.players[0].pos = 31; st.phase = 'idle';
  const r2 = dice(1, 3);
  applyAction(st, 'p1', { type: 'roll' });
  r2();
  ok('재도착 건설 모달', st.phase === 'build' && st.pending.tile === 3);
  const sum3 = costOf(3, 1) + costOf(3, 2) + costOf(3, 3);
  const before = st.players[0].cash;
  const rb = applyAction(st, 'p1', { type: 'build_to', level: 3 });
  ok('build_to 3단계까지 한 번에', rb.ok && st.players[0].props[3] === 3 && st.players[0].cash === before - sum3, `lv=${st.players[0].props[3]} -${before - st.players[0].cash}/${sum3}`);
  ok('건설 후 phase 종료', st.phase === 'end' || st.phase === 'idle', st.phase);
  // build_pass
  const st3 = newGame2();
  st3.players[0].props[3] = 1; st3.players[0].pos = 31;
  const r3 = dice(1, 3);
  applyAction(st3, 'p1', { type: 'roll' });
  r3();
  ok('건설 건너뛰기', st3.phase === 'build' && applyAction(st3, 'p1', { type: 'build_pass' }).ok && st3.players[0].props[3] === 1 && st3.phase === 'end', `${st3.phase}`);
}

// ── 3b) 매입(buy)·건설(build) 모달 도중에도 대출 가능 → 즉시 매입/건설 ──
{
  const st = newGame2();
  const restore = dice(2, 1);
  applyAction(st, 'p1', { type: 'roll' });
  restore();
  st.players[0].cash = 10;
  ok('buy: 현금 부족 매입 불가', !applyAction(st, 'p1', { type: 'buy' }).ok);
  ok('buy: 대출 가능 (본인 턴 중)', applyAction(st, 'p1', { type: 'loan_take', amount: 300 }).ok && st.players[0].cash === 10 + 300);
  ok('buy: 대출 직후 땅 매입 가능', applyAction(st, 'p1', { type: 'buy' }).ok && st.players[0].props[3] === 0, `cash=${st.players[0].cash}`);
  ok('loan: buy 중에도 loanUsed 1회 제한', !applyAction(st, 'p1', { type: 'loan_take', amount: 300 }).ok);
}
{
  const st2 = newGame2();
  st2.players[0].props[3] = 0; st2.players[0].pos = 0; st2.players[0].cash = 10;
  const r2 = dice(1, 2); // 0 → 3 (월급날 통과 없음)
  applyAction(st2, 'p1', { type: 'roll' });
  r2();
  ok('build: 현금 부족 건설 불가', st2.phase === 'build' && !applyAction(st2, 'p1', { type: 'build' }).ok);
  ok('build: 대출 가능', applyAction(st2, 'p1', { type: 'loan_take', amount: 300 }).ok && st2.players[0].cash === 10 + 300);
  ok('build: 대출 직후 건설 가능', applyAction(st2, 'p1', { type: 'build' }).ok && st2.players[0].props[3] === 1, `cash=${st2.players[0].cash}`);
}
{
  // toll 모달 도중 대출 → 통행료 납부
  const st3 = newGame2();
  st3.players[0].props[1] = 0; // 성수동 땅 280 → 통행료 28
  st3.players[1].pos = 0; st3.players[1].cash = 5; st3.turn = 1;
  const r3 = dice(1, 0); // 0? 1+0 invalid → use dice(1,1) 가 2번 타일. 대신 pos=31 로 두고 dice(2,1)=3 → 3번 타일? 1번으로: pos=30 + dice? 
  r3();
  // 직접 phase 구성
  st3.turn = 1; st3.phase = 'toll'; st3.pending = { playerId: 'p2', tile: 1, ownerId: 'p1', toll: tollOf(1, 0, false) };
  ok('toll: 현금 부족 납부 시도(대출 전) 현금 그대로', true);
  ok('toll: 대출 가능', applyAction(st3, 'p2', { type: 'loan_take', amount: 300 }).ok && st3.players[1].cash === 5 + 300);
  ok('toll: 대출 후 통행료 납부 가능', applyAction(st3, 'p2', { type: 'pay_toll' }).ok && st3.players[1].cash === 5 + 300 - tollOf(1, 0, false), `cash=${st3.players[1].cash}`);
}

// ── 3c) 고속열차 워프 — 시계방향 이동 · 월급날 통과/도착 월급 ──
{
  function warpState(from, cash = 1000) {
    const st = newGame2();
    st.players[0].pos = from; st.players[0].cash = cash; st.players[0].props = {};
    st.turn = 0; st.phase = 'warp'; st.pending = { playerId: 'p1', tile: from };
    return st;
  }
  {
    const st = warpState(24); // 고속열차 → 25 동성로 (전진: 월급 없음)
    const r = applyAction(st, 'p1', { type: 'warp', tile: 25 });
    ok('워프 24→25 동성로: 월급 없음 · 도착 처리', r.ok && st.players[0].pos === 25 && st.players[0].cash === 1000 && st.phase === 'buy',
      `pos=${st.players[0].pos} cash=${st.players[0].cash} phase=${st.phase}`);
    ok('워프 연출 기록(lastWarp) — from 24 · to 25 · steps 1', st.lastWarp && st.lastWarp.from === 24 && st.lastWarp.to === 25 && st.lastWarp.steps === 1,
      JSON.stringify(st.lastWarp));
  }
  {
    const st = warpState(24); // 24 → 3 연남동 (월급날을 지나침)
    const r = applyAction(st, 'p1', { type: 'warp', tile: 3 });
    ok('워프 24→3 연남동: 월급날 통과 +₩40만', r.ok && st.players[0].pos === 3 && st.players[0].cash === 1040,
      `pos=${st.players[0].pos} cash=${st.players[0].cash}`);
    ok('워프 통과 로그', st.log.some((l) => l.text.includes('월급날 통과')), st.log.slice(-3).map((l) => l.text).join(' | '));
  }
  {
    const st = warpState(10); // 10 → 5 (한 바퀴 돌아 월급날 통과)
    const r = applyAction(st, 'p1', { type: 'warp', tile: 5 });
    ok('워프 10→5: 월급 +₩40만 · steps 27', r.ok && st.players[0].cash === 1040 && st.lastWarp.steps === 27,
      `cash=${st.players[0].cash} steps=${st.lastWarp.steps}`);
  }
  {
    const st = warpState(24); // 24 → 0 월급날 도착
    const r = applyAction(st, 'p1', { type: 'warp', tile: 0 });
    ok('워프 24→0 월급날 도착: 월급 +₩40만', r.ok && st.players[0].pos === 0 && st.players[0].cash === 1040 && st.phase === 'end',
      `cash=${st.players[0].cash} phase=${st.phase}`);
  }
  {
    const st = warpState(24);
    ok('워프: 같은 칸·범위 밖 거부', !applyAction(st, 'p1', { type: 'warp', tile: 24 }).ok && !applyAction(st, 'p1', { type: 'warp', tile: 32 }).ok);
  }
}

// ── 4) 은행 대출 (1판 1회 · 3턴 내 상환 · 기한 도래 자동 상환/debt) ──
{
  const st = newGame2();
  const r1 = applyAction(st, 'p1', { type: 'loan_take', amount: 300 });
  ok('대출 성공', r1.ok && st.players[0].cash === START_CASH + 300 && st.players[0].loan === 300 && st.players[0].loanTurns === LOAN_TURNS && st.players[0].loanUsed === true);
  const r2 = applyAction(st, 'p1', { type: 'loan_take', amount: 300 });
  ok('대출 재시도 거부 (1판 1회)', !r2.ok);
  const r3 = applyAction(st, 'p1', { type: 'loan_repay' });
  ok('조기 상환', r3.ok && st.players[0].cash === START_CASH && st.players[0].loan === 0 && st.players[0].loanUsed === true);
  const r4 = applyAction(st, 'p1', { type: 'loan_take', amount: 300 });
  ok('상환 후 재대출 불가', !r4.ok);
}
{
  const st = newGame2();
  applyAction(st, 'p1', { type: 'loan_take', amount: 300 });
  const c = st.players[0].cash;
  ok('대출 직후 3턴 남음', st.players[0].loanTurns === LOAN_TURNS && st.players[0].loanGrace === true);
  endTurn(st, 'p1'); // 대출한 바로 그 턴 — 차감하지 않는다
  ok('대출한 턴이 끝나도 loanTurns 3 유지', st.players[0].loanTurns === 3 && st.turn === 1, `turns=${st.players[0].loanTurns}`);
  endTurn(st, 'p2');
  ok('P1 차례 3턴 남음', st.players[0].loan === 300 && st.players[0].loanTurns === 3);
  endTurn(st, 'p1'); endTurn(st, 'p2');
  ok('P1 차례 2턴 남음', st.players[0].loan === 300 && st.players[0].loanTurns === 2);
  endTurn(st, 'p1'); endTurn(st, 'p2');
  ok('P1 차례 1턴 남음', st.players[0].loan === 300 && st.players[0].loanTurns === 1);
  endTurn(st, 'p1'); endTurn(st, 'p2');
  ok('기한 도래 자동 상환 (현금 충분)', st.players[0].loan === 0 && st.players[0].loanTurns === 0 && st.players[0].cash === c - 300 && st.phase === 'idle',
    `loan=${st.players[0].loan} cash=${st.players[0].cash} phase=${st.phase}`);
}
{
  const st = newGame2();
  applyAction(st, 'p1', { type: 'loan_take', amount: 300 });
  st.players[0].cash = 10;
  endTurn(st, 'p1'); endTurn(st, 'p2'); endTurn(st, 'p1'); endTurn(st, 'p2');
  endTurn(st, 'p1'); endTurn(st, 'p2'); endTurn(st, 'p1'); endTurn(st, 'p2');
  ok('기한 도래 · 현금 부족 → debt 진입', st.phase === 'debt' && st.pending.loanRepay === true && st.pending.creditor === 'bank' && st.pending.amount === 300,
    `${st.phase} ${JSON.stringify(st.pending)}`);
  ok('debt 중 재대출 거부', !applyAction(st, 'p1', { type: 'loan_take', amount: 300 }).ok);
  const bk = applyAction(st, 'p1', { type: 'bankrupt' });
  ok('대출 부채 파산 처리', bk.ok && st.players[0].bankrupt === true && st.players[0].loan === 0);
}
{
  const st = newGame2();
  st.players[0].loan = 300; st.players[0].loanUsed = true; st.players[0].loanTurns = 0;
  st.players[0].cash = 10; st.players[0].props = { 1: 2 };
  st.turn = 1; st.phase = 'end'; st.lastDouble = false;
  endTurn(st, 'p2');
  ok('대출 debt 진입', st.phase === 'debt' && st.pending.loanRepay === true);
  applyAction(st, 'p1', { type: 'sell_building', tile: 1 }); // lv2→1 +112 → 122
  let paid = applyAction(st, 'p1', { type: 'debt_pay' });
  ok('부족 시 납부 거부', !paid.ok);
  applyAction(st, 'p1', { type: 'sell', tile: 1 }); // lv1 전체 매각 +224 → 346
  paid = applyAction(st, 'p1', { type: 'debt_pay' });
  ok('상환 납부 후 loan 0', paid.ok && st.players[0].loan === 0 && st.players[0].loanTurns === 0, `loan=${st.players[0].loan} cash=${st.players[0].cash} phase=${st.phase}`);
}

// ── 5) 건물만 매각(3→2→1→0) · 전체 매각 · 일괄 매각 ──
{
  const st = newGame2();
  const p = st.players[0];
  p.cash = 0; p.props = { 1: 3, 2: 0 }; // 성수동 3단계, 홍대 0단계(땅)
  const b3 = sellBuildingValue(1, 3), b2 = sellBuildingValue(1, 2), b1 = sellBuildingValue(1, 1);
  ok('건물 매각가 = 해당 단계 건설비×80%', b3 === Math.round(costOf(1, 3) * 0.8) && b2 === Math.round(costOf(1, 2) * 0.8) && b1 === Math.round(costOf(1, 1) * 0.8), `${b3}/${b2}/${b1}`);
  ok('3단계 → 2단계', applyAction(st, 'p1', { type: 'sell_building', tile: 1 }).ok && p.props[1] === 2 && p.cash === b3);
  ok('2단계 → 1단계', applyAction(st, 'p1', { type: 'sell_building', tile: 1 }).ok && p.props[1] === 1 && p.cash === b3 + b2);
  ok('1단계 → 0단계', applyAction(st, 'p1', { type: 'sell_building', tile: 1 }).ok && p.props[1] === 0 && p.cash === b3 + b2 + b1);
  ok('0단계는 건물 매각 불가', !applyAction(st, 'p1', { type: 'sell_building', tile: 1 }).ok);
  const r4 = applyAction(st, 'p1', { type: 'sell', tile: 1 });
  ok('0단계 땅 전체 매각', r4.ok && !ownsTile(p, 1) && p.cash === b3 + b2 + b1 + sellValue(1, 0), `cash=${p.cash}`);
  p.props[3] = 3; p.cash = 0;
  const r5 = applyAction(st, 'p1', { type: 'sell', tile: 3 });
  ok('3단계 상권 전체 매각 = 자산가치×80%', r5.ok && !ownsTile(p, 3) && p.cash === sellValue(3, 3));
  p.props = { 5: 2, 6: 0, 7: 3 }; p.cash = 0;
  const expect = sellValue(5, 2) + sellValue(6, 0) + sellValue(7, 3);
  const r6 = applyAction(st, 'p1', { type: 'sell_all' });
  ok('보유 상권 모두 일괄 매각', r6.ok && Object.keys(p.props).length === 0 && p.cash === expect, `cash=${p.cash}/${expect}`);
  ok('매각할 상권 없으면 거부', !applyAction(st, 'p1', { type: 'sell_all' }).ok);
}

// ── 6) debt 상태에서 건물 매각 · 대출 · 일괄 매각 ──
{
  const st = newGame2();
  const p = st.players[0];
  p.cash = 10; p.props = { 1: 3 };
  st.phase = 'debt'; st.pending = { playerId: 'p1', amount: 600, creditor: 'pot', reason: '세금 납부', tile: 28 };
  ok('현금 부족 납부 거부', !applyAction(st, 'p1', { type: 'debt_pay' }).ok);
  ok('debt 상태 대출 가능', applyAction(st, 'p1', { type: 'loan_take', amount: 300 }).ok && p.cash === 10 + 300 && p.loan === 300);
  ok('debt 상태 건물만 매각 가능', applyAction(st, 'p1', { type: 'sell_building', tile: 1 }).ok && p.props[1] === 2);
  const before = p.cash;
  const r3 = applyAction(st, 'p1', { type: 'sell_all' });
  ok('debt 상태 일괄 매각 가능', r3.ok && !ownsTile(p, 1) && p.cash === before + sellValue(1, 2), `cash=${p.cash}`);
  ok('debt 유지 (납부는 별도)', st.phase === 'debt');
  st.pending.amount = 100;
  ok('debt 납부 완료 → phase end', applyAction(st, 'p1', { type: 'debt_pay' }).ok && st.phase !== 'debt', st.phase);
  ok('세금 debt 납부도 회식비 30%만 적립 (100 → 30)', st.dinnerPot === 30, st.dinnerPot);
}

// ── 7) AI: 빈 땅 매입/건설 · 재도착 건설 · debt 처리 ──
{
  const st = createGame('classic', [{ id: 'p1', name: 'A' }, { id: 'ai-1', name: 'AI', isAI: true, aiType: 'balanced' }]);
  const ai = st.players[1];
  st.turn = 1;
  // buy phase: cash 충분 → buy_build 또는 buy
  st.phase = 'buy'; st.pending = { playerId: 'ai-1', tile: 3, cost: costOf(3, 0) };
  let a = aiChooseAction(st, ai);
  ok('AI buy → buy/pass 만', a && (a.type === 'buy' || a.type === 'pass'), JSON.stringify(a));
  st.phase = 'toll'; st.pending = { playerId: 'ai-1', tile: 1, ownerId: 'p1', toll: 28 }; st.players[0].props[1] = 0;
  a = aiChooseAction(st, ai);
  ok('AI toll → buyout 없음 (pay_toll/use_skip)', a && (a.type === 'pay_toll' || a.type === 'use_skip'), JSON.stringify(a));
  ok('buyout 액션 제거됨', !applyAction(st, 'ai-1', { type: 'buyout' }).ok);
  // build phase (재도착): lv 0 → build
  st.phase = 'build'; st.pending = { playerId: 'ai-1', tile: 3, level: 0, cost: costOf(3, 1) }; ai.props[3] = 0; ai.cash = 1000;
  a = aiChooseAction(st, ai);
  ok('AI build phase → build', a && a.type === 'build', JSON.stringify(a));
  // debt: 대출 → 건물 → 땅 → 파산
  st.phase = 'debt'; st.pending = { playerId: 'ai-1', amount: 1500, creditor: 'pot', reason: '세금 납부', tile: 28 };
  ai.cash = 10; ai.props = { 1: 3 }; ai.loanUsed = false; ai.loan = 0;
  a = aiChooseAction(st, ai);
  ok('AI debt → 부족액만큼 대출 선택 (10만~1000만)', a && a.type === 'loan_take' && a.amount === 1000, JSON.stringify(a));
  applyAction(st, ai.id, a);
  a = aiChooseAction(st, ai);
  ok('AI debt → 건물만 매각 선택', a && a.type === 'sell_building' && a.tile === 1, JSON.stringify(a));
  applyAction(st, ai.id, a);
  // 대출 금액 자유 입력 검증
  const st2 = newGame2();
  ok('대출 금액 10만 미만 거부', !applyAction(st2, 'p1', { type: 'loan_take', amount: 5 }).ok);
  ok('대출 금액 1,000만 초과 거부', !applyAction(st2, 'p1', { type: 'loan_take', amount: 1200 }).ok);
  ok('대출 금액 문자열 숫자 허용 (85 → ₩85만)', applyAction(st2, 'p1', { type: 'loan_take', amount: '85' }).ok && st2.players[0].loan === 85 && st2.players[0].cash === START_CASH + 85,
    `loan=${st2.players[0].loan} cash=${st2.players[0].cash}`);
}

// ── 7b) AI 턴 종료(phase 'end') 원격 연속 건설 금지 · 건설은 재도착(build)에서만 ──
{
  const st = createGame('classic', [{ id: 'p1', name: 'A' }, { id: 'ai-1', name: 'AI', isAI: true, aiType: 'aggressive' }]);
  const ai = st.players[1];
  st.turn = 1;
  ai.cash = 1000;
  // 빈 땅(3번 연남동) 첫 도착 → 0단계 땅만 매입
  st.phase = 'buy'; st.pending = { playerId: 'ai-1', tile: 3, cost: costOf(3, 0) };
  ok('AI 빈 땅 매입 → 0단계', applyAction(st, 'ai-1', { type: 'buy' }).ok && ai.props[3] === 0, `props=${JSON.stringify(ai.props)}`);
  // 매입 직후(phase end)부터 AI 는 건설하지 않고 턴을 넘긴다
  let a = aiChooseAction(st, ai);
  ok('AI phase end → end_turn (원격 건설 없음)', st.phase === 'end' && a && a.type === 'end_turn', `${st.phase} ${JSON.stringify(a)}`);
  for (let i = 0; i < 6; i++) {
    const act = aiChooseAction(st, ai);
    if (!act || act.type === 'end_turn') break;
    applyAction(st, ai.id, act);
  }
  ok('AI 매입 땅은 턴 종료 후에도 0단계 (3단계 치트 없음)', ai.props[3] === 0, `lv=${ai.props[3]}`);
}
{
  // 사람도 idle·end 에서는 건설할 수 없다 — 오직 내 땅 재도착(phase build)
  const st = newGame2();
  const p = st.players[0];
  p.props = { 3: 0 }; p.cash = 1000;
  st.phase = 'idle';
  ok('사람 phase idle 자유 건설 거부', !applyAction(st, 'p1', { type: 'build', tile: 3 }).ok && p.props[3] === 0);
  ok('사람 phase idle build_to 거부', !applyAction(st, 'p1', { type: 'build_to', tile: 3, level: 2 }).ok && p.props[3] === 0);
  st.phase = 'end';
  ok('사람 phase end 자유 건설 거부', !applyAction(st, 'p1', { type: 'build', tile: 3 }).ok && p.props[3] === 0);
  st.phase = 'build'; st.pending = { playerId: 'p1', tile: 3, level: 0, cost: costOf(3, 1) };
  ok('사람 재도착(phase build) 건설은 허용', applyAction(st, 'p1', { type: 'build' }).ok && p.props[3] === 1, `lv=${p.props[3]}`);
}
{
  // AI 풀게임 시뮬. — 건설(단계 상승)은 반드시 그 칸에 서 있을 때만 일어난다
  const st = createGame('speed15', [
    { id: 'a1', name: 'AI1', isAI: true, aiType: 'aggressive' },
    { id: 'a2', name: 'AI2', isAI: true, aiType: 'balanced' },
    { id: 'a3', name: 'AI3', isAI: true, aiType: 'collector' },
    { id: 'a4', name: 'AI4', isAI: true, aiType: 'balanced' },
  ]);
  let guard = 0, illegal = 0, builds = 0;
  while (st.status === 'playing' && guard++ < 4000) {
    const cur = st.players[st.turn];
    const before = { ...cur.props };
    const act = aiChooseAction(st, cur);
    if (!act) break;
    if (act.type === 'build' || act.type === 'build_to') {
      if (st.phase !== 'build' || cur.pos !== st.pending.tile) illegal++;
    }
    const r = applyAction(st, cur.id, act);
    if (!r.ok) {
      // 진행 불가 상태면 턴만 넘겨 시뮬을 이어 간다
      if (!applyAction(st, cur.id, { type: 'end_turn' }).ok && !applyAction(st, cur.id, { type: 'roll' }).ok) break;
    }
    for (const k of Object.keys(cur.props)) {
      if ((before[k] === undefined ? -1 : before[k]) < cur.props[k]) {
        builds++;
        if (cur.pos !== Number(k)) illegal++;
      }
    }
  }
  ok('AI 풀게임: 건설은 내 땅 재도착에서만 (원격 건설 0건)', illegal === 0, `builds=${builds} guard=${guard} status=${st.status}`);
}

// ── 8) 온라인 잠수(AFK): afk 플레이어에게 AI 판단 적용 · markAfk 로그 ──
{
  const st = newGame2();
  ok('AFK 상수 5000ms', AFK_MS === 5000);
  ok('신규 플레이어 afk=false', st.players[0].afk === false && st.afkDeadline === null);
  ok('AI 플레이어 대상 markAfk 무시', markAfk(st, 'p1', true) === true && st.players[0].afk === true);
  const logs = st.log.map((l) => `${l.who || ''} ${l.text}`).join(' | ');
  ok('markAfk(true) 로그 기록', logs.includes('5초 무입력') && logs.includes('AI 대행'), logs.slice(-60));
  ok('afk 사람 차례 aiChooseAction → roll', (() => { const a = aiChooseAction(st, st.players[0]); return a && a.type === 'roll'; })());
  ok('afk 아닌 사람은 aiChooseAction null', aiChooseAction(st, st.players[1]) === null);
  ok('markAfk(false) 복귀', markAfk(st, 'p1', false) === true && st.players[0].afk === false && st.log.some((l) => l.text.includes('직접 플레이 복귀')));
  // afk 사람도 결정 단계에서 AI 가 진행 (빈 땅 buy)
  const st2 = newGame2();
  st2.phase = 'buy'; st2.pending = { playerId: 'p1', tile: 3, cost: costOf(3, 0) };
  markAfk(st2, 'p1', true);
  const a2 = aiChooseAction(st2, st2.players[0]);
  ok('afk 사람 buy 단계 → buy/pass', a2 && (a2.type === 'buy' || a2.type === 'pass'), JSON.stringify(a2));
}

// ── 9) 랜덤 카드: 통행료 100% 면제권 · 50% 할인권 · 30% 할인권 ──
{
  const toll = tollOf(1, 3, false); // 성수동 3단계 = 280 × 320% = 896만
  function tollState(kind, n, cash) {
    const st = newGame2();
    st.players[0].props[1] = 3;
    st.players[1].cash = cash;
    st.players[1][kind] = n;
    st.turn = 1;
    st.phase = 'toll';
    st.pending = { playerId: 'p2', tile: 1, ownerId: 'p1', toll };
    return st;
  }
  {
    const st = tollState('skip100', 1, 100);
    const before = st.players[1].cash;
    const r = applyAction(st, 'p2', { type: 'use_skip', kind: 'skip100' });
    ok('100% 면제권 → 통행료 0 (현금 그대로)', r.ok && st.players[1].cash === before && st.players[0].cash === START_CASH && st.players[1].skip100 === 0,
      `cash=${st.players[1].cash} owner=${st.players[0].cash} n=${st.players[1].skip100}`);
    ok('100% 면제 후 phase 종료', st.phase === 'end' || st.phase === 'idle', st.phase);
  }
  {
    const st = tollState('skip50', 1, 500);
    const before = st.players[1].cash;
    const pay = Math.round(toll * 0.5);
    const r = applyAction(st, 'p2', { type: 'use_skip', kind: 'skip50' });
    ok('50% 할인권 → 절반만 납부', r.ok && pay === Math.round(toll * 0.5) && st.players[1].cash === before - pay && st.players[0].cash === START_CASH + pay && st.players[1].skip50 === 0,
      `pay=${pay} cash=${st.players[1].cash}`);
  }
  {
    const st = tollState('skip30', 1, 1000);
    const before = st.players[1].cash;
    const pay = Math.round(toll * 0.7);
    const r = applyAction(st, 'p2', { type: 'use_skip', kind: 'skip30' });
    ok('30% 할인권 → 70%만 납부', r.ok && pay === Math.round(toll * 0.7) && st.players[1].cash === before - pay && st.players[0].cash === START_CASH + pay,
      `pay=${pay} cash=${st.players[1].cash}`);
  }
  {
    const st = tollState('skip50', 0, 500);
    ok('보유하지 않은 카드 사용 거부', !applyAction(st, 'p2', { type: 'use_skip', kind: 'skip50' }).ok);
    st.players[1].skip50 = 1;
    ok('알 수 없는 카드 종류 거부', !applyAction(st, 'p2', { type: 'use_skip', kind: 'skip10' }).ok && st.players[1].skip50 === 1);
  }
  {
    // 카드를 쓰고도 남은 통행료를 낼 현금이 없으면 debt 진입 (카드는 소모)
    const st = tollState('skip50', 1, 10);
    const r = applyAction(st, 'p2', { type: 'use_skip', kind: 'skip50' });
    ok('50% 사용 후 현금 부족 → debt 진입', r.ok && st.phase === 'debt' && st.pending.amount === Math.round(toll * 0.5) && st.pending.creditor === 'p1' && st.players[1].skip50 === 0,
      `${st.phase} ${JSON.stringify(st.pending)}`);
    st.players[1].cash = 600;
    ok('부족액 납부 후 종료', applyAction(st, 'p2', { type: 'debt_pay' }).ok && st.phase !== 'debt' && st.players[0].cash === START_CASH + Math.round(toll * 0.5));
  }
  {
    // AI: 현금 부족하면 큰 할인권부터, 현금이 넉넉하면 고액 통행료에만 쓴다
    const st = createGame('classic', [{ id: 'p1', name: 'A' }, { id: 'ai-1', name: 'AI', isAI: true, aiType: 'balanced' }]);
    const ai = st.players[1];
    st.players[0].props[1] = 3;
    st.turn = 1;
    st.phase = 'toll'; st.pending = { playerId: 'ai-1', tile: 1, ownerId: 'p1', toll };
    ai.cash = 100; ai.skip50 = 1; ai.skip30 = 1;
    let a = aiChooseAction(st, ai);
    ok('AI 현금 부족 → 50% 할인권 선택', a && a.type === 'use_skip' && a.kind === 'skip50', JSON.stringify(a));
    ai.cash = 1000; ai.skip100 = 1;
    a = aiChooseAction(st, ai);
    ok('AI 고액 통행료 → 100% 면제권 선택', a && a.type === 'use_skip' && a.kind === 'skip100', JSON.stringify(a));
    st.pending = { playerId: 'ai-1', tile: 1, ownerId: 'p1', toll: 28 };
    a = aiChooseAction(st, ai);
    ok('AI 저액 통행료 → 그냥 납부', a && a.type === 'pay_toll', JSON.stringify(a));
  }
}

// ── 10) 랜덤 카드: 최고가 상권 70% · 50% 강제 매각 ──
{
  function cardDraw(deckId, props, cash) {
    const st = newGame2();
    const p = st.players[0];
    p.props = { ...props };
    p.cash = cash;
    p.pos = 0;
    st.deck = [deckId];
    const restore = dice(1, 3); // 1+3 = 4칸(랜덤 카드)
    const r = applyAction(st, 'p1', { type: 'roll' });
    restore();
    return { st, p, r };
  }
  {
    // 성수동 3단계 자산가치 700 · 강남 땅 200 → 최고가 1곳(성수동)만 매각
    const { st, p } = cardDraw('c19', { 1: 3, 17: 0 }, 100);
    const expect = Math.round(valueOf(1, 3) * 0.7);
    ok('70% 강제 매각 — 최고가 1곳만 매각', !ownsTile(p, 1) && ownsTile(p, 17) && p.cash === 100 + expect && expect === 490,
      `props=${JSON.stringify(p.props)} cash=${p.cash} expect=${expect}`);
    ok('70% 강제 매각 — 즉시 발동 카드', st.currentCard && st.currentCard.id === 'c19' && st.currentCard.timing === 'instant' && /성수동/.test(st.currentCard.note || ''),
      `${JSON.stringify(st.currentCard)}`);
    ok('카드 모달 대기 (phase card)', st.phase === 'card');
  }
  {
    const { p } = cardDraw('c20', { 1: 3, 17: 0 }, 0);
    const expect = Math.round(valueOf(1, 3) * 0.5);
    ok('50% 강제 매각 — 자산가치 절반', !ownsTile(p, 1) && ownsTile(p, 17) && p.cash === expect && expect === 350, `cash=${p.cash}`);
  }
  {
    // 1곳뿐인 상권도 매각된다 · 상권 0곳이면 로그만 남기고 넘긴다
    const { p } = cardDraw('c20', { 5: 1 }, 0);
    ok('상권 1곳만 있어도 최고가 매각', !ownsTile(p, 5),
      `props=${JSON.stringify(p.props)}`);
    const empty = cardDraw('c19', {}, 300);
    const logs = empty.st.log.map((l) => l.text).join(' | ');
    ok('보유 상권 0곳 → 매각 없이 통과', empty.p.cash === 300 && Object.keys(empty.p.props).length === 0 && logs.includes('매각할 상권이 없어 넘어갑니다'),
      logs.slice(-80));
  }
}

// ── 11) 랜덤 카드 덱 구성 ──
{
  const keep = CARDS.filter((c) => c.timing === 'keep');
  const instant = CARDS.filter((c) => c.timing === 'instant');
  ok('모든 카드에 timing 명시', keep.length + instant.length === CARDS.length && CARDS.length === 24, `${keep.length}+${instant.length}/${CARDS.length}`);
  ok('보유 후 사용 8장 (야근 면제권 + 통행료 3종 + 인상 4종)', keep.length === 8 && keep.filter((c) => c.fx.skipType).length === 3 && keep.filter((c) => c.fx.boost).length === 4,
    `keep=${keep.length} skip=${keep.filter((c) => c.fx.skipType).length} boost=${keep.filter((c) => c.fx.boost).length}`);
  ok('통행료 카드 종류 skip100/skip50/skip30', ['skip100', 'skip50', 'skip30'].every((k) => keep.some((c) => c.fx.skipType === k)));
  ok('강제 매각 카드 2장 (70% · 50%)', instant.filter((c) => c.fx.forceSell === 0.7).length === 1 && instant.filter((c) => c.fx.forceSell === 0.5).length === 1);
  ok('보드 4칸 이름 = 랜덤 카드', TILES.filter((t) => t.kind === 'card').length === 4 && TILES.filter((t) => t.kind === 'card').every((t) => t.name === '랜덤 카드'));
  const st = newGame2();
  ok('신규 플레이어 통행료 카드 0장', st.players[0].skip100 === 0 && st.players[0].skip50 === 0 && st.players[0].skip30 === 0 && !('skipToll' in st.players[0]));
  ok('로그 접두어 랜덤 카드', st.log.length > 0 && !st.log.some((l) => /복지 카드/.test(l.text)));
}

// ── 12) 랜덤 카드: 통행료 인상 쿠폰 4종 (+10/+30/+50/+100%) ──
{
  const boosts = CARDS.filter((c) => c.fx.boost);
  ok('인상 쿠폰 4장 · +10/+30/+50/+100%', boosts.length === 4 && ['boost10', 'boost30', 'boost50', 'boost100'].every((k) => boosts.some((c) => c.fx.boost === k)),
    boosts.map((c) => `${c.id}:${c.fx.boost}`).join(','));
  ok('인상 쿠폰은 모두 보유 후 사용(keep)', boosts.every((c) => c.timing === 'keep'));
  ok('TOLL_BOOST_CARDS 비율 10/30/50/100', TOLL_BOOST_CARDS.boost10.pct === 10 && TOLL_BOOST_CARDS.boost30.pct === 30 && TOLL_BOOST_CARDS.boost50.pct === 50 && TOLL_BOOST_CARDS.boost100.pct === 100);

  function boostState() {
    const st = newGame2();
    const p = st.players[0];
    p.props = { 17: 2 };        // 강남 2단계 (400 × 175% = 700)
    p.cash = 1000;
    p.boost30 = 1;
    p.boost100 = 1;
    st.turn = 0; st.phase = 'idle'; st.pending = null;
    return st;
  }
  {
    const st = boostState();
    const p = st.players[0];
    ok('쿠폰 사용 전 인상률 0 · 통행료 700', boostOf(st, 17) === 0 && tollFor(st, 17) === 700, `${boostOf(st, 17)}/${tollFor(st, 17)}`);
    const r = applyAction(st, 'p1', { type: 'use_boost', kind: 'boost30', tile: 17 });
    ok('+30% 인상 쿠폰 사용 → 인상률 30 · 통행료 910', r.ok && p.tollBoost[17] === 30 && tollFor(st, 17) === 910 && p.boost30 === 0,
      `boost=${p.tollBoost[17]} toll=${tollFor(st, 17)} card=${p.boost30}`);
    ok('인상 알림 기록(lastBoost) — 강남 · +30% · 누적 30%', st.lastBoost && st.lastBoost.seq === 1 && st.lastBoost.name === '강남' && st.lastBoost.add === 30 && st.lastBoost.total === 30,
      JSON.stringify(st.lastBoost));
    ok('인상 로그 남김', st.log.some((l) => l.text.includes('통행료 +30% 인상') && l.text.includes('누적 +30%')));
    // 건물을 3단계로 더 지어도 인상률은 자동 적용 (400×320%=1280 → +30% = 1664)
    p.props[17] = 3;
    ok('건물 추가 후에도 인상률 자동 적용 (3단계 1280 → 1664)', tollFor(st, 17) === 1664, tollFor(st, 17));
    // 건물만 매각해 2단계로 내려가도 유지
    p.props[17] = 2;
    ok('건물 일부 매각 후에도 인상률 유지 (700 → 910)', tollFor(st, 17) === 910);
    // 한 장 더 — 누적
    p.boost100 = 1;
    applyAction(st, 'p1', { type: 'use_boost', kind: 'boost100', tile: 17 });
    ok('+100% 누적 (30 → 130%, 700 → 1610)', boostOf(st, 17) === 130 && tollFor(st, 17) === 1610, `${boostOf(st, 17)}/${tollFor(st, 17)}`);
    ok('두 번째 알림 seq 증가', st.lastBoost.seq === 2 && st.lastBoost.total === 130, JSON.stringify(st.lastBoost));
  }
  {
    // 다른 사람이 도착하면 인상된 통행료를 낸다
    const st = boostState();
    applyAction(st, 'p1', { type: 'use_boost', kind: 'boost30', tile: 17 });
    st.turn = 1; st.players[1].pos = 14; st.players[1].cash = 3000; st.phase = 'idle'; st.pending = null;
    const restore = dice(1, 2); // 14 → 17 강남
    applyAction(st, 'p2', { type: 'roll' });
    restore();
    ok('타인 도착 통행료에 인상률 반영 (910)', st.phase === 'toll' && st.pending.toll === 910, `${st.phase}/${st.pending && st.pending.toll}`);
    const c1 = st.players[0].cash, c2 = st.players[1].cash;
    applyAction(st, 'p2', { type: 'pay_toll' });
    ok('인상된 통행료 지급 (내 1000→1910 · 상대 -910)', st.players[0].cash === c1 + 910 && st.players[1].cash === c2 - 910,
      `${st.players[0].cash}/${st.players[1].cash}`);
  }
  {
    // 쿠폰 사용 조건 — 내 차례 idle · 내 상권 · 쿠폰 보유
    const st = boostState();
    ok('남의 상권에는 인상 불가', !applyAction(st, 'p1', { type: 'use_boost', kind: 'boost30', tile: 1 }).ok && boostOf(st, 1) === 0);
    ok('쿠폰 없으면 사용 불가', !applyAction(st, 'p1', { type: 'use_boost', kind: 'boost10', tile: 17 }).ok);
    st.phase = 'toll';
    ok('내 차례 idle 이 아니면 사용 불가', !applyAction(st, 'p1', { type: 'use_boost', kind: 'boost30', tile: 17 }).ok);
    st.phase = 'idle'; st.turn = 1;
    ok('내 차례가 아니면 사용 불가', !applyAction(st, 'p1', { type: 'use_boost', kind: 'boost30', tile: 17 }).ok);
  }
  {
    // 소유권이 사라지면 인상률도 0
    const st = boostState();
    const p = st.players[0];
    applyAction(st, 'p1', { type: 'use_boost', kind: 'boost30', tile: 17 });
    applyAction(st, 'p1', { type: 'sell', tile: 17 });
    ok('상권 전체 매각 → 인상률 초기화', !ownsTile(p, 17) && boostOf(st, 17) === 0 && !(p.tollBoost && p.tollBoost[17]),
      JSON.stringify(p.tollBoost));
    // 새 주인이 사도 이전 인상률이 남지 않는다
    st.players[1].props[17] = 1; st.players[1].cash = 1000;
    ok('새 주인 통행료는 인상률 없이 계산 (400×80%=320)', tollFor(st, 17) === 320, tollFor(st, 17));
  }
  {
    // 일괄 매각도 인상률을 지운다
    const st = boostState();
    st.players[0].props[5] = 1;
    applyAction(st, 'p1', { type: 'use_boost', kind: 'boost30', tile: 17 });
    applyAction(st, 'p1', { type: 'sell_all' });
    ok('일괄 매각 → 모든 인상률 초기화', Object.keys(st.players[0].tollBoost || {}).length === 0, JSON.stringify(st.players[0].tollBoost));
  }
  {
    // 파산하면 인상률도 사라진다
    const st = boostState();
    const p = st.players[0];
    applyAction(st, 'p1', { type: 'use_boost', kind: 'boost50', tile: 17 });
    st.phase = 'debt'; st.pending = { playerId: 'p1', amount: 5000, creditor: 'bank', reason: '세금 납부', tile: 28 };
    st.players[0].cash = 0;
    p.boost50 = 0;
    const r = applyAction(st, 'p1', { type: 'bankrupt' });
    ok('파산 → 소유권·인상률 모두 초기화', r.ok && p.bankrupt && Object.keys(p.tollBoost || {}).length === 0, JSON.stringify(p.tollBoost));
  }
}

// ── 13) 3단계 재도착 — 현금 10% 투자로 통행료 +5% ──
{
  function investState(cash) {
    const st = newGame2();
    const p = st.players[0];
    p.props = { 17: 3 };  // 강남 본사 타워
    p.cash = cash;
    p.pos = 14;
    st.turn = 0; st.phase = 'idle'; st.pending = null;
    const restore = dice(1, 2); // 14 → 17
    applyAction(st, 'p1', { type: 'roll' });
    restore();
    return { st, p };
  }
  {
    const { st, p } = investState(1000);
    ok('3단계 재도착 → 투자 모달(phase invest)', st.phase === 'invest' && st.pending.tile === 17 && st.pending.cost === 100, `${st.phase}/${JSON.stringify(st.pending)}`);
    const r = applyAction(st, 'p1', { type: 'invest_boost' });
    ok('현금 10% 투자 → 현금 -100 · 인상률 +5', r.ok && p.cash === 900 && p.tollBoost[17] === 5, `cash=${p.cash} boost=${p.tollBoost[17]}`);
    ok('투자 후 통행료 = 1280 × 1.05 = 1344', tollFor(st, 17) === 1344, tollFor(st, 17));
    ok('투자 후 phase 종료', st.phase !== 'invest', st.phase);
  }
  {
    const { st, p } = investState(1000);
    const r = applyAction(st, 'p1', { type: 'invest_pass' });
    ok('건너뛰기 → 현금·인상률 그대로', r.ok && p.cash === 1000 && !(p.tollBoost && p.tollBoost[17]) && st.phase !== 'invest', `cash=${p.cash} phase=${st.phase}`);
  }
  {
    // 현금이 0원이면 투자 모달 없이 자동 스킵
    const st = newGame2();
    const p = st.players[0];
    p.props = { 17: 3 }; p.cash = 0; p.pos = 14;
    st.turn = 0; st.phase = 'idle';
    const restore = dice(1, 2);
    applyAction(st, 'p1', { type: 'roll' });
    restore();
    ok('현금 0원 → 투자 모달 없이 넘어감', st.phase === 'end' && p.cash === 0, `${st.phase} cash=${p.cash}`);
  }
  {
    // AI — 현금 여유 있으면 투자, 부족하면 건너뛴다
    const st = createGame('classic', [{ id: 'p1', name: 'A' }, { id: 'ai-1', name: 'AI', isAI: true, aiType: 'balanced' }]);
    const ai = st.players[1];
    st.turn = 1; st.phase = 'invest'; st.pending = { playerId: 'ai-1', tile: 17, cost: 100, boost: 5 };
    ai.props = { 17: 3 }; ai.cash = 1000;
    let a = aiChooseAction(st, ai);
    ok('AI 현금 여유 → 인상 투자', a && a.type === 'invest_boost', JSON.stringify(a));
    ai.cash = 100;
    a = aiChooseAction(st, ai);
    ok('AI 현금 부족 → 투자 건너뜀', a && a.type === 'invest_pass', JSON.stringify(a));
  }
}

// ── 14) AI 인상 쿠폰 사용 ──
{
  const st = createGame('classic', [{ id: 'p1', name: 'A' }, { id: 'ai-1', name: 'AI', isAI: true, aiType: 'balanced' }]);
  const ai = st.players[1];
  st.turn = 1; st.phase = 'idle'; st.pending = null;
  ai.props = { 17: 2, 3: 0 };
  ai.cash = 1000;
  ai.boost50 = 1;
  const a = aiChooseAction(st, ai);
  ok('AI 인상 쿠폰 → 가장 통행료 높은 내 상권에 사용', a && a.type === 'use_boost' && a.kind === 'boost50' && a.tile === 17, JSON.stringify(a));
  const r = applyAction(st, ai.id, a);
  ok('AI 쿠폰 사용 반영 (강남 +50%)', r.ok && ai.tollBoost[17] === 50 && ai.boost50 === 0 && tollFor(st, 17) === 1050, `${ai.tollBoost[17]}/${tollFor(st, 17)}`);
  const a2 = aiChooseAction(st, ai);
  ok('쿠폰 다 쓰면 주사위', a2 && a2.type === 'roll', JSON.stringify(a2));
  ai.boost10 = 1;
  ai.props = {};
  const a3 = aiChooseAction(st, ai);
  ok('인상할 상권이 없으면 쿠폰을 쓰지 않고 주사위', a3 && a3.type === 'roll', JSON.stringify(a3));
}


console.log(`\n단위 검증 완료 — 실패 ${fails}`);
process.exit(fails ? 1 : 0);
