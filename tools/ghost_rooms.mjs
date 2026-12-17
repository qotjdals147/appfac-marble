// 유령방 자동 정리 검증 — wrangler dev(127.0.0.1:8787) 필요
// 사용: bash tools/run_with_servers.sh node tmp/marble-ghost-test.mjs
import { setTimeout as sleep } from 'node:timers/promises';

const API = 'http://127.0.0.1:8787';
const OUT = [];
function check(name, cond, extra = '') {
  OUT.push([!!cond, name]);
  console.log((cond ? 'PASS  ' : 'FAIL  ') + name + (extra ? `  [${extra}]` : ''));
}

async function createRoom(title) {
  const r = await fetch(`${API}/api/create`, {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ title, mode: 'classic', visibility: 'public', password: '' }),
  });
  const d = await r.json();
  return d.code;
}

async function rooms() {
  const d = await (await fetch(`${API}/api/rooms`)).json();
  return (d.rooms || []).map((x) => x.code);
}

async function info(code) {
  const d = await (await fetch(`${API}/api/room-info?code=${code}`)).json();
  return d;
}

function connect(code, pid, name) {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(`ws://127.0.0.1:8787/api/room?code=${code}`);
    const t = setTimeout(() => reject(new Error('join timeout')), 6000);
    ws.onopen = () => ws.send(JSON.stringify({ t: 'join', pid, name, avatar: '🦊', password: '', fromLink: true }));
    ws.onmessage = (e) => {
      let m; try { m = JSON.parse(e.data); } catch { return; }
      if (m.t === 'joined') { clearTimeout(t); resolve(ws); }
      if (m.t === 'error') { clearTimeout(t); reject(new Error(m.message || m.code)); }
    };
    ws.onerror = () => { /* onclose */ };
    ws.onclose = () => { clearTimeout(t); };
  });
}

async function main() {
  // ① 대기방 — 접속 후 끊으면 20초 뒤 사라진다
  const codeA = await createRoom('유령방 테스트 A');
  check('방 생성', !!codeA, codeA);
  const wsA = await connect(codeA, 'p_a', '성민');
  await sleep(400);
  check('접속 직후 로비 목록에 노출', (await rooms()).includes(codeA), codeA);
  wsA.close();
  await sleep(1500);
  check('끊긴 직후(유예 중)에는 목록 유지', (await rooms()).includes(codeA), 'grace');
  check('유예 중 방 상태 유지', (await info(codeA)).exists === true);
  await sleep(21000);
  check('20초 뒤 로비 목록에서 사라짐', !(await rooms()).includes(codeA), codeA);
  check('20초 뒤 방 상태 삭제', (await info(codeA)).exists === false, JSON.stringify(await info(codeA)));

  // ② 유예 안에 다시 들어오면 방이 유지된다 (새로고침)
  const codeB = await createRoom('유예 재접속 B');
  const wsB1 = await connect(codeB, 'p_b', '성민');
  await sleep(300);
  wsB1.close();
  await sleep(4000);
  const wsB2 = await connect(codeB, 'p_b', '성민');
  await sleep(20000);
  check('20초 안에 재접속하면 방 유지', (await info(codeB)).exists === true && (await rooms()).includes(codeB), codeB);
  wsB2.close();

  // ③ 사람 2명 중 1명만 나가면 유지
  const codeC = await createRoom('한 명 남음 C');
  const wsC1 = await connect(codeC, 'p_c1', '성민');
  const wsC2 = await connect(codeC, 'p_c2', '지우');
  await sleep(300);
  wsC1.close();
  await sleep(21000);
  check('사람이 1명 남아 있으면 방 유지', (await info(codeC)).exists === true, codeC);
  wsC2.close();
  await sleep(21000);
  check('마지막 사람이 나가면 20초 뒤 정리', (await info(codeC)).exists === false, codeC);

  // ④ AI만 남은 대기방도 사람이 없으면 정리된다
  const codeD = await createRoom('AI만 남음 D');
  const wsD = await connect(codeD, 'p_d', '성민');
  await sleep(200);
  wsD.send(JSON.stringify({ t: 'add_ai' }));
  await sleep(600);
  wsD.close();
  await sleep(21000);
  check('AI만 남은 방도 정리', (await info(codeD)).exists === false, codeD);

  const fails = OUT.filter((x) => !x[0]).length;
  console.log(`\n결과 — PASS ${OUT.length - fails} / FAIL ${fails}`);
  process.exit(fails ? 1 : 0);
}

main().catch((e) => { console.error('ERR', e); process.exit(1); });
