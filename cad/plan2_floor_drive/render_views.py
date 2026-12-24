import os, sys; HERE = os.path.dirname(os.path.abspath(__file__)); sys.path.insert(0, os.path.join(HERE, "..", "common")); os.chdir(HERE)
from render import actors, render
import math, maglev_floor_drive_model as c
ang=math.radians(c.CART_CENTER); cx,cy=c.R_C*math.cos(ang), c.R_C*math.sin(ang)
render(actors(c.build()),(950,-1150,820),(0,60,-5),"f_overall.png",[("床下駆動版（展示状態）：床はミラー/黒のカバー、壁は透明フェンス、台車付近のLED帯が点灯",30,1050,24)])
render(actors(c.build(see_through=True)),(950,-1150,820),(0,60,-5),"f_overall_inside.png",[("床下駆動版（床カバーを透かした図）：床下にコイル60個と浮上磁石2列",30,1050,24)])
show=actors(c.build_showcase())
# 目線の高さ：コースの外から透明フェンス越しに真横
out=c.R_C+380
a2=math.radians(c.CART_CENTER-3)
render(show,(out*math.cos(a2), out*math.sin(a2), 14),(cx,cy,12),"f_eye_level.png",
       [("目線の高さ（外側の透明フェンス越し）：床から6mm浮いて、下が光る",30,1050,26)], bg=(0.93,0.94,0.96))
fa=math.radians(c.CART_CENTER+30)
render(show,(260*math.cos(fa), 260*math.sin(fa), 170),(cx,cy,10),"f_cart_3q.png",
       [("台車：高さ約40mm、空のホイールハウスが光る、2段ローラー×4",30,1050,26)])
