# cad

CadQuery で作ったコースと台車のモデルです。図（PNG）と STEP はスクリプトから作ります。

| ファイル | 内容 |
|---|---|
| `*_model.py` | CadQuery のモデル。実行すると STEP を書き出す |
| `render_views.py` | 3D の図（PNG）を描く。第二案は、図の名前を並べるとその図だけを描く |
| `section_view.py` | 台車位置の断面図（PNG）を描く |
| `check_clearance.py` | 台車と固定部品の干渉と隙間を確認する |
| `check_clearance_straight.py` | 同じことを直線のレールで確認する（第二案だけ） |

## 基板と電源を置いた図

| 図 | 内容 |
|---|---|
| [t_overall.png](test_rail/t_overall.png) | **最初の試験で使うレール**（メンバーの CAD、687 mm）と台車。くわしくは [test_rail](test_rail/README.md) |
| [s_overall.png](plan2_floor_drive/s_overall.png) | 本番の寸法で作った直線のレール（600 mm・2 区間）と基板一式。最初の試験では使わないが、基板の並べ方の参考にする |
| [f_system.png](plan2_floor_drive/f_system.png) | 円のコースと基板一式 |
| [e_boards.png](plan2_floor_drive/e_boards.png) | 基板の拡大 |
| [e_cart_inside.png](plan2_floor_drive/e_cart_inside.png) | 台車のボディを外したところ |
| [s_cart_stopper.png](plan2_floor_drive/s_cart_stopper.png) | 直線のレールの端のストッパー |

![直線のレールと基板一式](plan2_floor_drive/s_overall.png)

- **基板・電源の大きさと配置は仮**です。実物がまだないので、市販品のおおよその大きさで描いています。つなぎ方は[回路全体の回路図](../circuit/system/README.md)に合わせてあります
- 駆動方式は未定（[decisions/001](../docs/decisions/001_駆動方式.md)）で、直線のレールと基板は第二案だけに作ってあります。基板の形は `common/electronics.py` にあるので、第一案にも置けます
- 直線のレールのストッパーは、コイルの列の端から 25 mm 外に置いています。台車は駆動磁石の端より約 33 mm ずつ前後に長く（全長 約 254 mm）、先頭が 570 mm の所で止めると、ストッパーまで約 22 mm 残ります

## フォルダ

- `test_rail/`：最初の試験用レール。メンバーの STEP を読んで、台車のシャーシとストッパーを足す（[decisions/008](../docs/decisions/008_最初の試験用レール.md)）
- フォルダ: `plan1_side_drive/`（第一案：側面駆動）、`plan2_floor_drive/`（第二案：床下駆動）、`comparison/`（比較 PDF の生成と切り抜き済みの図）
- `common/shapes.py`・`common/render.py`: 両案で共通の形状の関数と、3D の図を描く関数（各案にコピーを置かず、ここを直す）。`shapes.py` の `CircleTrack`・`StraightTrack` は、同じ部品の並べ方で円と直線の両方を作るためのもの
- `common/electronics.py`: 基板・電源・配線の形。`common/clearance.py`: 干渉の確認
- 第二案の直線のレールは `maglev_straight_model.py`。断面・台車・コイルは円の `maglev_floor_drive_model.py` をそのまま使うので、寸法は円のほうを直す
- 位置検出は、第二案では今の方式（コース側のマーカー磁石と台車のアナログホール、[decisions/002](../docs/decisions/002_位置検出方式.md)）に直した。**第一案のモデルと比較 PDF には、使わないことにした旧方式のホール IC 列が残っている**
- `common/jp_font.py`: 図に使う日本語フォントを OS に合わせて選ぶ（Linux: Noto / IPA、Windows: BIZ UD ゴシック・Noto Sans JP・メイリオ）
- 第一案の断面図 `m_section.png` は、コイル枠を透明にした最新版
- STEP ファイル（`*.step`）は大きいので Git に入れない。作り直したものは GitHub の Releases に置く。最初の試験用レールは [cad-test-rail-2026-12-27](https://github.com/Yoshida256k/maglev/releases/tag/cad-test-rail-2026-12-27)、テスト用の台車の印刷用データは [cad-disc-cart-2026-12-28](https://github.com/Yoshida256k/maglev/releases/tag/cad-disc-cart-2026-12-28)、第一案・第二案は [cad-2026-10-26](https://github.com/Yoshida256k/maglev/releases/tag/cad-2026-10-26)（第二案は、その後の変更がまだ入っていない古い版）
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
..\..\.venv\Scripts\python maglev_straight_model.py       # 直線のレール → maglev_straight.step
..\..\.venv\Scripts\python check_clearance_straight.py    # 直線のレールの干渉チェック
```

比較 PDF は `cad/comparison/build_pdf.py` で `docs/` に書き出します（図は `comparison/images/` の切り抜き済みのもの）。

`render_views.py` は VTK の画面外描画を使います。1 枚に数秒〜数十秒かかります。
