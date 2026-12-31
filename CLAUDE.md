# maglev（エージェント向けの案内）

浮上式の卓上リニアモーターカー「浮いてるミニ四駆」（高専のプレ卒業研究）。設計資料・ファームウェア・操作アプリ・CAD・回路図を 1 つのリポジトリで管理する。主にエージェントが開発し、チームの人も見る。

## 地図
| 場所 | 中身 | 最初に読むもの |
|---|---|---|
| `docs/` | 設計・決定・手順・材料 | **`docs/設計.md`**（今の設計の全部。約 4,000 トークン）。理由は `docs/decisions/` の該当の 1 件 |
| `firmware/s3/` | ESP32-S3：地上 `ground`・台車 `cart`・通信用 `bridge` | `firmware/s3/README.md` から、必要な `docs/` を 1 つ |
| `firmware/rp2040/` | 測定用のファンクションジェネレータ | その `README.md`、直すなら `内部仕様.md` |
| `app/web/` | 操作アプリ（PWA。GitHub Pages で公開） | `app/CLAUDE.md` |
| `cad/test_rail/` | 今作っている試験用レールと台車 | `cad/test_rail/README.md` |
| `cad/plan2_floor_drive/` | 本番の円のコース（仮の寸法） | `cad/README.md` |
| `circuit/system/` | 回路図 | `circuit/system/README.md` |
| `tools/`・`runs/` | 確認と実機の試験の道具、試験の記録 | 下の表、`docs/実機試験の進め方_AI向け.md` |

各フォルダの `CLAUDE.md` に、そこだけの決まりがある。関係する文書だけを読む。消した古い資料は、タグ `before-cleanup-2026-12-31` にある。

## 道具（リポジトリの直下で）
| 命令 | 内容 |
|---|---|
| `python tools/dev.py check` | 変えたファイルに要る確認を選んで動かす。**報告の前に必ず行う** |
| `python tools/dev.py ship "題名" --body-file <文>` | 合格した中身だけを PR にし、手元でマージする |
| `python tools/dev.py flash ground cart bridge` | S3 に書き込み、動いている版まで確かめる |
| `python tools/dev.py boards` | 3 台の今の状態 |
| `python tools/dev.py doctor` | 動かないときに、足りないものを調べる |

## 必ず守ること
- **実機**（母線かゲートドライバーをつないだ状態）は、人がそばにいて、非常停止を押して戻してもらったときだけ動かす。この確認を代わりに起こさない。`check boards --no-power` は、つながっていないことを人に確かめたときだけ
- 安全の条件（`docs/設計.md` 7 章）と、振幅 0.3・電流 2.5 A の上限を変えるときは、必ずユーザーに確認する
- 資料とコードが食い違ったら、どちらかに合わせず、ユーザーに伝える
- 使っている人の接続（アプリ・Bluetooth）を勝手に切らない
- 図（PNG・PDF）と STEP・STL は、スクリプトを直して作り直す。STEP・STL は Git に入れず、Releases に置く
- Release・リポジトリの作成と設定の変更は、先にユーザーに確認する。`gh pr merge` は使わない（メールアドレスが公開される）

## 文書とコミット
- 日本語で書く。技術資料は、見出しを名詞にし、「使用する・接続する・確認する」で言い切る。話し言葉と、文の代わりの「→」は使わない。動作は「〜した場合：〜する」と書く。数値・条件・理由を省かない
- コイルをリレーで避けることは「バイパス」（アプリと S3 の表示は「飛ばす」）、分けたコイルの 1 組は「まとまり」、CAD を作った人は「メンバー」と書く
- 新しい決定は `docs/decisions/NNN_題名.md` に 1 件ずつ（状態・理由・採らなかった案）書き、`docs/設計.md` も直す
- 作業はブランチで行う。コミットの作者は `Yoshida256k <205944595+Yoshida256k@users.noreply.github.com>`
