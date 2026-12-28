# 使わなくなった CAD

今の設計には使いません。記録のために残してあります。直したり、新しい案に合わせたりはしません。

| フォルダ | 内容 | しまった理由 |
|---|---|---|
| `plan1_side_drive/` | 第一案：側面駆動（外壁にコイルを縦に並べる）のモデルと図 | 2026-12-28 に、第二案（床下駆動）で進めると決めた（[decisions/001](../../docs/decisions/001_駆動方式.md)） |
| `comparison/` | [第一案と第二案の比較資料（PDF）](../../docs/archive/浮いてるミニ四駆_第一案第二案比較.pdf)を作るスクリプトと図 | 案が決まり、役目を終えた |

最初の案（車輪で走る版）は、Git からは消してあります。スクリプトと図は [コミット 00f2db5 の `cad/old_wheeled/`](https://github.com/Yoshida256k/maglev/tree/00f2db5/cad/old_wheeled)、STEP は [2026-10-26 版の Releases](https://github.com/Yoshida256k/maglev/releases/tag/cad-2026-10-26) にあります。第一案の STEP も同じ所にあります。

- 第一案のモデルと比較資料には、使わないことにした旧方式のホール IC 列が残っています
- 比較資料は 2026-12-20 の時点のものです。その後に変わった所（位置検出など）は入っていません
- どちらも、しまった時点では動くことを確かめてあります。`cad/common/` を使うので、そちらを大きく変えると動かなくなることがあります

```
cd cad/archive/plan1_side_drive
..\..\..\.venv\Scripts\python maglev_course_model.py    # → maglev_course.step
..\..\..\.venv\Scripts\python render_views.py           # → m_*.png
..\..\..\.venv\Scripts\python check_clearance.py
cd ..\comparison
..\..\..\.venv\Scripts\python build_pdf.py              # → docs/archive/ の PDF
```

第一案に戻すときは、`git mv` で `cad/` の下に戻し、スクリプトの中の `common` への道のりを 1 段浅くします。
