"""干渉の確認（各フォルダの check_clearance*.py で共通）"""
CART = ("cart", "lev_cart", "magnet", "body", "roller", "frp", "underglow", "wheelwell")
KITS = ("slidac", "transformer", "fuse_f1", "power", "inverter", "protect", "relay", "control", "estop", "tablet")
IGNORE = ("floor_glow_vis",)               # 光の表現で、物ではない


def parts_of(asm):
    return {ch.name: (ch.obj.val() if hasattr(ch.obj, "val") else ch.obj) for ch in asm.children}


def dist(parts, a, b):
    return round(parts[a].distance(parts[b]), 2)


def nearest(a, b):
    """部品の集まり a と b の、最も近い距離 [mm]。外形の箱どうしの距離で遠い組を除き、必要な組だけ正確に測る"""
    ba, bb = ({k: v.BoundingBox() for k, v in s.items()} for s in (a, b))
    apart = lambda p, q: sum(max(getattr(p, f"{i}min") - getattr(q, f"{i}max"), getattr(q, f"{i}min") - getattr(p, f"{i}max"), 0) ** 2 for i in "xyz") ** 0.5
    best = float("inf")
    for low, i, j in sorted((apart(ba[i], bb[j]), i, j) for i in a for j in b):
        if low >= best:                    # これより後の組は、箱どうしでもこれより遠い
            break
        best = min(best, a[i].distance(b[j]))
    return best


def _near(a, b):
    return all(getattr(a, f"{i}min") < getattr(b, f"{i}max") and getattr(b, f"{i}min") < getattr(a, f"{i}max") for i in "xyz")


def _hits(parts, bb, xs, ys):
    out = []
    for a in xs:
        for b in ys:
            if a != b and _near(bb[a], bb[b]):
                v = parts[a].intersect(parts[b]).Volume()
                if v > 0.05:
                    out.append((a, b, round(v, 2)))
    return out


def report(parts):
    """重なりを調べて表示し、見つかった数を返す。配線は、端子に差し込む形で描いているので調べない"""
    bb = {k: v.BoundingBox() for k, v in parts.items()}
    keys = [k for k in parts if k not in IGNORE and not k.startswith("wire_")]
    kit_of = lambda k: next((n for n in KITS if k.startswith(n + "_")), None)
    cart = [k for k in keys if k.startswith(CART)]
    kits = [k for k in keys if k not in cart and kit_of(k)]
    fixed = [k for k in keys if k not in cart and k not in kits]
    inside = [k for k in cart if k.startswith(("cart_tray", "cart_battery", "cart_s3", "cart_imu"))]
    found = {
        "cart vs fixed": _hits(parts, bb, cart, fixed),
        "fixed vs fixed": [h for i, a in enumerate(fixed) for h in _hits(parts, bb, [a], fixed[i + 1:])],
        "cart electronics vs cart": _hits(parts, bb, inside, [k for k in cart if k not in inside]),
        "boards vs course": _hits(parts, bb, kits, fixed + cart),
        "board vs board": [h for i, a in enumerate(kits) for h in _hits(parts, bb, [a], [b for b in kits[i + 1:] if kit_of(b) != kit_of(a)])],
    }
    for name, h in found.items():
        print(f"{name}:", h[:8] or "none")
    return sum(map(len, found.values()))
