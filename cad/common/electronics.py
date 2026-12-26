"""基板・電源・配線の形状（両案で共通）。単位 mm

大きさは市販品のおおよその値で、すべて【仮】。実物がまだないので、チームで配置のイメージを合わせるためのもの。
部品の名前と個数は docs/材料表.md、つなぎ方は circuit/system/ の回路図に合わせてある。

使い方：inverter_board() などで Kit（部品の集まり）を作り、put(asm, kit, x, y, z) で置く。
put() が返す関数で、Kit の中の点（端子など）をコースの座標に直せる（配線と名札に使う）。
"""
import math
import cadquery as cq

PCB_T, STANDOFF = 1.6, 6.0
TOP = STANDOFF + PCB_T                     # 基板の上面の高さ（置いた面から）

C_PCB = cq.Color(0.10, 0.42, 0.24)
C_PCB_MCU = cq.Color(0.08, 0.16, 0.42)
C_IC = cq.Color(0.07, 0.07, 0.08)
C_METAL = cq.Color(0.74, 0.76, 0.79)
C_TERM = cq.Color(0.16, 0.50, 0.80)
C_CAP = cq.Color(0.16, 0.18, 0.30)
C_FILM = cq.Color(0.80, 0.22, 0.16)
C_RELAY = cq.Color(0.93, 0.93, 0.90)
C_WHITE = cq.Color(0.95, 0.95, 0.96)
C_SPACER = cq.Color(0.85, 0.80, 0.55)

# 配線の色（回路図の色分けとそろえる）
WIRE = {"AC": cq.Color(0.56, 0.14, 0.67), "P": cq.Color(0.80, 0.12, 0.12), "N": cq.Color(0.20, 0.22, 0.25),
        "U": cq.Color(0.90, 0.49, 0.13), "V": cq.Color(0.95, 0.77, 0.06), "W": cq.Color(0.09, 0.63, 0.52),
        "SIG": cq.Color(0.10, 0.40, 0.85), "PH3": cq.Color(0.45, 0.45, 0.48)}


class Kit:
    def __init__(self, name):
        self.name, self.parts, self.pt = name, [], {}

    def add(self, name, wp, color):
        self.parts.append((name, wp, color))
        return self

    def box(self, name, w, d, h, x, y, z, color):
        """底面の中心が (x, y, z) の直方体"""
        return self.add(name, cq.Workplane("XY").box(w, d, h, centered=(True, True, False)).translate((x, y, z)), color)

    def cyl(self, name, r, h, x, y, z, color):
        return self.add(name, cq.Workplane("XY").circle(r).extrude(h).translate((x, y, z)), color)

    def pcb(self, w, d, color=C_PCB):
        self.w, self.d = w, d
        self.box("pcb", w, d, PCB_T, 0, 0, STANDOFF, color)
        feet = cq.Workplane("XY").rect(w - 8, d - 8, forConstruction=True).vertices().circle(2.5).extrude(STANDOFF)
        return self.add("spacers", feet, C_SPACER)

    def terminals(self, name, n, x, y, pitch=7.5):
        """ねじ端子台。n 極の中心を <name>1, <name>2, … の点として覚える"""
        self.box(f"term_{name}", n * pitch, 9, 11, x, y, TOP, C_TERM)
        for i in range(n):
            self.pt[f"{name}{i + 1}"] = (x + (i - (n - 1) / 2) * pitch, y, TOP + 7)
        return self


def put(asm, kit, x, y, z, half_turn=False):
    """half_turn=True で、上から見て 180° 回して置く"""
    for name, wp, color in kit.parts:
        wp = wp.rotate((0, 0, 0), (0, 0, 1), 180) if half_turn else wp
        asm.add(wp.translate((x, y, z)), name=f"{kit.name}_{name}", color=color)
    sgn = -1 if half_turn else 1

    def at(point="", dz=0.0):
        px, py, pz = kit.pt[point] if point else (0, 0, TOP)
        return (x + sgn * px, y + sgn * py, z + pz + dz)
    return at


def wire(asm, name, pts, kind, r=1.4):
    """折れ線の配線。角は球でつなぐ"""
    solids = []
    for p, q in zip(pts, pts[1:]):
        v = cq.Vector(*q) - cq.Vector(*p)
        if v.Length > 1e-6:
            solids.append(cq.Solid.makeCylinder(r, v.Length, cq.Vector(*p), v))
    solids += [cq.Solid.makeSphere(r, cq.Vector(*p), angleDegrees1=-90) for p in pts[1:-1]]
    asm.add(cq.Workplane(obj=cq.Compound.makeCompound(solids)), name=f"wire_{name}", color=WIRE[kind])


