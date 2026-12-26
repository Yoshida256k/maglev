# インバーター回路図（circuitikz 版）

> **回路全体の図は [circuit/system](../system/README.md) にあります。** この図は主回路だけのもので、リレーの代わりに MOSFET を使う案（④）も載っています。

手書きの原図 `手書きの回路図.jpg` を circuitikz で清書したものです（電源・インバーター・区間コイル。絶縁トランスを入れた版）。

| ファイル | 内容 |
|---|---|
| `inverter_circuit.tex` | 回路図のソース（LuaLaTeX + circuitikz） |
| `inverter_circuit.pdf` | ビルド済み PDF |
| `inverter_circuit.png` | プレビュー |
| `手書きの回路図.jpg` | 手書きの原図 |

PDF・PNG は `.tex` から作るものです。直すときは `.tex` を直してビルドし直します。SVG が要るときは `pdftocairo -svg inverter_circuit.pdf inverter_circuit.svg`（poppler-utils）で作れます。

## 環境構築

日本語を含むため LuaLaTeX を使います。circuitikz と luatexja が必要です。

**Ubuntu / Debian**

```
sudo apt-get install -y texlive-pictures texlive-latex-extra texlive-lang-japanese \
  texlive-luatex fonts-noto-cjk
```

- `texlive-pictures` に circuitikz、`texlive-lang-japanese` に luatexja が入っています。

**Windows / macOS**

TeX Live（または MacTeX）を入れたうえで、次を実行します。

```
tlmgr install circuitikz luatexja
```

- 日本語フォントは **Noto Sans CJK JP** があればそれを、なければ Windows の BIZ UD ゴシックを使います
- TeX Live より小さい TinyTeX で済ませる方法は [circuit/system/README.md](../system/README.md) にあります

## ビルド

```
python circuit/build.py inverter      # PDF と PNG を作る。pypdfium2 と pillow が要る
```
