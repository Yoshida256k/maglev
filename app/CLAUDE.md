# app/web（操作アプリ）を直すとき

ビルド不要の HTML / CSS / ES Modules。使い方は [README.md](README.md)。main に入ると GitHub Pages に自動で公開される。

画面は 2 つある。どちらかのフォルダだけを読めばよい（`web/js/`）。

**共通**：`app.js`（入口、受信の振り分け）、`transport.js`（USB は、PC が Web Serial、Android が WebUSB。Bluetooth）、`util.js`。見た目は `style.css`

**`drive/`：走行の画面**（S3 をつないだとき。見た目は `drive.css`）

| ファイル | 役割 |
|---|---|
| `drive.js` | 操作の手順、受信、状態の判断、表示の更新 |
| `markup.js` | 画面の HTML |
| `params.js` | 設定の一覧と入力、シャントの範囲と合わせ込み |
| `autoview.js` | 自動校正の表示、記録をファイルにする |
| `drivetext.js` | 状態・異常・エラー・パラメータの日本語 |
| `course.js`、`field.js`、`trend.js`、`sensors.js` | コース図、磁界、小さいグラフ、センサーの表示 |
| `slip.js` | 脱調の見込み。`firmware/s3/src/cart/sim.cpp`・`src/ground/openloop.cpp` と同じ式。**片方を変えたら両方直す** |
| `autocal.js`、`identify.js`、`record.js`、`outlook.js` | 自動校正と記録の計算。画面に触らず、`tools/bench.mjs` も使う。式は `sim.cpp`・`motion.cpp` と同じ |

**`scope/`：オシロの画面**（RP2040 をつないだとき。測定用の信号源）

| ファイル | 役割 |
|---|---|
| `scope.js`、`readouts.js` | 波形の描画、数値の表示 |
| `signals.js`、`measure.js`、`capture.js` | 信号の数式、自動測定と FFT、1 画面分の計算（この順に使う） |
| `generators.js`、`inverter.js`、`audio.js` | 信号源とインバーターの操作、音声の送信 |
| `sim.js` | ボードと同じ計算。`firmware/rp2040/src/inverter.cpp` と同じ値にする |
| `menus.js`、`menudefs.js`、`state.js` | メニュー、設定の保存 |

## 決まり
- 変えたら `sw.js` の `VERSION` を上げ、ファイルを足したら `FILES` にも足す（`dev.py check` が調べる）
- localStorage のキー（`fgen-ui-v1`・`fgen-inv-v1`・`fgen-drive-v1`・`fgen-bt-key`）、キャッシュ名の接頭辞 `maglev-fgen-`、`manifest.webmanifest` の `id` は変えない（利用者の設定が消える）
- S3 の状態・`FAULT`・`ERR`・パラメータを足したら、`drivetext.js` に日本語を足す
- 応答の形を変えるときは、ファームウェアとアプリを同時に直す
- 走行の画面の見た目を変えるときは、先に見本の画像をユーザーに見せる（全面的な作り直しは、一度見本で不採用になった）
- 合図（`INV BEAT`、0.1 秒ごと）は画面と同じスレッドから送る。画面を長く止める処理を書かない（0.5 秒途切れると台車が止まる）

## 確認
`python tools/dev.py check app`（約 1 分）。中身は次のとおり。1 つだけ動かすときは `node` で直接呼ぶ。
- `tools/check_drive.mjs --part usb|view|bt`：偽のボード（`tools/fakes/`）で走行の画面を操作する。`--shots <フォルダ>` で画像を残す
- `tools/compare_app.mjs <前の web> app/web [場面,…]`：オシロの画面が main と同じ動きか。わざと変えたときは、その場面だけが違うことを確かめる
- 本物のボード：`check_drive.mjs --real`、`check_autocal.mjs`。台車は模擬走行。**母線とゲートドライバーを外していると、人に確かめてから**
- 公開の確認：`python tools/dev.py published`
