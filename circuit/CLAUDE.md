# circuit を直すとき

回路図は circuitikz。**直す図の `system/sheets/<番号>_*.tex` だけを読む**（1 枚 約 1,000〜3,100 トークン）。共通の定義と命令は `system/system_circuit.tex`。`python circuit/build.py`（`.venv` の Python）で、PDF・PNG 9 枚・印刷用の A4 5 ページを作り直す。説明は [system/README.md](system/README.md)。

- 直したら PNG を開いて目で見る。ピンは `firmware/s3/src/`（`ground/pwm3.h`・`sections.h`・`console.h`・`ina.h`、`cart/adc.h`・`imu.h`、`bridge/main.cpp`）と、部品は [材料表](../docs/材料表.md) と一致させる
- 印刷用だけの位置と改行は `\pp{ふだん}{印刷用}`、切り出す範囲は `system_circuit_print.tex` の `\piece`。図を広げたら、`build.py` が「印刷されない」「切り口にかかる」と知らせるので直す
- 図の中の文は、`CLAUDE.md` の「文書とコミット」に従う
- 確認は `python tools/dev.py check circuit`（約 30 秒。`.tex` と画像が合っているか）
