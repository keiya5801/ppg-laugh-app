# -*- coding: utf-8 -*-
"""計測アプリをローカルで開くためのサーバ。

python3 serve.py          → Chrome で http://localhost:8770 を開く
python3 serve.py --mock   → 実機なしで試す（模擬デバイス）

Web Bluetooth は https か localhost でしか使えないので、ファイルを直接開かずにこのサーバを使う。
外部には公開しない（127.0.0.1 だけで待ち受ける）。
"""
import argparse
import functools
import http.server
import os
import webbrowser

ap = argparse.ArgumentParser()
ap.add_argument("--port", type=int, default=8770)
ap.add_argument("--mock", action="store_true")
ap.add_argument("--no-browser", action="store_true")
a = ap.parse_args()
root = os.path.dirname(os.path.abspath(__file__))


class AppHandler(http.server.SimpleHTTPRequestHandler):
    extensions_map = {**http.server.SimpleHTTPRequestHandler.extensions_map, ".js": "text/javascript", ".mjs": "text/javascript"}

    def end_headers(self):
        self.send_header("Cache-Control", "no-store")  # 更新したファイルをすぐ反映する
        super().end_headers()

    def log_message(self, *args):
        pass


Handler = functools.partial(AppHandler, directory=root)
url = f"http://localhost:{a.port}/" + ("?mock=1" if a.mock else "")
print(f"{url} を Chrome か Edge で開く（止めるときは Ctrl+C）")
if not a.no_browser:
    webbrowser.open(url)
server = http.server.ThreadingHTTPServer(("127.0.0.1", a.port), Handler)
try:
    server.serve_forever()
except KeyboardInterrupt:
    print("\nサーバを止めました")
finally:
    server.server_close()
