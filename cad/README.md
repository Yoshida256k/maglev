# cad

CadQuery で作ったコースと台車のモデルです。図（PNG）と STEP はスクリプトから作ります。

| ファイル | 内容 |
|---|---|
| `*_model.py` | CadQuery のモデル。実行すると STEP を書き出す |
| `render_views.py` | 3D の図（PNG）を描く |
| `section_view.py` | 台車位置の断面図（PNG）を描く |
| `check_clearance.py` | 台車と固定部品の干渉と隙間を確認する |

- フォルダ: `plan1_side_drive/`（第一案：側面駆動）、`plan2_floor_drive/`（第二案：床下駆動）、`comparison/`（比較 PDF の生成と切り抜き済みの図）
- `common/shapes.py`・`common/render.py`: 両案で共通の形状の関数と、3D の図を描く関数（各案にコピーを置かず、ここを直す）
- `common/jp_font.py`: 図に使う日本語フォントを OS に合わせて選ぶ（Linux: Noto / IPA、Windows: BIZ UD ゴシック・Noto Sans JP・メイリオ）
- 第一案の断面図 `m_section.png` は、コイル枠を透明にした最新版
- STEP ファイル（`*.step`）は大きいので Git に入れない。作り直したものは GitHub の Releases に置く（最新: [cad-2026-10-26](https://github.com/Yoshida256k/maglev/releases/tag/cad-2026-10-26)）
- 最初の案（車輪で走る版、不採用）は削除した。STEP は上の Releases に、スクリプトと図は [コミット 00f2db5 の `cad/old_wheeled/`](https://github.com/Yoshida256k/maglev/tree/00f2db5/cad/old_wheeled) にある

## 図と STEP を作り直す方法

リポジトリ直下で一度だけ準備します。Windows では先に「Microsoft Visual C++ 再頒布可能パッケージ（x64）」が必要です（`winget install Microsoft.VCRedist.2015+.x64`。ないと cadquery の読み込みで `MSVCP140.dll` が見つからないエラーになる）。

```
python -m venv .venv
.venv\Scripts\python -m pip install -r cad/requirements.txt
```

第二案の例（第一案は `plan1_side_drive/` で同じように動かす。モデルは `maglev_course_model.py`）:

```
cd cad/plan2_floor_drive
..\..\.venv\Scripts\python maglev_floor_drive_model.py    # → maglev_floor_drive.step
..\..\.venv\Scripts\python render_views.py                # → f_*.png（スクリプトのフォルダに出力）
..\..\.venv\Scripts\python section_view.py                # → f_section.png
..\..\.venv\Scripts\python check_clearance.py             # 干渉チェック
```

比較 PDF は `cad/comparison/build_pdf.py` で `docs/` に書き出します（図は `comparison/images/` の切り抜き済みのもの）。

`render_views.py` は VTK の画面外描画を使います。1 枚の描画に数十秒かかります。
