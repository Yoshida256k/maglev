import os, sys; HERE = os.path.dirname(os.path.abspath(__file__)); sys.path.insert(0, os.path.join(HERE, "..", "..", "common")); os.chdir(HERE)
from render import actors, render
import math, maglev_course_model as c
full=actors(c.build())
ang=math.radians(c.CART_CENTER); rm=(c.R_INWALL_OUT+c.R_SHEET_IN)/2
cx,cy=rm*math.cos(ang), rm*math.sin(ang)
render(full,(950,-1150,850),(0,60,10),"m_overall.png",[("浮上式コース全体（円周3.0m・外側：透明シート＋コイル枠、内側：透明板）",30,1050,26)])
render(full,(cx*0.25-140, cy*0.25-260, 330),(cx,cy,40),"m_cart_close.png",[("台車付近（床の赤＝浮上用磁石、N極上向き）",30,1050,26)])
show=actors(c.build_showcase())
fa=math.radians(c.CART_CENTER+38)
render(show,(230*math.cos(fa), 230*math.sin(fa), 200),(cx,cy,35),"m_cart_only.png",
       [("台車（浮いてるミニ四駆）：床の赤＝浮上磁石、黄＝2段ローラー、外側ポッドに駆動磁石5極",30,1050,24)])
