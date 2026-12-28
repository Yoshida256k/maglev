# maglev
高専のプレ卒業研究で製作する、卓上リニアモーターカーの設計資料・ファームウェア・操作アプリです。

## 浮上式卓上リニアモーターカー「浮いてるミニ四駆」

- 円周 3.0 m の円形コースを、車輪のない台車が走ります。台車は床の磁石との同極反発で約 6 mm 浮きます
- 駆動方式は地上一次側のリニア同期モーター（LSM）です。コイル 60 個を相ごとに直列につなぎ、IGBT インバーター 1 台で動かします。台車のいない所のコイルは、リレーで飛ばします
- 目標速度は 30 km/h です（基本波は約 111 Hz）
- 位置は台車に載せたアナログホールセンサーと IMU で求め、ESP32-S3 どうしの無線（ESP-NOW）で地上に送ります。コース側は小磁石を並べるだけです（[docs/decisions/002_位置検出方式.md](docs/decisions/002_位置検出方式.md)）。コース上のどこでも止めたり発進したりできるようにします

![コース全体（第二案）](cad/plan2_floor_drive/images/f_overall.png)

コイルは床下に寝かせ、台車の底の磁石を動かします（第二案：床下駆動）。側面から動かす第一案と比べて、2026-12-28 に決めました（[docs/decisions/001_駆動方式.md](docs/decisions/001_駆動方式.md)）。数値の多くは計算値なので、試作で確かめる必要があります。

## 全体のイメージ

最初の試験は、メンバーが CAD で作った直線のレール（687 mm・コイル 9 個）で行います。組み立て方は [cad/test_rail](cad/test_rail/README.md) にあります。

![最初の試験用レール](cad/test_rail/images/t_overall.png)

電源と基板を並べると、次のようになります（基板の大きさと配置は仮。レールは、本番の寸法で作った図）。

![直線のレールと基板一式](cad/plan2_floor_drive/images/s_overall.png)

つながりは次のとおりです。くわしい回路は [circuit/system](circuit/system/README.md) にあります。

![回路全体](circuit/system/1_全体.png)

円のコースに基板を置いた図は [cad/README.md](cad/README.md) にあります。

## フォルダ構成

```
docs/                 文書
  要求仕様.md            何を作るか（概要・安全・試験・未決定事項）。ハードとファームの詳細は 要求仕様_ハード.md / 要求仕様_ファーム.md
  実装状況.md            要求仕様のうち、今どこまでできているか
  材料表.md              必要な材料の一覧（数量・単価の目安・買う順番）
  CADの改善点.md         メンバーの CAD を次に作るときに直したい所
  実機試験の進め方_AI向け.md  AI が実機の試験を手伝うときの決まりと、記録の読み方
  30km毎時への道.md      目標の速さに何が要り、何が足りないか
  休み明けの手順書.md    初めて電気を入れてから台車が動くまでの手順（つなぐ順番・合格の目安・中止する条件）
  decisions/            決めたこと・保留中のことの記録（1 件 1 ファイル）
  archive/              古い資料（旧方式の位置検出、第一案と第二案の比較資料など）
firmware/             インバーター信号源（YD-RP2040）のファームウェア（PlatformIO）
  s3/                   ESP32-S3（地上・台車・通信用）のファームウェア
app/                  操作アプリ（スマホ・PC 共通の PWA と PC 起動用）
cad/                  CAD モデル（CadQuery）と図
  test_rail/            今作っているもの：最初の試験用レール（メンバーの CAD ＋ 台車とストッパー）、印刷の依頼書、浮く力・推力の計算
  plan2_floor_drive/    本番の設計：床下駆動（円のコース・直線のレール・基板一式）
  common/               共通の形状・描画の関数、基板と電源の形、日本語フォントの選択
  archive/              使わなくなったもの（第一案、比較資料の作成）
circuit/              回路図（circuitikz のソース・PDF・PNG。build.py で作る）
  system/               回路全体（6 枚）
  inverter/             主回路だけの図、リレーの代替案、手書きの原図
tools/                アプリを確かめるスクリプトと、実機の試験の道具（bench.mjs：自動校正、記録、見通し）
runs/                 試験の記録（1 回 1 フォルダ）
```

## リンク

- 操作アプリ（PWA）: https://yoshida256k.github.io/maglev/ （使い方は [app/README.md](app/README.md)）
- ファームウェアの配線・コマンド: [firmware/README.md](firmware/README.md)
- CAD の中身と、図を作り直す方法: [cad/README.md](cad/README.md)
- STEP ファイル（Fusion 360 などで開ける）: [Releases](https://github.com/Yoshida256k/maglev/releases)

## 開発の進め方

- 主に AI（Claude Code）で開発しています。AI 向けの決まりは [CLAUDE.md](CLAUDE.md) にあります
- 変更はブランチで作り、Pull Request で確認してから `main` に入れます
- STEP ファイル（数十 MB）は Git に入れず、決まった版を GitHub の Releases に置きます
