# maglev
高専のプレ卒業研究で製作する、卓上リニアモーターカーの設計資料・ファームウェア・操作アプリです。

## 浮上式卓上リニアモーターカー「浮いてるミニ四駆」

- 円周 3.0 m の円形コースを、車輪のない台車が走ります。台車は床の磁石との同極反発で約 6 mm 浮きます
- 駆動方式は地上一次側のリニア同期モーター（LSM）です。コイル 60 個を 10 区間に分け、IGBT インバーター 1 台からリレーで区間を切り替えます
- 目標速度は 30 km/h です（基本波は約 111 Hz）
- 位置は台車に載せたアナログホールセンサーと IMU で求め、ESP32-S3 どうしの無線（ESP-NOW）で地上に送ります。コース側は小磁石を並べるだけです（[docs/decisions/002_位置検出方式.md](docs/decisions/002_位置検出方式.md)）。コース上のどこでも止めたり発進したりできるようにします

| | 第一案：側面駆動 | 第二案：床下駆動 |
|---|---|---|
| 全体図 | ![第一案](cad/plan1_side_drive/m_overall.png) | ![第二案](cad/plan2_floor_drive/f_overall.png) |
| コイルの位置 | 外壁に縦向き | 床下に寝かせる |
| 台車の高さ | 約 92 mm | 約 40 mm |
| 磁石とコイルの距離 | 5 mm | 7 mm |
| 推力（見積もり） | 約 3 N | 約 2.6 N |

どちらの案にするかはまだ決まっていません（[docs/decisions/001_駆動方式.md](docs/decisions/001_駆動方式.md)）。数値の多くは計算値なので、試作で確かめる必要があります。

## 全体のイメージ

最初の試験は、メンバーが CAD で作った直線のレール（687 mm・コイル 9 個）で行います。組み立て方は [cad/test_rail](cad/test_rail/README.md) にあります。

![最初の試験用レール](cad/test_rail/t_overall.png)

電源と基板を並べると、次のようになります（基板の大きさと配置は仮。レールは、本番の寸法で作った第二案の図）。

![直線のレールと基板一式](cad/plan2_floor_drive/s_overall.png)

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
  休み明けの手順書.md    初めて電気を入れてから台車が動くまでの手順（つなぐ順番・合格の目安・中止する条件）
  浮いてるミニ四駆_第一案第二案比較.pdf   第一案と第二案の比較資料（A4 横・8 ページ）
  decisions/            決めたこと・保留中のことの記録（1 件 1 ファイル）
  archive/              古い資料（旧方式の位置検出など）
firmware/             インバーター信号源（YD-RP2040）のファームウェア（PlatformIO）
  s3/                   ESP32-S3（地上・台車・通信用）のファームウェア
app/                  操作アプリ（スマホ・PC 共通の PWA と PC 起動用）
cad/                  CAD モデル（CadQuery）と図
  common/               両案で共通の形状・描画の関数、基板と電源の形、日本語フォントの選択
  plan1_side_drive/     第一案：側面駆動
  plan2_floor_drive/    第二案：床下駆動（円のコース・直線のレール・基板一式）
  test_rail/            最初の試験用レール（メンバーの CAD ＋ 台車のシャーシとストッパー）と、浮く力・推力の計算
  comparison/           比較 PDF の生成スクリプトと切り抜き済みの図
circuit/              回路図（circuitikz のソース・PDF・PNG。build.py で作る）
  system/               回路全体（6 枚）
  inverter/             主回路だけの図、リレーの代替案、手書きの原図
tools/                アプリを確かめるスクリプト（変更前後の比較、走行の画面の操作）
```

## リンク

- 操作アプリ（PWA）: https://yoshida256k.github.io/maglev/ （使い方は [app/README.md](app/README.md)）
- ファームウェアの配線・コマンド: [firmware/README.md](firmware/README.md)
- CAD の各案の中身と、図を作り直す方法: [cad/README.md](cad/README.md)
- STEP ファイル（Fusion 360 などで開ける）: [Releases](https://github.com/Yoshida256k/maglev/releases)

## 開発の進め方

- 主に AI（Claude Code）で開発しています。AI 向けの決まりは [CLAUDE.md](CLAUDE.md) にあります
- 変更はブランチで作り、Pull Request で確認してから `main` に入れます
- STEP ファイル（数十 MB）は Git に入れず、決まった版を GitHub の Releases に置きます
