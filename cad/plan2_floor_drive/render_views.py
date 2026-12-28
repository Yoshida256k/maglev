"""図（PNG）を描く。全部で 1 分ほど。引数に図の名前を並べると、その図だけを描く（例：render_views.py s_overall）"""
import os, sys; HERE = os.path.dirname(os.path.abspath(__file__)); sys.path.insert(0, os.path.join(HERE, "..", "common")); os.chdir(os.path.join(HERE, "images"))
from render import actors, render
import math, maglev_floor_drive_model as c, maglev_straight_model as s
import cadquery as cq
import electronics as el
ang=math.radians(c.CART_CENTER); cx,cy=c.R_C*math.cos(ang), c.R_C*math.sin(ang)
BIG=(2000,1200)
NOTE="基板・電源の大きさと配置は仮（第二案：床下駆動）"


def board_labels(p, n_sec, o):
    """基板一式の名札。o = {名前: (dx, dy)}"""
    t={"fuse":("AC 100 V のヒューズ F1","name"), "slidac":("スライダック（電圧の調整）","name"),
       "transformer":("絶縁トランス（100 V → 18 V 前後）","name"), "power":("電源の基板",""),
       "protect":("電流検出と保護の基板",""), "inverter":("インバーターの基板",""),
       "relay":(f"リレーの基板（{n_sec} 区間）",""), "control":("制御の基板（S3×2）",""),
       "estop":("非常停止スイッチ","name"), "tablet":("操作アプリ（Bluetooth）","name")}
    return [(t[k][0], p[k](t[k][1]), d) for k,d in o.items()]


def f_overall():
    render(actors(c.build()),(950,-1150,820),(0,60,-5),"f_overall.png",[("床下駆動版（展示状態）：床はミラー/黒のカバー、壁は透明フェンス、台車付近のLED帯が点灯",30,1050,24)])


def f_overall_inside():
    render(actors(c.build(see_through=True)),(950,-1150,820),(0,60,-5),"f_overall_inside.png",[("床下駆動版（床カバーを透かした図）：床下にコイル60個と浮上磁石2列",30,1050,24)])


def f_eye_level():
    # 目線の高さ：コースの外から透明フェンス越しに真横
    out=c.R_C+380
    a2=math.radians(c.CART_CENTER-3)
    render(actors(c.build_showcase()),(out*math.cos(a2), out*math.sin(a2), 14),(cx,cy,12),"f_eye_level.png",
           [("目線の高さ（外側の透明フェンス越し）：床から6mm浮いて、下が光る",30,1050,26)], bg=(0.93,0.94,0.96))


def f_cart_3q():
    fa=math.radians(c.CART_CENTER+30)
    render(actors(c.build_showcase()),(260*math.cos(fa), 260*math.sin(fa), 170),(cx,cy,10),"f_cart_3q.png",
           [("台車：高さ約40mm、空のホイールハウスが光る、2段ローラー×4",30,1050,26)])


def f_system():
    a=c.build(see_through=True, electronics=True); p=c.asm_points
    lab=board_labels(p, c.N_SEC, {"fuse":(-10,-150), "slidac":(-230,50), "transformer":(-60,110), "power":(-70,120), "protect":(-150,-75),
                                  "inverter":(20,125), "relay":(-150,-110), "control":(60,85), "estop":(-130,-120), "tablet":(110,-190)})
    lab+=[("台車（中に S3・IMU・電池）",(cx,cy,35),(60,90)), ("コイル 60 個（床下・10 区間）",c.CIRCLE.point(c.R_C,-15,0),(190,-60)),
          ("区間ごとの中継端子",p["section"](),(-330,40)), ("マーカー磁石（位置検出）",c.CIRCLE.point(c.R_MARK_OUT,335,c.MARK_Z),(330,-130))]
    render(actors(a),(330,-2000,1650),(-70,-120,0),"f_system.png",[("円のコースと基板一式",30,1150,30),(NOTE,30,1115,20)],size=BIG,labels=lab,label_size=20)


