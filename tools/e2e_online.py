"""앱팩마블 — 온라인 실시간 멀티 E2E (로컬 wrangler dev 대상)

검증: 공개방 목록 실시간 · 방 만들기 · 로비 입장 · 초대 링크 첫 방문(프로필 설정 후 자동 입장) ·
대기실 채팅 · 게임 시작 · 자동 턴 넘김 · 연출/모달 · 턴/상태 동기화(3인) · 채팅·리액션 · QR 모달 ·
관전 모드 → 다음 판 자동 합류 · 비밀번호 방 · 초대 전용 방 · 스피드전 종료 · 같은 멤버로 다시 하기 ·
대기실 AI 추가/빼기 · AI 자동 턴
사용: bash tools/run_with_servers.sh python3 tools/e2e_online.py
"""
import json
import re
import sys
import time
from pathlib import Path
from playwright.sync_api import sync_playwright

OUT = Path('/workspace/downloads'); OUT.mkdir(exist_ok=True)
API = 'http://127.0.0.1:8787'
SITE = 'http://127.0.0.1:8801'
Q = '?api=http://127.0.0.1:8787&fast=1&dbg=1'
RESULTS = []


def check(name, cond, extra=''):
    RESULTS.append((bool(cond), name, extra))
    print(('PASS  ' if cond else 'FAIL  ') + name + (f'  [{extra}]' if extra else ''))


def block_ads(ctx):
    ctx.route('**/*', lambda route: route.abort()
              if any(k in route.request.url for k in ('googlesyndication', 'doubleclick', 'cloudflareinsights'))
              else route.continue_())


def wait_until(fn, timeout=8.0, step=0.12):
    t0 = time.time()
    while time.time() - t0 < timeout:
        try:
            v = fn()
            if v:
                return v
        except Exception:
            pass
        time.sleep(step)
    return None


def wait_sel(page, sel, timeout=8.0):
    t0 = time.time()
    while time.time() - t0 < timeout:
        try:
            loc = page.locator(sel)
            if loc.count() and loc.first.is_visible():
                return loc.first
        except Exception:
            pass
        page.wait_for_timeout(60)
    return None


def need(page, sel, timeout=8.0):
    el = wait_sel(page, sel, timeout)
    if el is None:
        try:
            st = state(page)
            print('DEBUG need failed:', sel)
            print(' state:', json.dumps({k: st.get(k) for k in ('turn', 'turnCount', 'phase', 'pending', 'dice', 'rollSeq', 'status', 'lastRoll')}, ensure_ascii=False)[:500])
            print(' players:', [(p['id'][-4:], p['pos'], p['cash'], p['props']) for p in st.get('players', [])])
            print(' anim:', page.evaluate('window.AppFacMarble.anim && window.AppFacMarble.anim()'))
            print(' decisionRoot:', page.locator('#decisionRoot').inner_html()[:300])
            print(' centerM:', page.locator('#centerM').inner_text()[:200].replace('\n', ' | '))
            print(' log tail:', [(l.get('who') or '', l.get('text')) for l in st.get('log', [])[-7:]])
            print(' __dbg tail:', page.evaluate('window.__dbg ? window.__dbg.slice(-30) : []'))
            print(' view:', page.locator('#view-game').get_attribute('class'), 'mod:', page.locator('#view-game .tit').count())
        except Exception as e:
            print(' debug err', e)
        raise RuntimeError('need failed: ' + sel)
    return el


def mk(browser, vp, dpr=1):
    ctx = browser.new_context(viewport=vp, device_scale_factor=dpr, locale='ko-KR',
                              permissions=['clipboard-read', 'clipboard-write'])
    block_ads(ctx)
    page = ctx.new_page()
    errs = []
    page.on('console', lambda m: errs.append(m.text) if m.type == 'error' and 'ERR_FAILED' not in m.text else None)
    page.on('pageerror', lambda e: errs.append('pageerror: ' + str(e)))
    return ctx, page, errs


def state(page):
    return page.evaluate('window.AppFacMarble.state()')


def wait_state(page, pred, timeout=8.0):
    t0 = time.time()
    st = None
    while time.time() - t0 < timeout:
        st = state(page)
        if st and pred(st):
            return st
        page.wait_for_timeout(60)
    return st


def _timed_wait_state(page, pred, timeout, label=''):
    t0 = time.time()
    st = wait_state(page, pred, timeout)
    dt = time.time() - t0
    if dt > 1.2:
        print(f'  [slow wait_state {dt:.1f}s] {label} phase={st.get("phase") if st else None} turn={st.get("turn") if st else None} tc={st.get("turnCount") if st else None}')
        try:
            print('    centerM:', page.locator('#centerM').inner_text().replace('\n', ' | ')[:180])
            print('    dbg:', page.evaluate('window.__dbg ? window.__dbg.slice(-18) : []'))
            print('    modal:', page.locator('#decisionRoot .modal-overlay').count(), page.locator('#decisionRoot').inner_html()[:120])
        except Exception as e:
            print('    dbg err', e)
    return st


