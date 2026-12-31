# cad を直すとき

今作っているのは `test_rail/`（[README](test_rail/README.md)）。`plan2_floor_drive/` は本番の設計で、寸法は仮。どれも `.venv` の Python（CadQuery）で動かす。

- 図（`images/`）・STEP・STL は、スクリプトを直して作り直す。`python render_views.py <図の名前>` で、その図だけを描ける。描いたら画像を開いて目で見る
- 共通の形と描画は `common/`（`shapes.py`・`render.py`・`electronics.py`・`clearance.py`）を使い、コピーを作らない。日本語フォントは `common/jp_font.py` から取る
- メンバーの STEP（`test_rail/parts/`）の形は変えない。Git に入れず、Releases の `cad-test-rail-2026-12-27` から取る
- 印刷する部品は `disc_cart.py` が `out/disc_cart/` に書き出す。形を変えたら [印刷の依頼](test_rail/印刷の依頼.md) と図も直し、新しい Release を作るかをユーザーに確かめる
- 力の計算は `test_rail/forces.py`。台車の重さや磁石を変えたら、アプリの `app/web/js/drive/slip.js` と `firmware/s3/src/cart/sim.cpp` の値も合わせる
- 確認は `python tools/dev.py check cad`（約 1 分）
