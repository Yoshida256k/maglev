# maglev（AI 向けの案内）

高専のプレ卒業研究で作る、浮上式の卓上リニアモーターカー「浮いてるミニ四駆」。設計資料・ファームウェア・操作アプリを 1 つのリポジトリで管理している。主に AI が開発し、チームの人も見る（今後編集する人も出る）。

## どこに何があるか
| フォルダ | 中身 | 確認方法 |
|---|---|---|
| `docs/` | 要求仕様・現行仕様・材料表・比較資料、`decisions/`（決めたことの記録） | – |
| `firmware/` | YD-RP2040 のファームウェア（PlatformIO, arduino-pico） | `firmware/` で `pio run`（Windows では `%USERPROFILE%\.platformio\penv\Scripts\pio.exe`） |
| `app/` | 操作アプリ（PWA `web/`、PC 起動用 `pc/`）。`app/web` が GitHub Pages で公開される | `python app/pc/launch_web.py --no-browser` → http://127.0.0.1:8765/ |
| `cad/` | CadQuery モデルと図。`common/` に共通の関数とフォント選択 | `.venv` の Python で `check_clearance.py` |
| `circuit/` | 回路図（circuitikz） | – |
| `tools/` | 確認用スクリプト | – |

## 正しい資料の順番
1. `docs/decisions/` で「決定」になっているもの
2. `docs/要求仕様.md`（【要確定】の値は未決定。コードではパラメータにする）
3. `docs/ソフト現行仕様.md`（今の実装がどうなっているか）

資料とコードが食い違ったら、勝手にどちらかに合わせず、ユーザーに伝える。

## 決まっていること・未定のこと
- 駆動方式（第一案 / 第二案）は **未定**（`docs/decisions/001_駆動方式.md`）。片方だけを前提にした変更をするときは、そう伝える
- 位置検出は **台車側のアナログホール＋IMU＋ESP-NOW**、マイコンは **地上・台車とも ESP32-S3**（`docs/decisions/002_位置検出方式.md`）。要求仕様の 2.6 節・3.4 節は旧方式のまま残っているので、位置検出はそちらでなく 002 に従う
- `firmware/` は今の RP2040 版。S3 への移植は、別フォルダ（例：`firmware/inverter-s3/`）に作る予定
- 新しく決めたことは `docs/decisions/NNN_題名.md` に 1 件 1 ファイルで書く（状態・理由・採らなかった案）

## 守ること
- 図（PNG）・STEP・比較 PDF はスクリプトで作るもの。手で直さず、生成スクリプトを直して作り直す
- STEP（`*.step`）は Git に入れない（`.gitignore` 済み）。決まった版は GitHub の Releases に置く
- 第二案は `cad/common/maglev_course_model.py` の関数を使う。コピーを作らない
- 日本語フォントは `cad/common/jp_font.py` から取る。パスを直接書かない
- `app/web/` を変えたら `app/web/sw.js` の `VERSION` を上げる。localStorage のキーとキャッシュ名の接頭辞（`fgen-`、`maglev-fgen-`）は変えない
- ファームウェアの安全手順（起動時 SD=Low、プリチャージ、非常停止、振幅上限）を崩す変更は、必ずユーザーに確認する
- 変更したら上の表の確認方法で確かめてから報告する

## 進め方
- 作業はブランチで行い、Pull Request で `main` に入れる。push・PR 作成・マージ・Release の作成は、実行前にユーザーの確認を取る
- コミットの作者は `Yoshida256k <205944595+Yoshida256k@users.noreply.github.com>`
- 文書は日本語。フォルダ名は英語、文書のファイル名は日本語でよい