def drive_turn(page, pass_buy=False, max_iter=90):
    """현재 차례인 화면에서 그 턴을 끝까지 진행한다(온라인: 서버 응답 대기 포함).
    반환: (턴이 넘어간 뒤 상태, 수동 '턴 종료'를 눌렀는지)"""
    first = state(page)
    if not first or first['status'] != 'playing':
        return first, False
    start_pid = first['players'][first['turn']]['id']
    start_tc = first['turnCount']
    _DT0 = time.time()
    manual_end = False

    def moved(s):
        if not s or s['status'] != 'playing':
            return True
        cur = s['players'][s['turn']]
        return cur['id'] != start_pid or s['turnCount'] != start_tc

    for _ in range(max_iter):
        st = state(page)
        if not st or st['status'] != 'playing':
            return st, manual_end
        if moved(st):
            return st, manual_end
        cur = st['players'][st['turn']]
        ph = st['phase']
        if ph == 'idle':
            btn = wait_sel(page, '[data-act="roll"]:visible:not([disabled])', 5)
            if not btn:
                page.wait_for_timeout(60); continue
            seq0 = st.get('rollSeq') or 0
            jc = page.locator('[data-act="jail_card"]:visible:not([disabled])')
            if cur.get('jail', 0) > 0 and jc.count():
                jc.first.click()
            else:
                btn.click()
            _timed_wait_state(page, lambda s: moved(s) or (s.get('rollSeq') or 0) != seq0, 5, 'roll')
        elif ph == 'end':
            # 연출 중에는 버튼이 아직 없을 수 있다 — 연출이 끝나면 '턴 종료' 버튼이 뜨거나 자동으로 넘어간다
            t_end = time.time()
            while time.time() - t_end < 8.0:
                st_now = state(page)
                if moved(st_now):
                    return st_now, manual_end
                eb = page.locator('[data-act="end_turn"]:visible:not([disabled])')
                if eb.count():
                    manual_end = True
                    eb.first.click()
                    break
                page.wait_for_timeout(70)
            _timed_wait_state(page, moved, 8, 'end')
            return state(page), manual_end
        elif ph == 'buy':
            need(page, '#decisionRoot [data-act="pass"]')
            if pass_buy or not page.locator('#decisionRoot [data-act="buy"]:not([disabled])').count():
                page.locator('#decisionRoot [data-act="pass"]').first.click()
            else:
                page.locator('#decisionRoot [data-act="buy"]:not([disabled])').first.click()
            _timed_wait_state(page, lambda s: moved(s) or s['phase'] != 'buy', 5, 'buy')
        elif ph == 'build':
            need(page, '#decisionRoot [data-act="build_pass"]')
            b = page.locator('#decisionRoot [data-act="build_to"]:not([disabled])')
            if pass_buy or not b.count():
                page.locator('#decisionRoot [data-act="build_pass"]').first.click()
            else:
                b.first.click()
            _timed_wait_state(page, lambda s: moved(s) or s['phase'] != 'build', 5, 'build')
        elif ph == 'invest':
            need(page, '#decisionRoot [data-act="invest_pass"]')
            page.locator('#decisionRoot [data-act="invest_pass"]').first.click()
            _timed_wait_state(page, lambda s: moved(s) or s['phase'] != 'invest', 5, 'invest')
        elif ph == 'toll':
            need(page, '#decisionRoot [data-act="pay_toll"]')
            if page.locator('#decisionRoot [data-act="use_skip"]').count():
                page.locator('#decisionRoot [data-act="use_skip"]').first.click()
            else:
                page.locator('#decisionRoot [data-act="pay_toll"]').first.click()
            _timed_wait_state(page, lambda s: moved(s) or s['phase'] != 'toll', 5, 'toll')
        elif ph == 'warp':
            # 팝업 없이 보드에서 칸을 직접 눌러 워프
            need(page, '#tilesLayer [data-tile].warp-pick', 8)
            page.locator('#tilesLayer [data-tile].warp-pick').first.click()
            _timed_wait_state(page, lambda s: moved(s) or s['phase'] != 'warp', 8, 'warp')
        elif ph == 'card':
            need(page, '#decisionRoot [data-act="card_ok"]')
            page.locator('#decisionRoot [data-act="card_ok"]').first.click()
            _timed_wait_state(page, lambda s: moved(s) or s['phase'] != 'card', 5, 'card')
        elif ph == 'debt':
            need(page, '#decisionRoot [data-act="debt_pay"]')
            pay = page.locator('#decisionRoot [data-act="debt_pay"]:not([disabled])')
            if pay.count():
                pay.first.click()
            elif page.locator('#decisionRoot [data-loan-go]').count():
                page.locator('#decisionRoot [data-loan-go]').first.click()
            elif page.locator('#decisionRoot [data-act="sell_building"]').count():
                cash0 = cur['cash']
                page.locator('#decisionRoot [data-act="sell_building"]').first.click()
                wait_state(page, lambda s: moved(s) or s['phase'] != 'debt' or s['players'][st['turn']]['cash'] != cash0, 4)
            elif page.locator('#decisionRoot [data-act="sell"]').count():
                cash0 = cur['cash']
                page.locator('#decisionRoot [data-act="sell"]').first.click()
                wait_state(page, lambda s: moved(s) or s['phase'] != 'debt' or s['players'][st['turn']]['cash'] != cash0, 4)
            else:
                page.locator('#decisionRoot [data-act="bankrupt"]').first.click()
            _timed_wait_state(page, lambda s: moved(s) or s['phase'] != 'debt', 5, 'debt')
        page.wait_for_timeout(70)
    return state(page), manual_end


