/**
 * @fileoverview Pure Node.js client for Antigravity Language Server quota summary,
 * session telemetry, and 10-category context breakdown. Zero external dependencies.
 */

import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';

let cachedEndpoint = null;
let cachedTier = { name: '', expiresAt: 0 };

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function isPidAlive(pid) {
  if (!Number.isInteger(pid) || pid <= 0) return true;
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    return err?.code === 'EPERM';
  }
}

/**
 * Discover local Antigravity Language Server HTTP address and CSRF token.
 *
 * @returns {{ addr: string, csrfToken: string } | null}
 */
export function discoverLsEndpoint({ force = false } = {}) {
  const envAddr = String(process.env.ANTIGRAVITY_LS_ADDRESS || '').trim();
  const envCsrf = String(process.env.ANTIGRAVITY_CSRF_TOKEN || '').trim();
  if (envAddr && envCsrf) {
    return { addr: envAddr, csrfToken: envCsrf };
  }
  if (!force && cachedEndpoint) {
    return cachedEndpoint;
  }

  const geminiBase = String(process.env.ANTIGRAVITY_GEMINI_DIR || '').trim() || join(homedir(), '.gemini');
  const daemonDirs = [
    join(geminiBase, 'antigravity', 'daemon'),
    join(geminiBase, 'antigravity-ide', 'daemon'),
  ];

  const candidates = [];
  for (const dir of daemonDirs) {
    if (!existsSync(dir)) continue;
    let files = [];
    try {
      files = readdirSync(dir);
    } catch {
      continue;
    }
    for (const file of files) {
      if (!/^hub_.*\.json$/i.test(file)) continue;
      const fullPath = join(dir, file);
      try {
        const st = statSync(fullPath);
        if (!st.isFile()) continue;
        const parsed = JSON.parse(readFileSync(fullPath, 'utf8'));
        const httpPort = Number(parsed?.httpPort || 0);
        const csrfToken = String(parsed?.csrfToken || '').trim();
        const pid = Number(parsed?.pid || 0);
        if (httpPort > 0 && httpPort <= 65535 && csrfToken && isPidAlive(pid)) {
          candidates.push({
            addr: `127.0.0.1:${httpPort}`,
            csrfToken,
            mtimeMs: st.mtimeMs || 0,
          });
        }
      } catch {
        // Ignore unreadable or malformed hub files
      }
    }
  }

  candidates.sort((a, b) => b.mtimeMs - a.mtimeMs);
  if (candidates.length > 0) {
    cachedEndpoint = { addr: candidates[0].addr, csrfToken: candidates[0].csrfToken };
    return cachedEndpoint;
  }
  return envAddr ? { addr: envAddr, csrfToken: envCsrf } : null;
}

function parseIsoMs(raw) {
  if (typeof raw !== 'string' || !raw.trim()) return 0;
  const ms = Date.parse(raw);
  return Number.isFinite(ms) ? ms : 0;
}

function normalizeBucketFraction(bucket, nowMs = Date.now()) {
  if (!bucket || typeof bucket !== 'object') return null;
  let remFrac = null;
  if (bucket.disabled === true) {
    remFrac = 0;
  } else if (
    bucket.remainingFraction !== undefined &&
    bucket.remainingFraction !== null &&
    Number.isFinite(Number(bucket.remainingFraction))
  ) {
    remFrac = Math.max(0, Math.min(1, Number(bucket.remainingFraction)));
  } else if (typeof bucket.resetTime === 'string' && bucket.resetTime.trim().length > 0) {
    // Proto3 omits 0.0 float fields; treat as 0% remaining when resetTime is in the future.
    const resetMs = parseIsoMs(bucket.resetTime);
    if (resetMs > nowMs) {
      remFrac = 0;
    }
  }
  if (remFrac === null) return null;
  return {
    pct: +(remFrac * 100).toFixed(1),
    resetTime: typeof bucket.resetTime === 'string' && bucket.resetTime.trim() ? bucket.resetTime.trim() : null,
  };
}

function classifyBucketWindow(bucket, nowMs = Date.now()) {
  const w = String(bucket?.window || '').trim().toLowerCase();
  const text = `${bucket?.bucketId || ''} ${bucket?.displayName || ''}`.toLowerCase();
  if (w === '5h' || /(?:^|[-_\s])5h(?:$|[-_\s])|five[-_\s]?hour/.test(`${w} ${text}`)) {
    return 'h5';
  }
  if (w === 'weekly' || w === '7d' || /week/.test(`${w} ${text}`)) {
    return 'wk';
  }
  const resetMs = parseIsoMs(bucket?.resetTime);
  if (resetMs > 0 && resetMs <= nowMs + 6 * 3600 * 1000) {
    return 'h5';
  }
  return 'wk';
}

