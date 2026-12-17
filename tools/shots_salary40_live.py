"""앱팩마블 v1.6.3 라이브 확인 스크린샷 — 390px 보드의 월급 ₩40만 · 세금 10%/적립 30% 칸"""
import time
from pathlib import Path
from playwright.sync_api import sync_playwright

OUT = Path('/workspace/downloads')
LIVE = 'https://appfac-marble.pages.dev/?v=163'

with sync_playwright() as pw:
    b = pw.chromium.launch()
    ctx = b.new_context(viewport={'width': 390, 'height': 844}, device_scale_factor=2, locale='ko-KR')
    ctx.route('**/*', lambda r: r.abort() if any(k in r.request.url for k in ('googlesyndication', 'doubleclick', 'cloudflareinsights')) else r.continue_())
    p = ctx.new_page()
    errs = []
    p.on('console', lambda m: errs.append(m.text) if m.type == 'error' and 'ERR_FAILED' not in m.text else None)
    p.on('pageerror', lambda e: errs.append('pageerror: ' + str(e)))
    p.goto(LIVE, wait_until='load')
    p.wait_for_timeout(1200)
    print('version', p.evaluate('() => window.AppFacMarble && window.AppFacMarble.version'))

    # 로비 게임 방법 — 월급 ₩40만 / 세금 30% 적립 문구
    guide = p.evaluate("""() => {
        const g = document.querySelector('#guide');
        return g ? g.innerText.replace(/\\n+/g, ' | ') : '';
    }""")
    print('guide has 40만:', '월급 ₩40만' in guide, '| 세금 30%:', '30% 적립' in guide)
    p.locator('#guide').scroll_into_view_if_needed()
    p.wait_for_timeout(400)
    p.screenshot(path=str(OUT / 'marble-guide-salary40-live.png'))

    # 솔로 AI 대전 진입 → 보드
    p.fill('#nickInput', '성민')
    p.click('#btnLocal')
    p.wait_for_timeout(300)
    if p.locator('#localCountRow [data-n="2"]').count():
        p.locator('#localCountRow [data-n="2"]').click()
        p.wait_for_timeout(150)
    p.click('#localGo')
    p.wait_for_timeout(900)
    p.evaluate("() => document.querySelector('#tilesLayer [data-tile=\"0\"]').click()")
    p.wait_for_timeout(600)
    salary_modal = p.evaluate("() => { const m = document.querySelector('#modalRoot .modal'); return m ? m.innerText.replace(/\\n+/g, ' | ') : ''; }")
    print('월급날 칸 정보 모달:', salary_modal)
    p.screenshot(path=str(OUT / 'marble-salary40-live.png'))
    p.evaluate("() => { const b = document.querySelector('#modalRoot [data-ui=\"close\"]'); if (b) b.click(); }")
    p.wait_for_timeout(400)

    # 세금 칸 정보 모달 — 적립 30% 칩
    p.evaluate("() => document.querySelector('#tilesLayer [data-tile=\"12\"]').click()")
    p.wait_for_timeout(600)
    modal = p.evaluate("""() => { const m = document.querySelector('#modalRoot .modal'); return m ? m.innerText.replace(/\\n+/g, ' | ') : ''; }""")
    print('세금 모달:', modal)
    if modal:
        p.screenshot(path=str(OUT / 'marble-tax30-live.png'))
    print('console errors', len(errs), errs[:3])
    b.close()
