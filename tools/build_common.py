#!/usr/bin/env python3
"""全ページの「上の欄・下の欄・下の帯」を1か所から入れ直す道具（2026-12-29）。
使い方：python3 tools/build_common.py          … 全ページに入れる
        python3 tools/build_common.py --check  … ずれているページがあるか見るだけ
メニューや住所を変えるときは、このファイルの中だけを直して流す。"""
import re, sys, pathlib
ROOT = pathlib.Path(__file__).resolve().parent.parent
TEL, LINE, MEMBERS = "090-6738-1469", "https://lin.ee/WACibGu", "https://members.teraco-labo.com/"
EIZO = "https://eizo.teraco-labo.com/"      # 映像制作の専用サイト（2026-12-31）。帯の見た目は kazoku.css（映像側と同じ中身に保つ）
MAP = "https://www.google.com/maps/search/?api=1&amp;query=%E5%AE%AE%E5%B4%8E%E7%9C%8C%E8%A5%BF%E9%83%BD%E5%B8%82%E5%A4%A7%E5%AD%97%E4%B8%89%E5%AE%859437-9"
YEAR = 2026
# ページ名: いま居る場所（上の欄で緑になる項目）
PAGES = {"index": "", "taiken": "taiken", "smartphone": "services", "ai": "services", "lesson": "lesson",
         "instructor": "business", "contact": "", "404": "", "pay": "lesson", "pay-thanks": "lesson"}
MENU = [("taiken", "/taiken.html", "無料体験会"), ("services", "#services", "教室と料金"), ("lesson", "/lesson.html", "個人レッスン"),
        ("business", "#business", "法人・行政の方"), ("about", "#about", "代表紹介"), ("faq", "#faq", "よくある質問")]
FOOT = [("教室に通う", [("/taiken.html", "無料体験会"), ("/smartphone.html", "スマホ・タブレット教室"), ("/ai.html", "パソコンAI教室"), ("/lesson.html", "個人レッスン"), ("/map.html", "地図と駐車場")]),
        ("家で学ぶ", [(MEMBERS, "寺子屋に入門（無料）"), ("https://teraco-labo.github.io/line-outou/", "てらこ図書館"), ("https://www.youtube.com/@teracosensei", "YouTube てらこ先生")]),
        ("学校・法人・行政の方", [("/kit.html", "AI講座 教材キット"), ("/instructor.html", "研修・講師派遣"), (EIZO, "映像制作・ドローン")]),
        ("ご案内", [("/pwa-reserve/", "生徒さんの講座予約"), ("/contact.html", "お問い合わせ"), ("/privacy.html", "プライバシーポリシー"), ("/tokusho.html", "特定商取引法に基づく表記")])]

FIG = '''
                        <figure class="access-map">
                            <img src="/images/parking-map.png" alt="教室と駐車場の地図。教室の隣が駐車場です" loading="lazy">
                            <figcaption><b>駐車場は教室の隣、砂利の空き地です。</b>教室の正面には停めないでください。</figcaption>
                        </figure>'''

def link(h, page): return h if (not h.startswith("#") or page == "index") else "/" + h
def out(h): return ' target="_blank" rel="noopener"' if h.startswith("http") and not h.startswith((MEMBERS, EIZO)) else ""

def header(page):
    li = "\n".join(f'                        <li><a href="{link(h, page)}"{" class=\"active\" aria-current=\"page\"" if PAGES[page] == k else ""}>{t}</a></li>' for k, h, t in MENU)
    mem = '<span class="nav-member-name">寺子屋に入門</span><span class="nav-member-free">無料</span></a>'
    lab = 'aria-label="デジタル寺子屋に無料で入門する（会員サイト）"'
    return f'''<nav class="kazoku" aria-label="TERACOLABOのサイト切り替え">
        <div class="kazoku-in">
            <img class="kazoku-l" src="/images/teracolabo-logo-k4-s.webp" width="480" height="80" alt="TERACOLABO">
            <a href="https://teraco-labo.com/" aria-current="true">スマホ教室てらこ</a>
            <a href="{EIZO}">映像制作<span>（会社・行政の方）</span></a>
        </div>
    </nav>
    <header>
        <nav aria-label="メインメニュー">
            <div class="container">
                <div class="logo">
                    <a class="na" href="/">スマホ教室てらこ</a>
                </div>
                <div class="nav-wrap" id="nav-wrap">
                    <ul class="nav-menu" id="nav-menu">
{li}
                    </ul>
                    <a href="{MEMBERS}" class="nav-member-btn" {lab}>{mem}
                    <a href="{LINE}" class="nav-line-btn" target="_blank" rel="noopener" aria-label="LINEで相談する（外部リンク）">LINEで相談</a>
                </div>
                <a href="{MEMBERS}" class="nav-member-mobile" {lab}>{mem}
                <button class="mobile-menu-toggle" id="menu-toggle" aria-label="メニューを開く" aria-expanded="false" aria-controls="nav-wrap"><span></span><span></span><span></span></button>
            </div>
        </nav>
    </header>'''

