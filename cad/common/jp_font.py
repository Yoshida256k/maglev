"""日本語フォントのパスを OS に合わせて選ぶ（Linux: Noto / IPA、Windows: BIZ UD ゴシック・Noto Sans JP・メイリオ。PDF は MS ゴシック）。

各スクリプトは、この cad/common を sys.path に加えてから import する。
"""
import os

_SANS = [
    "/usr/share/fonts/opentype/noto/NotoSansCJK-Regular.ttc",
    "/usr/share/fonts/opentype/ipafont-gothic/ipagp.ttf",
    # Windows。VTK（3D の図の文字）は游ゴシック・MS ゴシックを描けないので入れない
    "C:/Windows/Fonts/BIZ-UDGothicR.ttc",
    "C:/Windows/Fonts/NotoSansJP-VF.ttf",   # 可変フォントは最も細い字で描かれるので後回し
    "C:/Windows/Fonts/meiryo.ttc",
]

# reportlab 用（TrueType のみ）。(ファイル, ttc 内の番号) の組。プロポーショナルと等幅
_PDF = [
    (("/usr/share/fonts/opentype/ipafont-gothic/ipagp.ttf", 0),
     ("/usr/share/fonts/opentype/ipafont-gothic/ipag.ttf", 0)),
    (("C:/Windows/Fonts/msgothic.ttc", 2),   # MS P ゴシック
     ("C:/Windows/Fonts/msgothic.ttc", 0)),  # MS ゴシック
]


def _first(paths):
    for p in paths:
        if os.path.exists(p):
            return p
    raise FileNotFoundError("日本語フォントが見つかりません。cad/common/jp_font.py の候補に追加してください")


JP_FONT = _first(_SANS)


def pdf_fonts():
    """((プロポーショナルのパス, 番号), (等幅のパス, 番号)) を返す"""
    for pair in _PDF:
        if all(os.path.exists(p) for p, _ in pair):
            return pair
    raise FileNotFoundError("PDF 用の日本語フォントが見つかりません。cad/common/jp_font.py の候補に追加してください")


def mpl_family():
    """matplotlib に JP_FONT を登録し、その書体名（rcParams["font.family"] に入れる名前）を返す"""
    import matplotlib.font_manager as fm
    fm.fontManager.addfont(JP_FONT)
    return fm.FontProperties(fname=JP_FONT).get_name()
