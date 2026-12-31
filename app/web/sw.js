// オフライン用キャッシュ。ファイルを更新したら VERSION を上げる
// 同じ github.io ドメインの他アプリとキャッシュを共有するため、名前に接頭辞を付けて自分の分だけ消す
const PREFIX = "maglev-fgen-";
const VERSION = PREFIX + "v34";
const FILES = [
  "./", "index.html", "style.css", "drive.css", "manifest.webmanifest",
  "js/app.js", "js/transport.js", "js/util.js",
  "js/drive/autocal.js", "js/drive/autoview.js", "js/drive/course.js", "js/drive/drive.js", "js/drive/drivetext.js", "js/drive/field.js", "js/drive/identify.js", "js/drive/markup.js", "js/drive/outlook.js", "js/drive/params.js", "js/drive/record.js", "js/drive/sensors.js", "js/drive/slip.js", "js/drive/trend.js",
  "js/scope/audio.js", "js/scope/capture.js", "js/scope/generators.js", "js/scope/inverter.js", "js/scope/measure.js", "js/scope/menudefs.js", "js/scope/menus.js", "js/scope/readouts.js", "js/scope/scope.js", "js/scope/signals.js", "js/scope/sim.js", "js/scope/state.js",
  "icons/icon.svg", "icons/icon-192.png", "icons/icon-512.png",
];

self.addEventListener("install", (e) => {
  e.waitUntil(caches.open(VERSION).then((c) => c.addAll(FILES)).then(() => self.skipWaiting()));
});

self.addEventListener("activate", (e) => {
  e.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(keys.filter((k) => k.startsWith(PREFIX) && k !== VERSION).map((k) => caches.delete(k))))
      .then(() => self.clients.claim())
  );
});

// ネット優先 (更新をすぐ反映)、オフライン時はキャッシュ
self.addEventListener("fetch", (e) => {
  if (e.request.method !== "GET") return;
  e.respondWith(
    fetch(e.request)
      .then((res) => {
        const copy = res.clone();
        caches.open(VERSION).then((c) => c.put(e.request, copy));
        return res;
      })
      .catch(() => caches.match(e.request, { ignoreSearch: true }))
  );
});
