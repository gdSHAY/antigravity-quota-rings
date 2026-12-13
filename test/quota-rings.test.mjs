import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Script } from 'node:vm';

import {
  buildContextBreakdown,
  buildSessionTelemetry,
  normalizeQuotaSummary,
} from '../server/quota-client.mjs';
import { handleMcpJsonRpcMessage } from '../server/mcp-entry.mjs';
import { isMainAntigravityTarget, parseDevToolsPortFile } from '../server/bridge-daemon.mjs';

const TEST_DIR = dirname(fileURLToPath(import.meta.url));
const WIDGET_PATH = join(dirname(TEST_DIR), 'server', 'widget.js');

test('normalizeQuotaSummary parses live Gemini + Claude & GPT 5h and weekly buckets', () => {
  const payload = {
    response: {
      groups: [
        {
          displayName: 'Gemini Models',
          description: 'Gemini 4 Neon, Gemini 4 Carbon',
          buckets: [
            {
              bucketId: 'gemini-weekly',
              displayName: 'Weekly Limit Remaining',
              window: 'weekly',
              remainingFraction: 0.8106449,
              resetTime: '2026-12-05T01:17:53Z',
            },
            {
              bucketId: 'gemini-5h',
              displayName: 'Five Hour Limit Remaining',
              window: '5h',
              remainingFraction: 0.24257973,
              resetTime: '2026-11-28T06:17:53Z',
            },
          ],
        },
        {
          displayName: 'Claude and GPT models',
          description: 'Claude Opus 5.5, GPT-OSS 120B',
          buckets: [
            { bucketId: '3p-weekly', window: 'weekly', remainingFraction: 1 },
            { bucketId: '3p-5h', window: '5h', remainingFraction: 1 },
          ],
        },
      ],
    },
  };

  const snap = normalizeQuotaSummary(payload, Date.parse('2026-11-28T04:00:00Z'));
  assert.equal(snap.ok, true);
  assert.equal(snap.gemini.h5, 24.3);
  assert.equal(snap.gemini.wk, 81.1);
  assert.equal(snap.gemini.h5Reset, '2026-11-28T06:17:53Z');
  assert.equal(snap.gemini.wkReset, '2026-12-05T01:17:53Z');
  assert.equal(snap.thirdParty.h5, 100);
  assert.equal(snap.thirdParty.wk, 100);
});

test('normalizeQuotaSummary handles Proto3 omitted 0% remainingFraction and disabled flag', () => {
  const nowMs = Date.parse('2026-11-28T04:00:00Z');
  const payload = {
    response: {
      groups: [
        {
          displayName: 'Gemini Models',
          buckets: [
            { bucketId: 'gemini-5h', window: '5h', resetTime: '2026-11-28T06:00:00Z' },
            { bucketId: 'gemini-weekly', window: 'weekly', disabled: true, resetTime: '2026-12-01T00:00:00Z' },
          ],
        },
      ],
    },
  };

  const snap = normalizeQuotaSummary(payload, nowMs);
  assert.equal(snap.ok, true);
  assert.equal(snap.gemini.h5, 0);
  assert.equal(snap.gemini.wk, 0);
  assert.equal(snap.thirdParty.h5, null);
});

test('buildSessionTelemetry computes latest/avg TPS, TTFT, steps, and USD costs', () => {
  const genMeta = [
    {
      chatModel: {
        modelDisplayName: 'Gemini 4 Neon (High)',
        timeToFirstToken: '6.0s',
        streamingDuration: '10.0s',
        usage: { inputTokens: '1000', cacheReadTokens: '100000', outputTokens: '1000' },
      },
    },
    {
      chatModel: {
        modelDisplayName: 'Gemini 4 Neon (High)',
        timeToFirstToken: '8.0s',
        streamingDuration: '10.0s',
        usage: { inputTokens: '2000', cacheReadTokens: '200000', outputTokens: '500' },
      },
    },
  ];

  const tel = buildSessionTelemetry(genMeta);
  assert.equal(tel.latestTps, 50);
  assert.equal(tel.avgTps, 75);
  assert.equal(tel.latestTtftSec, 8);
  assert.equal(tel.avgTtftSec, 7);
  assert.equal(tel.validSteps, 2);
  assert.equal(tel.totalSteps, 2);
  assert.equal(tel.modelShort, 'neon-4-high');
  assert.ok(tel.latestCostUsd > 0);
  assert.ok(tel.totalCostUsd >= tel.latestCostUsd);
});

