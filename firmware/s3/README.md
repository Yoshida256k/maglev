# firmware/s3 — ESP32-S3（地上・台車）

地上と台車の 2 台の ESP32-S3 のファームウェアです。1 つの PlatformIO プロジェクトに環境を 2 つ置いています（[decisions/002](../../docs/decisions/002_位置検出方式.md)）。今は **通信テスト用**（USB シリアルのエコーと、台車 → 地上の片道 1 kHz の無線テスト）と、**3 相 PWM の試験用** です。インバーター制御は、RP2040 版（[firmware/](../)）からここへ移植していきます。

## ボード

| 環境 | 役割 | ボード | チップ | フラッシュ | PSRAM |
|---|---|---|---|---|---|
| `ground` | 地上（インバーター・操作アプリとの接続） | Waveshare ESP32-S3-Nano | ESP32-S3R8 | 16 MB（外付け） | 8 MB（Octal、内蔵） |
| `cart` | 台車（センサー・ESP-NOW 送信） | ESP32-S3 Super Mini | ESP32-S3FH4R2 | 4 MB（内蔵） | 2 MB（Quad、内蔵） |

- どちらも汎用の `esp32-s3-devkitc-1` に、フラッシュと PSRAM を `platformio.ini` で指定しています。ピンは GPIO 番号で書きます（Nano の D0〜D13 の読み替えは使わない）
- USB はチップ内蔵の USB-Serial/JTAG を使います。書き込みとシリアルが同じポートで、2 台とも `303A:1001` として見えます

## フォルダ

| 場所 | 中身 |
|---|---|
| `src/ground/` | 地上のプログラム。`pwm3`：3 相 PWM・SD・非常停止（ハードに触る部分）、`inverter_test`：`INV` コマンド、`pwm_probe`：出力ピンの読み戻し |
| `src/cart/` | 台車のプログラム |
| `src/common/` | 両方で使うもの（起動情報の表示、シリアルのエコー） |
| `lib/protocol/protocol.h` | 2 台が ESP-NOW で交わすデータの形。**形を変えたら `VERSION` を上げる**（違う版のパケットは捨てる） |
| `scripts/ports.py` | 書き込み先の COM を MAC から探す |
| `scripts/wdt_reset.py` | 台車に書き込んだ後、ウォッチドッグでリセットして起動する（RTS でのリセットだと書き込み待ちのまま止まるため） |
| `scripts/inv_check.py` | 3 相 PWM と止まる仕組みを、チップ内部の読み戻しで確かめる |
| `scripts/serial_check.py` | 2 台のシリアルを同時に読み、エコーと無線の片道テストの結果をまとめる |

## 最初の準備（PC ごとに 1 回）

1. Windows の「長いパス」を有効にする（Arduino 3.x 以降の部品はパスが長く、260 文字を超える）。管理者の PowerShell で:
   ```
   Set-ItemProperty HKLM:\SYSTEM\CurrentControlSet\Control\FileSystem -Name LongPathsEnabled -Value 1
   ```
2. `ports.local.ini.example` をコピーして `ports.local.ini` にし、2 台の MAC を書く（Git には入れない）
3. ビルドは **PowerShell か VS Code の PlatformIO** から行う。Git Bash（MSYS）からだと、pioarduino の準備が「MSys/Mingw is not supported」で止まる
4. 初回のビルドで pioarduino（Arduino 3.x 以降）と部品をダウンロードする（数 GB、時間がかかる）

## 書き込みとモニター

```
pio run -e ground -t upload        # 地上
pio run -e cart -t upload          # 台車
pio device monitor -p COMx         # COM 番号はビルド時の "[ports] ground: MAC ... -> COMx" の表示で分かる
```

- 2 台とも `303A:1001` で見えるうえ、挿し直すと COM 番号が変わることがあります。USB のシリアル番号が MAC なので、`scripts/ports.py` が `ports.local.ini` の `custom_mac` から COM を探します。`upload_port` を書けばそちらが優先です
- 書き込みが始まらないときは、BOOT ボタンを押したまま RESET を押して（または BOOT を押したまま USB を挿して）書き込み待ちにします
- Waveshare Nano の出荷時ファームウェア（Arduino Nano ESP32 用、`2341:0070`）は、最初の書き込みで上書きされています

## 通信テスト

台車が位置・速度・時刻（今はダミー値）を 1 ms ごとに送り、地上が片道の遅れ・受信の間隔・取りこぼしを数えます。前の送信が終わっていなければその回は見送り、古い値をためません。

2 台を USB でつなぎ、モニターを閉じて実行します（`python` は `%USERPROFILE%\.platformio\penv\Scripts\python`）:

```
python scripts/serial_check.py                            # 今のチャンネルで 10 秒
python scripts/serial_check.py --secs 20 --channels 1,6,11 --quiet   # チャンネルを比べる
python scripts/serial_check.py --secs 600 --log radio.log --quiet    # 長く測る
python scripts/serial_check.py --reboot                   # 片方ずつ再起動し、つながり直すかも見る
```

- **片道の遅れ**は、10 回/秒の PING・PONG で 2 台の時計の差を求めて計算しています。行きと帰りの遅れが同じという仮定つきです
- **受信の間隔**は、停止時間（無線が途切れたら止めるまでの時間）を決めるための値です。5 / 10 / 20 / 50 ms を超えた回数を数えます
- 見送りは台車が送らなかった回数で、取りこぼし（送ったのに届かなかった）とは別です
- チャンネルは電源を入れ直すと 1 に戻ります。`ch <番号>` は 2 台の両方に送ります
- 測定結果は [decisions/002](../../docs/decisions/002_位置検出方式.md) の「先に行う試験」1

