"""앱팩마블 — 돈 흐름 연출 타이밍 검증 (주사위 굴림 직후 0건 → 말이 도착한 뒤에만 표시)

사전: bash tools/run_with_servers.sh python3 tools/check_money_timing.py
"""
import time
from pathlib import Path
from playwright.sync_api import sync_playwright

OUT = Path('/workspace/downloads')
OUT.mkdir(exist_ok=True)
BASE_SLOW = 'http://127.0.0.1:8801/?api=http://127.0.0.1:8787'
RESULTS = []


def check(name, cond, extra=''):
    RESULTS.append((bool(cond), name, extra))
    print(('PASS  ' if cond else 'FAIL  ') + name + (f'  [{extra}]' if extra else ''))


def block_ads(ctx):
    ctx.route('**/*', lambda route: route.abort()
              if any(k in route.request.url for k in ('googlesyndication', 'doubleclick', 'cloudflareinsights'))
              else route.continue_())


def force_dice(page, a, b):
    page.evaluate("""([a, b]) => {
        const orig = Math.random;
        const vals = [(a - 1 + 0.5) / 6, (b - 1 + 0.5) / 6];
        let i = 0;
        Math.random = () => (i < vals.length ? vals[i++] : (Math.random = orig, orig()));
    }""", [a, b])


RECORDER = """() => {
  window.__tl = [];
  window.__rec = setInterval(() => {
    const q = (s) => document.querySelector(s);
    const n = (s) => document.querySelectorAll(s).length;
    const sum = q('#centerM .dice-sum');
    const pcard = q('#playersM .pcard');
    const cashTxt = pcard ? (pcard.querySelector('.pstats b') || {}).textContent || '' : '';
    const a = window.AppFacMarble.anim();
    const rec = {
      t: Math.round(performance.now()),
      busy: a.busy, stage: a.stage,
      badge: !!q('#fxBadge .roll-badge'),
      arrived: n('#tilesLayer .arrived'),
      banner: n('#fxMoney .money-banner'),
      float: n('#fxMoney .money-float'),
      chip: n('#fxMoney .money-chip'),
      cash: cashTxt.trim(),
      pot: (q('#tilesLayer [data-tile="16"] .c-pot') || {}).textContent || '',
      card: n('#fxCard .card-reveal'),
      hop: n('#tilesLayer .hopping'),
      sum: sum ? sum.textContent.trim() : '',
    };
    window.__tl.push(rec);
  }, 25);
}"""

CLEAR_FX = """() => { const l = document.getElementById('fxMoney'); if (l) l.innerHTML = ''; return l ? l.children.length : 0; }"""


def clear_fx(p):
    """이전 판의 돈 연출 요소가 남아 있지 않게 비우고 0이 될 때까지 확인"""
    t0 = time.time()
    while time.time() - t0 < 4:
        left = p.evaluate(CLEAR_FX)
        cnt = p.evaluate("() => document.querySelectorAll('#fxMoney .money-banner, #fxMoney .money-float, #fxMoney .money-chip').length")
        if cnt == 0:
            return True
        p.wait_for_timeout(120)
    return False


def open_game(p):
    """새 판 — 페이지를 다시 열어 이전 판의 연출 잔여물 없이 시작"""
    p.goto(BASE_SLOW, wait_until='load')
    p.wait_for_timeout(600)
    p.fill('#nickInput', '성민')
    p.click('#btnLocal')
    p.wait_for_timeout(200)
    p.locator('#localCountRow [data-n="2"]').click()
    p.wait_for_timeout(120)
    p.click('#localGo')
    p.wait_for_timeout(500)


