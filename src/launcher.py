#!/usr/bin/env python3
# -*- coding: utf-8 -*-
# SPDX-License-Identifier: LicenseRef-MITNC-1.1
# Rights-Reserved: TDM reserved under EU 2019/790 Art. 4(3), subject to LICENSE
"""
PDF 对比 — 启动器 / 本地静态服务（macOS / Windows / Linux 通用，只依赖 Python 3.8+ 标准库）

启动一个只监听 127.0.0.1 的本地服务，然后用默认浏览器打开工具页面。
再次启动会复用已在运行的服务，不会重复起进程。

用法：
    python3 launcher.py              启动并打开浏览器（前台运行，Ctrl+C 退出）
    python3 launcher.py --no-open    只启动，不开浏览器
    python3 launcher.py --detach     启动到后台后立即返回（macOS 的 .app 默认如此）
    python3 launcher.py --port 8080  指定端口（默认 52100，被占用则顺延）
    python3 launcher.py --serve PORT 内部用：后台服务进程
"""
import http.server
import json
import os
import socket
import socketserver
import subprocess
import sys
import tempfile
import threading
import time
import urllib.request
import webbrowser

IDLE_TIMEOUT = 12 * 60 * 60      # 12 小时无请求才退出（页面开着时有心跳，不会被回收）
STATE = os.path.join(tempfile.gettempdir(), 'pdf-compare-state.json')

# 固定端口：让每次打开的地址都是同一个，浏览器里的旧标签页/收藏不会失效
PORT_CANDIDATES = (52100, 52101, 52102, 52103, 52104)
LOG = os.path.join(tempfile.gettempdir(), 'pdf-compare-server.log')

IS_WINDOWS = os.name == 'nt'
IS_MAC = sys.platform == 'darwin'
FROZEN = bool(getattr(sys, 'frozen', False))      # PyInstaller 打包后的可执行文件


def say(msg, err=False):
    """打印中文提示；终端编码不支持时不至于崩溃（Windows 旧控制台）"""
    stream = sys.stderr if err else sys.stdout
    if stream is None:                            # 无控制台的窗口化打包
        return
    try:
        stream.write(msg + '\n')
        stream.flush()
    except UnicodeEncodeError:
        stream.write(msg.encode('ascii', 'replace').decode('ascii') + '\n')
    except Exception:
        pass


def web_root():
    """按顺序找前端资源目录：PyInstaller 包内 → 脚本旁边的 web/ → macOS .app 的 Resources/web"""
    here = os.path.dirname(os.path.abspath(__file__))
    candidates = []
    meipass = getattr(sys, '_MEIPASS', None)
    if meipass:
        candidates.append(os.path.join(meipass, 'web'))
    candidates.append(os.path.join(here, 'web'))
    candidates.append(os.path.join(os.path.dirname(here), 'Resources', 'web'))
    for c in candidates:
        if os.path.isfile(os.path.join(c, 'index.html')):
            return c
    return candidates[0]


def in_mac_app():
    return IS_MAC and '.app/Contents/' in os.path.abspath(__file__)


class Handler(http.server.SimpleHTTPRequestHandler):
    last_request = time.time()
    root = None

    def __init__(self, *args, **kwargs):
        super().__init__(*args, directory=Handler.root or web_root(), **kwargs)

    def log_message(self, *args):
        pass

    # 保证 ES module / wasm 等在各平台上都有正确的 MIME（Windows 会读注册表，可能给出 text/plain）
    extensions_map = {
        **http.server.SimpleHTTPRequestHandler.extensions_map,
        '.js': 'text/javascript',
        '.mjs': 'text/javascript',
        '.css': 'text/css',
        '.html': 'text/html',
        '.json': 'application/json',
        '.pdf': 'application/pdf',
        '.png': 'image/png',
        '.wasm': 'application/wasm',
    }

    def end_headers(self):
        path = self.path.split('?')[0]
        if path in ('/', '/index.html', '/healthz') or path.endswith(('.html', '.js', '.mjs', '.css')):
            self.send_header('Cache-Control', 'no-store')
        else:
            self.send_header('Cache-Control', 'public, max-age=3600')
        super().end_headers()

    def do_GET(self):
        Handler.last_request = time.time()
        if self.path.startswith('/healthz'):
            self.send_response(200)
            self.send_header('Content-Type', 'text/plain; charset=utf-8')
            self.end_headers()
            self.wfile.write(b'ok')
            return
        super().do_GET()


class Server(socketserver.ThreadingMixIn, http.server.HTTPServer):
    daemon_threads = True
    # Windows 上 SO_REUSEADDR 允许多个进程绑同一端口，会让「端口被占用就顺延」失效，所以只在 POSIX 上开
    allow_reuse_address = not IS_WINDOWS


def read_state():
    try:
        with open(STATE, 'r', encoding='utf-8') as f:
            return json.load(f)
    except Exception:
        return None


def write_state(port, pid):
    try:
        with open(STATE, 'w', encoding='utf-8') as f:
            json.dump({'port': port, 'pid': pid}, f)
    except Exception:
        pass


def clear_state():
    try:
        os.remove(STATE)
    except OSError:
        pass


def healthy(port, timeout=0.5):
    try:
        # 绕过系统代理：本机地址不该走代理
        opener = urllib.request.build_opener(urllib.request.ProxyHandler({}))
        with opener.open('http://127.0.0.1:%d/healthz' % int(port), timeout=timeout) as r:
            return r.read().strip() == b'ok'
    except Exception:
        return False