シリアルで 1 行送ると使えるもの（それ以外の行は `echo: <行>` が返る）:

| コマンド | 相手 | 内容 |
|---|---|---|
| `ch <1-13>` | 両方 | 無線のチャンネルを変える |
| `reboot` | 両方 | 再起動する |
| `reset` / `stats` | 地上 | 集計を 0 に戻す / 表示する |

## 3 相 PWM の試験（地上）

> **下の「オシロでの確認」が済むまで、ゲートドライバー・インバーター・母線をつながないこと。**

インバーター移植の最初の段階で、3 相の正弦波 PWM と SD だけを出します。キャリアは 20 kHz 固定、振幅 m は 0.3 まで、duty は 2〜98 % です。直流励磁・単相・音声・操作アプリとの接続は、まだ移植していません。

### ピン

| 信号 | GPIO | 基板の表示（配線の前に実物で確かめる） |
|---|---|---|
| U / V / W 相 IN（High = 上アーム ON） | 5 / 6 / 7 | D2 / D3 / D4 |
| SD（Low で全アーム OFF） | 8 | D5。**外付け 10 kΩ で GND へ**（リセット中・書き込み中も Low にするため） |
| 非常停止（押すと GND） | 9 | D6 |

基板の表示は、Arduino Nano ESP32 と同じ並びという前提です。まだ実物で確かめていません。

### コマンド（USB シリアル）

| コマンド | 内容 |
|---|---|
| `INV ENABLE` | 全 IN = Low で SD = High → 10 ms 充電（ブートストラップ）→ 全脚 50 % で待機 |
| `INV RUN <f> <m>` | 3 相正弦波。f は 1〜1500 Hz（100 Hz/s で変化）、m は 0〜0.3 |
| `INV STOP` / `INV DISABLE` | m を 0 まで下げて待機 / 下げてから SD = Low |
| `INV STATUS` | 状態と、PWM 割り込みの処理時間・抜け |
| `INV PROBE` | 出力ピンをチップ内部で読み戻し、周波数・振幅・位相を測る |
| `INV CRASH` | 前回のリセット前に、異常で止めたかどうか |
| `INV TEST ESTOP` / `HANG` / `PANIC` | 非常停止・プログラムの停止・異常終了をわざと起こす（後の 2 つは再起動する） |

### 止まる仕組み

| きっかけ | 動き |
|---|---|
| 非常停止 | 割り込みで SD = Low。`INV ENABLE` まで `FAULT` のまま |
| USB が抜けた、COM ポートが閉じられた | m を 0 まで下げてから SD = Low |
| `loop()` が 100 ms 止まった | PWM の割り込みが SD = Low にする。500 ms でウォッチドッグが再起動する |
| 異常終了（パニック）・再起動 | 最初に SD = Low にする |

無線が途切れたときの停止は、位置に同期した運転を作るときに入れます。
運転中はフラッシュに書き込まないこと（その間 PWM の割り込みが止まり、duty が固まる）。

### 確かめ方 1：チップ内部での読み戻し

```
python scripts/inv_check.py
```

約 1 分で、波形・割り込みの抜け・止まる仕組みを確かめます。

結果（2026-12-26、台車から毎秒約 970 回の無線を受けながら、3 回続けて全項目合格）:

| 項目 | 値 |
|---|---|
| 周波数・振幅 | 50 / 111 / 400 Hz で、指令との差は周波数 0.02 % 以内、m 0.002 以内 |
| 3 相の位相 | −120° / +120° から 0.7° 以内 |
| PWM 割り込み | 10 秒間（約 20 万回）抜けなし。処理は平均 1.9 µs・最大約 15 µs（周期は 50 µs） |
| 割り込みの遅れ | 最大約 42 µs。50 µs を超えると、その回の値の更新が 1 周期遅れる。原因は未確認（USB の表示の可能性）。位置に同期した運転を作る前に減らす |
| 非常停止 → SD = Low | 約 4〜11 µs |

ピンの先（配線、リセット中のピンの状態）は、この方法では見えません。

### 確かめ方 2：オシロでの確認（ゲートドライバーをつなぐ前に）

SD（GPIO8）と GND の間に 10 kΩ を付け、オシロの GND を基板の GND につなぎます。モニターから `INV ...` を送ります。

1. **SD が勝手に High にならないか**：SD を 1 V/div・単発トリガー（立ち上がり 1 V）にして待ち、次をしてもトリガーがかからないこと
   - USB を挿す（電源投入）
   - RESET ボタンを押す
   - `pio run -e ground -t upload` で書き込む
2. **有効化**：U と SD を同時に見て `INV ENABLE`。SD が High になってから約 10 ms、U は Low のまま。その後 20 kHz・50 % になる
3. **波形**：`INV RUN 10 0.3`。U・V・W に RC ローパス（10 kΩ + 100 nF）を付けて見る
   - 周期 100 ms の正弦波が、U → V → W の順に 120° ずつずれている
   - 電圧は約 1.16〜2.15 V（3.3 V × (0.5 ± 0.15)）
4. **止まるか**：`INV RUN 100 0.3` で運転しながら、SD が Low になることを見る
   - GPIO9 を GND に落とす（すぐ Low。戻しても `INV ENABLE` まで Low のまま）
   - モニターを閉じる、USB を抜く（抜くと電源も切れる）
   - `INV TEST HANG`（約 0.1 秒で Low になり、再起動の間も Low のまま）
