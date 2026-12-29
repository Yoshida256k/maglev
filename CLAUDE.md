# maglev（AI 向けの案内）

高専のプレ卒業研究で作る、浮上式の卓上リニアモーターカー「浮いてるミニ四駆」。設計資料・ファームウェア・操作アプリを 1 つのリポジトリで管理している。主に AI が開発し、チームの人も見る（今後編集する人も出る）。

## 作業ごとに読むもの
最初から全部は読まない。関係する行だけ読む。`docs/archive/` と `cad/archive/` は古い資料なので、頼まれたとき以外は読まなくてよい。

| 作業 | 読むもの | 確認方法 |
|---|---|---|
| ファームウェア（`firmware/`、PlatformIO・arduino-pico） | `firmware/README.md`（配線・コマンド）、コードを直すなら `firmware/内部仕様.md` | `firmware/` で `pio run`（Windows では `%USERPROFILE%\.platformio\penv\Scripts\pio.exe`） |
| ESP32-S3 のファームウェア（`firmware/s3/`、地上 `ground`・台車 `cart`・通信用 `bridge`、pioarduino） | `firmware/s3/README.md` | **PowerShell から** `firmware/s3` で `pio run`（Git Bash からは pioarduino の準備が失敗する）。書き込み先は `ports.local.ini` の MAC から自動で決まる |
| 要求仕様の機能を足す | `docs/実装状況.md`、`docs/要求仕様_ファーム.md` の該当する節 | 同上 |
| 操作アプリ（`app/web/`。GitHub Pages で公開） | `app/README.md` の「コードの構成」と、該当する `js/` のファイル | `python app/pc/launch_web.py --no-browser` → http://127.0.0.1:8765/ 、`tools/compare_app.mjs`（オシロの画面の変更前後の比較）、`tools/check_drive.mjs`（S3 用の走行の画面の操作） |
| CAD・図（`cad/`、CadQuery） | `cad/README.md` | `.venv` の Python で `cad/plan2_floor_drive/` の `check_clearance.py`（直線のレールは `check_clearance_straight.py`） |
| 最初の試験用レール（`cad/test_rail/`、メンバーの CAD ＋台車。テスト用の台車は `disc_cart.py`） | `cad/test_rail/README.md`、`docs/decisions/008_最初の試験用レール.md`・`011_テストは手持ちの丸磁石で走らせる.md` | `.venv` の Python で `check_clearance.py` と `forces.py`（メンバーの STEP が `parts/` に要る。Git にはなく、Releases の `cad-test-rail-2026-12-27` にある。取り方は README） |
| 回路図（`circuit/`、circuitikz） | `circuit/system/README.md` | `.venv` の Python で `circuit/build.py`（印刷用の A4・5 ページも作り直される）。PNG を目で見て、ピンを `firmware/s3` の定義と突き合わせる |
| 実機の試験（電気を入れる順番・合格の目安） | `docs/休み明けの手順書.md` | 命令とピンを `firmware/s3` と突き合わせる |
| **実機の試験・記録の分析・30 km/h の検討**（`tools/bench.mjs`、`runs/`） | `docs/実機試験の進め方_AI向け.md`（**動かす前に必ず**）、`docs/30km毎時への道.md` | `node tools/bench.mjs calibrate --sim --dry`。実機は、人がそばにいて、非常停止を押して戻してもらったときだけ |
| 寸法・コイル・電源・部品 | `docs/要求仕様_ハード.md`、`docs/材料表.md` | – |

## 正しい資料の順番
1. `docs/decisions/` で「決定」になっているもの
2. `docs/要求仕様*.md`（【要確定】の値は未決定。コードではパラメータにする）
3. `docs/実装状況.md`・`firmware/内部仕様.md`（今の実装がどうなっているか）

資料とコードが食い違ったら、勝手にどちらかに合わせず、ユーザーに伝える。