def s_overall():
    a=s.build(see_through=True); p=s.asm_points
    lab=board_labels(p, s.N_SEC, {"fuse":(-20,120), "slidac":(-150,75), "transformer":(-130,130), "power":(-130,-270), "protect":(-10,-190),
                                  "inverter":(0,100), "relay":(140,95), "control":(0,-150), "estop":(60,-170), "tablet":(40,-240)})
    lab+=[("ストッパー（両端）",(s.X0+8,30,s.STOP_H),(-130,90)), ("ストッパー（両端）",(s.X1-8,30,s.STOP_H),(130,90)),
          ("台車（中に S3・IMU・電池）",(s.CART_X-20,0,35),(0,170)), ("コイル 12 個（床下・2 区間）",(75,0,0),(-10,215)),
          ("マーカー磁石（位置検出）",(545,c.HALF_W,c.MARK_Z),(20,150)), ("区間ごとの中継端子",p["section"](1),(330,45))]
    render(actors(a),(170,-1235,900),(170,-185,0),"s_overall.png",[("本番の寸法で作った直線のレール（600 mm・2 区間）と基板一式",30,955,30),(NOTE,30,920,20)],size=(2000,1000),labels=lab,label_size=20)


def s_cart_stopper():
    x=s.RAIL_LEN-187.5
    render(actors(s.build(electronics=False, cart_x=x)),(x+330,-330,250),(x+75,0,5),"s_cart_stopper.png",
           [("直線のレールの端：物のストッパー（スポンジ＋受けの板）を必ず付ける",30,1050,26)],
           labels=[("ストッパー",(s.X1-8,0,s.STOP_H),(60,90)),("スポンジ",(s.RAIL_LEN+s.STOP_FACE+4,-30,s.STOP_H-4),(-90,190)),
                   ("台車",(x,0,35),(-60,130)),("マーカー磁石（N・S 交互）",(x+130,c.HALF_W+3,c.MARK_Z),(-160,210))],label_size=24)


def e_boards():
    """基板一式だけの拡大。直線のレール用"""
    a=cq.Assembly(name="boards"); p=s.add_electronics(a)
    P,I,S,R,C=(p[n] for n in ("power","inverter","protect","relay","control"))
    at=lambda f,x,y,z:(f()[0]+x,f()[1]+y,f()[2]+z)
    lab=[("整流（ブリッジ）",at(P,-50,13,28),(-90,130)),("平滑コンデンサー",at(P,1,26,42),(10,110)),("ヒューズ F2",at(P,50,30,12),(60,190)),
         ("電圧計",at(P,-52,-30,20),(-170,-20)),("15 V（7815）",at(P,-18,-25,16),(-250,-130)),("5 V（DC-DC）",at(P,28,-12,13),(-240,-240)),
         ("IGBT×6（放熱板）",at(I,0,28,35),(0,150)),("スナバ",at(I,60,13,14),(150,130)),("IR2302×3",at(I,-10,-4,4),(-20,-85)),
         ("シャント抵抗",at(S,0,20,9),(-190,40)),("増幅 MCP6002",at(S,-14,-4,4),(-230,-70)),("比較 LM393",at(S,10,-4,4),(-60,-165)),
         ("区間リレー",at(R,0,14,26),(130,120)),("ULN2803",at(R,18,-20,4),(190,-30)),
         ("地上の S3（Waveshare Nano）",C("nano"),(-20,-215)),("通信用の S3（Super Mini）",C("bridge"),(290,-110))]
    render(actors(a),(270,-1010,680),(270,-268,0),"e_boards.png",[("基板一式（直線のレール用）",30,1150,30),("部品の大きさと配置は仮。つなぎ方は circuit/system の回路図",30,1115,20)],size=BIG,labels=lab,label_size=20)


def e_cart_inside():
    a=cq.Assembly(name="cart"); c.add_cart(a, s.G, 0.0, body=False)
    z=c.CH_Z0+c.DRV[2]+0.5
    render(actors(a),(150,290,225),(0,0,8),"e_cart_inside.png",[("台車のボディを外したところ（部品の大きさと配置は仮）",30,1050,26)],
           labels=[("電池（1 セル）",(-38,0,z+8),(-10,250)),("台車の S3（Super Mini）",(8,-11,z+4),(-60,240)),("IMU（MPU6050・仮）",(8,12,z+4),(-415,270)),
                   ("アナログホール A・B（型番は未定）",(7.5,c.HALF_W-c.SKIRT_GAP-1,c.MARK_Z+1),(-190,-200)),("駆動磁石 5 極（S N S N S）",(75,-10,c.CH_Z0+c.DRV[2]),(-60,200)),
                   ("浮上磁石 2 列×4",(-70,-45,c.CH_Z0+5),(120,110))],label_size=24)


ALL=[f_overall,f_overall_inside,f_eye_level,f_cart_3q,f_system,s_overall,s_cart_stopper,e_boards,e_cart_inside]
if __name__=="__main__":
    want=sys.argv[1:]
    for f in ALL:
        if not want or f.__name__ in want: f()