function classifyPoolKey(group, bucket) {
  const gName = String(group?.displayName || '');
  const gDesc = String(group?.description || '');
  const bId = String(bucket?.bucketId || '');
  const bName = String(bucket?.displayName || '');
  const primary = `${bId} ${bName} ${gName}`;

  if (/\b(?:claude|gpt|anthropic|openai|3p)\b/i.test(primary) || /^3p[-_]/i.test(bId)) {
    return 'thirdParty';
  }
  if (!/gemini/i.test(primary) && /\b(?:claude|gpt|anthropic|openai)\b/i.test(gDesc)) {
    return 'thirdParty';
  }
  if (/gemini/i.test(`${primary} ${gDesc}`) && !/\b(?:argon|carbon)\b/i.test(`${bId} ${gName}`)) {
    return 'gemini';
  }
  return null;
}

/**
 * Normalize `RetrieveUserQuotaSummary` response into `{ gemini, thirdParty, updatedAt, ok }`.
 *
 * @param {object|null} rawJson
 * @param {number} [nowMs=Date.now()]
 */
export function normalizeQuotaSummary(rawJson, nowMs = Date.now()) {
  const root = rawJson?.response && typeof rawJson.response === 'object' ? rawJson.response : rawJson;
  const groups = Array.isArray(root?.groups) ? [...root.groups] : [];
  if (Array.isArray(root?.buckets) && root.buckets.length > 0 && groups.length === 0) {
    groups.push({ displayName: '', description: '', buckets: root.buckets });
  }

  const out = {
    ok: groups.length > 0,
    updatedAt: nowMs,
    gemini: { h5: null, h5Reset: null, wk: null, wkReset: null },
    thirdParty: { h5: null, h5Reset: null, wk: null, wkReset: null },
  };

  for (const grp of groups) {
    const buckets = Array.isArray(grp?.buckets) ? grp.buckets : [];
    for (const bucket of buckets) {
      const poolKey = classifyPoolKey(grp, bucket);
      if (!poolKey) continue;
      const norm = normalizeBucketFraction(bucket, nowMs);
      if (!norm) continue;
      const win = classifyBucketWindow(bucket, nowMs);
      const target = out[poolKey];
      if (win === 'h5') {
        if (target.h5 === null) {
          target.h5 = norm.pct;
          target.h5Reset = norm.resetTime;
        }
      } else if (target.wk === null) {
        target.wk = norm.pct;
        target.wkReset = norm.resetTime;
      }
    }
  }

  return out;
}

/**
 * Parse protobuf-style duration string like `"8.131395300s"` into seconds.
 */
export function parseDurationSec(raw) {
  if (typeof raw === 'number') {
    return Number.isFinite(raw) && raw >= 0 ? raw : null;
  }
  if (typeof raw !== 'string') return null;
  const m = raw.trim().match(/^([\d.]+)s$/i);
  if (!m) return null;
  const val = Number(m[1]);
  return Number.isFinite(val) && val >= 0 ? val : null;
}

/**
 * Estimate step API cost in USD from model hint and token counts (per-1M public rates).
 */
export function estimateStepCostUsd(modelHint, inputTokens, cacheReadTokens, outputTokens) {
  const hint = String(modelHint || '').toLowerCase();
  let inRate = 2.0;
  let cacheRate = 0.2;
  let outRate = 12.0;

  if (/opus/.test(hint)) {
    inRate = 15.0;
    cacheRate = 1.5;
    outRate = 75.0;
  } else if (/sonnet|claude/.test(hint)) {
    inRate = 3.0;
    cacheRate = 0.3;
    outRate = 15.0;
  } else if (/gpt/.test(hint)) {
    inRate = 2.5;
    cacheRate = 0.25;
    outRate = 10.0;
  } else if (/flash/.test(hint)) {
    inRate = 0.3;
    cacheRate = 0.03;
    outRate = 2.5;
  }

  const inTok = Math.max(0, Number(inputTokens) || 0);
  const cacheTok = Math.max(0, Number(cacheReadTokens) || 0);
  const outTok = Math.max(0, Number(outputTokens) || 0);
  return (inTok * inRate + cacheTok * cacheRate + outTok * outRate) / 1_000_000;
}

