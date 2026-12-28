// 走行の画面（drive.js）の言葉：状態・異常・エラーの日本語と、パラメータの説明
// 元になる一覧: firmware/s3/src/ground/inverter.cpp（状態・FAULT・ERR）、params.h（パラメータ）

export const STATES = {
  OFF: "停止（出力なし）", PRECHARGE: "準備中", IDLE: "待機（出力あり）", RUN: "周波数で運転中", DC: "直流励磁中",
  SYNC: "走行中", GOTO: "位置決め中", MOVE: "センサーなしで移動中", STOPPING: "減速中", RAMPDOWN: "停止中", FAULT: "異常で停止",
};

// [何が起きたか, どうするか]
export const FAULTS = {
  ESTOP: ["非常停止スイッチが押されました", "安全を確かめてスイッチを戻し、解除してください"],
  OC: ["電流が大きすぎます（過電流）", "コイルの短絡・配線・母線電圧を確かめてください"],
  LOOP: ["地上のプログラムが 0.1 秒以上止まりました", "くり返すときは、通信ログを残して原因を調べてください"],
  SDLOW: ["外の保護回路が出力を止めています", "ゲートドライバーと過電流の回路を確かめてください"],
  RADIO: ["台車からの無線が途切れました", "台車の電源と電池を確かめてください。くり返すときは、「設定」の無線で、すいているチャンネルを選び直してください"],
  POS: ["台車が位置を見失いました", "台車が浮いてコースの上にあるか確かめてください"],
  SIM: ["模擬走行の設定が、地上と台車で違います", "「試験」の模擬走行の設定をそろえてください"],
  POSJUMP: ["台車の位置が急に飛びました", "台車を手で動かしたか、センサーの読み違いです"],
  STALL: ["動かそうとしても台車が動きません", "引っかかり・コイルの接続・リレーを確かめてください"],
  WRONGWAY: ["目標と逆の向きに動きました", "「試験」の校正（THETA_OFFSET）と、U・V・W のつなぎ順を確かめてください"],
  OVERSPEED: ["速すぎます", "V_MAX と校正（THETA_OFFSET）を確かめてください"],
  END: ["台車がレールの端を越えました", "台車を戻し、位置合わせをやり直してください。くり返すときは L_RAIL_MM・END_MM を見直してください"],
  LINK: ["アプリからの合図が途切れたので止めました", "画面が固まっていないか、つなぎ方を確かめてください"],
  CMD: ["画面の非常停止を押しました", "安全を確かめて、解除してください"],
};