def bind_server(port=None):
    """优先用指定端口，被占用则顺延，最后退回系统随机端口"""
    if port:
        try:
            return Server(('127.0.0.1', int(port)), Handler)
        except OSError:
            pass
    for p in PORT_CANDIDATES:
        try:
            return Server(('127.0.0.1', p), Handler)
        except OSError:
            continue
    return Server(('127.0.0.1', 0), Handler)


def start_watchdog(srv):
    def watchdog():
        while True:
            time.sleep(30)
            if time.time() - Handler.last_request > IDLE_TIMEOUT:
                srv.shutdown()
                os._exit(0)
    threading.Thread(target=watchdog, daemon=True).start()


def serve(port=None, on_ready=None):
    """在当前进程里跑服务（阻塞）。on_ready(port) 在端口绑定好之后调用。"""
    Handler.root = web_root()
    srv = bind_server(port)
    real_port = srv.server_address[1]
    write_state(int(real_port), os.getpid())
    start_watchdog(srv)
    if on_ready:
        on_ready(int(real_port))
    try:
        srv.serve_forever()
    except KeyboardInterrupt:
        pass
    finally:
        try:
            srv.server_close()
        except Exception:
            pass
        st = read_state()
        if st and st.get('pid') == os.getpid():
            clear_state()


def alert_failure(msg):
    """启动失败时给用户一个可见的反馈（双击 .app / .exe 时终端是看不到的）"""
    try:
        if IS_MAC:
            safe = msg.replace('"', "'")
            subprocess.run(
                ['osascript', '-e',
                 'display alert "PDF 对比 · 启动失败" message "%s" as critical' % safe],
                check=False, timeout=20,
            )
        elif IS_WINDOWS:
            import ctypes
            ctypes.windll.user32.MessageBoxW(0, msg, 'PDF 对比 · 启动失败', 0x10)
    except Exception:
        pass


def open_url(port):
    url = 'http://127.0.0.1:%d/' % int(port)
    try:
        if IS_MAC:
            subprocess.run(['open', url], check=False)
            return
    except Exception:
        pass
    try:
        webbrowser.open(url)
    except Exception:
        pass
    say('如果浏览器没有自动打开，请手动访问：' + url)


def arg_value(argv, name):
    if name in argv:
        i = argv.index(name)
        if i + 1 < len(argv):
            return argv[i + 1]
    return None


def spawn_detached():
    """把服务放到后台独立进程里（父进程可以随即退出）"""
    if FROZEN:
        cmd = [sys.executable, '--serve', 'auto']
    else:
        cmd = [sys.executable, os.path.abspath(__file__), '--serve', 'auto']
    kwargs = {}
    if IS_WINDOWS:
        kwargs['creationflags'] = 0x00000008 | 0x00000200 | 0x08000000   # DETACHED | NEW_PROCESS_GROUP | NO_WINDOW
    else:
        kwargs['start_new_session'] = True
    logf = open(LOG, 'a', encoding='utf-8')
    return subprocess.Popen(cmd, cwd=web_root(), stdout=logf, stderr=logf,
                            stdin=subprocess.DEVNULL, **kwargs)


def main():
    argv = sys.argv[1:]
    if '--help' in argv or '-h' in argv:
        say(__doc__)
        return

    if '--serve' in argv:
        arg = arg_value(argv, '--serve') or 'auto'
        serve(None if arg in ('auto', '') else arg)
        return

    no_open = '--no-open' in argv
    root = web_root()
    if not os.path.isfile(os.path.join(root, 'index.html')):
        msg = '找不到前端资源目录: %s' % root
        say(msg, err=True)
        alert_failure(msg)
        sys.exit(2)

    wanted_port = arg_value(argv, '--port')

    # 已有服务在跑：直接复用
    st = read_state()
    if st and st.get('port') and healthy(st['port']):
        say('PDF 对比已在运行：http://127.0.0.1:%d/' % int(st['port']))
        if not no_open:
            open_url(st['port'])
        return
    clear_state()

    detach = '--detach' in argv or in_mac_app()
    if not detach:
        # 前台模式：当前进程就是服务，关掉窗口 / Ctrl+C 即退出
        def ready(port):
            say('PDF 对比已启动：http://127.0.0.1:%d/   （关闭此窗口或按 Ctrl+C 退出）' % port)
            if not no_open:
                open_url(port)
        try:
            serve(wanted_port, on_ready=ready)
        except Exception as exc:                       # 例如资源缺失、权限问题
            msg = '本地服务没能启动起来：%s' % exc
            say(msg, err=True)
            alert_failure(msg)
            sys.exit(3)
        return

    child = spawn_detached()
    port = 0
    for _ in range(120):                      # 最长约 12 秒
        if child.poll() is not None:
            break
        st = read_state()
        if st and st.get('port'):
            if healthy(st['port'], timeout=0.4):
                port = int(st['port'])
                break
        time.sleep(0.1)

    if not port:
        msg = '本地服务没能启动起来。\n日志：%s' % LOG
        say(msg, err=True)
        if not no_open:
            alert_failure(msg)
        sys.exit(3)

    say('PDF 对比已启动：http://127.0.0.1:%d/' % port)
    if not no_open:
        open_url(port)


if __name__ == '__main__':
    main()
