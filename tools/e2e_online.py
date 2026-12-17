"""앱팩마블 — 온라인 실시간 멀티 E2E (로컬 wrangler dev 대상)

검증: 공개방 목록 실시간 · 방 만들기 · 로비 입장 · 초대 링크 첫 방문(프로필 설정 후 자동 입장) ·
대기실 채팅 · 게임 시작 · 턴/상태 동기화(3인) · 채팅·리액션 · QR 모달 · 비밀번호 방 · 초대 전용 방 ·
스피드전 종료 · 같은 멤버로 다시 하기
사용: LD_LIBRARY_PATH=/workspace/lib/usr/lib/x86_64-linux-gnu python3 tools/e2e_online.py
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
Q = '?api=http://127.0.0.1:8787&fast=1'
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


def drive_turn(page, max_iter=50):
    """현재 차례인 화면에서 그 턴을 끝까지 진행한다(온라인: 서버 응답 대기 포함)."""
    first = state(page)
    if not first or first['status'] != 'playing':
        return first
    start_pid = first['players'][first['turn']]['id']
    start_tc = first['turnCount']
    for _ in range(max_iter):
        st = state(page)
        if not st or st['status'] != 'playing':
            return st
        cur = st['players'][st['turn']]
        # 야근지옥 더블 실패 등으로 턴이 바로 넘어간 경우
        if cur['id'] != start_pid or st['turnCount'] != start_tc:
            return st
        ph = st['phase']
        if ph == 'idle':
            if cur.get('jail', 0) > 0 and page.locator('[data-act="jail_card"]:visible:not([disabled])').count():
                page.locator('[data-act="jail_card"]:visible:not([disabled])').first.click()
            else:
                page.locator('[data-act="roll"]:visible:not([disabled])').first.click()
        elif ph == 'end':
            page.locator('[data-act="end_turn"]:visible:not([disabled])').first.click()
            page.wait_for_timeout(350)
            return state(page)
        elif ph == 'buy':
            if page.locator('#decisionRoot [data-act="buy"]:not([disabled])').count():
                page.locator('#decisionRoot [data-act="buy"]:not([disabled])').first.click()
            else:
                page.locator('#decisionRoot [data-act="pass"]').first.click()
        elif ph == 'toll':
            if page.locator('#decisionRoot [data-act="use_skip"]').count():
                page.locator('#decisionRoot [data-act="use_skip"]').first.click()
            elif page.locator('#decisionRoot [data-act="buyout"]:not([disabled])').count() and cur['cash'] > 700:
                page.locator('#decisionRoot [data-act="buyout"]:not([disabled])').first.click()
            else:
                page.locator('#decisionRoot [data-act="pay_toll"]').first.click()
        elif ph == 'warp':
            page.locator('#decisionRoot .warp-btn').first.click()
        elif ph == 'card':
            page.locator('#decisionRoot [data-act="card_ok"]').first.click()
        elif ph == 'debt':
            pay = page.locator('#decisionRoot [data-act="debt_pay"]:not([disabled])')
            sell = page.locator('#decisionRoot [data-act="sell"]')
            if pay.count():
                pay.first.click()
            elif sell.count():
                sell.first.click()
            else:
                page.locator('#decisionRoot [data-act="bankrupt"]').first.click()
        page.wait_for_timeout(320)
    return state(page)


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

        # ── C: 초대 링크 첫 방문 (프로필 미설정 → 선택 화면 → 자동 입장) ──
        ctxC, C, errC = mk(browser, {'width': 390, 'height': 844}, 2)
        all_errs.append(('C', errC))
        C.goto(SITE + '/?r=' + code + '&api=http://127.0.0.1:8787&fast=1', wait_until='load')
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

        # ── 게임 시작 ─────────────────────────────────────
        A.click('#wrStart')
        ok = wait_until(lambda: all(pg.locator('#view-game:not(.hidden)').count() == 1 for pg in (A, B, C)))
        check('세 화면 모두 게임 화면 진입', bool(ok))
        A.wait_for_timeout(400)
        st = state(A)
        check('게임 상태 생성(3명)', st and st['status'] == 'playing' and len(st['players']) == 3, st and len(st['players']))
        check('B도 같은 상태 수신', json.dumps(state(B), sort_keys=True) == json.dumps(st, sort_keys=True))
        check('C도 같은 상태 수신', json.dumps(state(C), sort_keys=True) == json.dumps(st, sort_keys=True))
        check('온라인 게임 PC 상단 제목', A.locator('#gTitle').inner_text() == '성수동 한판 하실 분', A.locator('#gTitle').inner_text())
        pids = {pg_name: pg.evaluate('window.AppFacMarble.profile().pid') for pg_name, pg in (('A', A), ('B', B), ('C', C))}
        pname = {pg_name: pg.evaluate('window.AppFacMarble.profile().name') for pg_name, pg in (('A', A), ('B', B), ('C', C))}
        pid2pg = {pids[n]: pg for n, pg in (('A', A), ('B', B), ('C', C))}
        pg2name = {'A': 'A', 'B': 'B', 'C': 'C'}

        # 첫 턴: A(방장) 굴리기 → 모두에게 동기화되는지
        A.locator('[data-act="roll"]:visible:not([disabled])').first.click()
        ok = wait_until(lambda: state(B)['dice'] is not None and json.dumps(state(B)['dice']) == json.dumps(state(A)['dice']))
        check('A 주사위 굴림 → B 동기화', bool(ok), state(B)['dice'])
        ok = wait_until(lambda: json.dumps(state(C), sort_keys=True) == json.dumps(state(A), sort_keys=True))
        check('C도 같은 상태', bool(ok))
        A.wait_for_timeout(300)
        A.screenshot(path=str(OUT / 'marble-online-game-pc.png'))
        C.wait_for_timeout(200)
        C.screenshot(path=str(OUT / 'marble-online-game-m.png'))

        # 채팅 + 리액션 (게임 중)
        B.fill('#chatInputM', '성수동 비싸다 ㅋㅋ') if B.locator('#chatInputM').is_visible() else B.fill('#chatInputPC', '성수동 비싸다 ㅋㅋ')
        B.locator('#chatSendM:visible, #chatSendPC:visible').first.click()
        ok = wait_until(lambda: '성수동 비싸다' in A.locator('#chatMsgs').inner_text())
        check('게임 중 채팅 동기화 (B→A)', bool(ok))
        ok = wait_until(lambda: '성수동 비싸다' in C.locator('#chatFlash').inner_text())
        check('모바일 최근 채팅 표시 (C)', bool(ok), C.locator('#chatFlash').inner_text())
        B.locator('#dockM [data-react="🔥"]').click()
        ok = wait_until(lambda: '🔥' in A.locator('#chatMsgs').inner_text())
        check('이모티콘 리액션 동기화 (B→A)', bool(ok))
        A.wait_for_timeout(200)
        A.screenshot(path=str(OUT / 'marble-online-game-pc-chat.png'))
        C.screenshot(path=str(OUT / 'marble-online-game-m-chat.png'))

        # 턴 진행(3명 × 5턴) 자동 — 매 턴 세 화면 상태 일치 확인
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
            before_turn = st['turnCount']; before_id = cur_pid
            # 진행할 화면이 최신 상태를 받을 때까지 기다린다(동기화 레이스 방지)
            snap = json.dumps(st, sort_keys=True)
            wait_until(lambda: json.dumps(state(pg), sort_keys=True) == snap, timeout=4)
            try:
                if st['phase'] == 'end':
                    pg.locator('[data-act="end_turn"]:visible:not([disabled])').first.click()
                    pg.wait_for_timeout(320)
                    st = state(A)
                else:
                    st = drive_turn(pg)
            except Exception as ex:
                print('TURN DEBUG fail: cur=', cur_pid[-4:], 'stph=', st.get('phase'), 'stturn=', st.get('turn'), 'sttc=', st.get('turnCount'))
                for nm, pgg in (('A', A), ('B', B), ('C', C)):
                    ss = state(pgg)
                    print(' ', nm, 'pid', pids[nm][-4:], 'turn', ss['turn'], 'ph', ss['phase'], 'tc', ss['turnCount'], 'cur', ss['players'][ss['turn']]['id'][-4:], 'rollbtns', pgg.locator('[data-act="roll"]:visible').count(), 'enabled', pgg.locator('[data-act="roll"]:visible:not([disabled])').count())
                raise
            turn_log.append((before_turn, cur_pid[-4:], st.get('turnCount')))
            # 동기화 확인
            for other in (A, B, C):
                o = wait_until(lambda oo=other: json.dumps(state(oo), sort_keys=True) == json.dumps(state(A), sort_keys=True), timeout=3)
                if not o:
                    sync_ok = False
        check('18턴 이상 연속 진행 중 3화면 상태 일치 유지', sync_ok, turn_log[:6])
        st = state(A)
        check('스피드전 15턴 종료', st['status'] == 'finished' and '15턴' in (st.get('endReason') or ''), f"{st['status']} / {st.get('endReason')} / turnCount={st['turnCount']}")
        ok = wait_until(lambda: A.locator('#decisionRoot .result-winner').count() == 1 and C.locator('#decisionRoot .result-winner').count() == 1)
        check('결과 모달 모두 표시', bool(ok))
        A.wait_for_timeout(300)
        A.screenshot(path=str(OUT / 'marble-online-result-pc.png'))
        C.screenshot(path=str(OUT / 'marble-online-result-m.png'))

        # 방장: 같은 멤버로 다시 하기 → 전원 대기실 복귀
        check('방장에게 다시 하기 버튼', A.locator('#decisionRoot [data-act="restart_online"]').count() == 1)
        check('비방장은 다시 하기 버튼 없음', C.locator('#decisionRoot [data-act="restart_online"]').count() == 0)
        A.locator('#decisionRoot [data-act="restart_online"]').click()
        ok = wait_until(lambda: all(pg.locator('#view-room:not(.hidden)').count() == 1 for pg in (A, B, C)) and A.locator('#wrCount').inner_text() == '3/4')
        check('다시 하기 → 전원 대기실 복귀(3/4)', bool(ok))

        # 대기실에서 나가기 → B 로비 복귀, 인원 감소
        B.click('#btnRoomLeaveTop')
        ok = wait_until(lambda: B.locator('#view-lobby:not(.hidden)').count() == 1)
        check('대기실 나가기 → 로비', bool(ok))
        ok = wait_until(lambda: A.locator('#wrCount').inner_text() == '2/4')
        check('나간 뒤 인원 2/4', bool(ok), A.locator('#wrCount').inner_text())
        ctxB.close()

        # ── 비밀번호 방 (공개 목록에 🔒 표시) ───────────────
        A.fill('#roomTitle', '') if A.locator('#roomTitle').is_visible() else None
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
        E.goto(SITE + '/?r=' + code2 + '&api=http://127.0.0.1:8787&fast=1', wait_until='load')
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
        check('초대 전용 방은 로비 목록에 없음(D)', D.locator(f'#roomsList [data-code="{code3}"]').count() == 0 if D.locator('#view-lobby:not(.hidden)').count() else True)
        # D 는 비밀방 대기실에 있으니 로비로 돌아가 확인
        if D.locator('#view-room:not(.hidden)').count():
            D.click('#btnRoomLeaveTop'); wait_until(lambda: D.locator('#view-lobby:not(.hidden)').count() == 1)
        D.wait_for_timeout(500)
        check('초대 전용 방 로비 비노출(재확인)', D.locator(f'#roomsList [data-code="{code3}"]').count() == 0)
        # 링크로 입장
        ctxF, F, errF = mk(browser, {'width': 390, 'height': 844}, 2)
        all_errs.append(('F', errF))
        F.goto(SITE + '/?r=' + code3 + '&api=http://127.0.0.1:8787&fast=1', wait_until='load')
        wait_until(lambda: F.locator('#view-setup:not(.hidden)').count() == 1)
        F.fill('#nickInput2', '현우'); F.click('#btnSetupGo')
        ok = wait_until(lambda: F.locator('#view-room:not(.hidden)').count() == 1 and F.locator('#wrCount').inner_text() == '2/4')
        check('초대 전용 방 링크 입장 (2/4)', bool(ok), F.locator('#wrCount').inner_text())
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
