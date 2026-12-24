"""両案の CAD モデルで共通に使う形状の関数（単位 mm、角度は +X 軸から反時計回りの度）"""
import math
import cadquery as cq


def ring_sector(r_in, r_out, z0, z1, a0, a1, step=1.0):
    span = a1 - a0
    if span >= 359.999:
        return (cq.Workplane("XY").workplane(offset=z0)
                .circle(r_out).circle(r_in).extrude(z1 - z0))
    n = max(8, int(abs(span) / step))
    pts = [(r_out * math.cos(math.radians(a0 + span * i / n)),
            r_out * math.sin(math.radians(a0 + span * i / n))) for i in range(n + 1)]
    pts += [(r_in * math.cos(math.radians(a0 + span * i / n)),
             r_in * math.sin(math.radians(a0 + span * i / n))) for i in range(n, -1, -1)]
    return cq.Workplane("XY").workplane(offset=z0).polyline(pts).close().extrude(z1 - z0)


def placed_box(w_tan, d_rad, h, r_center, z_center, ang):
    b = cq.Workplane("XY").box(d_rad, w_tan, h).translate((r_center, 0, z_center))
    return b.rotate((0, 0, 0), (0, 0, 1), ang)


def at_angle(wp, ang):
    return wp.rotate((0, 0, 0), (0, 0, 1), ang)


def cylinder_z(r, z0, z1, rc, ang):
    c = cq.Workplane("XY").workplane(offset=z0).circle(r).extrude(z1 - z0).translate((rc, 0, 0))
    return at_angle(c, ang)


def to_track(wp, rc, ang):
    """ローカル座標の形状を、中心半径 rc・中心角 ang に配置（x→接線、y→外向き）"""
    w = wp.rotate((0, 0, 0), (0, 0, 1), -90).translate((rc, 0, 0))   # x軸→+Y(接線), y軸→+X(半径)
    return at_angle(w, ang)
