// 画面の確認に使うブラウザ。入っている Chrome を使い、なければ playwright のもの（npx playwright install chromium）を使う
import { chromium } from "playwright";

export const launch = (o = {}) => chromium.launch({ channel: "chrome", ...o }).catch(() => chromium.launch(o));