def run_scenario(p, setup_js, a, b, label):
    open_game(p)
    p.evaluate(setup_js)
    p.wait_for_timeout(250)
    st0 = p.evaluate('window.AppFacMarble.state()')
    cash0 = [pl['cash'] for pl in st0['players']]
    p.evaluate(RECORDER)
    force_dice(p, a, b)
    p.locator('#centerM [data-act="roll"]:visible:not([disabled])').first.click()
    # 연출이 'arrive' 단계를 지나 끝날 때까지 관찰 (최대 10초)
    t0 = time.time()
    arrive_at = None
    while time.time() - t0 < 10:
        s = p.evaluate("() => ({a: window.AppFacMarble.anim(), b: document.querySelectorAll('#fxMoney .money-banner').length, f: document.querySelectorAll('#fxMoney .money-float').length})")
        if s['a']['stage'] == 'arrive' and arrive_at is None:
            arrive_at = time.time() - t0
        if arrive_at is not None and time.time() - t0 - arrive_at > 1.6:
            break
        if arrive_at is None and not s['a']['busy'] and time.time() - t0 > 1.0:
            break
        p.wait_for_timeout(40)
    tl = p.evaluate('() => window.__tl')
    p.evaluate('() => clearInterval(window.__rec)')
    st1 = p.evaluate('window.AppFacMarble.state()')
    cash1 = [pl['cash'] for pl in st1['players']]
    banner_seen = p.evaluate("() => document.querySelectorAll('#fxMoney .money-banner').length")

    started = next((r for r in tl if r['stage'] == 'roll' or r['badge'] or '굴리는' in r['sum']), None)
    arrived = next((r for r in tl if r['arrived'] > 0), None)
    check(f'{label}: 주사위 굴림 연출이 시작됨', started is not None, started and f"stage={started['stage']}")
    check(f'{label}: 말이 목적지 칸에 도착(강조)함', arrived is not None, arrived and f"t={arrived['t']}")
    if not (started and arrived):
        for r in tl:
            print('    tl', r)
        return None
    during = [r for r in tl if started['t'] <= r['t'] < arrived['t']]
    bad = [r for r in during if r['banner'] or r['float'] or r['chip']]
    check(f'{label}: 이동 중(주사위~도착 전) 돈 연출 0건', len(bad) == 0,
          f'{len(during)}샘플 위반 {len(bad)}' + (f" · 첫위반 t={bad[0]['t']} banner={bad[0]['banner']} float={bad[0]['float']} chip={bad[0]['chip']}" if bad else ''))
    after = [r for r in tl if r['t'] >= arrived['t']]
    shown = [r for r in after if r['banner'] or r['float']]
    check(f'{label}: 도착 후에만 돈 연출 표시', len(shown) > 0,
          (f"도착 후 {len(shown)}샘플 · 첫 표시 도착+{shown[0]['t'] - arrived['t']}ms" if shown else '없음'))
    pots = sorted({r['pot'] for r in during})
    pots_after = [r['pot'] for r in after]
    moved = [r for r in during if r['hop'] or r['stage'] == 'move']
    held = sorted({r['cash'] for r in during})
    print(f"    · {label}: 이동 중 샘플 {len(during)}개(이동/호핑 {len(moved)}) · 현금 표시 {held} · 상태 {cash0} → {cash1} · 도착 강조 {arrive_at and round(arrive_at, 2)}s")
    print(f"    · {label}: 회식비 칸 배지 이동 중 {pots} → 도착 후 {pots_after[-1] if pots_after else '-'}")
    return {'tl': tl, 'during': during, 'shown': shown, 'cash0': cash0, 'cash1': cash1, 'pots': pots, 'pot_after': pots_after[-1] if pots_after else ''}


