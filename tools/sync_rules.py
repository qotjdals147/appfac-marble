"""worker/src/rules.js(원본) → js/rules.js 복사."""
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
src = (ROOT / 'worker/src/rules.js').read_text(encoding='utf-8')
dst = ROOT / 'js/rules.js'
if not dst.exists() or dst.read_text(encoding='utf-8') != src:
    dst.write_text(src, encoding='utf-8')
    print('synced js/rules.js')
else:
    print('js/rules.js already up to date')
