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


# ---------- コースに沿った座標 ----------
# 同じ部品の並べ方で、円のコースと直線のレールの両方を作るためのもの。
# 位置は「中心線の半径 R を基準にした半径 r」と「中心角 a [度]」で書く。直線では r - R を横のずれに、
# a を中心線に沿った長さ（6° = 50 mm など）に読み替える
class CircleTrack:
    """円のコース。a が増える向き（反時計回り）が前"""
    straight = False

    def __init__(self, r_c):
        self.r_c = r_c

    def strip(self, r_in, r_out, z0, z1, a0, a1, step=1.0):
        return ring_sector(r_in, r_out, z0, z1, a0, a1, step)

    def block(self, w_tan, d_rad, h, r, z, a):
        return placed_box(w_tan, d_rad, h, r, z, a)

    def cylinder(self, rad, z0, z1, r, a, hole=0.0):
        c = cq.Workplane("XY").workplane(offset=z0).circle(rad)
        c = (c.circle(hole) if hole else c).extrude(z1 - z0).translate((r, 0, 0))
        return at_angle(c, a)

    def body(self, wp, a):
        """ローカル座標の形状（x = 前、y = 中心側、z = 上）を、中心線の上の角度 a に置く"""
        return at_angle(wp.rotate((0, 0, 0), (0, 0, 1), 90).translate((self.r_c, 0, 0)), a)

    def point(self, r, a, z=0.0):
        return (r * math.cos(math.radians(a)), r * math.sin(math.radians(a)), z)


class StraightTrack:
    """直線のレール。a = 0 が x = 0、+x が前。円の内側に当たるほうが +y"""
    straight = True

    def __init__(self, r_c):
        self.r_c = r_c

    def x(self, a):
        return math.radians(a) * self.r_c

    def strip(self, r_in, r_out, z0, z1, a0, a1, step=1.0):
        x0, x1 = self.x(a0), self.x(a1)
        return (cq.Workplane("XY").box(x1 - x0, r_out - r_in, z1 - z0)
                .translate(((x0 + x1) / 2, self.r_c - (r_in + r_out) / 2, (z0 + z1) / 2)))

    def block(self, w_tan, d_rad, h, r, z, a):
        return cq.Workplane("XY").box(w_tan, d_rad, h).translate((self.x(a), self.r_c - r, z))

    def cylinder(self, rad, z0, z1, r, a, hole=0.0):
        c = cq.Workplane("XY").workplane(offset=z0).circle(rad)
        return (c.circle(hole) if hole else c).extrude(z1 - z0).translate((self.x(a), self.r_c - r, 0))

    def body(self, wp, a):
        return wp.translate((self.x(a), 0, 0))

    def point(self, r, a, z=0.0):
        return (self.x(a), self.r_c - r, z)