test('buildContextBreakdown maps all 10 categories and computes percentage', () => {
  const genMeta = [
    {
      chatModel: {
        chatStartMetadata: {
          contextWindowMetadata: {
            estimatedTokensUsed: 334800,
            maxContextTokens: 512000,
            tokenBreakdown: {
              totalTokens: 334800,
              groups: [
                { type: 'TOKEN_TYPE_SYSTEM_PROMPT', numTokens: 5000 },
                { type: 'TOKEN_TYPE_PLUGINS', numTokens: 4500 },
                { type: 'TOKEN_TYPE_TOOLS', numTokens: 9600 },
                { type: 'TOKEN_TYPE_MCP_TOOLS', numTokens: 124 },
                { type: 'TOKEN_TYPE_SUBAGENTS', numTokens: 2800 },
                { type: 'TOKEN_TYPE_SKILLS', numTokens: 10300 },
                { type: 'TOKEN_TYPE_RULES', numTokens: 894 },
                {
                  type: 'TOKEN_TYPE_CHAT_MESSAGES',
                  numTokens: 301582,
                  children: [
                    { name: '1: USER_INPUT', numTokens: 3300 },
                    { name: '2: PLANNER_RESPONSE', numTokens: 102900 },
                    { name: '3: GENERIC', numTokens: 181100 },
                    { name: '4: SYSTEM_MESSAGE', numTokens: 14282 },
                  ],
                },
              ],
            },
          },
        },
      },
    },
  ];

  const ctx = buildContextBreakdown(genMeta);
  assert.equal(ctx.usedTokens, 334800);
  assert.equal(ctx.maxTokens, 512000);
  assert.equal(ctx.pct, 65.4);
  assert.equal(ctx.categories.length, 10);
  const byKey = Object.fromEntries(ctx.categories.map((c) => [c.key, c.tokens]));
  assert.equal(byKey.tool_results, 181100);
  assert.equal(byKey.assistant, 102900);
  assert.equal(byKey.subagent, 17082);
  assert.equal(byKey.skills, 10300);
  assert.equal(byKey.system_tools, 9600);
  assert.equal(byKey.system_prompt, 9500);
  assert.equal(byKey.user, 3300);
  assert.equal(byKey.user_rules, 894);
  assert.equal(byKey.mcp_tools, 124);
  assert.equal(byKey.checkpoints, 0);
});