def footer(page):
    cols = "\n".join(f'                <div><h3>{t}</h3><ul>' + "".join(f'<li><a href="{h}"{out(h)}>{x}</a></li>' for h, x in ls) + '</ul></div>' for t, ls in FOOT)
    fig = FIG if page in ("index", "taiken", "contact") else ""      # 地図の絵は、来る人が見るページだけ
    return f'''<footer class="access-footer" id="access">
        <div class="container">
            <div class="access-grid">
                <div>
                    <h2 class="access-heading">無料見学・ご相談、いつでもどうぞ。</h2>
                    <div class="access-info">
                        <a href="{MAP}" target="_blank" rel="noopener">宮崎県西都市大字三宅9437-9（駐車場あり）</a>{fig}
                        <a class="access-map-link" href="{MAP}" target="_blank" rel="noopener">Googleマップで道順を見る</a>
                        <span>電話 <a href="tel:{TEL}">{TEL}</a>（平日 10:00〜18:00）</span>
                        <span>メール <a href="mailto:fujisaki@teraco-labo.com">fujisaki@teraco-labo.com</a></span>
                    </div>
                    <div class="access-actions">
                        <a href="{LINE}" class="btn-line-footer" target="_blank" rel="noopener" aria-label="LINEで相談する（外部リンク）">LINEで相談する</a>
                        <a href="/contact.html" class="btn-outline-footer">お問い合わせフォーム</a>
                    </div>
                </div>
                <div class="access-qr">
                    <img src="/images/line-qr.png" alt="LINE QRコード" width="110" height="110">
                    <span>QRからLINE友だち追加</span>
                </div>
            </div>
            <nav class="ft-map" aria-label="ページの一覧">
{cols}
            </nav>
            <div class="footer-bottom"><img class="ft-logo" src="/images/teracolabo-logo-k4-noen.png" alt="TERACOLABO"><span>スマホ教室てらこは、TERACOLABO が運営しています。&copy; {YEAR} TERACOLABO</span></div>
        </div>
    </footer>'''

def sticky(page):
    last = ('#moushikomi', '申し込む') if page == 'taiken' else ('/taiken.html', '無料体験会')
    return f'''<div class="sticky-cta" role="group" aria-label="お問い合わせ手段">
        <a href="tel:{TEL}" class="sticky-btn sticky-btn-phone" aria-label="電話で問い合わせ：{TEL}">電話する</a>
        <a href="{LINE}" class="sticky-btn sticky-btn-line" target="_blank" rel="noopener" aria-label="LINEで相談する（外部リンク）">LINEで相談</a>
        <a href="{last[0]}" class="sticky-btn sticky-btn-taiken">{last[1]}</a>
    </div>'''
KAZOKU = '<link rel="stylesheet" href="/kazoku.css">\n'
HEAD = KAZOKU + '<link rel="stylesheet" href="/common.css">\n<script src="/site.js" defer></script>\n'

def build(page, s):
    def sub(pat, new, s, what):
        s, n = re.subn(pat, lambda m: new, s, count=1, flags=re.S)
        if n != 1: sys.exit(f"{page}.html：{what} が見つかりません")
        return s
    s = sub(r'(?:<nav class="kazoku".*?</nav>\s*)?<header>.*?</header>', header(page), s, "上の欄")
    s = sub(r'<footer class="access-footer".*?</footer>', footer(page), s, "下の欄")
    s = sub(r'<div class="sticky-cta".*?</div>', sticky(page), s, "下の帯")
    if 'href="/common.css"' not in s: s = s.replace('</head>', HEAD + '</head>', 1)
    if 'href="/kazoku.css"' not in s: s = s.replace('<link rel="stylesheet" href="/common.css">', KAZOKU + '<link rel="stylesheet" href="/common.css">', 1)
    return s

if __name__ == "__main__":
    bad = 0
    for p in PAGES:
        f = ROOT / f"{p}.html"; a = f.read_text(encoding="utf-8"); b = build(p, a)
        if a != b:
            bad += 1; print(("ずれ" if "--check" in sys.argv else "入れ直し"), f.name)
            if "--check" not in sys.argv: f.write_text(b, encoding="utf-8")
    print("そろっています" if not bad else f"{bad} ページ")
    sys.exit(1 if bad and "--check" in sys.argv else 0)
