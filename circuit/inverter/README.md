# インバーター回路図（circuitikz 版）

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

- `.tex` は日本語フォントに **Noto Sans CJK JP** を指定しています。Windows には標準で入っていないので、Noto Sans CJK JP を入れるか、`.tex` 冒頭の `\setmainjfont` / `\setsansjfont` を `BIZ UDGothic` などに変えてください（Windows の Noto Sans JP は可変フォントのため、細い字になります）。

## ビルド

```
cd circuit/inverter
lualatex inverter_circuit.tex
```