## 決まっていること・未定のこと
- 駆動方式は **第二案（床下駆動）**（2026-12-28 決定、`docs/decisions/001_駆動方式.md`）。**要求仕様の寸法はまだ第一案のもの**で、レールの試験の後に直す（直す所の一覧は 001）。第一案は `cad/archive/` にしまった
- 位置検出は **台車側のアナログホール 6 個（`docs/decisions/009_台車のホールセンサー.md`）＋IMU＋ESP-NOW**、マイコンは **地上・台車とも ESP32-S3**（`docs/decisions/002_位置検出方式.md`）。タブレットとは、通信用の S3 をもう 1 台置いて Bluetooth でつなぐ方針（`docs/decisions/004_タブレットとの無線接続.md`）。最初の試験は直線のレール（`docs/decisions/005_最初の試験は直線レール.md`。円との切り替えは設定 `COURSE`）。**使うのはメンバーの CAD で作ったレール**（`docs/decisions/008_最初の試験用レール.md`。磁極の間隔 57 mm・687 mm・コイル 9 個で、本番の寸法と違う。S3 のプログラムの既定値はこのレールのもの）。テストの台車は、推進用も手持ちの丸磁石で作る（`docs/decisions/011_テストは手持ちの丸磁石で走らせる.md`。シャーシはこちらで設計し、印刷は人に頼む）。要求仕様 3 章に残る `HALL_*`・`TEACH`・74HC165 は旧方式のもの
- 台車の IMU は **MPU6050 を前提**にプログラムを作ってある（正確さを測ってから正式に決める）。円のコースだけで使い、直線では位置に使わない
- コイルは U V W の順に並べ、インバーターとの間で **V と W の線を入れ替えて**つなぐ（`docs/decisions/010_VとWのつなぎ方.md`。プログラムの位相は変えない）
- 円のコースのコイル（70 回巻き・60 個）は**相ごとに全部直列**にし、1 周を 5 つに分けて、台車のいない所を**リレーで飛ばす**（`docs/decisions/013_円のコースは全部直列.md`、回路図 6 枚目）。リレーなしでも動く。地上のプログラムも対応済み（`RELAY` = 1。同時に飛ばすのは 3 つまで。リレーが足りなければ 4 つに分ける）。モジュールが届いたら `docs/リレーの確かめ方.md`。要求仕様の「区間」「並列」の記述は古い
- 直流電源は **スライダック＋絶縁トランス**（`docs/decisions/006_直流電源.md`）
- 母線の電流・電圧・電力は **INA226 ＋ 外付けのシャント（当面は手持ちの 50 A / 75 mV、購入後に 20 A）**で測る（`docs/decisions/014_母線の電流と電圧の測定.md`）。シャントは設定 `SHUNT_A` で選ぶ。監視用で、過電流保護の代わりにはしない。実物では通信だけ確認済み（値は未確認）
- **区間リレー・電流検出・台車のセンサーは後回し**。なくても動く状態を保つ（`docs/decisions/007_なくても動く部品.md`）。非常停止・SD の 10 kΩ・ヒューズ・ストッパーは省かない
- `firmware/` 直下は今の RP2040 版。S3 版は `firmware/s3/`（地上：Waveshare ESP32-S3-Nano、台車・通信用：ESP32-S3 Super Mini）。2 台が交わすデータの形は `firmware/s3/lib/protocol/protocol.h` の 1 か所で決め、変えたら `VERSION` を上げる
- 新しく決めたことは `docs/decisions/NNN_題名.md` に 1 件 1 ファイルで書く（状態・理由・採らなかった案）

## 守ること
- ファームウェアの安全手順（起動時 SD=Low、プリチャージ、非常停止、振幅上限）を崩す変更は、必ずユーザーに確認する
- `app/web/` を変えたら `app/web/sw.js` の `VERSION` を上げ、ファイルを足したら `FILES` にも足す。localStorage のキーとキャッシュ名の接頭辞（`fgen-`、`maglev-fgen-`）は変えない
- 図（PNG。`cad/` では各フォルダの `images/`）・STEP はスクリプトで作るもの。手で直さず、生成スクリプトを直して作り直す
- STEP（`*.step`）は Git に入れない（`.gitignore` 済み）。決まった版は GitHub の Releases に置く
- 共通の形状・描画の関数は `cad/common/`（`shapes.py`、`render.py`）を使う。コピーを作らない
- 日本語フォントは `cad/common/jp_font.py` から取る。パスを直接書かない
- 変更したら上の表の確認方法で確かめてから報告する。変えた内容に合わせて README などの文書も直す

## 文書の書き方
回路図の説明文・決定・手順書などは、技術資料として書く（チャットの返答の口調を持ち込まない）。例：`circuit/system/system_circuit.tex` の 8 枚目。
- 見出しは名詞で書く（「部品の選定」「TVS では防げない危険」）。「いちばん効くのは」「本当に危ないのは」「気をつける所」のような話し言葉は使わない
- 文は「使用する・取り付ける・接続する・設定する・確認する」で言い切り、主語と条件を省かない。動作と結果は「〜した場合：〜する」の形で書く。文の代わりに「→」を使わない
- 数値・条件・理由は省かない。易しい語でよいが、「くっつく」「断る」「止める電流」ではなく「溶着する」「拒否する」「遮断電流」のように、意味が 1 つに決まる語を使う
- 用語をそろえる：コイルをリレーで避けて電流を流すことは「バイパス」（操作アプリと `firmware/s3` の表示は「飛ばす」のまま）、分けた 1 組のコイルは「まとまり」

## 進め方
- 作業はブランチで行い、Pull Request で `main` に入れる。push・PR 作成・マージ・Release の作成は、実行前にユーザーの確認を取る
- コミットの作者は `Yoshida256k <205944595+Yoshida256k@users.noreply.github.com>`
- 文書は日本語。フォルダ名は英語、文書のファイル名は日本語でよい
