"""直線のレール：台車と固定部品、基板どうし・基板とコースの干渉と、隙間を確かめる"""
import os, sys; HERE = os.path.dirname(os.path.abspath(__file__)); sys.path.insert(0, os.path.join(HERE, "..", "common")); os.chdir(HERE)
import maglev_floor_drive_model as c, maglev_straight_model as s
from clearance import parts_of, report, dist
ng = 0
# ファームウェアが動かす範囲の両端（firmware/s3 の README「直線のレールでの試験」。先頭 217.5〜570 mm、L_CART_MM 187.5）
HALF, HEAD = 187.5 / 2, (217.5, 570.0)
for x, tag in ((s.CART_X, "中ほど"), (HEAD[0] - HALF, "動かす範囲の始まり"), (HEAD[1] - HALF, "動かす範囲の終わり")):
    parts = parts_of(s.build(electronics=(x == s.CART_X), cart_x=x))
    print(f"--- 台車の中心 x = {x:.0f}（{tag}）")
    ng += report(parts)
    d = lambda a, b: dist(parts, a, b)
    front, rear = d("frp_plate_F", "stopper_pad_end"), d("frp_plate_R", "stopper_pad_start")
    print("cart front -> stopper:", front, " rear -> stopper:", rear)
    if x == s.CART_X:
        print("drive magnet -> nearest coil:", min(d("magnet_drive_2_S", k) for k in parts if k.startswith("coil_")))
        print("chassis -> floor cover (visible gap):", d("cart_chassis", "floor_cover_mirror"))
        print("hall sensor -> marker:", min(d("cart_hall_A", k) for k in ("marker_N", "marker_S")))
        print("roller out low -> outer fence:", d("roller_F_out_low", "outer_clear_fence"),
              " roller in -> inner fence:", d("roller_F_in_low", "inner_clear_fence"))
        print("coils:", sum(k.startswith("coil_") for k in parts))
        bb = [parts[k].BoundingBox() for k in parts if k.startswith(("roller_", "frp_plate"))]
        m = [parts[k].BoundingBox() for k in parts if k.startswith("magnet_drive")]
        print("cart length (tip to tip): %.1f, drive magnets: %.1f" % (max(b.xmax for b in bb) - min(b.xmin for b in bb),
              max(b.xmax for b in m) - min(b.xmin for b in m)))
sys.exit(1 if ng else 0)
