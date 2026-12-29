# 回路全体の回路図

電源・インバーター・制御・保護・リレー・台車をまとめた、全体の回路図です。まず 1 枚目を見て、くわしく知りたい所だけ 2 枚目以降を見てください。部品を並べた姿は [CAD の図](../../cad/README.md)にあります。

| 枚 | 内容 |
|---|---|
| [1 全体](1_全体.png) | 基板ごとの枠と、つながり |
| [2 電源](2_電源.png) | AC 100 V から 24 V・15 V・5 V を作る |
| [3 インバーター](3_インバーター.png) | IGBT 6 個と IR2302 3 個（ピン番号つき） |
| [4 制御](4_制御.png) | 地上の S3・通信用の S3 のピン、非常停止 |
| [5 過電流保護](5_過電流保護.png) | 過電流で止める回路 |
| [6 コイルとリレー](6_コイルとリレー.png) | コイル 60 個のつなぎ方と、台車のいない所を飛ばすリレー |
| [7 台車](7_台車.png) | センサーと電池 |
| [8 切り替えの瞬間](8_切り替えの瞬間.png) | リレーを切り替えるときの電流と電圧。TVS の選び方と、RC スナバを付けない理由 |

全部をまとめた PDF は [system_circuit.pdf](system_circuit.pdf) です。

![全体](1_全体.png)

## コイルとリレーの見方（6 枚目）

![コイルとリレー](6_コイルとリレー.png)

- 上の図の 1 段が 1 相です。コイル 20 個が、左から右まで 1 本につながっています
- リレーはコイルと並列です。**OFF ならコイルを通り（使う）、ON ならリレーを通ってコイルを飛ばします**
- 右下の例が、台車が走っているときの電流の通り道です
- 理由と数字は[決定 013](../../docs/decisions/013_円のコースは全部直列.md) にあります

- モジュールのジャンパーは全部 Low 側、接点は COM と NO を使います。届いたら、つなぐ前に[リレーの確かめ方](../../docs/リレーの確かめ方.md)で調べます

リレーを付けたら、地上の設定で `RELAY` = 1、`N_SEC` = 5 にします。付ける前は `RELAY` = 0（既定）のままで動きます。リレーが足りないときは、1 周を 4 つに分けます（決定 013 の「リレーの数と分け方」）。

## まだ決まっていないこと
図に「仮」「未定」と書いた所です。

- 止める電流、増幅率、フィルターの値（コイルの電流を測ってから）
- リレーモジュールの枚数。図は、商品ページから読み取った「5 V・8 個入り 2 枚・Low で動かす」で描いた。届いた品で確かめる
- S3 を基板の 5 V から動かすつなぎ方（今は USB から）。USB と同時につなぐときの逆流と、地上の S3 の電源ピンに入れてよい電圧を確かめる
- 電池の型番、区間リレーと過電流のピン。IMU は MPU6050 を使う前提（読み取りの正確さを測ってから決める）

最初の試験では、2 枚目のスライダック・トランス・7815・DC-DC の代わりに、安定化電源から母線・15 V・5 V を入れます（[休み明けの手順書](../../docs/休み明けの手順書.md)）。

図のコイルは、本番の円のコースの形（各相 20 個を直列）です。[最初の試験用レール](../../docs/decisions/008_最初の試験用レール.md)では、9 個を各相 3 個ずつ直列にして、リレーなしでインバーターへつなぎます。そのとき、**インバーターの V は W のコイル、W は V のコイル**へつなぎます（[決定 010](../../docs/decisions/010_VとWのつなぎ方.md)）。図の線の名前は、インバーターの出口のものです。

5 枚目（過電流保護）・6 枚目のリレー・7 枚目（台車）は後回しにでき、なくても動きます。ただし、**リレーを付けるときは過電流保護も必ず付けます**。つなぎ方は[決定 007](../../docs/decisions/007_なくても動く部品.md) を見てください。

次の 2 つは、材料表と `firmware/s3` の説明を回路にするときに決めた、この図での案です。組み立てる前に確かめてください。

- 非常停止は接点を 2 つ使い、SD と GPIO9 を別々に GND へ落とす。LM393 も 2 回路に分け、SD と GPIO10 を別々に引く（SD は 10 kΩ で下げ、GPIO9・10 は 3.3 V へ上げる線なので、直接つなぐと互いに影響する）
- 非常停止は「押すと閉じる」接点なので、**線が切れていると効かない**。使う前に毎回、押して止まることを確かめる

## 直し方
PDF と PNG は `system_circuit.tex` から作ります（手で直さない）。

- ピンを変えたら、`firmware/s3` の定義（`src/ground/pwm3.h`・`sections.h`・`console.h`、`src/bridge/main.cpp`、`src/cart/adc.h`・`imu.h`）と 4・6・7 枚目をそろえる
- 部品を変えたら、[材料表](../../docs/材料表.md) もそろえる
- 線の色は、CAD の配線の色（`cad/common/electronics.py`）とそろえてある

```
python circuit/build.py system      # PDF と PNG を作る（約 10 秒）
```

### 準備（PC ごとに 1 回）
1. LuaLaTeX を入れる。どちらでもよい
   - Windows で手軽なもの：[TinyTeX](https://github.com/rstudio/tinytex-releases/releases)（管理者権限は不要。`TinyTeX-1-windows` の exe を `%APPDATA%` に展開すると、`build.py` が自動で見つける。フォルダーを消せば元に戻る）
   - TeX Live・MacTeX、または Ubuntu / Debian のパッケージ（[circuit/inverter/README.md](../inverter/README.md)）
2. TinyTeX では、足りないパッケージを入れる（`%APPDATA%\TinyTeX\bin\windows` にある `tlmgr`）
   ```
   tlmgr update --self
   tlmgr install circuitikz pgf xstring luatexja haranoaji adobemapping ctablestack filehook svn-prov everysel lualatex-math unicode-math standalone currfile xkeyval luatex85 collection-latex epstopdf-pkg grfext
   ```
3. PNG を作る部品を入れる：`.venv\Scripts\python -m pip install pypdfium2 pillow`

日本語のフォントは、Noto Sans CJK JP があればそれを、なければ Windows の BIZ UD ゴシックを使います。
