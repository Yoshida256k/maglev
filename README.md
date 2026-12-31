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

## どこに何があるか

| 場所 | 中身 |
|---|---|
| **[docs/設計.md](docs/設計.md)** | **今の設計の全体**。寸法、電源と保護、安全の条件、できていること、決定の一覧 |
| [docs/休み明けの手順書.md](docs/休み明けの手順書.md) | 初めて電気を入れてから、台車が動くまでの手順 |
| [docs/材料表.md](docs/材料表.md)、[docs/リレーの確かめ方.md](docs/リレーの確かめ方.md) | 必要な材料、リレーの検査 |
| [docs/30km毎時への道.md](docs/30km毎時への道.md)、[docs/CADの改善点.md](docs/CADの改善点.md) | 目標の速さに要るもの、次の CAD で直したい所 |
| [cad/test_rail](cad/test_rail/README.md) | 試験用レールと台車の組み立て、印刷の依頼 |
| [cad/plan2_floor_drive](cad/README.md) | 本番の円のコース（仮の寸法） |
| [circuit/system](circuit/system/README.md) | 回路図 9 枚と、印刷用の PDF |
| [firmware/s3](firmware/s3/README.md) | 地上・台車・通信用の ESP32-S3 のプログラム |
| [firmware/rp2040](firmware/rp2040/README.md) | 測定用のファンクションジェネレータ |
| [app](app/README.md) | 操作アプリの使い方 |
| `tools/`、[runs/](runs/README.md) | 確認の道具、試験の記録 |

使わなくなった資料（第一案の CAD、要求仕様 v0.4、旧方式の位置検出など）は、タグ [before-cleanup-2026-12-31](https://github.com/Yoshida256k/maglev/tree/before-cleanup-2026-12-31) にあります。比較資料と要求仕様は、[Release](https://github.com/Yoshida256k/maglev/releases/tag/design-records-2026-12-31) からも取れます。

## リンク

- 操作アプリ（PWA）: https://yoshida256k.github.io/maglev/ （使い方は [app/README.md](app/README.md)）
- 印刷用の STL と、STEP（Fusion 360 などで開ける）: [Releases](https://github.com/Yoshida256k/maglev/releases)

## 開発の進め方

- 主に AI（Claude Code）で開発しています。エージェント向けの案内は [CLAUDE.md](CLAUDE.md) にあります
- 変更はブランチで作り、`python tools/dev.py check` に合格してから、Pull Request で `main` に入れます
- STEP ファイル（数十 MB）は Git に入れず、決まった版を GitHub の Releases に置きます
