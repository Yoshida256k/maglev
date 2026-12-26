#include "params.h"
#include <Arduino.h>
#include <Preferences.h>

namespace prm {

#define X(name, def, lo, hi, unit) double name = def;
PARAM_LIST(X)
#undef X

struct Entry {
  const char *name;
  double *v;
  double def, lo, hi;
  const char *unit;
};
static const Entry TABLE[] = {
#define X(name, def, lo, hi, unit) {#name, &name, def, lo, hi, unit},
    PARAM_LIST(X)
#undef X
};
static const char *NVS_NAME = "maglev-inv";

static bool inRange(const Entry &e, double v) { return v >= e.lo && v <= e.hi; }  // NaN は false

static const Entry *find(const char *name) {
  for (auto &e : TABLE)
    if (!strcmp(e.name, name)) return &e;
  return nullptr;
}

// NVS のキーは 15 文字までなので、名前のハッシュを使う
static void key(const Entry &e, char out[12]) {
  uint32_t h = 2166136261u;
  for (const char *p = e.name; *p; p++) h = (h ^ (uint8_t)*p) * 16777619u;
  snprintf(out, 12, "p%08lx", (unsigned long)h);
}

void load() {
  Preferences p;
  if (!p.begin(NVS_NAME, true)) return;  // まだ保存していない
  char k[12];
  for (auto &e : TABLE) {
    key(e, k);
    double v = p.isKey(k) ? p.getDouble(k, e.def) : e.def;
    *e.v = inRange(e, v) ? v : e.def;
    if (*e.v != e.def) Serial.printf("[ground] saved param %s=%g\n", e.name, *e.v);
  }
  p.end();
}

bool save() {
  Preferences p;
  if (!p.begin(NVS_NAME, false)) return false;
  bool ok = true;
  char k[12];
  for (auto &e : TABLE) {
    key(e, k);
    if ((p.isKey(k) ? p.getDouble(k, e.def) : e.def) == *e.v) continue;  // 変わったものだけ書く
    ok &= p.putDouble(k, *e.v) == sizeof(double);
  }
  p.end();
  return ok;
}

void defaults() {
  for (auto &e : TABLE) *e.v = e.def;
}

bool set(const char *name, double v) {
  const Entry *e = find(name);
  if (!e) {
    Serial.printf("ERR INV unknown parameter %s\n", name);
    return false;
  }
  if (!inRange(*e, v)) {
    Serial.printf("ERR INV %s out of range %g-%g\n", name, e->lo, e->hi);
    return false;
  }
  *e->v = v;
  return true;
}

bool print(const char *name) {
  bool found = false;
  for (auto &e : TABLE) {
    if (name && strcmp(e.name, name)) continue;
    Serial.printf("PRM %s=%g def=%g min=%g max=%g unit=%s\n", e.name, *e.v, e.def, e.lo, e.hi, e.unit);
    found = true;
  }
  if (!found) Serial.printf("ERR INV unknown parameter %s\n", name);
  return found;
}

}  // namespace prm