def main():
    with sync_playwright() as pw:
        browser = pw.chromium.launch()
        ctx = browser.new_context(viewport={'width': 390, 'height': 844}, device_scale_factor=2, locale='ko-KR')
        block_ads(ctx)
        p = ctx.new_page()
        errs = []
        p.on('console', lambda m: errs.append(m.text) if m.type == 'error' and 'ERR_FAILED' not in m.text else None)
        p.on('pageerror', lambda e: errs.append('pageerror: ' + str(e)))
        base_setup = """() => { const st = window.AppFacMarble.state();
            st.players.forEach((pl) => { pl.cash = 700; pl.props = {}; pl.loan = 0; pl.loanTurns = 0; pl.loanUsed = false; pl.jail = 0; pl.pos = 0; });
            st.players[0].name = '성민'; st.players[1].name = '지우';
            st.players[1].props = { 3: 0, 17: 1 };  // 지우 땅(0단계 연남동 + 1단계 강남) — 소유자 이름 태그 확인용
            st.players[0].pos = POS0; st.players[1].pos = 20;
            st.turn = 0; st.phase = 'idle'; st.pending = null; st.lastDouble = false; st.doublesStreak = 0;
            st.status = 'playing'; st.dinnerPot = 0;
            window.AppFacMarble.refresh(); }"""

        # 1) 세금 칸(12) 자동 납부 — 9(명동)에서 3칸 → 12 세금 납부
        r1 = run_scenario(p, base_setup.replace('POS0', '9'), 1, 2, '세금')
        if r1:
            check('세금: 현금 700 → 630 (10%)', r1['cash1'][0] == 630, r1['cash1'])
            check('회식비 칸: 이동 중에는 직전 적립금(0원)', r1['pots'] == ['0원'], r1['pots'])
            check('회식비 칸: 도착 후 최신 적립금(₩21만 · 세금 70의 30%) 반영', r1['pot_after'] == '₩21만', r1['pot_after'])
            owner_tag = p.evaluate("() => { const el = document.querySelector('#tilesLayer [data-tile=\"3\"] .t-owner'); return el ? el.textContent : ''; }")
            check('소유 칸: 누구 땅인지 이름 표시(연남동 · 지우)', owner_tag == '지우', owner_tag)
            p.screenshot(path=str(OUT / 'marble-money-timing-fix.png'))
            print(f'    · 스크린샷 {OUT / "marble-money-timing-fix.png"}')

        # 2) 월급날 통과 — 30(황리단)에서 3칸 → 1(성수동), 0번 통과 월급 +40
        r2 = run_scenario(p, base_setup.replace('POS0', '30'), 2, 1, '월급')
        if r2:
            check('월급: 700 → 740 (+40 통과 월급)', r2['cash1'][0] == 740, r2['cash1'])

        # 3) AI가 랜덤 카드 칸에 도착 → 뽑은 사람(AI) 외 화면에 카드 공개 배너가 떴다가 3.3초 뒤 사라짐
        p.goto(BASE_SLOW, wait_until='load')
        p.wait_for_timeout(600)
        p.fill('#nickInput', '성민')
        p.click('#btnSolo')
        p.wait_for_timeout(300)
        p.click('#soloGo')
        p.wait_for_timeout(500)
        p.evaluate("""() => { const st = window.AppFacMarble.state();
            st.players.forEach((pl) => { pl.cash = 700; pl.props = {}; pl.jail = 0; pl.pos = 0; });
            st.players[0].pos = 20; st.players[1].pos = 12;
            st.players[1].props = { 3: 0 };
            st.turn = 1; st.phase = 'idle'; st.pending = null; st.lastDouble = false; st.doublesStreak = 0;
            st.players[1].props = { 3: 0, 17: 1 }; st.dinnerPot = 150; st.status = 'playing'; window.AppFacMarble.refresh(); }""")
        p.wait_for_timeout(250)
        p.evaluate(RECORDER)
        force_dice(p, 1, 2)   # AI(지우) 12 → 15 랜덤 카드
        t0 = time.time()
        seen = None
        while time.time() - t0 < 14:
            cnt = p.evaluate("() => document.querySelectorAll('#fxCard .card-reveal').length")
            if cnt and seen is None:
                seen = time.time() - t0
                p.wait_for_timeout(420)  # 돈 흐름 배너까지 같이 보이는 순간
                p.screenshot(path=str(OUT / 'marble-card-reveal.png'))
                txt = p.evaluate("() => document.querySelector('#fxCard .card-reveal').innerText")
                pe = p.evaluate("() => getComputedStyle(document.getElementById('fxCard')).pointerEvents")
                print(f'    · 카드 배너 문구: {txt!r}')
                check('랜덤 카드: 뽑은 사람 이름이 배너에 표시', '지우' in txt, txt.replace('\n', ' / '))
                check('랜덤 카드: 카드 제목·효과·배지 표시', ('랜덤 카드' in txt) and ('⚡ 즉시 발동' in txt or '🎒 보유 후 사용' in txt), txt.replace('\n', ' / '))
                check('랜덤 카드: 클릭을 막지 않는 오버레이(pointer-events: none)', pe == 'none', pe)
            if seen and time.time() - t0 - seen > 4.2:
                break
            p.wait_for_timeout(60)
        tl = p.evaluate('() => window.__tl')
        p.evaluate('() => clearInterval(window.__rec)')
        check('랜덤 카드: 카드 배너가 떴음', seen is not None, f'+{round(seen,2) if seen else -1}s')
        arrived = next((r for r in tl if r['arrived'] > 0), None)
        cards = [r for r in tl if r['card']]
        if arrived and cards:
            check('랜덤 카드: 말이 도착한 뒤에 배너 표시', cards[0]['t'] >= arrived['t'], f"도착 t={arrived['t']} · 배너 첫 t={cards[0]['t']}")
            print(f'    · 카드 배너 표시 구간: {cards[0]["t"]}~{cards[-1]["t"]}ms (약 {round((cards[-1]["t"] - cards[0]["t"]) / 1000, 2)}초)')
            check('랜덤 카드: 3~3.7초 뒤 자동으로 사라짐', (cards[-1]['t'] - cards[0]['t']) <= 3700, f"{(cards[-1]['t'] - cards[0]['t']) / 1000:.2f}s")
        left = p.evaluate("() => document.querySelectorAll('#fxCard .card-reveal').length")
        check('랜덤 카드: 배너가 스스로 사라짐(잔여 0)', left == 0, left)

        check('콘솔 오류 0', len(errs) == 0, errs[:3])
        browser.close()

    fails = [r for r in RESULTS if not r[0]]
    print(f'\n{len(RESULTS) - len(fails)}/{len(RESULTS)} PASS')
    return 0 if not fails else 1


if __name__ == '__main__':
    raise SystemExit(main())
