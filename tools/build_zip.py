#!/usr/bin/env python3
"""앱팩마블 — Cloudflare Pages 직접 업로드용 배포 zip 생성기.

사용: python3 apps/appfac-marble/tools/build_zip.py <출력 zip 경로>
정적 사이트 파일만 담는다(worker/·tools/·README·.git 제외).
"""
import sys
import zipfile
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
FILES = [
    'index.html',
    'css/common.css', 'css/board.css', 'css/app.css',
    'js/app.js', 'js/rules.js', 'js/qr.js', 'js/sound.js',
    'fonts/PretendardVariable.woff2',
    'privacy/index.html', 'terms/index.html',
    'ads.txt', 'robots.txt', 'sitemap.xml', 'google40c25099bad94a85.html',
    '_headers', 'og.png',
]


def main() -> int:
    if len(sys.argv) != 2:
        print('usage: build_zip.py <out.zip>')
        return 2
    out = Path(sys.argv[1])
    out.parent.mkdir(parents=True, exist_ok=True)
    if out.exists():
        out.unlink()
    with zipfile.ZipFile(out, 'w', zipfile.ZIP_DEFLATED) as z:
        for rel in FILES:
            p = ROOT / rel
            info = zipfile.ZipInfo.from_file(p, rel)
            info.external_attr = (0o100644 & 0xFFFF) << 16
            with p.open('rb') as fh:
                z.writestr(info, fh.read(), compress_type=zipfile.ZIP_DEFLATED)
    with zipfile.ZipFile(out) as z:
        for i in z.infolist():
            print(f'  {i.filename:34s} {i.file_size}')
    print('built', out, out.stat().st_size, 'bytes')
    return 0


if __name__ == '__main__':
    raise SystemExit(main())
