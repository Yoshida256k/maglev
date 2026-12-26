"""円のコース：台車と固定部品、基板どうし・基板とコースの干渉と、隙間を確かめる"""
import os, sys; HERE = os.path.dirname(os.path.abspath(__file__)); sys.path.insert(0, os.path.join(HERE, "..", "common")); os.chdir(HERE)
import maglev_floor_drive_model as c
from clearance import parts_of, report, dist
parts = parts_of(c.build(electronics=True))
ng = report(parts)
d = lambda a, b: dist(parts, a, b)
print("roller out low -> outer fence:", d("roller_F_out_low", "outer_clear_fence"),
      " roller in -> inner fence:", d("roller_F_in_low", "inner_clear_fence"))
print("drive magnet -> nearest coil:", min(d("magnet_drive_2_S", k) for k in parts if k.startswith("coil_")))
print("chassis -> floor cover (visible gap):", d("cart_chassis", "floor_cover_mirror"))
print("hall sensor -> marker:", min(d("cart_hall_A", k) for k in ("marker_N", "marker_S")))
print("cart lev -> floor lev:", d("lev_cart_432_1", "lev_floor_row0"))
bb = parts["body_shell"].BoundingBox(); print("body top z=%.1f" % bb.zmax, " roller top z=%.1f" % parts["roller_F_out_up"].BoundingBox().zmax)
sys.exit(1 if ng else 0)
