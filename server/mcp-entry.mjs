/**
 * @fileoverview Zero-tool MCP JSON-RPC 2.0 stdio supervisor for `bridge-daemon.mjs`.
 * Consumes 0 context tokens (`tools/list` -> `[]`) and shuts down cleanly when host closes stdin.
 */

import { spawn } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const SERVER_DIR = dirname(fileURLToPath(import.meta.url));
const PLUGIN_MANIFEST = join(dirname(SERVER_DIR), 'plugin.json');
const DAEMON_PATH = join(SERVER_DIR, 'bridge-daemon.mjs');

const SUPPORTED_VERSIONS = new Set(['2025-11-25', '2025-06-18', '2025-03-26', '2024-11-05']);
const DEFAULT_VERSION = '2025-03-26';

export function readPluginVersion() {
  try {
    if (existsSync(PLUGIN_MANIFEST)) {
      const parsed = JSON.parse(readFileSync(PLUGIN_MANIFEST, 'utf8'));
      if (typeof parsed?.version === 'string' && parsed.version.trim()) {
        return parsed.version.trim();
      }
    }
  } catch {
    // Fallback below
  }
  return '1.0.0';
}

/**
 * Pure JSON-RPC 2.0 handler for 0-tool MCP stdio lifecycle.
 */
export function handleMcpJsonRpcMessage(msg, serverVersion = '1.0.0') {
  if (!msg || typeof msg !== 'object') return null;
  if (!Object.prototype.hasOwnProperty.call(msg, 'id') || msg.id === undefined) {
    return null;
  }

  const id = msg.id;
  const method = String(msg.method || '');

  if (method === 'initialize') {
    const requested = String(msg.params?.protocolVersion || '').trim();
    const protocolVersion = SUPPORTED_VERSIONS.has(requested) ? requested : DEFAULT_VERSION;
    return {
      jsonrpc: '2.0',
      id,
      result: {
        protocolVersion,
        capabilities: { tools: {} },
        serverInfo: { name: 'quota-rings-host', version: serverVersion },
      },
    };
  }
  if (method === 'ping') return { jsonrpc: '2.0', id, result: {} };
  if (method === 'tools/list') return { jsonrpc: '2.0', id, result: { tools: [] } };
  if (method === 'resources/list') return { jsonrpc: '2.0', id, result: { resources: [] } };
  if (method === 'resources/templates/list') {
    return { jsonrpc: '2.0', id, result: { resourceTemplates: [] } };
  }
  if (method === 'prompts/list') return { jsonrpc: '2.0', id, result: { prompts: [] } };

  return {
    jsonrpc: '2.0',
    id,
    error: { code: -32601, message: `Method not found: ${method}` },
  };
}

