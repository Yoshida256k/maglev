# firmware/s3 — ESP32-S3（地上・台車）

地上と台車の 2 台の ESP32-S3 のファームウェアです。1 つの PlatformIO プロジェクトに環境を 2 つ置いています（[decisions/002](../../docs/decisions/002_位置検出方式.md)）。今は **通信テスト用**（USB シリアルのエコーと、台車 → 地上の片道 1 kHz の無線テスト）です。インバーター制御は、RP2040 版（[firmware/](../)）からここへ移植していきます。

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
| `src/ground/` | 地上のプログラム |
| `src/cart/` | 台車のプログラム |
| `src/common/` | 両方で使うもの（起動情報の表示、シリアルのエコー） |
| `lib/protocol/protocol.h` | 2 台が ESP-NOW で交わすデータの形。**形を変えたら `VERSION` を上げる**（違う版のパケットは捨てる） |
| `scripts/ports.py` | 書き込み先の COM を MAC から探す |
| `scripts/wdt_reset.py` | 台車に書き込んだ後、ウォッチドッグでリセットして起動する（RTS でのリセットだと書き込み待ちのまま止まるため） |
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