/**
 * Format compact model label (e.g. `"Gemini 4 Neon (High)"` -> `"neon-4-high"`).
 */
export function formatShortModelName(chatModel) {
  const display = String(chatModel?.modelDisplayName || '').trim();
  const raw = String(chatModel?.responseModel || chatModel?.model || '').trim();
  const src = display || raw;
  if (!src) return '--';

  const variantMatch = display.match(/\b(Neon|Carbon|Argon|Hydrogen|Flash)\b/i);
  const verMatch = display.match(/\b(\d+(?:\.\d+)?)\b/);
  const tierMatch = display.match(/\(([^)]+)\)/);
  if (variantMatch) {
    const parts = [variantMatch[1].toLowerCase()];
    if (verMatch) parts.push(verMatch[1]);
    if (tierMatch) parts.push(tierMatch[1].trim().toLowerCase());
    return parts.join('-');
  }

  if (/opus|sonnet/i.test(display)) {
    const family = /opus/i.test(display) ? 'opus' : 'sonnet';
    const parts = [family];
    if (verMatch) parts.push(verMatch[1]);
    if (tierMatch) parts.push(tierMatch[1].trim().toLowerCase());
    return parts.join('-');
  }

  return src
    .replace(/^models\//i, '')
    .replace(/\s+/g, '-')
    .toLowerCase();
}

/**
 * Build live speed, TTFT, and cost telemetry from trajectory `generatorMetadata`.
 */
export function buildSessionTelemetry(generatorMetadata) {
  const list = Array.isArray(generatorMetadata) ? generatorMetadata : [];
  let totalSteps = list.length;
  let validSteps = 0;
  let sumTps = 0;
  let sumTtft = 0;
  let ttftCount = 0;
  let totalCostUsd = 0;
  let latestTps = null;
  let latestTtftSec = null;
  let latestCostUsd = null;
  let modelShort = '--';

  for (const entry of list) {
    const cm = entry?.chatModel;
    if (!cm || typeof cm !== 'object') continue;
    const usage = cm.usage || {};
    const inTok = Number(usage.inputTokens || 0);
    const cacheTok = Number(usage.cacheReadTokens || 0);
    const outTok = Number(usage.outputTokens || 0);
    const hint = `${cm.modelDisplayName || ''} ${cm.responseModel || ''} ${cm.model || usage.model || ''}`;
    const stepCost = estimateStepCostUsd(hint, inTok, cacheTok, outTok);
    totalCostUsd += stepCost;

    const ttft = parseDurationSec(cm.timeToFirstToken);
    const dur = parseDurationSec(cm.streamingDuration);
    if (ttft !== null) {
      sumTtft += ttft;
      ttftCount += 1;
      latestTtftSec = ttft;
    }
    if (dur !== null && dur > 0 && outTok > 0) {
      const tps = outTok / dur;
      sumTps += tps;
      validSteps += 1;
      latestTps = tps;
    }
    latestCostUsd = stepCost;
    const shortName = formatShortModelName(cm);
    if (shortName !== '--') {
      modelShort = shortName;
    }
  }

  return {
    latestTps: latestTps !== null ? +latestTps.toFixed(1) : null,
    latestTtftSec: latestTtftSec !== null ? +latestTtftSec.toFixed(1) : null,
    avgTps: validSteps > 0 ? +(sumTps / validSteps).toFixed(1) : null,
    avgTtftSec: ttftCount > 0 ? +(sumTtft / ttftCount).toFixed(1) : null,
    validSteps,
    totalSteps,
    latestCostUsd: latestCostUsd !== null ? +latestCostUsd.toFixed(4) : null,
    totalCostUsd: +totalCostUsd.toFixed(2),
    modelShort,
  };
}

const CONTEXT_CATEGORY_DEFS = [
  { key: 'tool_results', label: '工具结果', color: '#2dd4bf' },
  { key: 'assistant', label: '模型回复', color: '#7c93b8' },
  { key: 'subagent', label: '子代理通知', color: '#c084fc' },
  { key: 'skills', label: '技能', color: '#22c55e' },
  { key: 'system_tools', label: '系统工具', color: '#f97316' },
  { key: 'system_prompt', label: '系统提示词', color: '#64748b' },
  { key: 'user', label: '用户消息', color: '#a855f7' },
  { key: 'user_rules', label: '用户规则', color: '#f43f5e' },
  { key: 'mcp_tools', label: 'MCP 工具', color: '#ec4899' },
  { key: 'checkpoints', label: '压缩摘要', color: '#eab308' },
];