const NAMES = { mm: "位置 (mm)", "km/h": "速度 (km/h)", m: "振幅 m", n: "往復の回数" };
const ERRORS = [
  [/fault \(INV RESET/, "異常で止まっています。先に「解除」を押してください"],
  [/estop pressed/, "非常停止スイッチが押されています"],
  [/operated from the other side/, "ほかの端末が操作しています（止めることはできます）"],
  [/no beat from the app/, "アプリの合図が地上に届いていません。つなぎ直してください"],
  [/overcurrent signal/, "過電流の信号が出たままです"],
  [/cart is moving/, "台車が動いています。止まってからもう一度押してください"],
  [/cart not ready \(RADIO\)/, "台車から無線が届いていません"],
  [/cart not ready \(POS\)/, "台車が位置を測れていません"],
  [/cart not ready \(SIM\)/, "模擬走行の設定が、地上と台車で違います（「試験」の模擬走行）"],
  [/cart not ready \(BUSY\)/, "台車へ命令を送っている途中です。1 秒待ってから、もう一度押してください"],
  [/cart not ready \(PLACE\)/, "置いた位置が台車に届いていません。「位置合わせ」をやり直してください"],
  [/cart not ready/, "台車の位置が使えません"],
  [/place the cart first/, "先に「位置合わせ」で、台車を置いた位置を入れてください"],
  [/rail too short/, "レールが短すぎて動かせる範囲がありません。設定の L_RAIL_MM・END_MM を確かめてください"],
  [/straight rail only/, "直線のコースのときだけ使えます（設定の COURSE）"],
  [/cart not connected/, "台車と無線がつながっていません"],
  [/cart still moving/, "台車がまだ動いています。止まってから校正してください"],
  [/run INV DC first/, "先に直流励磁をして、台車が引き寄せられるまで待ってください"],
  [/radio busy/, "台車へ命令を送っている途中です。1 秒待ってから、もう一度押してください"],
  [/CHANNEL must be/, "CHANNEL は 0・1・6・11 のどれかにしてください"],
  [/disable first|stop first|not ready/, "動いている間はできません。先に「止める」を押してください"],
  [/L_TRACK_MM must be/, "L_TRACK_MM は TAU_MM の 2 倍の整数倍にしてください"],
  [/RELAY needs N_SEC/, "リレーを使うには、まとまりの数（N_SEC）を 3〜5 にして、1 つを台車より長くしてください"],
  [/at least 2 sections/, "全部を飛ばすと短絡するので、2 つ以上は残してください"],
  [/save failed/, "保存できませんでした"],
  [/pwm init failed/, "地上の PWM の準備に失敗しています。ボードを再起動してください"],
];
export function errorText(msg) {
  const r = msg.match(/^(\S+) out of range (\S+)-(\S+)/);
  if (r) return `${NAMES[r[1]] || r[1]} は ${r[2]}〜${r[3]} の範囲で入れてください`;
  const hit = ERRORS.find(([re]) => re.test(msg));
  return hit ? hit[1] : `地上からのエラー: ${msg}`;
}

const HALL_ERRORS = [
  [/not delivered \(PLACE/, "置いた位置が台車に届きませんでした。「位置合わせ」をやり直してください"],
  [/not delivered/, "台車に命令が届きませんでした。もう一度やり直してください"],
  [/not calibrated/, "先にホールセンサーの校正をしてください"],
  [/signal too small n=(\d) h=(\S+)/, "$1 番のセンサーの信号が小さすぎます（振れ $2 mV）。磁石との距離と配線を確かめてください"],
  [/move more than one wave/, "動かした距離が足りません。マーカー磁石の間隔より長く動かしてください"],
  [/sensors do not match/, "6 個の信号がそろっていません。付ける順番・裏表・磁石との距離と、断線がないかを確かめてください"],
  [/run HALL CAL 1/, "先に「校正を始める」を押してください"],
  [/WAVE out of range/, "磁石の間隔は 2〜500 mm で入れてください"],
];
export function cartErrorText(msg) {
  for (const [re, t] of HALL_ERRORS) { const m = msg.match(re); if (m) return t.replace(/\$(\d)/g, (_, i) => m[i]); }
  return `台車からのエラー: ${msg}`;
}

// 脱調の見込み（slip.js の forecast）を、[印と見出し, 説明] にする。noDrop：V_DROP がまだ 0
export function forecastText(r, noDrop) {
  const { acc, ramp, m, f } = r.fix || {};
  const how = [m && `強さ（振幅 m）を ${m} 以上`, acc && `加速（ACC_OPEN）を ${acc} m/s² 以下`, ramp && `変化の速さを ${ramp} Hz/s 以下`, f && `周波数を ${f} Hz 以下`].filter(Boolean).join("、");
  const fix = r.fix === undefined ? "直し方を計算中…" : how ? `${how}にすると余裕あり${noDrop ? "。先に V_DROP を測って入れると、電流が増えてもっと余裕が出る（手順書の手順 6）" : ""}` : noDrop ? "電圧の減りを測って V_DROP に入れると、電流が増えて余裕が出る（手順書の手順 6）" : "加速と強さを変えるだけでは、余裕ありにならない";
  return {
    ok: ["● 余裕あり", `台車の遅れは最大 ${r.lag.toFixed(0)} mm（${r.limit.toFixed(0)} mm で脱調。計算値）`],
    edge: ["▲ ぎりぎり", `計算どおりなら動くが、推力が弱いか、摩擦が大きいと脱調する。${fix}（計算値）`],
    slip: ["■ 脱調しそう", `台車が磁界に置いていかれる見込み。${fix}（計算値）`],
    stuck: ["■ 動かない", `力が足りず、台車が動き出さない見込み。${fix}（計算値）`],
  }[r.level];
}

export const BOARDS = {
  cart: "台車のボード", bridge: "通信用のボード", watch: "見張り役のボード",
};

// 設定の一覧。ここにない名前は「その他」に出る
export const PARAM_GROUPS = [
  ["最初に実測して決めるもの", {
    VDC: "母線電圧。実際より小さくしない（電流の制限が甘くなる）",
    R_COIL: "コイルの抵抗（まとまり 1 つ・1 相。最初の試験用レールは全体で 1 つ、3 個直列）", L_COIL: "コイルのインダクタンス（同上）",
    V_DROP: "IGBT とダイオードで減る電圧。測った値の 8 割にする。実際より大きくしない（電流が上限を超える）",
    KE: "逆起電力（1 相のピーク）。0 の間は、速さが途中で頭打ちになる。実際より大きくしない",
    THETA_OFFSET: "電気角のずれ。「試験」の校正で決まる",
  }],
  ["電流と振幅の上限", {
    I_COIL_MAX: "コイルの電流の上限（ピーク）", I_INV_MAX: "インバーターの電流の上限（ピーク）",
    M_ABS: "振幅 m の上限",
  }],
  ["コースと台車の寸法", {
    COURSE: "コースの形。1：直線のレール　0：円", L_RAIL_MM: "直線：コイルの列の長さ", END_MM: "直線：両端に残す余裕",
    TAU_MM: "磁極の間隔（N から S まで）", L_TRACK_MM: "円：1 周の長さ。TAU_MM の 2 倍の整数倍",
    N_SEC: "コイルのまとまりの数（全部直列）。R_COIL × N_SEC が 1 周の抵抗になる。実物より多くしない（電流が上限を超える）", L_CART_MM: "駆動磁石の列の長さ",
  }],
  ["速さと位置の制御", {
    V_MAX: "最高速度。1.2 倍を超えたら止める", V_GOTO: "位置決めの最高速度", ACC_MAX: "加速度の上限",
    KP_V: "速度の比例ゲイン", KI_V: "速度の積分ゲイン", KP_X: "位置の比例ゲイン", THETA_LEAD: "V_MAX のときの進角",
    POS_TOL: "到着とみなす範囲", T_SETTLE: "この時間続いたら到着", HOLD_TIMEOUT: "到着してから出力を切るまで",
    ACC_OPEN: "センサーなしの加速度。ついてこないときは小さく", T_PULL: "センサーなしで、引き寄せてから動かすまで",
    RAMP_F_HZ_PER_S: "周波数の変化の速さ（試験の運転）", RAMP_M_PER_S: "振幅の変化の速さ",
  }],
  ["異常とみなす値", {
    RADIO_TIMEOUT: "台車の値がこれより古くなったら止める", POS_JUMP_MAX: "位置がこれより飛んだら止める",
    LINK_TIMEOUT: "アプリの合図がこれより途切れたら、減速して止める",
    T_STALL: "動かないまま、これだけたったら止める",
  }],
  ["無線（地上と台車）", {
    CHANNEL: "0：地上の電源を入れたときに、すいているチャンネルを選ぶ　1・6・11：それに決める。変えるとすぐ移る",
  }],
  ["コイルを飛ばすリレー", {
    RELAY: "1：台車のいないコイルをリレーで飛ばす　0：全部のコイルを使う", T_RELAY_ON_MAX: "ON（飛ばす）になるまでの時間（実測の最大）",
    T_RELAY_OFF_MAX: "OFF（使う）に戻るまでの時間（実測の最大）", T_MARGIN: "先読みの余裕", T_DECAY: "電流が消えるまでの時間",
    V_HOTSWITCH: "これより遅いときは、電流を切ってから切り替える",
  }],
];