test('handleMcpJsonRpcMessage returns 0 tools and valid initialize/ping responses', () => {
  const initRes = handleMcpJsonRpcMessage(
    { jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-03-26' } },
    '1.0.0'
  );
  assert.equal(initRes.result.protocolVersion, '2025-03-26');
  assert.equal(initRes.result.serverInfo.name, 'quota-rings-host');

  const toolsRes = handleMcpJsonRpcMessage({ jsonrpc: '2.0', id: 2, method: 'tools/list' });
  assert.deepEqual(toolsRes.result, { tools: [] });

  const pingRes = handleMcpJsonRpcMessage({ jsonrpc: '2.0', id: 3, method: 'ping' });
  assert.deepEqual(pingRes.result, {});

  assert.equal(handleMcpJsonRpcMessage({ jsonrpc: '2.0', method: 'notifications/initialized' }), null);
});

test('parseDevToolsPortFile extracts valid loopback port', () => {
  assert.equal(parseDevToolsPortFile('64289\n/devtools/browser/abc'), 64289);
  assert.equal(parseDevToolsPortFile('invalid\n'), null);
  assert.equal(parseDevToolsPortFile('99999\n'), null);
});

test('isMainAntigravityTarget matches both http and https loopback pages and rejects external/data pages', () => {
  const wsUrl = 'ws://127.0.0.1:56354/devtools/page/ABC';
  assert.equal(
    isMainAntigravityTarget({
      type: 'page',
      url: 'http://127.0.0.1:56357/c/3e996103-46bd-49f7-b5c0-0dc2508c60d0',
      webSocketDebuggerUrl: wsUrl,
    }),
    true
  );
  assert.equal(
    isMainAntigravityTarget({
      type: 'page',
      url: 'https://127.0.0.1:56357/c/3e996103-46bd-49f7-b5c0-0dc2508c60d0',
      webSocketDebuggerUrl: wsUrl,
    }),
    true
  );
  assert.equal(
    isMainAntigravityTarget({
      type: 'page',
      url: 'https://example.com/#projects',
      webSocketDebuggerUrl: wsUrl,
    }),
    false
  );
  assert.equal(
    isMainAntigravityTarget({
      type: 'page',
      url: 'data:text/html,<h1>loading</h1>',
      webSocketDebuggerUrl: wsUrl,
    }),
    false
  );
});

test('widget.js v1.1.0 compiles cleanly, exposes getClientState/updateDetail, and disposes', () => {
  const code = readFileSync(WIDGET_PATH, 'utf8');
  const script = new Script(code, { filename: 'widget.js' });

  function makeEl(tag) {
    const attrs = new Map();
    const styles = new Map();
    const listeners = new Map();
    const el = {
      tagName: String(tag).toUpperCase(),
      id: '',
      children: [],
      parentElement: null,
      isConnected: false,
      textContent: '',
      innerHTML: '',
      classList: {
        _set: new Set(),
        toggle(c, force) {
          if (force === undefined) {
            if (this._set.has(c)) this._set.delete(c);
            else this._set.add(c);
          } else if (force) this._set.add(c);
          else this._set.delete(c);
        },
        add(c) { this._set.add(c); },
        remove(c) { this._set.delete(c); },
      },
      style: {
        setProperty(k, v) { styles.set(k, v); },
        cssText: '',
      },
      setAttribute(k, v) { attrs.set(k, String(v)); },
      getAttribute(k) { return attrs.get(k) ?? null; },
      addEventListener(ev, fn) { listeners.set(ev, fn); },
      removeEventListener(ev) { listeners.delete(ev); },
      getBoundingClientRect() { return { left: 10, top: 800, right: 200, bottom: 860, width: 190, height: 60 }; },
      appendChild(child) {
        child.parentElement = el;
        child.isConnected = true;
        el.children.push(child);
        return child;
      },
      insertBefore(child) {
        child.parentElement = el;
        child.isConnected = true;
        el.children.push(child);
        return child;
      },
      remove() { el.isConnected = false; },
      attachShadow() {
        const els = new Map();
        const makeNode = (id) => {
          if (!els.has(id)) els.set(id, makeEl('div'));
          return els.get(id);
        };
        return {
          _els: els,
          set innerHTML(v) {
            this._html = v;
            for (const id of [
              'qr-card', 'qr-status', 'qr-more-btn', 'qt-pop', 'qd-pop', 'qd-refresh-btn',
              'gem-top', 'gem-bot', 'gem-top-txt', 'gem-bot-txt',
              'tp-top', 'tp-bot', 'tp-top-txt', 'tp-bot-txt',
            ]) {
              makeNode(id);
            }
          },
          get innerHTML() { return this._html || ''; },
          getElementById(id) { return els.get(id) || null; },
        };
      },
    };
    return el;
  }

  const body = makeEl('body');
  const doc = {
    body,
    documentElement: makeEl('html'),
    createElement: makeEl,
    querySelector: () => null,
    querySelectorAll: () => [],
    addEventListener() {},
    removeEventListener() {},
  };
  const ctx = {
    document: doc,
    window: {
      innerWidth: 1280,
      innerHeight: 900,
      location: { pathname: '/c/11111111-2222-3333-4444-555555555555' },
      addEventListener() {},
      removeEventListener() {},
    },
    getComputedStyle: () => ({ backgroundColor: 'rgb(18, 18, 20)' }),
    requestAnimationFrame: () => 1,
    cancelAnimationFrame() {},
    Date,
    Math,
    Number,
    String,
    Boolean,
    Object,
    JSON,
    Set,
    Map,
  };
  ctx.globalThis = ctx;

  script.runInNewContext(ctx);
  assert.equal(ctx.__agQuotaRings.version, '1.1.0');
  const st = ctx.__agQuotaRings.getClientState();
  assert.equal(st.cascadeId, '11111111-2222-3333-4444-555555555555');

  ctx.__agQuotaRings.updateDetail({
    ok: true,
    updatedAt: Date.now(),
    tierName: 'Google AI Pro',
    telemetry: {
      latestTps: 64.5,
      latestTtftSec: 6.6,
      avgTps: 77.7,
      avgTtftSec: 7.2,
      validSteps: 90,
      totalSteps: 91,
      latestCostUsd: 0.078,
      totalCostUsd: 8.56,
      modelShort: 'neon-4-high',
    },
    context: {
      usedTokens: 334800,
      maxTokens: 512000,
      pct: 65.4,
      categories: [{ key: 'tool_results', label: '工具结果', color: '#2dd4bf', tokens: 181100 }],
    },
    quota: {
      ok: true,
      updatedAt: Date.now(),
      gemini: { h5: 10.4, h5Reset: null, wk: 77.1, wkReset: null },
      thirdParty: { h5: 100, h5Reset: null, wk: 100, wkReset: null },
    },
  });

  ctx.__agQuotaRings.dispose();
  assert.equal(ctx.__agQuotaRings, undefined, 'dispose cleans global');
});