/**
 * Build 10-category context window breakdown from the latest `contextWindowMetadata` in `generatorMetadata`.
 */
export function buildContextBreakdown(generatorMetadata) {
  const list = Array.isArray(generatorMetadata) ? generatorMetadata : [];
  let cwm = null;
  for (let i = list.length - 1; i >= 0; i -= 1) {
    const cand = list[i]?.chatModel?.chatStartMetadata?.contextWindowMetadata;
    if (cand && Array.isArray(cand?.tokenBreakdown?.groups) && cand.tokenBreakdown.groups.length > 0) {
      cwm = cand;
      break;
    }
    if (!cwm && cand && (cand.estimatedTokensUsed != null || cand.maxContextTokens != null)) {
      cwm = cand;
    }
  }

  const counts = Object.fromEntries(CONTEXT_CATEGORY_DEFS.map((d) => [d.key, 0]));
  const groups = Array.isArray(cwm?.tokenBreakdown?.groups) ? cwm.tokenBreakdown.groups : [];

  for (const grp of groups) {
    const gType = String(grp?.type || '').toUpperCase();
    const gTokens = Math.max(0, Number(grp?.numTokens) || 0);
    if (gType === 'TOKEN_TYPE_SYSTEM_PROMPT' || gType === 'TOKEN_TYPE_PLUGINS') {
      counts.system_prompt += gTokens;
    } else if (gType === 'TOKEN_TYPE_TOOLS') {
      counts.system_tools += gTokens;
    } else if (gType === 'TOKEN_TYPE_MCP_TOOLS') {
      counts.mcp_tools += gTokens;
    } else if (gType === 'TOKEN_TYPE_SUBAGENTS') {
      counts.subagent += gTokens;
    } else if (gType === 'TOKEN_TYPE_SKILLS') {
      counts.skills += gTokens;
    } else if (gType === 'TOKEN_TYPE_RULES') {
      counts.user_rules += gTokens;
    } else if (gType === 'TOKEN_TYPE_CHAT_MESSAGES') {
      const children = Array.isArray(grp?.children) ? grp.children : [];
      if (children.length === 0) {
        counts.tool_results += gTokens;
      } else {
        for (const child of children) {
          const tok = Math.max(0, Number(child?.numTokens) || 0);
          const cname = String(child?.name || '').replace(/^\d+:\s*/, '').toUpperCase();
          if (cname.includes('PLANNER_RESPONSE')) {
            counts.assistant += tok;
          } else if (cname.includes('USER_INPUT')) {
            counts.user += tok;
          } else if (cname.includes('SYSTEM_MESSAGE')) {
            counts.subagent += tok;
          } else if (/(?:CHECKPOINT|COMPACT|SUMMARY)/.test(cname)) {
            counts.checkpoints += tok;
          } else {
            counts.tool_results += tok;
          }
        }
      }
    }
  }

  const usedTokens = Math.max(
    0,
    Number(cwm?.estimatedTokensUsed ?? cwm?.tokenBreakdown?.totalTokens ?? 0) || 0
  );
  const maxTokens = Math.max(0, Number(cwm?.maxContextTokens || 0) || 0);
  const pct = maxTokens > 0 ? +((usedTokens / maxTokens) * 100).toFixed(1) : null;

  const categories = CONTEXT_CATEGORY_DEFS.map((def, idx) => ({
    key: def.key,
    label: def.label,
    color: def.color,
    tokens: counts[def.key],
    order: idx,
  })).sort((a, b) => {
    if (b.tokens !== a.tokens) return b.tokens - a.tokens;
    return a.order - b.order;
  });

  return { usedTokens, maxTokens, pct, categories };
}

async function postLsRpc(endpoint, method, body = {}, timeoutMs = 5000) {
  const res = await fetch(
    `http://${endpoint.addr}/exa.language_server_pb.LanguageServerService/${method}`,
    {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-codeium-csrf-token': endpoint.csrfToken,
      },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(timeoutMs),
    }
  );
  if (!res.ok) {
    throw new Error(`${method} HTTP ${res.status}`);
  }
  return res.json();
}

