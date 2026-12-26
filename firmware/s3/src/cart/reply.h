// コマンドへの返事。USB に出し、地上から無線で届いたコマンドなら地上にも送る
#pragma once
void say(const char *fmt, ...) __attribute__((format(printf, 1, 2)));
