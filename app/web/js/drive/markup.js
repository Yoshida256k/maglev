// 走行の画面の HTML（値は drive.js・params.js・autoview.js が入れる）
export const MARKUP = `
    <div class="d-bar">
      <div class="d-read">
        <span class="pill d-state">接続中</span>
        <span class="d-num"><b class="d-v">–</b> km/h</span>
        <span class="d-num"><span class="d-lbl">位置</span> <b class="d-x">–</b> mm</span>
        <span class="pill d-radio">無線</span>
        <span class="d-num d-dbm" title="台車から届いた電波の強さ"></span>
        <span class="pill warn d-sim" hidden>模擬走行</span>
      </div>
      <button class="d-estop">非常停止</button>
    </div>
    <div class="d-alert" role="alert" hidden><div><b class="d-what"></b><p class="d-how"></p></div><button class="btn d-reset">解除</button></div>
    <div class="d-first">
      <div class="d-left">
      <section class="card d-map">
        <h2>コース <span class="tag d-maptag"></span><span class="d-lookrow only-line">磁界 <span class="seg two d-look"><button data-v="color">カラー</button><button data-v="lines">磁力線</button></span></span></h2>
        <div class="d-view"><canvas class="d-field"></canvas><svg class="d-course" role="img" aria-label="コース図"></svg></div>
        <div class="d-foot"><p class="d-power"></p>
        <p class="note d-keys"><span><i class="k-n"></i>コイルの台車側が N</span> <span><i class="k-s"></i>S</span> <span class="k-deep">（濃いほど強い）</span> <span><i class="k-on"></i>電流が通る所</span> <span><i class="k-cart"></i>台車</span> <span><i class="k-tgt"></i>目標</span> <span class="only-line"><i class="k-est"></i>推定（センサーなし）</span> <span class="only-line"><i class="k-stop"></i>先頭が入らない範囲</span></p></div>
      </section>
      <section class="card d-trend" aria-label="値の移り変わり"></section>
      </div>
      <div class="d-ops">
      <section class="card d-place only-line">
        <h2>位置合わせ <span class="tag">台車の先頭（「前」の端）が、レールの何 mm にあるか</span></h2>
        <div class="d-row"><span class="d-name">今の位置</span>
          <input type="number" class="d-here" inputmode="decimal" min="0" step="1" aria-label="台車の今の位置 mm"><span class="unit">mm</span>
          <button class="btn d-set-here">合わせる</button></div>
        <p class="d-hint d-est"></p>
        <div class="seg two d-mode"><button data-v="open">センサーなし</button><button data-v="hall">センサーあり</button></div>
        <p class="note d-modetext"></p>
      </section>
      <section class="card d-open only-line only-open">
        <h2>決めた位置まで動かす</h2>
        <div class="d-fields">
          <label><span>目標</span><input type="number" data-k="mTarget" min="0" step="5"><span class="unit">mm</span></label>
          <label><span>速度</span><input type="number" data-k="mSpeed" min="0.1" max="30" step="0.1"><span class="unit">km/h</span></label>
          <label><span>強さ（振幅 m）</span><input type="number" data-k="mM" min="0.01" step="0.01"></label>
          <label><span>往復</span><input type="number" data-k="trips" min="0" max="100" step="1"><span class="unit">回</span></label>
        </div>
        <p class="d-fore" data-for="move" hidden></p>
        <div class="d-btns"><button class="btn big d-mv">動かす</button><button class="btn big d-stop">止める</button></div>
        <p class="note">往復 0 は、目標まで行って終わり。台車がついてきたかは見ていないので、目で確かめる。</p>
      </section>
      <section class="card d-run need-pos">
        <h2>走行</h2>
        <div class="d-row"><span class="d-name">速度</span>
          <button class="btn d-step" data-d="-1" aria-label="遅くする">−</button>
          <input type="number" class="d-speed" inputmode="decimal" min="0.5" step="0.5" aria-label="速度 km/h">
          <button class="btn d-step" data-d="1" aria-label="速くする">＋</button><span class="unit">km/h</span></div>
        <div class="d-row"><span class="d-name">向き</span>
          <div class="seg two d-dir"><button data-v="FWD">前</button><button data-v="REV">後</button></div></div>
        <div class="d-btns"><button class="btn big d-go">走る</button><button class="btn big d-stop">止める</button></div>
        <p class="d-hint"></p>
      </section>
      <section class="card d-goto need-pos">
        <h2>位置決め</h2>
        <div class="d-row"><span class="d-name">目標</span>
          <input type="number" class="d-target" inputmode="decimal" min="0" step="10" aria-label="目標の位置 mm"><span class="unit">mm</span>
          <span class="d-row only-line"><span class="d-name">往復</span><input type="number" class="d-back" min="0" max="100" step="1" aria-label="往復の回数" title="0 は片道"><span class="unit">回</span></span></div>
        <div class="d-row only-circle"><span class="d-name">回り方</span>
          <div class="seg three d-way"><button data-v="">近いほう</button><button data-v="FWD">前</button><button data-v="REV">後</button></div></div>
        <div class="d-btns"><button class="btn big d-move">運ぶ</button><button class="btn big d-stop">止める</button></div>
      </section>
      </div>
    </div>
    <div class="d-rest">
      <details class="card d-sens"></details>
      <div class="d-more">
        <details class="card d-auto only-line"><summary>自動校正 <span class="tag">約 2 分</span></summary>
          <p class="note">台車を自動で往復させて、ホールセンサー・電気角・推力・摩擦を測り、設定を決める。電流と振幅の上限は変えない。終わるまで、コースのそばで見ていること。</p>
          <div class="d-fields">
            <label><span>台車の重さ（電池も載せて）</span><input type="number" data-k="mass" min="50" max="2000" step="1"><span class="unit">g</span></label>
            <label><span>置いた位置（先頭）</span><input type="number" data-k="place" min="0" step="1"><span class="unit">mm</span></label>
          </div>
          <p class="d-aready"></p>
          <div class="d-btns"><button class="btn d-acal">始める</button><button class="btn d-stop">止める</button></div>
          <ol class="d-steps" hidden></ol>
          <p class="d-amsg" role="status"></p>
          <div class="d-ares" hidden>
            <h3>結果</h3>
            <table class="d-atable"><thead><tr><th>設定</th><th>前</th><th>新しい値</th></tr></thead><tbody></tbody></table>
            <p class="d-ameas"></p>
            <ul class="d-anotes"></ul>
            <p class="note">新しい値は、もう効いている。「保存」しないと、ボードの電源を切ったときに前の値へ戻る。</p>
            <div class="d-btns"><button class="btn d-akeep">保存</button><button class="btn d-aundo">元に戻す</button><button class="btn d-afile">記録をファイルに</button></div>
          </div>
        </details>
        <details class="card d-test"><summary>試験</summary>
          <p class="note">ここでの運転は、台車の位置を見ません（校正を除く）。</p>
          <h3>周波数を決めて回す</h3>
          <div class="d-fields">
            <label><span>周波数</span><input type="number" data-k="f" min="1" max="1500" step="any"><span class="unit">Hz</span></label>
            <label><span>振幅 m</span><input type="number" data-k="m" min="0" step="0.01"></label>
            <label><span>変化の速さ</span><input type="number" data-k="accel" min="0.1" max="100000" step="any"><span class="unit">Hz/s</span></label>
          </div>
          <p class="d-fore" data-for="run" hidden></p>
          <div class="d-btns"><button class="btn d-freq">回す</button><button class="btn d-stop">止める</button></div>
          <p class="info d-info"></p>
          <h3>直流励磁と校正</h3>
          <div class="d-fields">
            <label><span>電気角</span><input type="number" data-k="deg" min="-360" max="360" step="any"><span class="unit">°</span></label>
            <label><span>振幅 m</span><input type="number" data-k="dcM" min="0" max="0.3" step="0.01"></label>
            <label><span>時間</span><input type="number" data-k="dcSec" min="1" max="60" step="1"><span class="unit">秒</span></label>
          </div>
          <div class="d-btns"><button class="btn d-dc">直流励磁</button><button class="btn d-cal">校正する</button><button class="btn d-stop">止める</button></div>
          <p class="note">校正：直流励磁で台車を引き寄せ、止まってから「校正する」。電気角のずれ（THETA_OFFSET）が決まる。残すときは「設定」で保存する。</p>
          <h3>ホールセンサー <span class="tag">台車のアナログホール 6 個</span></h3>
          <p class="note">今の値は、上の「センサーと状態」に出る。</p>
          <div class="d-fields"><label><span>マーカー磁石の間隔</span><input type="number" data-k="wave" min="2" max="500" step="any"><span class="unit">mm</span></label></div>
          <div class="d-btns"><button class="btn d-hcal1">校正を始める</button><button class="btn d-hcal0">校正を終える</button></div>
          <div class="d-btns"><button class="btn d-hon">使う</button><button class="btn d-hoff">使わない</button></div>
          <p class="note">校正：「始める」を押し、台車を手で「前」へ、磁石の間隔（76 mm）より長くゆっくり動かして「終える」。そのあと「使う」を押し、「位置合わせ」をする。</p>
          <h3>模擬走行 <span class="tag">モーターなしで画面と制御を試す</span></h3>
          <p class="note d-simwarn">インバーターをつないだまま使わないこと。</p>
          <label class="d-check"><input type="checkbox" class="d-simon"> 模擬走行（台車が動いたことにする）</label>
          <label class="d-check only-line"><input type="checkbox" class="d-simhall"> 模擬のホールセンサーで読む（校正から試せる）</label>
          <p class="note">台車のボードは、電源が入っていて無線がつながっていればよい。約 5 km/h より速く走らせるには、設定の KE を、直線は 0.3、円は 0.6 にする。円は N_SEC を 5、R_COIL を 0.84、L_COIL を 0.58 にする（保存はしない）。</p>
        </details>
        <details class="card d-set"><summary>設定 <span class="tag d-dirty" hidden>未保存の変更あり</span></summary>
          <div class="d-btns"><button class="btn d-save">保存</button><button class="btn d-def">既定に戻す</button></div>
          <p class="note">変えた値はすぐ効く。保存しないと、ボードの電源を切ったときに戻る。変更と保存は、止めてから。</p>
          <p class="d-forefor" hidden></p>
          <p class="d-fore" data-for="move" hidden></p>
          <div class="d-wifi" hidden>
            <h3>無線 <span class="tag">地上と台車</span></h3>
            <p class="d-ch"></p>
            <p class="note d-chnote" hidden></p>
            <div class="d-btns"><button class="btn d-find">すいているチャンネルを選び直す</button></div>
          </div>
          <div class="d-params"></div>
        </details>
        <details class="card d-log"><summary>通信ログ</summary><div class="d-btns"><button class="btn d-lastrun">直前の運転の記録をファイルに</button></div></details>
      </div>
    </div>`;