function startSupervisor() {
  const version = readPluginVersion();
  let shuttingDown = false;
  let daemonChild = null;
  let respawnTimer = null;
  let rapidCrashCount = 0;
  let lastSpawnMs = 0;

  function spawnDaemon() {
    if (shuttingDown) return;
    lastSpawnMs = Date.now();
    const child = spawn(process.execPath, [DAEMON_PATH], {
      cwd: SERVER_DIR,
      windowsHide: true,
      stdio: ['pipe', 'ignore', 'pipe'],
    });
    daemonChild = child;

    child.stderr?.on('data', (chunk) => {
      try {
        process.stderr.write(chunk);
      } catch {
        // Ignore stderr pipe errors
      }
    });

    child.on('exit', (code) => {
      if (daemonChild === child) daemonChild = null;
      if (shuttingDown) return;

      const ranMs = Date.now() - lastSpawnMs;
      let delayMs = code === 0 ? 150 : 400;
      if (code !== 0 && ranMs < 10_000) {
        rapidCrashCount += 1;
        delayMs = Math.min(30_000, 1000 * 2 ** Math.min(rapidCrashCount - 1, 5));
      } else {
        rapidCrashCount = 0;
      }

      if (respawnTimer) clearTimeout(respawnTimer);
      respawnTimer = setTimeout(() => {
        respawnTimer = null;
        spawnDaemon();
      }, delayMs);
    });

    child.on('error', () => {
      // Handled via exit/backoff
    });
  }

  function shutdown() {
    if (shuttingDown) return;
    shuttingDown = true;
    if (respawnTimer) {
      clearTimeout(respawnTimer);
      respawnTimer = null;
    }
    const child = daemonChild;
    if (!child) {
      process.exit(0);
      return;
    }
    const forceTimer = setTimeout(() => {
      try { child.kill(); } catch {}
      process.exit(0);
    }, 1800);
    forceTimer.unref?.();

    child.once('exit', () => {
      clearTimeout(forceTimer);
      process.exit(0);
    });
    try {
      child.stdin?.write('SHUTDOWN_DISPOSE\n');
      child.stdin?.end();
    } catch {
      try { child.kill(); } catch {}
      process.exit(0);
    }
  }

  let framingMode = 'line';
  let rawBuffer = Buffer.alloc(0);

  function writeResponse(payload, mode) {
    const serialized = JSON.stringify(payload);
    if (mode === 'lsp') {
      const len = Buffer.byteLength(serialized, 'utf8');
      process.stdout.write(`Content-Length: ${len}\r\n\r\n${serialized}`);
    } else {
      process.stdout.write(`${serialized}\n`);
    }
  }

  function dispatch(parsed, mode) {
    if (Array.isArray(parsed)) {
      const out = parsed.map((item) => handleMcpJsonRpcMessage(item, version)).filter(Boolean);
      if (out.length > 0) writeResponse(out, mode);
      return;
    }
    const res = handleMcpJsonRpcMessage(parsed, version);
    if (res) writeResponse(res, mode);
  }

  function drainBuffer() {
    while (rawBuffer.length > 0) {
      const preview = rawBuffer.toString('utf8', 0, Math.min(rawBuffer.length, 64));
      if (/^\s*Content-Length:/i.test(preview)) {
        framingMode = 'lsp';
        const headerEnd = rawBuffer.indexOf('\r\n\r\n');
        if (headerEnd === -1) return;
        const headerText = rawBuffer.toString('utf8', 0, headerEnd);
        const match = headerText.match(/Content-Length:\s*(\d+)/i);
        if (!match) {
          rawBuffer = rawBuffer.subarray(headerEnd + 4);
          continue;
        }
        const bodyLen = Number(match[1]);
        const totalEnd = headerEnd + 4 + bodyLen;
        if (rawBuffer.length < totalEnd) return;
        const bodyStr = rawBuffer.toString('utf8', headerEnd + 4, totalEnd);
        rawBuffer = rawBuffer.subarray(totalEnd);
        try {
          dispatch(JSON.parse(bodyStr), 'lsp');
        } catch {
          // Ignore malformed JSON
        }
        continue;
      }

      const nlIdx = rawBuffer.indexOf(0x0a);
      if (nlIdx === -1) return;
      const lineStr = rawBuffer.toString('utf8', 0, nlIdx).trim();
      rawBuffer = rawBuffer.subarray(nlIdx + 1);
      if (!lineStr) continue;
      try {
        dispatch(JSON.parse(lineStr), framingMode);
      } catch {
        // Ignore non-JSON lines
      }
    }
  }

  process.stdin.on('data', (chunk) => {
    rawBuffer = Buffer.concat([rawBuffer, Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk), 'utf8')]);
    drainBuffer();
  });
  process.stdin.on('end', shutdown);
  process.stdin.on('close', shutdown);
  process.on('SIGTERM', shutdown);
  process.on('SIGINT', shutdown);

  spawnDaemon();
  process.stdin.resume();
}

const invokedPath = process.argv[1] ? resolve(process.argv[1]) : '';
if (invokedPath && invokedPath === fileURLToPath(import.meta.url)) {
  startSupervisor();
}
