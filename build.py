#!/usr/bin/env python3
"""把 index.html 引用的脚本内联，生成单文件版 deal-radar.html（不要手改生成物）。
用法：python3 build.py           生成 deal-radar.html
      python3 build.py --check   只检查 deal-radar.html 是否与源码一致
"""
import re, sys, pathlib

ROOT = pathlib.Path(__file__).resolve().parent
OUT = ROOT / 'deal-radar.html'


def build():
    html = (ROOT / 'index.html').read_text(encoding='utf-8')

    def inline(m):
        name = m.group(1)
        code = (ROOT / name).read_text(encoding='utf-8')
        return f'<script>\n/* ---- {name} ---- */\n{code}\n</script>'

    return re.sub(r'<script src="([^"?]+)(?:\?[^"]*)?"></script>', inline, html)


if __name__ == '__main__':
    out = build()
    if '--check' in sys.argv:
        ok = OUT.exists() and OUT.read_text(encoding='utf-8') == out
        print('✓ 单文件版与源码一致' if ok else '✗ 单文件版与源码不一致，请运行 python3 build.py')
        sys.exit(0 if ok else 1)
    OUT.write_text(out, encoding='utf-8')
    print(f'已生成 {OUT.name}（{len(out.encode("utf-8"))/1024:.0f} KB），与源码一致')
