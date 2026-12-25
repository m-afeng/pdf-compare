#!/usr/bin/env node
// SPDX-License-Identifier: LicenseRef-MITNC-1.1
// Rights-Reserved: TDM reserved under EU 2019/790 Art. 4(3), subject to LICENSE
/**
 * 无头 Chrome 截图 / 交互验证工具（通过 CDP 驱动）。
 *
 *   node tools/shot.mjs --url=http://127.0.0.1:8899/?demo=1 --out=/tmp/a.png \
 *        --wait=6000 --eval='...js...' --eval-wait=3000 --w=1680 --h=1050
 *
 * 除截图外，会把页面的 console 输出与未捕获异常打印到 stdout。
 */
import { spawn } from 'node:child_process';
import { writeFileSync, rmSync } from 'node:fs';
import { setTimeout as sleep } from 'node:timers/promises';

const CHROME = '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';

const argv = process.argv.slice(2);
const opt = {};
for (const a of argv) {
  const m = a.match(/^--([a-zA-Z-]+)=([\s\S]*)$/);
  if (m) opt[m[1]] = m[2];
}
const url = opt.url || 'about:blank';
const out = opt.out || '/tmp/shot.png';
const width = Number(opt.w || 1680);
const height = Number(opt.h || 1050);
const waitMs = Number(opt.wait || 4000);
const evalJs = opt.eval || '';
const evalWait = Number(opt['eval-wait'] || 2500);
const port = 9500 + Math.floor(Math.random() * 300);

const profileDir = `/tmp/pdfcompare-shot-${port}`;
try { rmSync(profileDir, { recursive: true, force: true }); } catch {}

const chrome = spawn(CHROME, [
  '--headless=new',
  '--no-sandbox',
  '--disable-gpu',
  '--disable-crashpad',
  '--disable-breakpad',
  '--disable-extensions',
  '--mute-audio',
  '--hide-scrollbars',
  `--user-data-dir=${profileDir}`,
  `--remote-debugging-port=${port}`,
  '--window-size=' + width + ',' + height,
  'about:blank',
], { stdio: 'ignore', detached: false });

const cleanup = () => {
  try { chrome.kill('SIGKILL'); } catch {}
  try { rmSync(profileDir, { recursive: true, force: true }); } catch {}
};
process.on('exit', cleanup);

function delay(ms) { return sleep(ms); }

async function waitForDevtools(timeout = 30000) {
  const t0 = Date.now();
  while (Date.now() - t0 < timeout) {
    try {
      const res = await fetch(`http://127.0.0.1:${port}/json/version`);
      if (res.ok) return await res.json();
    } catch {}
    await delay(200);
  }
  throw new Error('devtools not ready');
}

class CDP {
  constructor(wsUrl) {
    this.ws = new WebSocket(wsUrl);
    this.id = 0;
    this.pending = new Map();
    this.handlers = [];
    this.logs = [];
    this.errors = [];
    this.open = new Promise((resolve, reject) => {
      this.ws.addEventListener('open', () => resolve());
      this.ws.addEventListener('error', (e) => reject(e));
    });
    this.ws.addEventListener('message', (ev) => {
      const msg = JSON.parse(ev.data);
      if (msg.id != null && this.pending.has(msg.id)) {
        const { resolve, reject } = this.pending.get(msg.id);
        this.pending.delete(msg.id);
        if (msg.error) reject(new Error(msg.error.message)); else resolve(msg.result);
        return;
      }
      for (const h of this.handlers) h(msg);
    });
  }
  send(method, params = {}) {
    const id = ++this.id;
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      this.ws.send(JSON.stringify({ id, method, params }));
    });
  }
  on(fn) { this.handlers.push(fn); }
  close() { try { this.ws.close(); } catch {} }
}

function addLog(cdp, text, kind = 'log') {
  cdp.logs.push(`[${kind}] ${text}`);
}

async function main() {
  await waitForDevtools();
  const list = await (await fetch(`http://127.0.0.1:${port}/json/list`)).json();
  const page = list.find((t) => t.type === 'page');
  if (!page) throw new Error('no page target');

  const cdp = new CDP(page.webSocketDebuggerUrl);
  await cdp.open;

  cdp.on((msg) => {
    if (msg.method === 'Runtime.consoleAPICalled') {
      const args = (msg.params.args || []).map((a) => a.value ?? a.description ?? a.type).join(' ');
      addLog(cdp, args, msg.params.type);
    } else if (msg.method === 'Runtime.exceptionThrown') {
      const d = msg.params.exceptionDetails;
      const txt = d.exception?.description || d.text;
      cdp.errors.push(txt);
      addLog(cdp, txt, 'EXCEPTION');
    } else if (msg.method === 'Log.entryAdded') {
      const e = msg.params.entry;
      addLog(cdp, `${e.level}: ${e.text}`, 'log');
    } else if (msg.method === 'Page.loadEventFired') {
      cdp.loaded = true;
    }
  });

  await cdp.send('Page.enable');
  await cdp.send('Runtime.enable');
  await cdp.send('Log.enable');
  await cdp.send('Emulation.setDeviceMetricsOverride', {
    width, height, deviceScaleFactor: Number(opt.dpr || 1), mobile: false,
  });

  await cdp.send('Page.navigate', { url });
  const t0 = Date.now();
  while (!cdp.loaded && Date.now() - t0 < 20000) await delay(100);
  await delay(waitMs);

  if (evalJs) {
    try {
      const r = await cdp.send('Runtime.evaluate', {
        expression: evalJs, awaitPromise: true, returnByValue: true,
        userGesture: true,      // 让 window.open / 下载等需要用户手势的动作可以执行
      });
      if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description || r.exceptionDetails.text);
      if (r.result && r.result.value !== undefined) console.log('EVAL RESULT:', JSON.stringify(r.result.value));
    } catch (e) {
      console.log('EVAL ERROR:', e.message);
    }
    await delay(evalWait);
  }

  await cdp.send('Emulation.setDeviceMetricsOverride', {
    width, height, deviceScaleFactor: Number(opt.dpr || 1), mobile: false,
  });
  const shot = await cdp.send('Page.captureScreenshot', { format: 'png', captureBeyondViewport: false });
  writeFileSync(out, Buffer.from(shot.data, 'base64'));

  console.log('SCREENSHOT:', out);
  console.log('CONSOLE:', cdp.logs.length ? '\n  ' + cdp.logs.slice(-40).join('\n  ') : '(none)');
  if (cdp.errors.length) {
    console.log('ERRORS:', '\n  ' + cdp.errors.join('\n  '));
    cdp.close();
    process.exit(1);
  }
  cdp.close();
  process.exit(0);
}

main().catch((e) => {
  console.error('FAILED:', e);
  process.exit(2);
});
