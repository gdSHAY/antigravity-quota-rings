/**
 * @fileoverview Lightweight CDP bridge daemon that mounts `widget.js` into Antigravity 2.0
 * windows and pushes live quota + on-demand detail telemetry from `quota-client.mjs`.
 */

import { appendFileSync, existsSync, readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { fetchDetailSnapshot, fetchQuotaSnapshot } from './quota-client.mjs';

const SERVER_DIR = dirname(fileURLToPath(import.meta.url));
const PLUGIN_ROOT = dirname(SERVER_DIR);
const WIDGET_PATH = join(SERVER_DIR, 'widget.js');
const LOG_PATH = join(PLUGIN_ROOT, 'daemon.log');
const WIDGET_VERSION = '1.1.0';

const QUOTA_POLL_MS = 15_000;
const DETAIL_POLL_MS = 3_500;
const CDP_SYNC_MS = 1_500;

function logError(msg) {
  try {
    appendFileSync(LOG_PATH, `[${new Date().toISOString()}] ${msg}\n`, 'utf8');
  } catch {
    // Ignore log write failure
  }
}

function resolveDevToolsPortFiles() {
  const candidates = [];
  if (process.platform === 'win32') {
    const appData = String(process.env.APPDATA || '').trim();
    const localAppData = String(process.env.LOCALAPPDATA || '').trim();
    if (appData) candidates.push(join(appData, 'Antigravity', 'DevToolsActivePort'));
    if (localAppData) candidates.push(join(localAppData, 'Antigravity', 'DevToolsActivePort'));
  } else if (process.platform === 'darwin') {
    const home = homedir();
    candidates.push(join(home, 'Library', 'Application Support', 'Antigravity', 'DevToolsActivePort'));
    candidates.push(join(home, 'Library', 'Application Support', 'antigravity', 'DevToolsActivePort'));
  } else {
    const xdg = String(process.env.XDG_CONFIG_HOME || '').trim();
    const home = homedir();
    if (xdg) candidates.push(join(xdg, 'Antigravity', 'DevToolsActivePort'));
    candidates.push(join(home, '.config', 'Antigravity', 'DevToolsActivePort'));
    candidates.push(join(home, '.config', 'antigravity', 'DevToolsActivePort'));
  }
  return candidates;
}

export function parseDevToolsPortFile(rawText) {
  if (typeof rawText !== 'string' || !rawText) return null;
  const first = rawText.split(/\r?\n/)[0]?.trim() || '';
  if (!/^\d+$/.test(first)) return null;
  const port = Number(first);
  return Number.isInteger(port) && port > 0 && port <= 65535 ? port : null;
}

export function isMainAntigravityTarget(target) {
  if (!target || target.type !== 'page') return false;
  const url = String(target.url || '').trim();
  const wsUrl = String(target.webSocketDebuggerUrl || '').trim();
  const isLoopbackApp = /^https?:\/\/(127\.0\.0\.1|localhost|\[::1\]):\d+(?:\/|$)/i.test(url);
  const isLocalWs = /^ws:\/\/(127\.0\.0\.1|localhost|\[::1\]):\d+\//i.test(wsUrl);
  return isLoopbackApp && isLocalWs;
}

async function discoverCdpTargets() {
  for (const file of resolveDevToolsPortFiles()) {
    if (!existsSync(file)) continue;
    try {
      const port = parseDevToolsPortFile(readFileSync(file, 'utf8'));
      if (!port) continue;
      const res = await fetch(`http://127.0.0.1:${port}/json/list`, {
        signal: AbortSignal.timeout(2500),
      });
      if (!res.ok) continue;
      const list = await res.json();
      if (Array.isArray(list)) {
        return list.filter(isMainAntigravityTarget);
      }
    } catch {
      // Port may be stale; try next candidate
    }
  }
  return [];
}

function evaluateViaCdp(wsUrl, expression, timeoutMs = 4000) {
  return new Promise((resolvePromise, rejectPromise) => {
    let ws = null;
    let settled = false;
    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      try { ws?.close?.(); } catch {}
      rejectPromise(new Error('CDP evaluate timeout'));
    }, timeoutMs);
    timer.unref?.();

    const done = (ok, val) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      try { ws?.close?.(); } catch {}
      if (ok) resolvePromise(val);
      else rejectPromise(val instanceof Error ? val : new Error(String(val)));
    };

    try {
      ws = new WebSocket(wsUrl);
    } catch (err) {
      done(false, err);
      return;
    }

    ws.addEventListener(
      'open',
      () => {
        try {
          ws.send(
            JSON.stringify({
              id: 1,
              method: 'Runtime.evaluate',
              params: {
                expression,
                returnByValue: true,
              },
            })
          );
        } catch (err) {
          done(false, err);
        }
      },
      { once: true }
    );

    ws.addEventListener('message', (ev) => {
      try {
        const msg = JSON.parse(typeof ev.data === 'string' ? ev.data : String(ev.data || ''));
        if (msg?.id === 1) {
          done(true, msg.result?.result?.value);
        }
      } catch {
        // Ignore unrelated frames
      }
    });

    ws.addEventListener('error', () => done(false, new Error('CDP WebSocket error')), { once: true });
    ws.addEventListener('close', () => done(false, new Error('CDP WebSocket closed')), { once: true });
  });
}

