# firmware/s3 を直すとき

入口は [README.md](README.md)。必要な `docs/` を 1 つだけ読む。

- **安全の手順を崩さない**：起動時に SD = Low、有効化のときの充電（10 ms）、非常停止、振幅と電流の上限、FAULT を自動で解除しないこと。変えるときは、必ずユーザーに確認する
- **リレー・過電流保護・INA226・台車のセンサーが、つながっていなくても動く状態を保つ**（[決定 007](../../docs/decisions/007_なくても動く部品.md)）
- 地上の制御（`inverter.cpp` の `controlTask`）は 1 ms ごと、PWM の割り込みは 50 µs ごと。その中で `Serial`・フラッシュ・`malloc` を使わない。`IRAM_ATTR` を外さない
- 3 台が交わす形は `lib/protocol/protocol.h` の 1 か所で決め、変えたら `VERSION` を上げて、全部の台に書き込む
- パラメータは `src/ground/params.h` の表に 1 行足すだけでよい。日本語の説明は `app/web/js/drive/drivetext.js`
- 台車の動き方（`src/cart/sim.cpp`）と制御の式（`motion.cpp`）は、アプリの `slip.js`・`identify.js` と同じにする
- 既定値は試験用レールのもの。V と W は配線で入れ替えるので、プログラムの相の順番は変えない（[決定 010](../../docs/decisions/010_VとWのつなぎ方.md)）

## 確認
1. `python tools/dev.py check fw`：ビルド（初回は約 6 分、2 回目から約 15 秒）
2. `python tools/dev.py flash ground cart`：書き込みと版の確認。書き込み先は `ports.local.ini` の MAC から決まる
3. `python tools/dev.py check boards --no-power`：変えた所に合う確認スクリプト。**母線とゲートドライバーを外していると、人に確かめてから**

## つまずきやすい所
- 操作アプリがつながっていると、USB からの命令は拒否される。先に、人に「切断」を押してもらう
- COM ポートは 1 つのプログラムしか使えない。確認スクリプトは 1 つずつ動かす
- `FAULT RADIO` だけの不合格は、電波の状態によることがある。時間をおいてやり直す（[不具合の記録](docs/不具合の記録.md)）
- 地上の USB が応答しない場合：esptool の `chip-id` を実行すると戻る