# ---------- 電源 ----------
def slidac():
    k = Kit("slidac")
    k.cyl("body", 75, 125, 0, 0, 0, cq.Color(0.36, 0.42, 0.40))
    k.cyl("top", 70, 6, 0, 0, 125, C_WHITE)
    k.cyl("knob", 26, 22, 0, 0, 131, C_IC)
    k.box("pointer", 4, 30, 3, 0, 12, 153, C_FILM)
    k.box("terminal_cover", 60, 24, 40, 0, -80, 0, C_IC)
    k.pt.update({"in": (-15, -92, 15), "out": (15, -92, 15), "name": (0, 0, 153)})
    return k


def transformer():
    k = Kit("transformer")
    k.box("core", 110, 62, 92, 0, 0, 0, C_METAL)
    k.box("coil", 66, 104, 62, 0, 0, 15, cq.Color(0.72, 0.42, 0.18))
    k.box("feet", 130, 62, 4, 0, 0, -0.0, C_METAL)
    k.pt.update({"pri": (-20, -52, 25), "sec": (20, 52, 25), "name": (0, 0, 92)})
    return k


def fuse_box():
    """AC 100 V のヒューズ F1（ふたの付いた箱に入れる）"""
    k = Kit("fuse_f1")
    k.box("case", 46, 32, 30, 0, 0, 0, C_WHITE)
    k.cyl("holder", 7, 10, 0, 0, 30, C_IC)
    k.pt.update({"in": (-23, 0, 12), "out": (23, 0, 12), "name": (0, 0, 40)})
    return k


def power_board():
    """整流・平滑・F2・15 V・5 V"""
    k = Kit("power").pcb(150, 100)
    k.box("heatsink_bridge", 40, 26, 30, -50, 30, TOP, C_METAL)
    k.box("bridge", 28, 7, 28, -50, 13, TOP, C_IC)
    for i, x in enumerate((-12, 14)):
        k.cyl(f"smoothing_cap_{i + 1}", 11, 42, x, 26, TOP, C_CAP)
    k.box("fuse_f2", 34, 10, 12, 50, 30, TOP, C_WHITE)
    k.box("heatsink_7815", 24, 14, 26, -18, -16, TOP, C_METAL)
    k.box("reg_7815", 10, 4.5, 16, -18, -25.5, TOP, C_IC)
    k.box("dcdc_5v", 44, 22, 13, 28, -12, TOP, C_PCB_MCU)
    k.box("voltmeter", 34, 16, 20, -52, -22, TOP, C_IC)
    k.box("voltmeter_face", 28, 1, 14, -52, -30.5, TOP + 3, C_FILM)
    k.terminals("ac", 2, -62, -42)
    k.terminals("dc", 2, 62, 8)             # 1:N 2:P
    k.terminals("lv", 3, 40, -42)           # 1:GND 2:5 V 3:15 V
    return k


def inverter_board():
    """IGBT 6 個（放熱板に立てて並べる）と IR2302 3 個"""
    k = Kit("inverter").pcb(160, 110)
    k.box("heatsink_plate", 150, 6, 42, 0, 34, TOP, C_METAL)
    for i in range(16):
        k.box(f"heatsink_fin_{i:02d}", 2, 16, 42, -72 + i * 9.6, 45, TOP, C_METAL)
    for i, ph in enumerate("UVW"):
        x = (i - 1) * 48
        for j, arm in enumerate("HL"):
            k.box(f"igbt_{ph}{arm}", 16, 5, 21, x + (j - 0.5) * 22, 28.5, TOP + 14, C_IC)
            k.box(f"igbt_{ph}{arm}_leads", 12, 1, 14, x + (j - 0.5) * 22, 28.5, TOP, C_METAL)
        k.box(f"ir2302_{ph}", 10, 7, 4, x - 10, -4, TOP, C_IC)
        k.box(f"snubber_{ph}", 18, 8, 14, x + 12, 13, TOP, C_FILM)
        k.cyl(f"vcc_cap_{ph}", 3, 9, x - 1, -8, TOP, C_CAP)
        k.box(f"bootstrap_{ph}", 5, 3, 6, x + 6, -4, TOP, cq.Color(0.90, 0.60, 0.10))
    k.terminals("dc", 2, -66, -46)          # 1:N 2:P
    k.terminals("out", 3, 62, -46)          # U V W
    k.terminals("sig", 6, -12, -46, 5)      # GND 15V U V W SD
    return k


