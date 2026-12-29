# cad

CadQuery で作ったコースと台車のモデルです。図（PNG）と STEP はスクリプトから作ります。駆動方式は第二案（床下駆動）に決めました（[decisions/001](../docs/decisions/001_駆動方式.md)）。

## どれを見ればよいか

| フォルダ | 内容 | 今の状態 |
|---|---|---|
| **[`test_rail/`](test_rail/README.md)** | 最初の試験で使うレール（メンバーの CAD、687 mm）と、テスト用の台車 | **今、作っているもの**。印刷の依頼書もここ |
| `plan2_floor_drive/` | 本番の設計：円周 3.0 m のコース、台車、基板一式 | 試験の結果を見て直す |
| `common/` | 形状・描画・基板・日本語フォントの、共通の部品 | 上の 2 つが使う |
| [`archive/`](archive/README.md) | 第一案（側面駆動）と、比較資料を作ったもの | 使わない（記録） |

![最初の試験用レール](test_rail/images/t_overall.png)

どのフォルダも、図は `images/` に入っています。スクリプトの名前は共通です。

| ファイル | 内容 |
|---|---|
| `*_model.py`、`disc_cart.py` | モデル。実行すると STEP（や STL）を書き出す |
| `render_views.py` | 3D の図を描く。図の名前を並べると、その図だけを描く |
| `section_view.py` | 台車の位置の断面図を描く（第二案） |
| `check_clearance.py` | 台車と固定部品の干渉とすき間を確認する。第二案の直線のレールは `check_clearance_straight.py` |

## 本番の設計（第二案）の図

| 図 | 内容 |
|---|---|
| [f_overall.png](plan2_floor_drive/images/f_overall.png) | コース全体 |
| [f_overall_inside.png](plan2_floor_drive/images/f_overall_inside.png) | 床カバーを透かして、コイルと磁石を見たところ |
| [f_cart_3q.png](plan2_floor_drive/images/f_cart_3q.png)、[f_eye_level.png](plan2_floor_drive/images/f_eye_level.png) | 台車 |
| [f_section.png](plan2_floor_drive/images/f_section.png) | 断面 |
| [e_cart_inside.png](plan2_floor_drive/images/e_cart_inside.png) | 台車のボディを外したところ |
| [f_system.png](plan2_floor_drive/images/f_system.png) | 円のコースと基板一式 |
| [s_overall.png](plan2_floor_drive/images/s_overall.png)、[e_boards.png](plan2_floor_drive/images/e_boards.png) | 本番の寸法で作った直線のレール（600 mm・2 区間）と基板一式。最初の試験では使わないが、基板の並べ方の参考にする |
| [s_cart_stopper.png](plan2_floor_drive/images/s_cart_stopper.png) | 直線のレールの端のストッパー |

![円のコースと基板一式](plan2_floor_drive/images/f_system.png)

- **基板・電源の大きさと配置は仮**です。実物がまだないので、市販品のおおよその大きさで描いています。つなぎ方は[回路全体の回路図](../circuit/system/README.md)に合わせてあります
- 直線のレールは `maglev_straight_model.py`。断面・台車・コイルは円の `maglev_floor_drive_model.py` をそのまま使うので、寸法は円のほうを直します
- 直線のレールのストッパーは、コイルの列の端から 25 mm 外に置いています。台車は駆動磁石の端より約 33 mm ずつ前後に長く（全長 約 254 mm）、先頭が 570 mm の所で止めると、ストッパーまで約 22 mm 残ります
- 位置検出は、前の仮の方式（センサー 2 個、N・S 交互の磁石）のままです。[決定 009](../docs/decisions/009_台車のホールセンサー.md) の方式（センサー 6 個、同じ向きの磁石）には、まだ直していません

## 共通の部品（`common/`）

- `shapes.py`・`render.py`：形状の関数と、3D の図を描く関数（コピーを置かず、ここを直す）。`shapes.py` の `CircleTrack`・`StraightTrack` は、同じ部品の並べ方で円と直線の両方を作るためのもの
- `electronics.py`：基板・電源・配線の形。`clearance.py`：干渉の確認
- `jp_font.py`：図に使う日本語フォントを OS に合わせて選ぶ（Linux：Noto / IPA、Windows：BIZ UD ゴシック・Noto Sans JP・メイリオ）

## STEP・STL の置き場所

大きいので Git に入れず、GitHub の Releases に置きます。

| 版 | 内容 |
|---|---|
| [cad-disc-cart-2026-12-29](https://github.com/Yoshida256k/maglev/releases/tag/cad-disc-cart-2026-12-29) | テスト用の台車の印刷用データ。センサーの台を、49E を直接はめる形に変えたもの |
| [cad-disc-cart-2026-12-28](https://github.com/Yoshida256k/maglev/releases/tag/cad-disc-cart-2026-12-28) | 前の版。センサーの台だけが違う（ユニバーサル基板を留める形） |
| [cad-test-rail-2026-12-27](https://github.com/Yoshida256k/maglev/releases/tag/cad-test-rail-2026-12-27) | 最初の試験用レール、メンバーの部品、角形の磁石の台車 |
| [cad-2026-10-26](https://github.com/Yoshida256k/maglev/releases/tag/cad-2026-10-26) | 第一案・第二案と、車輪で走る版。第二案は、その後の変更が入っていない古い版 |

## 図と STEP を作り直す方法

リポジトリ直下で一度だけ準備します。Windows では先に「Microsoft Visual C++ 再頒布可能パッケージ（x64）」が必要です（`winget install Microsoft.VCRedist.2015+.x64`。ないと cadquery の読み込みで `MSVCP140.dll` が見つからないエラーになる）。

```
python -m venv .venv
.venv\Scripts\python -m pip install -r cad/requirements.txt
```

本番の設計（第二案）は次のとおりです。最初の試験用レールは [test_rail/README.md](test_rail/README.md) にあります。

```
cd cad/plan2_floor_drive
..\..\.venv\Scripts\python maglev_floor_drive_model.py    # → maglev_floor_drive.step
..\..\.venv\Scripts\python render_views.py                # → images/ の f_*.png・s_*.png・e_*.png
..\..\.venv\Scripts\python section_view.py                # → images/f_section.png
..\..\.venv\Scripts\python check_clearance.py             # 干渉チェック
..\..\.venv\Scripts\python maglev_straight_model.py       # 直線のレール → maglev_straight.step
..\..\.venv\Scripts\python check_clearance_straight.py    # 直線のレールの干渉チェック
```

`render_views.py` は VTK の画面外描画を使います。1 枚に数秒〜数十秒かかります。
