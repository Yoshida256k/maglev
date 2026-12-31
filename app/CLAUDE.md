# app/web（操作アプリ）を直すとき

ビルド不要の HTML / CSS / ES Modules。使い方は [README.md](README.md)。main に入ると GitHub Pages に自動で公開される。

画面は 2 つある。どちらかだけを読めばよい。
- **オシロの画面**：RP2040 をつないだとき（測定用の信号源）
- **走行の画面**：S3 をつないだとき（リニアモーター）

| ファイル（`web/js/`） | 役割 |
|---|---|
| `app.js`、`transport.js`、`util.js` | 共通。入口、USB（PC は Web Serial、Android は WebUSB）と Bluetooth |
| `drive.js` | 走行の画面。操作の手順、状態の問い合わせ、設定 |
| `course.js`、`field.js`、`trend.js`、`sensors.js`、`drivetext.js` | コース図と磁界、小さいグラフ、センサーの表示、状態・エラーの日本語 |
| `slip.js` | 脱調の見込み。`firmware/s3/src/cart/sim.cpp`・`src/ground/openloop.cpp` と同じ式。**片方を変えたら両方直す** |
| `autocal.js`、`identify.js`、`record.js`、`outlook.js` | 自動校正と記録。画面に触らず、`tools/bench.mjs` も使う。式は `sim.cpp`・`motion.cpp` と同じ |
| `scope.js`、`readouts.js`、`signals.js`、`measure.js`、`capture.js` | オシロの描画と測定 |
| `generators.js`、`inverter.js`、`audio.js`、`sim.js`、`menus.js`、`menudefs.js`、`state.js` | 信号源の操作、メニュー、設定の保存。`sim.js` の計算は `firmware/rp2040/src/inverter.cpp` と同じにする |

## 決まり
- 変えたら `sw.js` の `VERSION` を上げ、ファイルを足したら `FILES` にも足す（`dev.py check` が調べる）
- localStorage のキー（`fgen-ui-v1`・`fgen-inv-v1`・`fgen-drive-v1`・`fgen-bt-key`）、キャッシュ名の接頭辞 `maglev-fgen-`、`manifest.webmanifest` の `id` は変えない（利用者の設定が消える）
- S3 の状態・`FAULT`・`ERR`・パラメータを足したら、`drivetext.js` に日本語を足す
- 応答の形を変えるときは、ファームウェアとアプリを同時に直す
- 走行の画面の見た目を変えるときは、先に見本の画像をユーザーに見せる（全面的な作り直しは、一度見本で不採用になった）
- 合図（`INV BEAT`、0.1 秒ごと）は画面と同じスレッドから送る。画面を長く止める処理を書かない（0.5 秒途切れると台車が止まる）

## 確認
`python tools/dev.py check app`（約 1 分）。中身は次のとおり。1 つだけ動かすときは `node` で直接呼ぶ。
- `tools/check_drive.mjs --part usb|view|bt`：偽のボードで走行の画面を操作する。`--shots <フォルダ>` で画像を残す
- `tools/compare_app.mjs <前の web> app/web [場面,…]`：オシロの画面が main と同じ動きか。わざと変えたときは、その場面だけが違うことを確かめる
- 本物のボード：`check_drive.mjs --real`、`check_autocal.mjs`。台車は模擬走行。**母線とゲートドライバーを外していると、人に確かめてから**
- 公開の確認：`python tools/dev.py published`