def protect_board():
    """シャント・増幅・比較"""
    k = Kit("protect").pcb(95, 72)
    k.box("shunt_bar", 44, 9, 5, 0, 20, TOP + 4, C_METAL)
    for i, x in enumerate((-29, 29)):
        k.box(f"shunt_block_{i + 1}", 14, 16, 12, x, 20, TOP, cq.Color(0.78, 0.62, 0.25))
    k.box("mcp6002", 10, 7, 4, -14, -4, TOP, C_IC)
    k.box("lm393", 10, 7, 4, 10, -4, TOP, C_IC)
    k.box("trimmer", 10, 10, 10, 32, -4, TOP, cq.Color(0.15, 0.35, 0.75))
    k.terminals("sig", 4, 0, -28, 5)        # GND 5V SD OC
    k.pt.update({"n_in": (-29, 20, TOP + 12), "n_out": (29, 20, TOP + 12)})
    return k


def relay_board(n):
    """区間の数だけの 2 極リレーと ULN2803（8 個ごとに 1 個）"""
    k = Kit("relay").pcb(max(100, n * 24 + 20), 110)
    for i in range(n):
        x = (i - (n - 1) / 2) * 24
        k.box(f"relay_{i + 1:02d}", 13, 29, 26, x, 14, TOP, C_RELAY)
        k.box(f"tvs_{i + 1:02d}", 12, 4, 4, x, -5, TOP, C_IC)
        k.terminals(f"s{i + 1}_", 3, x, 46, 6.5)   # 区間へ U V W
    for i in range((n + 7) // 8):
        k.box(f"uln2803_{i + 1}", 23, 7, 4, -30 + i * 34 if n > 8 else 18, -20, TOP, C_IC)
    k.terminals("in", 3, -k.w / 2 + 18, -46)       # U V W
    k.terminals("sig", 4, k.w / 2 - 18, -46, 5)
    return k


def _super_mini(k, x, y, z, name="super_mini"):
    k.box(name, 22.5, 18, 1.2, x, y, z, C_PCB_MCU)
    k.box(f"{name}_chip", 7, 7, 1, x + 1, y, z + 1.2, C_IC)
    k.box(f"{name}_usb", 7.5, 9, 3.2, x - 9, y, z + 1.2, C_METAL)
    k.box(f"{name}_antenna", 2.5, 8, 1.2, x + 9.5, y, z + 1.2, cq.Color(0.80, 0.20, 0.20))


def control_board():
    """地上の S3 と通信用の S3"""
    k = Kit("control").pcb(140, 95)
    for y in (13, 28.2):
        k.box(f"socket_nano_{y:.0f}", 38, 2.5, 8.5, -30, y - 0.1, TOP, C_IC)
    k.box("s3_nano", 45, 18, 1.6, -30, 20.5, TOP + 8.5, C_PCB_MCU)
    k.box("s3_nano_module", 16, 13, 3, -21, 20.5, TOP + 10.1, C_METAL)
    k.box("s3_nano_usb", 7.5, 9, 3.2, -49, 20.5, TOP + 10.1, C_METAL)
    for y in (13, 28.2):
        k.box(f"socket_mini_{y:.0f}", 21, 2.5, 8.5, 36, y - 0.1, TOP, C_IC)
    _super_mini(k, 36, 20.5, TOP + 8.5, "s3_bridge")
    k.cyl("bypass_cap", 3, 8, 54, 20, TOP, C_CAP)
    k.box("sd_pulldown", 7, 2.5, 2.5, -30, 0, TOP, cq.Color(0.80, 0.70, 0.50))
    k.terminals("lv", 2, -58, -38)          # GND 5V
    k.terminals("inv", 6, -22, -38, 5)      # GND 15V U V W SD
    k.terminals("oc", 4, 12, -38, 5)
    k.terminals("ry", 4, 38, -38, 5)
    k.terminals("es", 2, 60, -38, 5)
    k.pt.update({"nano": (-30, 20.5, TOP + 13), "bridge": (36, 20.5, TOP + 12)})
    return k


def estop():
    k = Kit("estop")
    k.box("case", 72, 72, 52, 0, 0, 0, cq.Color(0.96, 0.80, 0.10))
    k.cyl("neck", 12, 10, 0, 0, 52, C_METAL)
    k.cyl("button", 20, 14, 0, 0, 62, cq.Color(0.85, 0.08, 0.08))
    k.pt.update({"out": (0, 36, 12), "name": (0, 0, 76)})
    return k


def tablet():
    """操作アプリ（Android のタブレットかスマホ）。スタンドに立てた形"""
    k = Kit("tablet")
    tilt = lambda w: w.rotate((0, 0, 0), (1, 0, 0), -25).translate((0, 0, 4))
    k.add("body", tilt(cq.Workplane("XY").box(200, 8, 128, centered=(True, True, False))), C_IC)
    k.add("screen", tilt(cq.Workplane("XY").box(186, 1, 114, centered=(True, True, False)).translate((0, -4.5, 7))),
          cq.Color(0.55, 0.80, 0.98))
    for i, (x, w, c) in enumerate(((-52, 60, cq.Color(0.15, 0.65, 0.35)), (45, 70, cq.Color(0.85, 0.12, 0.12)))):
        k.add(f"button_{i + 1}", tilt(cq.Workplane("XY").box(w, 0.6, 26, centered=(True, True, False)).translate((x, -5.2, 18))), c)
    k.box("stand", 90, 90, 4, 0, 30, 0, C_METAL)
    k.pt["name"] = (0, 45, 110)
    return k


def section_terminal():
    """区間ごとの中継端子"""
    k = Kit("secterm")
    k.box("body", 24, 9, 11, 0, 0, 0, C_TERM)
    return k


# ---------- 台車の中 ----------
def cart_electronics(z):
    """S3・IMU・電池。台車のローカル座標（x = 前）で、z の高さに置く"""
    k = Kit("cart")
    k.box("tray", 84, 46, 1, -16, 0, z, C_WHITE)
    k.box("battery", 36, 22, 7, -38, 0, z + 1, cq.Color(0.80, 0.80, 0.84))
    k.box("battery_label", 20, 14, 0.4, -38, 0, z + 8, cq.Color(0.95, 0.60, 0.10))
    _super_mini(k, 8, -11, z + 2, "s3")
    k.box("imu", 20, 15, 1.2, 8, 12, z + 2, cq.Color(0.45, 0.15, 0.55))
    k.box("imu_chip", 4, 4, 1, 8, 12, z + 3.2, C_IC)
    return k


# ---------- 一式の配線 ----------
def _hop(a, b, z, y):
    """端子 a から b へ、高さ z・横のずれ y の所を通って、縦横だけの折れ線でつなぐ"""
    return [a, (a[0], a[1], z), (a[0], y, z), (b[0], y, z), (b[0], b[1], z), b]


def low_voltage_set(asm, pos, z, n_sec, turn_relay=False):
    """基板 5 枚を pos = {名前: (x, y)} に置き、基板どうしをつなぐ。名札と配線の先を付けるための関数を返す。

    turn_relay=True でリレー基板を半回転し、区間への端子を手前に向ける。
    """
    at = {n: put(asm, k, *pos[n], z, half_turn=(n == "relay" and turn_relay)) for n, k in (
        ("power", power_board()), ("inverter", inverter_board()), ("protect", protect_board()),
        ("relay", relay_board(n_sec)), ("control", control_board()))}
    P, I, S, R, C = (at[n] for n in ("power", "inverter", "protect", "relay", "control"))
    low = z + 2.5                                       # 置いた面のすぐ上
    # 直流母線：＋は電源 → インバーター、－はシャントを通る。基板の間は低い所をはう
    y = I("dc2")[1] - 16
    wire(asm, "dc_p", [P("dc2"), (P("dc2")[0] + 14, P("dc2")[1], TOP + z + 22), (P("dc2")[0] + 14, y, TOP + z + 22),
                       (I("dc2")[0], y, TOP + z + 22), I("dc2")], "P", 2.0)
    a, b = P("dc1"), S("n_in")
    wire(asm, "dc_n1", [a, (a[0], a[1], TOP + z + 30), (a[0], b[1], TOP + z + 30), (b[0], b[1], TOP + z + 30), b], "N", 2.0)
    a, b = S("n_out"), I("dc1")
    wire(asm, "dc_n2", [a, (a[0], a[1], TOP + z + 18), (b[0], a[1], TOP + z + 18), (b[0], b[1] - 10, TOP + z + 18), b], "N", 2.0)
    # 3 相：インバーター → リレー
    for i, ph in enumerate("UVW"):
        a, b = I(f"out{i + 1}"), R(f"in{i + 1}")
        wire(asm, f"phase_{ph}", _hop(a, b, TOP + z + 16, a[1] - 10 - 6 * i), ph, 1.8)
    # 信号と 5 V・15 V（端子台ごとに 1 本にまとめて描く）
    for i, (name, a, b) in enumerate((("lv", P("lv2"), C("lv1")), ("inv", C("inv3"), I("sig3")),
                                      ("oc", C("oc2"), S("sig2")), ("ry", C("ry2"), R("sig2")))):
        y = min(a[1], b[1]) - 12 - 5 * i if name != "inv" else I("sig3")[1] - 24
        wire(asm, f"sig_{name}", [a, (a[0], a[1] - 8, low), (a[0], y, low), (b[0], y, low), (b[0], b[1] - 8, low), b], "SIG", 1.6)
    return at
