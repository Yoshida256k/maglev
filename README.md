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

## フォルダ構成

```
docs/                 文書
  要求仕様.md            要求仕様 v0.3（ファームウェアや設計の元になる資料）
  ソフト現行仕様.md       ファームウェア・アプリの現行実装と要求仕様の差分
  材料表.md              必要な材料の一覧（数量・単価の目安・買う順番）
  浮いてるミニ四駆_第一案第二案比較.pdf   第一案と第二案の比較資料（A4 横・8 ページ）
  decisions/            決めたこと・保留中のことの記録（1 件 1 ファイル）
firmware/             インバーター信号源（YD-RP2040）のファームウェア（PlatformIO）。ESP32-S3 へ移植する予定
app/                  操作アプリ（スマホ・PC 共通の PWA と PC 起動用）
cad/                  CAD モデル（CadQuery）と図
  common/               各案で共通の関数・日本語フォントの選択
  plan1_side_drive/     第一案：側面駆動
  plan2_floor_drive/    第二案：床下駆動
  old_wheeled/          最初の案（車輪で走る版。不採用）
  comparison/           比較 PDF の生成スクリプトと切り抜き済みの図
circuit/              回路図
  inverter/             インバーター（circuitikz のソース・PDF・PNG・手書きの原図）
tools/                確認用スクリプト（旧方式：ホール IC の配置で絶対位置が一意に決まるか など）
```

## リンク

- 操作アプリ（PWA）: https://yoshida256k.github.io/maglev/
- ファームウェアの配線・コマンド: [firmware/README.md](firmware/README.md)
- 操作アプリの使い方: [app/README.md](app/README.md)
- CAD の各案の中身と、図を作り直す方法: [cad/README.md](cad/README.md)
- STEP ファイル（Fusion 360 などで開ける）: [Releases](https://github.com/Yoshida256k/maglev/releases)

## 開発の進め方

- 主に AI（Claude Code）で開発しています。AI 向けの決まりは [CLAUDE.md](CLAUDE.md) にあります
- 変更はブランチで作り、Pull Request で確認してから `main` に入れます
- STEP ファイル（数十 MB）は Git に入れず、決まった版を GitHub の Releases に置きます