export async function startBridgeDaemon() {
  let widgetSource = readFileSync(WIDGET_PATH, 'utf8');
  let lastSnapshot = await fetchQuotaSnapshot();
  let lastDetail = null;
  let lastDetailCascadeId = '';
  let lastQuotaPollMs = Date.now();
  let lastDetailPollMs = 0;
  let shuttingDown = false;
  let syncing = false;
  const knownTargets = new Set();

  async function syncTargets() {
    if (shuttingDown || syncing) return;
    syncing = true;
    try {
      if (Date.now() - lastQuotaPollMs >= QUOTA_POLL_MS) {
        lastSnapshot = await fetchQuotaSnapshot();
        lastQuotaPollMs = Date.now();
      }

      const targets = await discoverCdpTargets();
      let needForceRefresh = false;
      let anyDetailOpen = false;
      let activeCascadeId = '';

      for (const t of targets) {
        const wsUrl = String(t.webSocketDebuggerUrl || '');
        if (!wsUrl) continue;
        knownTargets.add(wsUrl);

        try {
          const probe = await evaluateViaCdp(
            wsUrl,
            `(() => {
              const w = globalThis.__agQuotaRings;
              if (!w || w.version !== ${JSON.stringify(WIDGET_VERSION)}) {
                return { mounted: false, refresh: false, detailOpen: false, cascadeId: '' };
              }
              return typeof w.getClientState === 'function'
                ? w.getClientState()
                : { mounted: Boolean(w.ensureAlive?.()), refresh: Boolean(w.consumeRefreshRequest?.()), detailOpen: false, cascadeId: '' };
            })()`
          );

          if (probe?.refresh) needForceRefresh = true;
          if (probe?.detailOpen) {
            anyDetailOpen = true;
            if (probe.cascadeId && !activeCascadeId) activeCascadeId = probe.cascadeId;
          }

          if (!probe?.mounted) {
            widgetSource = readFileSync(WIDGET_PATH, 'utf8');
            await evaluateViaCdp(
              wsUrl,
              `${widgetSource}\nglobalThis.__agQuotaRings?.update?.(${JSON.stringify(lastSnapshot)});${
                lastDetail ? `\nglobalThis.__agQuotaRings?.updateDetail?.(${JSON.stringify(lastDetail)});` : ''
              }`
            );
          } else if (probe?.detailOpen && lastDetail) {
            await evaluateViaCdp(
              wsUrl,
              `globalThis.__agQuotaRings?.updateDetail?.(${JSON.stringify(lastDetail)});`
            );
          } else {
            await evaluateViaCdp(
              wsUrl,
              `globalThis.__agQuotaRings?.update?.(${JSON.stringify(lastSnapshot)});`
            );
          }
        } catch (err) {
          logError(`Target sync failed: ${err?.message || String(err)}`);
        }
      }

      if (needForceRefresh && !shuttingDown) {
        if (anyDetailOpen) {
          lastDetail = await fetchDetailSnapshot(activeCascadeId);
          lastDetailCascadeId = activeCascadeId;
          lastDetailPollMs = Date.now();
          if (lastDetail?.quota) {
            lastSnapshot = lastDetail.quota;
            lastQuotaPollMs = Date.now();
          }
        } else {
          lastSnapshot = await fetchQuotaSnapshot();
          lastQuotaPollMs = Date.now();
        }
        for (const t of targets) {
          const wsUrl = String(t.webSocketDebuggerUrl || '');
          if (!wsUrl) continue;
          try {
            const expr = anyDetailOpen && lastDetail
              ? `globalThis.__agQuotaRings?.updateDetail?.(${JSON.stringify(lastDetail)});`
              : `globalThis.__agQuotaRings?.update?.(${JSON.stringify(lastSnapshot)});`;
            await evaluateViaCdp(wsUrl, expr);
          } catch {
            // Ignore transient close
          }
        }
      } else if (
        anyDetailOpen &&
        !shuttingDown &&
        (!lastDetail ||
          activeCascadeId !== lastDetailCascadeId ||
          Date.now() - lastDetailPollMs >= DETAIL_POLL_MS)
      ) {
        lastDetail = await fetchDetailSnapshot(activeCascadeId);
        lastDetailCascadeId = activeCascadeId;
        lastDetailPollMs = Date.now();
        if (lastDetail?.quota) {
          lastSnapshot = lastDetail.quota;
          lastQuotaPollMs = Date.now();
        }
        for (const t of targets) {
          const wsUrl = String(t.webSocketDebuggerUrl || '');
          if (!wsUrl) continue;
          try {
            await evaluateViaCdp(
              wsUrl,
              `globalThis.__agQuotaRings?.updateDetail?.(${JSON.stringify(lastDetail)});`
            );
          } catch {
            // Ignore transient close
          }
        }
      }
    } catch (err) {
      logError(`Sync loop error: ${err?.message || String(err)}`);
    } finally {
      syncing = false;
    }
  }

  async function shutdown({ disposeWindows = false } = {}) {
    if (shuttingDown) return;
    shuttingDown = true;
    clearInterval(timer);

    if (disposeWindows) {
      const targets = await discoverCdpTargets().catch(() => []);
      const urls = new Set([
        ...knownTargets,
        ...targets.map((t) => String(t.webSocketDebuggerUrl || '')).filter(Boolean),
      ]);
      await Promise.allSettled(
        [...urls].map((wsUrl) =>
          evaluateViaCdp(wsUrl, 'globalThis.__agQuotaRings?.dispose?.();', 1500)
        )
      );
    }
    process.exit(0);
  }

  let stdinBuf = '';
  let sawDispose = false;
  process.stdin.setEncoding('utf8');
  process.stdin.on('data', (chunk) => {
    stdinBuf += String(chunk || '');
    if (stdinBuf.includes('SHUTDOWN_DISPOSE')) {
      sawDispose = true;
      void shutdown({ disposeWindows: true });
    } else if (stdinBuf.length > 2048) {
      stdinBuf = stdinBuf.slice(-512);
    }
  });
  process.stdin.on('end', () => void shutdown({ disposeWindows: sawDispose }));
  process.stdin.on('close', () => void shutdown({ disposeWindows: sawDispose }));
  process.on('SIGTERM', () => void shutdown({ disposeWindows: true }));
  process.on('SIGINT', () => void shutdown({ disposeWindows: true }));
  process.stdin.resume();

  void syncTargets();
  const timer = setInterval(() => void syncTargets(), CDP_SYNC_MS);
  timer.unref?.();
}

const invokedPath = process.argv[1] ? resolve(process.argv[1]) : '';
if (invokedPath && invokedPath === fileURLToPath(import.meta.url)) {
  void startBridgeDaemon();
}