/**
 * Fetch live quota snapshot from local Antigravity Language Server, with one endpoint re-discovery retry.
 */
export async function fetchQuotaSnapshot() {
  let endpoint = discoverLsEndpoint({ force: false });
  if (!endpoint) {
    return {
      ok: false,
      error: 'Language Server endpoint not found',
      updatedAt: Date.now(),
      gemini: { h5: null, h5Reset: null, wk: null, wkReset: null },
      thirdParty: { h5: null, h5Reset: null, wk: null, wkReset: null },
    };
  }

  try {
    const raw = await postLsRpc(endpoint, 'RetrieveUserQuotaSummary', {});
    return normalizeQuotaSummary(raw);
  } catch (err) {
    cachedEndpoint = null;
    const retryEndpoint = discoverLsEndpoint({ force: true });
    if (retryEndpoint && retryEndpoint.addr !== endpoint.addr) {
      try {
        const raw = await postLsRpc(retryEndpoint, 'RetrieveUserQuotaSummary', {});
        return normalizeQuotaSummary(raw);
      } catch (retryErr) {
        return {
          ok: false,
          error: retryErr?.message || String(retryErr),
          updatedAt: Date.now(),
          gemini: { h5: null, h5Reset: null, wk: null, wkReset: null },
          thirdParty: { h5: null, h5Reset: null, wk: null, wkReset: null },
        };
      }
    }
    return {
      ok: false,
      error: err?.message || String(err),
      updatedAt: Date.now(),
      gemini: { h5: null, h5Reset: null, wk: null, wkReset: null },
      thirdParty: { h5: null, h5Reset: null, wk: null, wkReset: null },
    };
  }
}

export async function fetchUserTierName(endpoint) {
  if (!endpoint) return 'Google AI';
  if (cachedTier.name && Date.now() < cachedTier.expiresAt) {
    return cachedTier.name;
  }
  try {
    const data = await postLsRpc(endpoint, 'GetUserStatus', {}, 4000);
    const name =
      String(data?.userStatus?.userTier?.name || '').trim() ||
      String(data?.userStatus?.planStatus?.planInfo?.planName || '').trim() ||
      'Google AI';
    cachedTier = { name, expiresAt: Date.now() + 5 * 60 * 1000 };
    return name;
  } catch {
    return cachedTier.name || 'Google AI';
  }
}

export async function resolveActiveCascadeId(preferredId, endpoint) {
  const clean = String(preferredId || '').trim();
  if (UUID_RE.test(clean)) return clean;
  if (!endpoint) return '';
  try {
    const all = await postLsRpc(endpoint, 'GetAllCascadeTrajectories', {}, 4000);
    const summaries = all?.trajectorySummaries || {};
    let bestId = '';
    let bestMs = -1;
    for (const [id, info] of Object.entries(summaries)) {
      if (!UUID_RE.test(id)) continue;
      const ms = parseIsoMs(info?.lastModifiedTime || info?.createdTime || '');
      if (ms > bestMs) {
        bestMs = ms;
        bestId = id;
      }
    }
    return bestId;
  } catch {
    return '';
  }
}

/**
 * Fetch combined quota + tier + session telemetry + 10-category context breakdown.
 */
export async function fetchDetailSnapshot(preferredCascadeId = '') {
  const quota = await fetchQuotaSnapshot();
  const endpoint = discoverLsEndpoint({ force: false });
  if (!endpoint) {
    return {
      ok: quota.ok,
      updatedAt: Date.now(),
      tierName: 'Google AI',
      cascadeId: '',
      telemetry: buildSessionTelemetry([]),
      context: buildContextBreakdown([]),
      quota,
    };
  }

  const [tierName, cascadeId] = await Promise.all([
    fetchUserTierName(endpoint),
    resolveActiveCascadeId(preferredCascadeId, endpoint),
  ]);

  let genMeta = [];
  if (cascadeId) {
    try {
      const traj = await postLsRpc(endpoint, 'GetCascadeTrajectory', { cascadeId }, 6000);
      genMeta = Array.isArray(traj?.trajectory?.generatorMetadata)
        ? traj.trajectory.generatorMetadata
        : [];
    } catch {
      genMeta = [];
    }
  }

  return {
    ok: quota.ok || genMeta.length > 0,
    updatedAt: Date.now(),
    tierName,
    cascadeId,
    telemetry: buildSessionTelemetry(genMeta),
    context: buildContextBreakdown(genMeta),
    quota,
  };
}