def main():
    with sync_playwright() as p:
        browser = p.chromium.launch()
        all_errs = []

        # ── A: PC 방장 ─────────────────────────────────────
        ctxA, A, errA = mk(browser, {'width': 1440, 'height': 900}, 1)
        all_errs.append(('A', errA))
        A.goto(SITE + '/' + Q, wait_until='load'); A.wait_for_timeout(400)
        A.fill('#nickInput', '성민')
        A.click('#btnSaveProfile'); A.wait_for_timeout(150)

        # ── D: 구경용 모바일 (로비 목록 실시간 확인) ─────────
        ctxD, D, errD = mk(browser, {'width': 390, 'height': 844}, 2)
        all_errs.append(('D', errD))
        D.goto(SITE + '/' + Q, wait_until='load'); D.wait_for_timeout(500)
        D.fill('#nickInput', '도윤')

        # ── 방 만들기 (공개방 · 15턴 스피드전) ──────────────
        A.fill('#roomTitle', '성수동 한판 하실 분')
        A.click('#modeCards [data-mode="speed15"]')
        A.wait_for_timeout(100)
        A.click('#btnCreateRoom')
        ok = wait_until(lambda: A.locator('#view-room:not(.hidden)').count() == 1)
        check('방 생성 → 대기실 진입', bool(ok))
        code = A.locator('#wrCode').inner_text().strip()
        check('방 코드 형식(AA-1234)', bool(re.match(r'^[A-Z]{2}-\d{4}$', code)), code)
        check('방 제목 표시', A.locator('#wrTitle').inner_text() == '성수동 한판 하실 분', A.locator('#wrTitle').inner_text())
        inv = A.locator('#wrUrl').inner_text().strip()
        check('초대 URL ?r=코드', inv.endswith('/?r=' + code), inv)
        A.wait_for_timeout(300)
        A.screenshot(path=str(OUT / 'marble-online-waiting-pc.png'))
        check('방장 시작 버튼은 1명일 때 비활성', A.locator('#wrStart').is_disabled())
        check('대기실 AI 추가/빼기 버튼 (방장)', A.locator('#wrAiCtrls').is_visible() and A.locator('#wrAddAi').is_visible() and A.locator('#wrRemoveAi').is_visible())

        # 클립보드 복사
        A.click('#wrCopy'); A.wait_for_timeout(250)
        clip = A.evaluate('navigator.clipboard.readText()')
        check('초대 링크 복사', clip == inv, clip)

        # 로비 목록 실시간 반영(D)
        ok = wait_until(lambda: D.locator(f'#roomsList .room[data-code="{code}"]').count() == 1)
        check('로비 공개방 목록 실시간 반영', bool(ok))
        D.wait_for_timeout(200)
        D.screenshot(path=str(OUT / 'marble-lobby-rooms-m.png'))

        # ── B: 로비 목록에서 입장 (모바일 390×844) ──────────
        ctxB, B, errB = mk(browser, {'width': 390, 'height': 844}, 2)
        all_errs.append(('B', errB))
        B.goto(SITE + '/' + Q, wait_until='load'); B.wait_for_timeout(400)
        B.fill('#nickInput', '지우')
        B.wait_for_timeout(300)
        ok = wait_until(lambda: B.locator(f'#roomsList [data-enter="{code}"]').count() == 1)
        check('B 로비에 방 보임', bool(ok))
        B.click(f'#roomsList [data-enter="{code}"]')
        ok = wait_until(lambda: B.locator('#view-room:not(.hidden)').count() == 1)
        check('B 로비에서 입장 → 대기실', bool(ok))
        B.wait_for_timeout(300)
        check('비방장은 AI 버튼 숨김', B.locator('#wrAiCtrls').is_hidden())

        # ── C: 초대 링크 첫 방문 (프로필 미설정 → 선택 화면 → 자동 입장) ──
        ctxC, C, errC = mk(browser, {'width': 390, 'height': 844}, 2)
        all_errs.append(('C', errC))
        C.goto(SITE + '/?r=' + code + '&api=http://127.0.0.1:8787&fast=1&dbg=1', wait_until='load')
        ok = wait_until(lambda: C.locator('#view-setup:not(.hidden)').count() == 1)
        check('초대 링크 첫 방문 → 닉네임·아바타 선택 화면', bool(ok))
        check('선택 화면에 방 제목 안내', '성수동 한판' in C.locator('#setupTitle').inner_text(), C.locator('#setupTitle').inner_text())
        C.locator('#avatarGrid2 [data-avatar]').nth(2).click()
        C.fill('#nickInput2', '도윤')
        C.screenshot(path=str(OUT / 'marble-invite-setup-m.png'))
        C.click('#btnSetupGo')
        ok = wait_until(lambda: C.locator('#view-room:not(.hidden)').count() == 1 and C.locator('#wrCount').inner_text() == '3/4')
        check('첫 방문자 자동 입장 (3/4명)', bool(ok), C.locator('#wrCount').inner_text())
        ok = wait_until(lambda: A.locator('#wrCount').inner_text() == '3/4')
        check('방장 화면 인원 갱신', bool(ok), A.locator('#wrCount').inner_text())
        check('방장 시작 버튼 활성', not A.locator('#wrStart').is_disabled())
        C.wait_for_timeout(250)
        C.screenshot(path=str(OUT / 'marble-online-waiting-m.png'))

        # 대기실 채팅
        C.fill('#wrChatInput', '안녕하세요!')
        C.click('#wrChatSend')
        ok = wait_until(lambda: '안녕하세요!' in A.locator('#wrChatMsgs').inner_text())
        check('대기실 채팅 동기화 (C→A)', bool(ok))

        # QR 모달
        A.click('#wrQr'); A.wait_for_timeout(400)
        check('QR 모달 열림', A.locator('#qrCanvasModal').count() == 1)
        qr_info = A.evaluate('''() => { const c = document.getElementById('qrCanvasModal'); const g = c.getContext('2d'); const d = g.getImageData(0,0,c.width,c.height).data; let dark=0; for (let i=0;i<d.length;i+=4){ if (d[i]<60) dark++; } const m = window.MB_QR.matrix(location.origin + '/?r=' + document.getElementById('wrCode').textContent.trim()); return {w:c.width,h:c.height,dark, msize:m.size, rows:m.rows.length}; }''')
        check('QR 캔버스에 실제 패턴 렌더', qr_info['dark'] > 500 and qr_info['msize'] >= 21, qr_info)
        A.screenshot(path=str(OUT / 'marble-online-qr-modal-pc.png'))
        A.keyboard.press('Escape'); A.wait_for_timeout(150)

        # ── S: 관전용 모바일 — 미리 프로필만 만들어 두고(로비), 게임 시작 후 링크로 바로 입장 ──
        ctxS, S, errS = mk(browser, {'width': 390, 'height': 844}, 2)
        all_errs.append(('S', errS))
        S.goto(SITE + '/' + Q, wait_until='load'); S.wait_for_timeout(350)
        S.fill('#nickInput', '관전자'); S.click('#btnSaveProfile'); S.wait_for_timeout(150)

        # ── 게임 시작 ─────────────────────────────────────
        A.click('#wrStart')
        ok = wait_until(lambda: all(pg.locator('#view-game:not(.hidden)').count() == 1 for pg in (A, B, C)))
        check('세 화면 모두 게임 화면 진입', bool(ok))
        st = state(A)
        check('게임 상태 생성(3명)', st and st['status'] == 'playing' and len(st['players']) == 3, st and len(st['players']))
        check('B도 같은 상태 수신', json.dumps(state(B), sort_keys=True) == json.dumps(st, sort_keys=True))
        check('C도 같은 상태 수신', json.dumps(state(C), sort_keys=True) == json.dumps(st, sort_keys=True))
        check('온라인 게임 PC 상단 제목', A.locator('#gTitle').inner_text() == '성수동 한판 하실 분', A.locator('#gTitle').inner_text())
        pids = {pg_name: pg.evaluate('window.AppFacMarble.profile().pid') for pg_name, pg in (('A', A), ('B', B), ('C', C))}
        pid2pg = {pids[n]: pg for n, pg in (('A', A), ('B', B), ('C', C))}
        # 사운드 토글 — 모바일(B) 헤더 컴팩트 배치 · PC(A) 헤더 우측 · localStorage 토글
        check('온라인 사운드: 모바일 헤더 🎵/🔊 표시', B.locator('#btnBgm').is_visible() and B.locator('#btnSfx').is_visible() and B.evaluate('!!window.MB_Sound'))
        tb1 = B.locator('#btnBgm').bounding_box(); tb2 = B.locator('#btnSfx').bounding_box()
        check('온라인 사운드: 모바일 390px 헤더 컴팩트 배치(줄바꿈·잘림 없음)', bool(tb1 and tb2 and tb1['x'] >= 0 and tb2['x'] + tb2['width'] <= 391 and abs(tb1['y'] - tb2['y']) <= 2 and tb1['width'] <= 44 and tb2['width'] <= 44),
              (tb1, tb2))
        check('온라인 사운드: 모바일 가로 오버플로 없음', B.evaluate('document.documentElement.scrollWidth <= innerWidth + 1'))
        check('온라인 사운드: PC 헤더 우측 🎵/🔊', A.locator('#btnBgm').is_visible() and A.locator('#btnSfx').is_visible())
        B.locator('#btnSfx').click()
        check('온라인 사운드: 🔊 OFF → localStorage', B.locator('#btnSfx').get_attribute('aria-pressed') == 'false' and B.evaluate("localStorage.getItem('mb_sfx')") == '0')
        B.locator('#btnSfx').click()
        B.locator('#btnBgm').click()
        check('온라인 사운드: 🎵 OFF → localStorage', B.locator('#btnBgm').get_attribute('aria-pressed') == 'false' and B.evaluate("localStorage.getItem('mb_bgm')") == '0')
        B.locator('#btnBgm').click()
        ok_sfx = B.evaluate("""() => { try { ['dice','step','buy','build','salary','card','toll','double','win','turn'].forEach((n) => window.MB_Sound.play(n)); return true; } catch (e) { return String(e); } }""")
        check('온라인 사운드: 효과음 호출 예외 없음', ok_sfx is True, ok_sfx)
        # 온라인 사람 차례에는 잠수(AFK) 카운트다운이 보인다
        ok = wait_until(lambda: A.locator('.afk-count').count() >= 1 and '초' in A.locator('.afk-count').first.inner_text(), 3)
        check('온라인: 사람 차례 잠수 카운트다운 표시', bool(ok), A.locator('.afk-count').first.inner_text() if A.locator('.afk-count').count() else '')

        # D 로비: 진행 중인 방은 '👀 관전' 버튼으로 입장 가능
        ok = wait_until(lambda: D.locator(f'#roomsList .room[data-code="{code}"] .enter').count() == 1 and '관전' in D.locator(f'#roomsList .room[data-code="{code}"] .enter').inner_text(), 4)
        check('로비: 진행 중 방 [👀 관전] 버튼', bool(ok) and not D.locator(f'#roomsList .room[data-code="{code}"] .enter').is_disabled(),
              D.locator(f'#roomsList .room[data-code="{code}"] .enter').inner_text() if D.locator(f'#roomsList .room[data-code="{code}"] .enter').count() else '')

        # 첫 턴: A(방장) — 매입은 넘기고 진행 → 자동 턴 넘김 확인
        st_turn, manual = drive_turn(A, pass_buy=True)
        check('자동턴(온라인): 할 행동 없으면 턴 종료 클릭 없이 자동 진행', manual is False and st_turn and st_turn['status'] == 'playing', f'manual={manual} turn={st_turn and st_turn["turn"]}')
        check('자동턴(온라인): 다음 참가자(B) 차례로 넘어감', st_turn['turn'] == 1 and st_turn['turnCount'] == 2, f"turn={st_turn['turn']} tc={st_turn['turnCount']}")
        ok = wait_until(lambda: json.dumps(state(B), sort_keys=True) == json.dumps(state(A), sort_keys=True))
        check('A 첫 턴 → B/C 동기화', bool(ok))

        # ── S: 진행 중인 방에 관전자로 입장 (프로필 있음 → 링크 즉시 입장) ──
        S.goto(SITE + '/?r=' + code + '&api=http://127.0.0.1:8787&fast=1&dbg=1', wait_until='load')
        ok = wait_until(lambda: S.locator('#view-game:not(.hidden)').count() == 1, 6)
        check('관전: 진행 중 방 링크 → 입장 거부 없이 게임 화면', bool(ok))
        ok = wait_until(lambda: S.locator('#specBar:not(.hidden)').count() == 1, 4)
        check('관전: 상단 배지 "👀 관전 중 · 다음 판부터 참여"', bool(ok) and '관전 중' in S.locator('#specBar').inner_text() and '다음 판부터 참여' in S.locator('#specBar').inner_text(),
              S.locator('#specBar').inner_text() if S.locator('#specBar').count() else '')
        ok = wait_until(lambda: json.dumps(state(S), sort_keys=True) == json.dumps(state(A), sort_keys=True))
        check('관전: 실시간 보드 상태 수신', bool(ok))
        check('관전: 주사위/행동 권한 없음 (버튼 비활성)', S.locator('#centerM [data-act="roll"]:visible:not([disabled])').count() == 0 and S.locator('#decisionRoot .modal-overlay').count() == 0)
        S.screenshot(path=str(OUT / 'marble-online-spectator-m.png'))
        S.fill('#chatInputM', '관전 인사')
        S.click('#chatSendM')
        ok = wait_until(lambda: '관전 인사' in A.locator('#chatMsgs').inner_text())
        check('관전: 채팅 참여 가능 (S→A)', bool(ok))
        S.locator('#dockM [data-react="👍"]').click()
        ok = wait_until(lambda: '👍' in A.locator('#chatMsgs').inner_text())
        check('관전: 리액션 동기화', bool(ok))

        # 채팅 + 리액션 (게임 중 — 결과 모달이 뜨기 전, B 차례라 B 조작이 잠수 타이머도 갱신)
        B.fill('#chatInputM', '성수동 비싸다 ㅋㅋ') if B.locator('#chatInputM').is_visible() else B.fill('#chatInputPC', '성수동 비싸다 ㅋㅋ')
        B.locator('#chatSendM:visible, #chatSendPC:visible').first.click()
        ok = wait_until(lambda: '성수동 비싸다' in A.locator('#chatMsgs').inner_text())
        check('게임 중 채팅 동기화 (B→A)', bool(ok))
        ok = wait_until(lambda: '성수동 비싸다' in C.locator('#chatFlash').inner_text())
        check('모바일 최근 채팅 표시 (C)', bool(ok), C.locator('#chatFlash').inner_text())
        B.locator('#dockM [data-react="🔥"]').click()
        ok = wait_until(lambda: '🔥' in A.locator('#chatMsgs').inner_text())
        check('이모티콘 리액션 동기화 (B→A)', bool(ok))
        A.wait_for_timeout(150)
        A.screenshot(path=str(OUT / 'marble-online-game-pc-chat.png'))
        C.screenshot(path=str(OUT / 'marble-online-game-m-chat.png'))

        # 턴 진행(3명, 15턴 스피드전) — 매 턴 화면 상태 일치 확인 (사람 셋이 빠르게 이어서 진행)
        sync_ok = True
        turn_log = []
        for _ in range(18):
            st = state(A)
            if st['status'] != 'playing':
                break
            cur_pid = st['players'][st['turn']]['id']
            pg = pid2pg.get(cur_pid)
            if pg is None:
                sync_ok = False; break
            before_turn = st['turnCount']
            snap = json.dumps(st, sort_keys=True)
            _ts = time.time()
            _okw = wait_until(lambda: json.dumps(state(pg), sort_keys=True) == snap, timeout=4)
            if time.time() - _ts > 0.8 or not _okw:
                print(f'  [presync turn {before_turn} pid={cur_pid[-4:]} wait={time.time()-_ts:.1f}s ok={bool(_okw)}]')
            _t0 = time.time()
            st, _m = drive_turn(pg)
            _dt = time.time() - _t0
            turn_log.append((before_turn, cur_pid[-4:], st.get('turnCount')))
            if _dt > 1.5 or any(pp.get('afk') for pp in state(A)['players']):
                print(f'  [turn {before_turn} pid={cur_pid[-4:]} {_dt:.1f}s manual={_m} afk={[(pp["name"], pp.get("afk")) for pp in state(A)["players"]]} phase={state(A)["phase"]}]')
            for other in (A, B, C, S):
                _ts2 = time.time()
                o = wait_until(lambda oo=other: json.dumps(state(oo), sort_keys=True) == json.dumps(state(A), sort_keys=True), timeout=4)
                if time.time() - _ts2 > 0.8 or not o:
                    print(f'  [sync wait other={other.url[-20:]} took={time.time()-_ts2:.1f}s ok={bool(o)}]')
                if not o:
                    sync_ok = False
        check('15턴 연속 진행 중 4화면 상태 일치 유지', sync_ok, turn_log[:6])
        check('온라인 자동 플레이 중 아무도 잠수(AFK)로 전환되지 않음', not any(p.get('afk') for p in (state(A)['players'] or [])), [(p.get('name'), p.get('afk')) for p in state(A)['players']])
        st = state(A)
        check('스피드전 15턴 종료', st['status'] == 'finished' and '15턴' in (st.get('endReason') or ''), f"{st['status']} / {st.get('endReason')} / turnCount={st['turnCount']}")
        ok = wait_until(lambda: A.locator('#decisionRoot .result-winner').count() == 1 and C.locator('#decisionRoot .result-winner').count() == 1)
        check('결과 모달 모두 표시', bool(ok))
        ok = wait_until(lambda: S.locator('#decisionRoot .result-winner').count() == 1)
        check('관전자에게도 결과 모달 표시', bool(ok))
        A.wait_for_timeout(250)
        A.screenshot(path=str(OUT / 'marble-online-result-pc.png'))
        C.screenshot(path=str(OUT / 'marble-online-result-m.png'))

        # 방장: 같은 멤버로 다시 하기 → 전원 대기실 복귀 + 관전자 자동 합류 (4/4)
        check('방장에게 다시 하기 버튼', A.locator('#decisionRoot [data-act="restart_online"]').count() == 1)
        check('비방장은 다시 하기 버튼 없음', C.locator('#decisionRoot [data-act="restart_online"]').count() == 0)
        A.locator('#decisionRoot [data-act="restart_online"]').click()
        ok = wait_until(lambda: all(pg.locator('#view-room:not(.hidden)').count() == 1 for pg in (A, B, C, S)) and A.locator('#wrCount').inner_text() == '4/4', 8)
        check('다시 하기 → 전원 대기실 복귀 + 관전자 자동 합류(4/4)', bool(ok), A.locator('#wrCount').inner_text())
        check('관전자가 플레이어로 합류 (명단에 표시)', '관전자' in S.locator('#wrPlayers').inner_text() and '나' in S.locator('#wrPlayers').inner_text(), S.locator('#wrPlayers').inner_text().replace('\n', ' '))
        check('합류한 관전자도 시작 버튼은 방장만', S.locator('#wrStart').is_hidden() and A.locator('#wrStart').is_visible())
        S.screenshot(path=str(OUT / 'marble-online-joined-m.png'))

        # 대기실에서 나가기 → B, S 로비 복귀, 인원 감소
        B.click('#btnRoomLeaveTop')
        ok = wait_until(lambda: B.locator('#view-lobby:not(.hidden)').count() == 1)
        check('대기실 나가기 → 로비 (B)', bool(ok))
        ok = wait_until(lambda: A.locator('#wrCount').inner_text() == '3/4')
        check('B 나간 뒤 인원 3/4', bool(ok), A.locator('#wrCount').inner_text())
        ctxB.close()
        S.click('#btnRoomLeaveTop')
        ok = wait_until(lambda: S.locator('#view-lobby:not(.hidden)').count() == 1)
        check('대기실 나가기 → 로비 (합류했던 관전자)', bool(ok))
        ok = wait_until(lambda: A.locator('#wrCount').inner_text() == '2/4')
        check('S 나간 뒤 인원 2/4', bool(ok), A.locator('#wrCount').inner_text())
        ctxS.close()

        # ── 비밀번호 방 (공개 목록에 🔒 표시) ───────────────
        A.goto(SITE + '/' + Q, wait_until='load'); A.wait_for_timeout(400)
        A.click('#visPrivate'); A.wait_for_timeout(120)
        check('비밀방 선택 시 잠금 옵션 표시', A.locator('#lockOpts').is_visible())
        A.click('#optPin')
        A.fill('#pinInput', '1234')
        A.click('#modeCards [data-mode="classic"]')
        A.fill('#roomTitle', '비밀방 테스트')
        A.click('#btnCreateRoom')
        ok = wait_until(lambda: A.locator('#view-room:not(.hidden)').count() == 1)
        check('비밀번호 방 생성', bool(ok))
        code2 = A.locator('#wrCode').inner_text().strip()
        check('비밀방 안내 문구', '비밀번호 없이' in A.locator('#wrNote').inner_text(), A.locator('#wrNote').inner_text())
        ok = wait_until(lambda: D.locator(f'#roomsList .room[data-code="{code2}"] .lock-chip').count() == 1)
        check('로비 목록에 🔒 비밀방 표시', bool(ok))
        D.click(f'#roomsList [data-enter="{code2}"]')
        ok = wait_until(lambda: D.locator('#pinModalInput').count() == 1)
        check('비밀방 입장 → 비밀번호 모달', bool(ok))
        D.fill('#pinModalInput', '0000'); D.click('#pinModalGo')
        ok = wait_until(lambda: D.locator('#pinModalInput').count() == 1 and '맞지 않' in D.locator('#pinErr').inner_text(), timeout=5)
        check('틀린 비밀번호 거부', bool(ok), D.locator('#pinErr').inner_text() if D.locator('#pinErr').count() else '')
        D.fill('#pinModalInput', '1234'); D.click('#pinModalGo')
        ok = wait_until(lambda: D.locator('#view-room:not(.hidden)').count() == 1 and D.locator('#wrCount').inner_text() == '2/4')
        check('맞는 비밀번호로 입장 (방장+1 = 2/4)', bool(ok), D.locator('#wrCount').inner_text())

        # 초대 링크로는 비밀번호 없이 입장 (새 컨텍스트 E: 프로필 있음)
        ctxE, E, errE = mk(browser, {'width': 390, 'height': 844}, 2)
        all_errs.append(('E', errE))
        E.goto(SITE + '/' + Q, wait_until='load'); E.wait_for_timeout(300)
        E.fill('#nickInput', '서연'); E.click('#btnSaveProfile'); E.wait_for_timeout(200)
        E.goto(SITE + '/?r=' + code2 + '&api=http://127.0.0.1:8787&fast=1&dbg=1', wait_until='load')
        ok = wait_until(lambda: E.locator('#view-room:not(.hidden)').count() == 1 and E.locator('#wrCount').inner_text() == '3/4')
        check('비밀방도 초대 링크로는 바로 입장 (3/4)', bool(ok), E.locator('#wrCount').inner_text())
        ctxE.close()

        # ── 초대 전용 방: 로비 목록 비노출 ─────────────────
        A.goto(SITE + '/' + Q, wait_until='load'); A.wait_for_timeout(300)
        A.click('#visPrivate'); A.wait_for_timeout(100)
        A.click('#optInvite'); A.wait_for_timeout(100)
        A.fill('#roomTitle', '초대 전용 방')
        A.click('#btnCreateRoom')
        ok = wait_until(lambda: A.locator('#view-room:not(.hidden)').count() == 1)
        check('초대 전용 방 생성', bool(ok))
        code3 = A.locator('#wrCode').inner_text().strip()
        A.wait_for_timeout(700)
        # D 는 비밀방 대기실에 있으니 로비로 돌아가 확인
        if D.locator('#view-room:not(.hidden)').count():
            D.click('#btnRoomLeaveTop'); wait_until(lambda: D.locator('#view-lobby:not(.hidden)').count() == 1)
        D.wait_for_timeout(500)
        check('초대 전용 방 로비 비노출', D.locator(f'#roomsList [data-code="{code3}"]').count() == 0)
        # 링크로 입장
        ctxF, F, errF = mk(browser, {'width': 390, 'height': 844}, 2)
        all_errs.append(('F', errF))
        F.goto(SITE + '/?r=' + code3 + '&api=http://127.0.0.1:8787&fast=1&dbg=1', wait_until='load')
        wait_until(lambda: F.locator('#view-setup:not(.hidden)').count() == 1)
        F.fill('#nickInput2', '현우'); F.click('#btnSetupGo')
        ok = wait_until(lambda: F.locator('#view-room:not(.hidden)').count() == 1 and F.locator('#wrCount').inner_text() == '2/4')
        check('초대 전용 방 링크 입장 (2/4)', bool(ok), F.locator('#wrCount').inner_text())
        F.click('#btnRoomLeaveTop')
        wait_until(lambda: F.locator('#view-lobby:not(.hidden)').count() == 1)
        ctxF.close()

        # 없는 코드 링크 → 로비로
        ctxG, G, errG = mk(browser, {'width': 390, 'height': 844}, 2)
        G.goto(SITE + '/?r=ZZ-9999&api=http://127.0.0.1:8787&fast=1', wait_until='load')
        ok = wait_until(lambda: G.locator('#view-lobby:not(.hidden)').count() == 1 and G.locator('.toast').count() >= 1)
        check('없는 방 코드 → 안내 후 로비', bool(ok))
        ctxG.close()

        # 방 나가기(방장) → 방 삭제·목록 제거
        A.click('#btnRoomLeaveTop')
        ok = wait_until(lambda: A.locator('#view-lobby:not(.hidden)').count() == 1)
        check('방장 나가기 → 로비', bool(ok))
        ok = wait_until(lambda: D.locator(f'#roomsList [data-code="{code3}"]').count() == 0)
        check('빈 방은 로비에서 제거됨', bool(ok))

        # ── 대기실 AI 추가/빼기 + AI 자동 턴 (사람 1 + AI 1) ─────────
        A.goto(SITE + '/' + Q, wait_until='load'); A.wait_for_timeout(400)
        A.fill('#roomTitle', 'AI 섞기 방')
        A.click('#modeCards [data-mode="classic"]')
        A.click('#btnCreateRoom')
        ok = wait_until(lambda: A.locator('#view-room:not(.hidden)').count() == 1)
        check('AI 섞기 방 생성', bool(ok))
        code4 = A.locator('#wrCode').inner_text().strip()
        check('방장 1명일 때 시작 비활성', A.locator('#wrStart').is_disabled())
        check('방장에게 + AI 추가 / AI 빼기 버튼', A.locator('#wrAddAi').is_visible() and A.locator('#wrRemoveAi').is_disabled())
        A.click('#wrAddAi')
        ok = wait_until(lambda: A.locator('#wrCount').inner_text() == '2/4' and A.locator('#wrPlayers .wr-ai').count() == 1)
        check('+ AI 추가 → 2/4 · AI 참가자 표시', bool(ok), A.locator('#wrPlayers').inner_text().replace('\n', ' '))
        check('AI 추가 후 시작 버튼 활성 (사람+AI)', not A.locator('#wrStart').is_disabled())
        A.click('#wrAddAi')
        ok = wait_until(lambda: A.locator('#wrCount').inner_text() == '3/4' and A.locator('#wrPlayers .wr-ai').count() == 2)
        check('+ AI 두 번째 추가 → 3/4', bool(ok))
        A.click('#wrRemoveAi')
        ok = wait_until(lambda: A.locator('#wrCount').inner_text() == '2/4' and A.locator('#wrPlayers .wr-ai').count() == 1)
        check('AI 빼기 → 2/4', bool(ok))
        A.wait_for_timeout(200)
        A.screenshot(path=str(OUT / 'marble-online-ai-waiting-pc.png'))
        A.click('#wrStart')
        ok = wait_until(lambda: A.locator('#view-game:not(.hidden)').count() == 1, 5)
        check('사람 1 + AI 1 게임 시작', bool(ok))
        st = state(A)
        check('게임 상태: AI 플레이어 포함 2명', st and len(st['players']) == 2 and st['players'][1].get('isAI') is True, st and [(x['name'], x.get('isAI')) for x in st['players']])
        # A(사람) 첫 턴 진행 → AI 자동 턴 → 다시 A 차례로
        st2, manual2 = drive_turn(A, pass_buy=True)
        check('사람 턴 종료 → AI 차례 (turn 1)', st2['turn'] == 1 and st2['players'][1].get('isAI') is True, f"turn={st2['turn']} tc={st2['turnCount']}")
        st3 = wait_state(A, lambda s: s['status'] != 'playing' or s['turnCount'] >= 3, 18)
        check('AI 턴이 서버에서 자동 실행되어 다음 차례로 진행', st3 and (st3['status'] != 'playing' or st3['turnCount'] >= 3), f"turn={st3['turn']} tc={st3['turnCount']}")
        ai_log = json.dumps(st3['log'], ensure_ascii=False) if st3 else ''
        ai_pos = st3['players'][1]['pos'] if st3 else 0
        check('AI가 주사위를 굴려 이동/행동함', ('지우' in ai_log) and (ai_pos != 0 or any('지우' in (l.get('who') or '') for l in st3['log'])), f"pos={ai_pos}")
        # 정리: A 나가기
        if A.locator('#btnLeave:visible').count():
            A.locator('#btnLeave:visible').first.click(); A.wait_for_timeout(250)
            if A.locator('#leaveConfirmBtn').count():
                A.locator('#leaveConfirmBtn').click()
            wait_until(lambda: A.locator('#view-lobby:not(.hidden)').count() == 1, 6)
        check('AI 방에서 나가기 → 로비', A.locator('#view-lobby:not(.hidden)').count() == 1)

        # ── 온라인 잠수(AFK): 5초 무입력 → AI 대행 → 판 종료 시 강제 퇴장 ──
        ctxA2, A2, errA2 = mk(browser, {'width': 1440, 'height': 900}, 1)
        all_errs.append(('A2', errA2))
        A2.goto(SITE + '/' + Q, wait_until='load'); A2.wait_for_timeout(400)
        A2.fill('#nickInput', '성민')
        A2.fill('#roomTitle', '잠수 점검 방')
        A2.click('#modeCards [data-mode="speed15"]')
        A2.click('#btnCreateRoom')
        ok = wait_until(lambda: A2.locator('#view-room:not(.hidden)').count() == 1)
        check('AFK 방 생성', bool(ok))
        code5 = A2.locator('#wrCode').inner_text().strip()
        ctxB2, B2, errB2 = mk(browser, {'width': 390, 'height': 844}, 2)
        all_errs.append(('B2', errB2))
        B2.goto(SITE + '/?r=' + code5 + '&api=http://127.0.0.1:8787&fast=1&dbg=1', wait_until='load')
        wait_until(lambda: B2.locator('#view-setup:not(.hidden)').count() == 1)
        B2.fill('#nickInput2', '지우'); B2.click('#btnSetupGo')
        ok = wait_until(lambda: B2.locator('#view-room:not(.hidden)').count() == 1 and A2.locator('#wrCount').inner_text() == '2/4')
        check('AFK 방 2인 입장', bool(ok))
        A2.click('#wrStart')
        ok = wait_until(lambda: A2.locator('#view-game:not(.hidden)').count() == 1 and B2.locator('#view-game:not(.hidden)').count() == 1)
        check('AFK 게임 시작', bool(ok))
        pid_b2 = B2.evaluate('window.AppFacMarble.profile().pid')

        # 1) 5초 카운트다운 표시 (사람 차례 · 온라인)
        ok = wait_until(lambda: B2.locator('#centerM .afk-count').count() == 1 and '초' in B2.locator('#centerM .afk-count').inner_text(), 3)
        check('잠수: 카운트다운 표시 (⏱️ N초 뒤 AI 대행)', bool(ok), B2.locator('#centerM .afk-count').inner_text() if B2.locator('#centerM .afk-count').count() else '')
        t_afk0 = time.time()
        st_afk = wait_state(A2, lambda s: s['players'][0].get('afk') is True, 8)
        dt_afk = time.time() - t_afk0
        check('잠수: 5초 무입력 → 서버가 AFK 전환', bool(st_afk and st_afk['players'][0].get('afk') is True), f'{dt_afk:.1f}s')
        check('잠수: 5초 부근에 전환(3.5~8초)', 3.5 <= dt_afk <= 8.0, f'{dt_afk:.2f}s')
        afklog = json.dumps(state(A2)['log'], ensure_ascii=False) if state(A2) else ''
        check('잠수: 로그에 "5초 무입력 — AI 대행 전환"', 'AI 대행' in afklog or '무입력' in afklog)
        ok = wait_until(lambda: B2.locator('#playersM .pbadge.afk').count() == 1 or B2.locator('#centerM .afk-run').count() == 1, 3)
        check('잠수: 상대 화면에 🤖 AI 대행 표시', bool(ok))
        A2.screenshot(path=str(OUT / 'marble-afk-running-pc.png'))
        B2.screenshot(path=str(OUT / 'marble-afk-running-m.png'))

        # 2) 서버 AI 대행이 A 턴을 진행 → B 차례로 넘어감
        st_t1 = wait_state(A2, lambda s: s['status'] != 'playing' or s['turn'] == 1, 18)
        check('잠수: AI 대행이 주사위·행동을 진행해 다음 사람 차례로', bool(st_t1 and (st_t1['status'] != 'playing' or st_t1['turn'] == 1)), f"turn={st_t1 and st_t1['turn']} tc={st_t1 and st_t1['turnCount']}")
        p0 = st_t1['players'][0] if st_t1 else {}
        check('잠수: AI 대행으로 주사위/이동 발생', p0.get('pos', 0) != 0 or bool(p0.get('props')) or (st_t1 and st_t1.get('dice') is not None), f"pos={p0.get('pos')} props={p0.get('props')}")

        # 3) B 차례 — 5초 잠수 후 [🙋 직접 플레이 복귀] 로 복귀
        ok = wait_until(lambda: B2.locator('#centerM .afk-count').count() == 1, 4)
        check('잠수: B 차례에도 카운트다운 갱신', bool(ok))
        st_afk_b = wait_state(B2, lambda s: s['status'] != 'playing' or s['players'][1].get('afk') is True, 8)
        check('잠수: B 5초 무입력 → AFK 전환', bool(st_afk_b and (st_afk_b['status'] != 'playing' or st_afk_b['players'][1].get('afk') is True)))
        rb = wait_sel(B2, '[data-afk-resume]', 2)
        check('잠수: 내 화면에 [🙋 직접 플레이 복귀] 버튼', bool(rb))
        if rb:
            rb.click()
        st_res = wait_state(B2, lambda s: s['players'][1].get('afk') is False, 4)
        check('잠수: 복귀 버튼 → afk=false', bool(st_res and st_res['players'][1].get('afk') is False), st_res and st_res['players'][1].get('afk'))
        reslog = json.dumps(state(B2)['log'], ensure_ascii=False) if state(B2) else ''
        check('잠수: 로그에 "직접 플레이 복귀"', '직접 플레이 복귀' in reslog)

        # 4) B 수동 진행 + A 는 AI 대행으로 15턴 스피드전 끝까지
        for _i in range(40):
            st = state(B2)
            if st['status'] != 'playing':
                break
            cur = st['players'][st['turn']]
            if cur['id'] == pid_b2:
                drive_turn(B2, pass_buy=True)
            else:
                tc0 = st['turnCount']
                wait_state(B2, lambda s, tc0=tc0: s['status'] != 'playing' or s['turnCount'] != tc0, 15)
        st_end = state(B2)
        check('잠수: 15턴 스피드전 종료까지 진행', st_end['status'] == 'finished', f"{st_end['status']} tc={st_end['turnCount']}")
        endlog = json.dumps(st_end['log'], ensure_ascii=False)
        check('잠수: 판 종료 시 AFK 플레이어 강제 퇴장 로그', ('강제 퇴장' in endlog) and ('성민' in endlog))
        check('잠수: 종료 상태 game player kicked=true', st_end['players'][0].get('kicked') is True)
        ok_k = wait_until(lambda: '강제 퇴장' in A2.locator('#decisionRoot').inner_text(), 4)
        check('잠수: 강퇴된 A 화면 결과 안내 문구', bool(ok_k), A2.locator('#decisionRoot').inner_text()[:90].replace('\n', ' '))
        # 방장(성민)이 강퇴됐으니 호스트가 B 로 넘어가 [다시 하기] 가능
        rs = wait_sel(B2, '#decisionRoot [data-act="restart_online"]', 4)
        check('잠수: 강퇴 후 남은 사람(B)에게 방장 이양 → 다시 하기 버튼', bool(rs))
        if rs:
            rs.click()
        ok = wait_until(lambda: B2.locator('#view-room:not(.hidden)').count() == 1 and B2.locator('#wrCount').inner_text() == '1/4', 6)
        check('잠수: 다음 판 대기실에는 B 만 남음 (1/4)', bool(ok), B2.locator('#wrCount').inner_text())
        check('잠수: 대기실 명단에 강퇴된 A 없음', '성민' not in B2.locator('#wrPlayers').inner_text(), B2.locator('#wrPlayers').inner_text().replace('\n', ' '))
        ok = wait_until(lambda: A2.locator('#view-lobby:not(.hidden)').count() == 1, 6)
        check('잠수: 강퇴된 A 는 다음 판 대기실로 못 들어가고 로비로 이동', bool(ok))
        B2.click('#btnRoomLeaveTop')
        wait_until(lambda: B2.locator('#view-lobby:not(.hidden)').count() == 1)
        ctxA2.close(); ctxB2.close()

        # ── 온라인 잠수(AFK): 모달(매입·건설·통행료·카드 등) 고민 중에는 5초 타이머가 돌지 않는다 ──
        ctxA3, A3, errA3 = mk(browser, {'width': 1440, 'height': 900}, 1)
        all_errs.append(('A3', errA3))
        A3.goto(SITE + '/' + Q, wait_until='load'); A3.wait_for_timeout(400)
        A3.fill('#nickInput', '성민')
        A3.fill('#roomTitle', '모달 잠수 점검 방')
        A3.click('#modeCards [data-mode="speed15"]')
        A3.click('#btnCreateRoom')
        ok = wait_until(lambda: A3.locator('#view-room:not(.hidden)').count() == 1)
        check('모달 잠수 점검 방 생성', bool(ok))
        code6 = A3.locator('#wrCode').inner_text().strip()
        ctxB3, B3, errB3 = mk(browser, {'width': 390, 'height': 844}, 2)
        all_errs.append(('B3', errB3))
        B3.goto(SITE + '/?r=' + code6 + '&api=http://127.0.0.1:8787&fast=1&dbg=1', wait_until='load')
        wait_until(lambda: B3.locator('#view-setup:not(.hidden)').count() == 1)
        B3.fill('#nickInput2', '지우'); B3.click('#btnSetupGo')
        wait_until(lambda: A3.locator('#wrCount').inner_text() == '2/4')
        A3.click('#wrStart')
        ok = wait_until(lambda: A3.locator('#view-game:not(.hidden)').count() == 1 and B3.locator('#view-game:not(.hidden)').count() == 1)
        check('모달 잠수 점검 방 시작', bool(ok))
        pid_a3 = A3.evaluate('window.AppFacMarble.profile().pid')
        MODAL_PHASES = ('buy', 'build', 'invest', 'toll', 'card', 'debt')
        saw_idle_deadline = False
        modal_st = None
        t_loop = time.time()
        while time.time() - t_loop < 50:
            stx = state(A3)
            if not stx or stx['status'] != 'playing':
                break
            curx = stx['players'][stx['turn']]
            phx = stx['phase']
            if curx['id'] == pid_a3:
                if phx in MODAL_PHASES:
                    modal_st = stx
                    break
                if phx == 'idle':
                    if not saw_idle_deadline:
                        check('잠수: 주사위 대기(idle) 사람 차례에만 5초 마감 걸림', bool(stx.get('afkDeadline')), stx.get('afkDeadline'))
                        ok_badge = wait_until(lambda: A3.locator('.afk-count').count() >= 1, 2)
                        A3.evaluate("() => window.AppFacMarble.setBusy(true)")
                        A3.wait_for_timeout(200)
                        hidden = A3.locator('.afk-count').count() == 0
                        A3.evaluate("() => window.AppFacMarble.setBusy(false)")
                        A3.wait_for_timeout(200)
                        shown_again = A3.locator('.afk-count').count() >= 1
                        check('잠수: 주사위·이동 연출 중에는 카운트다운 배지 숨김', bool(ok_badge) and hidden and shown_again,
                              f"badge={bool(ok_badge)} hidden={hidden} again={shown_again}")
                        saw_idle_deadline = True
                    btn = wait_sel(A3, '[data-act="roll"]:visible:not([disabled])', 3)
                    if btn:
                        btn.click()
                    A3.wait_for_timeout(350)
                    continue
            A3.wait_for_timeout(350)
        check('잠수: 주사위를 굴려 모달 상태 도달', bool(modal_st), modal_st and modal_st['phase'])
        if modal_st:
            ph_m = modal_st['phase']
            check(f'잠수: 모달({ph_m}) 상태에서는 서버 afkDeadline 없음', modal_st.get('afkDeadline') is None, modal_st.get('afkDeadline'))
            check(f'잠수: 모달({ph_m})에서 잠수 카운트다운 배지 숨김',
                  A3.locator('.afk-count').count() == 0 and B3.locator('.afk-count').count() == 0,
                  A3.locator('#centerP').inner_text()[:60].replace('\n', ' '))
            A3.wait_for_timeout(6500)
            st_m = state(A3)
            me_m = [p for p in st_m['players'] if p['id'] == pid_a3][0]
            check(f'잠수: 모달({ph_m})에서 6.5초 고민해도 AI 대행 안 됨', me_m.get('afk') is False and st_m['players'][st_m['turn']]['id'] == pid_a3,
                  f"afk={me_m.get('afk')} phase={st_m['phase']}")
            check(f'잠수: 모달({ph_m}) 6.5초 뒤에도 같은 모달 유지(행동 빼앗기지 않음)', st_m['phase'] == ph_m,
                  f"{ph_m} → {st_m['phase']}")
            # 모달을 닫고 턴을 마저 진행해 방을 정리 가능하게 둔다
            if me_m.get('afk') is False:
                try:
                    drive_turn(A3, pass_buy=True)
                except Exception as _e:
                    print('  [모달 정리 생략]', _e)
        if A3.locator('#btnRoomLeaveTop:visible').count():
            A3.locator('#btnRoomLeaveTop:visible').first.click()
            A3.wait_for_timeout(250)
            if A3.locator('#leaveConfirmBtn').count():
                A3.locator('#leaveConfirmBtn').click()
            wait_until(lambda: A3.locator('#view-lobby:not(.hidden)').count() == 1, 5)
        ctxA3.close(); ctxB3.close()

        for n, e in all_errs:
            check(f'{n} 콘솔 오류 0', len(e) == 0, e[:3])

        for c in (ctxA, ctxC, ctxD):
            c.close()
        browser.close()

    fails = [r for r in RESULTS if not r[0]]
    print(f'\n총 {len(RESULTS)}항목 · 실패 {len(fails)}')
    if fails:
        for f in fails:
            print('FAILED:', f[1], f[2])
        sys.exit(1)


if __name__ == '__main__':
    main()
