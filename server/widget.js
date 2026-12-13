(() => {
  'use strict';

  const WIDGET_VERSION = '1.1.0';
  const HOST_ID = 'ag-quota-rings-host';
  const TOOLTIP_ID = 'ag-quota-rings-tooltip';
  const GLOBAL_KEY = '__agQuotaRings';
  const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

  if (globalThis[GLOBAL_KEY]?.version === WIDGET_VERSION && globalThis[GLOBAL_KEY]?.ensureAlive?.()) {
    return;
  }
  try {
    globalThis[GLOBAL_KEY]?.dispose?.();
  } catch {
    // Ignore cleanup errors from prior versions
  }

  const ARC_TOP_D = 'M 8.77 27.71 A 26 26 0 0 1 59.23 27.71';
  const ARC_BOT_D = 'M 8.77 40.29 A 26 26 0 0 0 59.23 40.29';

  function clampPct(val) {
    if (val === null || val === undefined || !Number.isFinite(Number(val))) return null;
    return Math.max(0, Math.min(100, Number(val)));
  }

  function formatRingPct(val) {
    const pct = clampPct(val);
    if (pct === null) return '--';
    return `${Math.round(pct)}%`;
  }

  function formatDetailPct(val) {
    const pct = clampPct(val);
    if (pct === null) return '--';
    return `${Number(pct.toFixed(1))}%`;
  }

  function formatTokensShort(n) {
    const num = Number(n);
    if (!Number.isFinite(num) || num <= 0) return '0';
    if (num >= 1_000_000) return `${(num / 1_000_000).toFixed(1)}M`;
    if (num >= 1000) return `${(num / 1000).toFixed(1)}k`;
    return String(Math.round(num));
  }

  function formatCostUsd(val, digits = 3) {
    const num = Number(val);
    if (!Number.isFinite(num)) return '--';
    return `$${num.toFixed(digits)}`;
  }

  function escapeHtml(str) {
    return String(str ?? '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }

  function formatResetCountdown(isoStr) {
    if (!isoStr) return '未知重置时间';
    const ms = Date.parse(isoStr);
    if (!Number.isFinite(ms)) return '未知重置时间';
    const diff = ms - Date.now();
    if (diff <= 0) return '即将重置';
    const totalMin = Math.ceil(diff / 60000);
    const days = Math.floor(totalMin / (24 * 60));
    const hours = Math.floor((totalMin % (24 * 60)) / 60);
    const mins = totalMin % 60;
    if (days > 0) return `${days}天 ${hours}小时后重置`;
    if (hours > 0) return `${hours}小时 ${mins}分后重置`;
    return `${mins}分后重置`;
  }

  function pickArcColor(pct, healthyColor) {
    if (pct === null) return healthyColor;
    if (pct <= 15) return '#f87171';
    if (pct <= 30) return '#f59e0b';
    return healthyColor;
  }

  function pickBarColor(pct) {
    if (pct === null) return '#22c55e';
    if (pct <= 15) return '#ef4444';
    if (pct <= 30) return '#f59e0b';
    return '#22c55e';
  }

  function detectDarkTheme(anchorEl) {
    try {
      const probe = anchorEl || document.body;
      let cur = probe;
      while (cur && cur !== document.documentElement) {
        const bg = getComputedStyle(cur).backgroundColor;
        const m = bg && bg.match(/rgba?\((\d+),\s*(\d+),\s*(\d+)(?:,\s*([\d.]+))?\)/);
        if (m) {
          const alpha = m[4] === undefined ? 1 : Number(m[4]);
          if (alpha > 0.15) {
            const lum = (0.2126 * Number(m[1]) + 0.7152 * Number(m[2]) + 0.0722 * Number(m[3])) / 255;
            return lum < 0.5;
          }
        }
        cur = cur.parentElement;
      }
    } catch {
      // Fallback dark
    }
    return true;
  }

  function extractCascadeId() {
    try {
      const pathname = String(window.location?.pathname || '');
      const m = pathname.match(/\/c\/([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})(?:\/|$)/i);
      if (m && UUID_RE.test(m[1])) return m[1];
      if (typeof document.querySelector === 'function') {
        const el =
          document.querySelector('[data-testid="conversation-view"][data-cascade-id]') ||
          document.querySelector('[data-testid^="conversation-row-"][data-selected="true"][data-cascade-id]');
        const cand = String(el?.getAttribute?.('data-cascade-id') || '').trim();
        if (UUID_RE.test(cand)) return cand;
      }
    } catch {
      // Ignore DOM/location read error
    }
    return '';
  }

  function findSettingsAnchor() {
    if (typeof document === 'undefined' || typeof document.querySelectorAll !== 'function') return null;
    const vh = window.innerHeight || 900;
    const candidates = document.querySelectorAll('button, a, [role="button"]');
    for (const el of candidates) {
      if (!el || (el.closest && (el.closest('#' + HOST_ID) || el.closest('#' + TOOLTIP_ID)))) continue;
      const testId = String(el.getAttribute?.('data-testid') || '').trim();
      const aria = String(el.getAttribute?.('aria-label') || '').trim();
      const text = String(el.textContent || '').trim();
      if (
        testId !== 'settings-button' &&
        !/^(设置|Settings)$/i.test(text) &&
        !/^(设置|Settings)$/i.test(aria)
      ) {
        continue;
      }
      const rect = el.getBoundingClientRect?.();
      if (!rect || rect.width <= 0 || rect.height <= 0) continue;
      if (rect.left < 320 && rect.bottom > vh - 160) {
        return { el, rect };
      }
    }
    return null;
  }

  function findSidebarDockTarget(settingsEl) {
    const vh = window.innerHeight || 900;
    let footer = settingsEl;
    while (footer && footer.parentElement && footer.parentElement !== document.body) {
      const parent = footer.parentElement;
      const pRect = parent.getBoundingClientRect?.();
      const fRect = footer.getBoundingClientRect?.();
      if (
        pRect &&
        fRect &&
        pRect.height > vh * 0.48 &&
        pRect.width >= 140 &&
        pRect.width <= 420 &&
        fRect.height > 0 &&
        fRect.height < 120
      ) {
        return { mode: 'dock', container: parent, beforeEl: footer, rect: pRect };
      }
      footer = parent;
    }
    return null;
  }

  let state = {
    ok: false,
    updatedAt: 0,
    gemini: { h5: null, h5Reset: null, wk: null, wkReset: null },
    thirdParty: { h5: null, h5Reset: null, wk: null, wkReset: null },
  };
  let detailState = null;
  let refreshRequested = false;
  let isHovering = false;
  let detailOpen = false;
  let observer = null;
  let syncRaf = 0;
  let disposed = false;

  const host = document.createElement('div');
  host.id = HOST_ID;
  const shadow = host.attachShadow({ mode: 'open' });

  const tooltipHost = document.createElement('div');
  tooltipHost.id = TOOLTIP_ID;
  tooltipHost.style.cssText = 'position:fixed;inset:0;pointer-events:none;z-index:2147483646;';
  const tooltipShadow = tooltipHost.attachShadow({ mode: 'open' });

  const CARD_CSS = `
    :host {
      display: block;
      box-sizing: border-box;
      font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", "PingFang SC", "Microsoft YaHei", sans-serif;
    }
    .qr-wrap {
      padding: 6px 8px 6px;
      margin: 0 8px 4px;
      border-radius: 10px;
      background: var(--qr-bg);
      border: 1px solid var(--qr-border);
      cursor: pointer;
      user-select: none;
      transition: background-color 140ms ease, border-color 140ms ease, opacity 140ms ease;
    }
    .qr-wrap:hover {
      background: var(--qr-bg-hover);
      border-color: var(--qr-border-hover);
    }
    .qr-wrap.is-refreshing {
      opacity: 0.72;
    }
    .qr-legend {
      display: flex;
      align-items: center;
      justify-content: space-between;
      margin-bottom: 4px;
      padding: 0 0 0 2px;
      font-size: 10px;
      line-height: 1;
      color: var(--qr-muted);
    }
    .qr-legend-items {
      display: flex;
      align-items: center;
      gap: 8px;
    }
    .qr-legend-right {
      display: inline-flex;
      align-items: center;
      gap: 4px;
    }
    .qr-dot-item {
      display: inline-flex;
      align-items: center;
      gap: 3px;
    }
    .qr-dot {
      width: 6px;
      height: 6px;
      border-radius: 50%;
      display: inline-block;
    }
    .qr-dot.h5 { background: #38bdf8; }
    .qr-dot.wk { background: #34d399; }
    .qr-status {
      font-size: 9px;
      opacity: 0.75;
    }
    .qr-more-btn {
      width: 22px;
      height: 16px;
      padding: 0;
      border: none;
      border-radius: 5px;
      background: transparent;
      color: var(--qr-muted);
      display: inline-flex;
      align-items: center;
      justify-content: center;
      cursor: pointer;
      transition: background-color 120ms ease, color 120ms ease;
    }
    .qr-more-btn:hover,
    .qr-more-btn.is-active {
      background: var(--qr-btn-hover);
      color: var(--qr-label);
    }
    .qr-grid {
      display: grid;
      grid-template-columns: 1fr 1fr;
      gap: 6px;
      align-items: start;
    }
    .qr-item {
      display: flex;
      flex-direction: column;
      align-items: center;
      gap: 3px;
      min-width: 0;
    }
    .qr-ring-box {
      position: relative;
      width: 58px;
      height: 58px;
    }
    .qr-svg {
      width: 100%;
      height: 100%;
      display: block;
    }
    .qr-track {
      fill: none;
      stroke: var(--qr-track);
      stroke-width: 5.5;
      stroke-linecap: round;
    }
    .qr-arc {
      fill: none;
      stroke-width: 5.5;
      stroke-linecap: round;
      stroke-dasharray: 100 100;
      transition: stroke-dashoffset 280ms cubic-bezier(0.22, 1, 0.36, 1), stroke 220ms ease, stroke-opacity 180ms ease;
    }
    .qr-center {
      position: absolute;
      inset: 0;
      display: flex;
      flex-direction: column;
      align-items: center;
      justify-content: center;
      pointer-events: none;
      gap: 1.5px;
    }
    .qr-val {
      font-size: 10.5px;
      font-weight: 600;
      line-height: 1.05;
      font-variant-numeric: tabular-nums;
      letter-spacing: -0.02em;
    }
    .qr-val.h5 { color: var(--qr-val-top); }
    .qr-val.wk { color: var(--qr-val-bot); }
    .qr-sep {
      width: 20px;
      height: 1px;
      background: var(--qr-sep);
    }
    .qr-label {
      font-size: 10px;
      line-height: 1.15;
      color: var(--qr-label);
      white-space: nowrap;
      overflow: hidden;
      text-overflow: ellipsis;
      max-width: 100%;
      font-weight: 500;
    }
  `;

  function buildRingMarkup(idPrefix, label) {
    return `
      <div class="qr-item">
        <div class="qr-ring-box">
          <svg class="qr-svg" viewBox="0 0 68 68" aria-label="${label}">
            <path class="qr-track" d="${ARC_TOP_D}"></path>
            <path class="qr-track" d="${ARC_BOT_D}"></path>
            <path class="qr-arc" id="${idPrefix}-top" d="${ARC_TOP_D}" pathLength="100" stroke="#38bdf8" stroke-dashoffset="100" stroke-opacity="0"></path>
            <path class="qr-arc" id="${idPrefix}-bot" d="${ARC_BOT_D}" pathLength="100" stroke="#34d399" stroke-dashoffset="100" stroke-opacity="0"></path>
          </svg>
          <div class="qr-center">
            <span class="qr-val h5" id="${idPrefix}-top-txt">--</span>
            <span class="qr-sep"></span>
            <span class="qr-val wk" id="${idPrefix}-bot-txt">--</span>
          </div>
        </div>
        <div class="qr-label">${label}</div>
      </div>
    `;
  }

  shadow.innerHTML = `
    <style>${CARD_CSS}</style>
    <div class="qr-wrap" id="qr-card">
      <div class="qr-legend">
        <div class="qr-legend-items">
          <span class="qr-dot-item"><span class="qr-dot h5"></span><span>上 5h</span></span>
          <span class="qr-dot-item"><span class="qr-dot wk"></span><span>下 周限</span></span>
        </div>
        <div class="qr-legend-right">
          <span class="qr-status" id="qr-status"></span>
          <button type="button" class="qr-more-btn" id="qr-more-btn" title="查看详细信息" aria-label="查看详细信息">
            <svg width="14" height="10" viewBox="0 0 14 10" aria-hidden="true">
              <circle cx="2.5" cy="5" r="1.15" fill="currentColor"></circle>
              <circle cx="7" cy="5" r="1.15" fill="currentColor"></circle>
              <circle cx="11.5" cy="5" r="1.15" fill="currentColor"></circle>
            </svg>
          </button>
        </div>
      </div>
      <div class="qr-grid">
        ${buildRingMarkup('gem', 'Gemini')}
        ${buildRingMarkup('tp', 'Claude & GPT')}
      </div>
    </div>
  `;

  tooltipShadow.innerHTML = `
    <style>
      .qt-pop {
        position: fixed;
        min-width: 236px;
        max-width: 280px;
        padding: 10px 12px;
        border-radius: 10px;
        font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", "PingFang SC", "Microsoft YaHei", sans-serif;
        font-size: 11.5px;
        line-height: 1.45;
        background: var(--qt-bg);
        color: var(--qt-fg);
        border: 1px solid var(--qt-border);
        box-shadow: 0 12px 30px rgba(0, 0, 0, 0.36);
        backdrop-filter: blur(10px);
        opacity: 0;
        transform: translateY(3px);
        transition: opacity 120ms ease, transform 120ms ease;
        pointer-events: none;
      }
      .qt-pop.is-open {
        opacity: 1;
        transform: translateY(0);
      }
      .qt-group + .qt-group {
        margin-top: 8px;
        padding-top: 8px;
        border-top: 1px solid var(--qt-sep);
      }
      .qt-title {
        font-weight: 600;
        font-size: 12px;
        margin-bottom: 4px;
        color: var(--qt-fg);
      }
      .qt-row {
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 10px;
        font-variant-numeric: tabular-nums;
      }
      .qt-k {
        display: inline-flex;
        align-items: center;
        gap: 5px;
        color: var(--qt-muted);
      }
      .qt-dot {
        width: 6px;
        height: 6px;
        border-radius: 50%;
      }
      .qt-v {
        color: var(--qt-fg);
        font-weight: 500;
        text-align: right;
      }
      .qt-foot {
        margin-top: 8px;
        padding-top: 6px;
        border-top: 1px solid var(--qt-sep);
        display: flex;
        justify-content: space-between;
        font-size: 10px;
        color: var(--qt-muted);
      }

      /* Detailed Popover (Image 1 style) */
      .qd-pop {
        position: fixed;
        width: 436px;
        max-width: calc(100vw - 24px);
        max-height: calc(100vh - 24px);
        overflow-y: auto;
        padding: 10px;
        border-radius: 12px;
        font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", "PingFang SC", "Microsoft YaHei", sans-serif;
        font-size: 12px;
        line-height: 1.4;
        background: var(--qd-shell-bg);
        color: var(--qt-fg);
        border: 1px solid var(--qt-border);
        box-shadow: 0 18px 46px rgba(0, 0, 0, 0.48);
        backdrop-filter: blur(12px);
        opacity: 0;
        transform: translateY(4px) scale(0.99);
        transition: opacity 140ms ease, transform 140ms ease;
        pointer-events: none;
        display: flex;
        flex-direction: column;
        gap: 8px;
        box-sizing: border-box;
      }
      .qd-pop.is-open {
        opacity: 1;
        transform: translateY(0) scale(1);
        pointer-events: auto;
      }
      .qd-metrics {
        display: grid;
        grid-template-columns: repeat(4, minmax(0, 1fr));
        gap: 6px;
      }
      .qd-metric-card,
      .qd-card {
        background: var(--qd-card-bg);
        border: 1px solid var(--qd-card-border);
        border-radius: 9px;
        padding: 9px 10px;
        min-width: 0;
      }
      .qd-metric-head {
        display: flex;
        align-items: center;
        justify-content: space-between;
        font-size: 11px;
        color: var(--qt-muted);
        margin-bottom: 5px;
      }
      .qd-metric-val {
        font-size: 14.5px;
        font-weight: 700;
        line-height: 1.15;
        font-variant-numeric: tabular-nums;
        white-space: nowrap;
        overflow: hidden;
        text-overflow: ellipsis;
      }
      .qd-metric-val.is-green { color: #22c55e; }
      .qd-metric-sub {
        margin-top: 3px;
        font-size: 10.5px;
        color: var(--qt-muted);
        white-space: nowrap;
        overflow: hidden;
        text-overflow: ellipsis;
        font-variant-numeric: tabular-nums;
      }
      .qd-card-head {
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 8px;
        margin-bottom: 8px;
      }
      .qd-card-title {
        display: inline-flex;
        align-items: center;
        gap: 6px;
        font-size: 12.5px;
        font-weight: 600;
        color: var(--qt-fg);
      }
      .qd-card-meta {
        display: inline-flex;
        align-items: center;
        gap: 6px;
        font-size: 11.5px;
        color: var(--qt-muted);
        font-variant-numeric: tabular-nums;
      }
      .qd-ctx-bar {
        width: 100%;
        height: 6px;
        border-radius: 999px;
        background: var(--qd-track);
        display: flex;
        align-items: stretch;
        overflow: hidden;
        margin-bottom: 9px;
      }
      .qd-ctx-seg {
        height: 100%;
        min-width: 3px;
        border-radius: 2px;
        flex: 0 0 auto;
      }
      .qd-ctx-seg + .qd-ctx-seg {
        margin-left: 2px;
      }
      .qd-ctx-grid {
        display: grid;
        grid-template-columns: 1fr 1fr;
        gap: 5px 16px;
      }
      .qd-ctx-item {
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 8px;
        font-size: 11.5px;
        min-width: 0;
      }
      .qd-ctx-left {
        display: inline-flex;
        align-items: center;
        gap: 6px;
        color: var(--qt-muted);
        min-width: 0;
      }
      .qd-ctx-swatch {
        width: 7px;
        height: 7px;
        border-radius: 2px;
        flex-shrink: 0;
      }
      .qd-ctx-name {
        white-space: nowrap;
        overflow: hidden;
        text-overflow: ellipsis;
      }
      .qd-ctx-num {
        font-weight: 600;
        color: var(--qt-fg);
        font-variant-numeric: tabular-nums;
        flex-shrink: 0;
      }
      .qd-quota-list {
        display: flex;
        flex-direction: column;
        gap: 9px;
      }
      .qd-qrow {
        display: flex;
        flex-direction: column;
        gap: 4px;
      }
      .qd-qrow-head {
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 8px;
        font-size: 11.5px;
      }
      .qd-qrow-title {
        font-weight: 600;
        color: var(--qt-fg);
      }
      .qd-qrow-meta {
        color: var(--qt-muted);
        font-variant-numeric: tabular-nums;
      }
      .qd-track {
        width: 100%;
        height: 6px;
        border-radius: 999px;
        background: var(--qd-track);
        overflow: hidden;
      }
      .qd-fill {
        height: 100%;
        border-radius: 999px;
        transition: width 260ms ease, background-color 200ms ease;
      }
      .qd-q-foot {
        margin-top: 8px;
        padding-top: 6px;
        border-top: 1px solid var(--qt-sep);
        display: flex;
        align-items: center;
        justify-content: space-between;
        font-size: 10.5px;
        color: var(--qt-muted);
      }
      .qd-legend-avail {
        display: inline-flex;
        align-items: center;
        gap: 5px;
      }
      .qd-legend-bar {
        width: 12px;
        height: 2.5px;
        border-radius: 2px;
        background: #22c55e;
        display: inline-block;
      }
      .qd-refresh-btn {
        border: 1px solid var(--qd-card-border);
        background: transparent;
        color: var(--qt-muted);
        border-radius: 5px;
        padding: 2px 7px;
        font-size: 10.5px;
        cursor: pointer;
        transition: color 120ms ease, border-color 120ms ease;
      }
      .qd-refresh-btn:hover {
        color: var(--qt-fg);
        border-color: var(--qt-border);
      }
    </style>
    <div class="qt-pop" id="qt-pop"></div>
    <div class="qd-pop" id="qd-pop"></div>
  `;

  const cardEl = shadow.getElementById('qr-card');
  const statusEl = shadow.getElementById('qr-status');
  const moreBtn = shadow.getElementById('qr-more-btn');
  const tipEl = tooltipShadow.getElementById('qt-pop');
  const detailPopEl = tooltipShadow.getElementById('qd-pop');

  function applyThemeVars(isDark) {
    const vars = isDark
      ? {
          '--qr-bg': 'rgba(255, 255, 255, 0.035)',
          '--qr-bg-hover': 'rgba(255, 255, 255, 0.065)',
          '--qr-border': 'rgba(255, 255, 255, 0.08)',
          '--qr-border-hover': 'rgba(255, 255, 255, 0.16)',
          '--qr-btn-hover': 'rgba(255, 255, 255, 0.12)',
          '--qr-track': 'rgba(255, 255, 255, 0.11)',
          '--qr-sep': 'rgba(255, 255, 255, 0.14)',
          '--qr-muted': 'rgba(255, 255, 255, 0.56)',
          '--qr-label': 'rgba(255, 255, 255, 0.80)',
          '--qr-val-top': 'rgba(244, 244, 245, 0.96)',
          '--qr-val-bot': 'rgba(212, 212, 216, 0.88)',
          '--qt-bg': 'rgba(24, 24, 27, 0.96)',
          '--qt-fg': '#f4f4f5',
          '--qt-muted': 'rgba(244, 244, 245, 0.62)',
          '--qt-border': 'rgba(255, 255, 255, 0.14)',
          '--qt-sep': 'rgba(255, 255, 255, 0.09)',
          '--qd-shell-bg': 'rgba(18, 18, 21, 0.97)',
          '--qd-card-bg': 'rgba(255, 255, 255, 0.04)',
          '--qd-card-border': 'rgba(255, 255, 255, 0.08)',
          '--qd-track': 'rgba(255, 255, 255, 0.11)',
        }
      : {
          '--qr-bg': 'rgba(15, 23, 42, 0.035)',
          '--qr-bg-hover': 'rgba(15, 23, 42, 0.065)',
          '--qr-border': 'rgba(15, 23, 42, 0.10)',
          '--qr-border-hover': 'rgba(15, 23, 42, 0.18)',
          '--qr-btn-hover': 'rgba(15, 23, 42, 0.10)',
          '--qr-track': 'rgba(15, 23, 42, 0.12)',
          '--qr-sep': 'rgba(15, 23, 42, 0.14)',
          '--qr-muted': 'rgba(15, 23, 42, 0.58)',
          '--qr-label': 'rgba(15, 23, 42, 0.84)',
          '--qr-val-top': '#0f172a',
          '--qr-val-bot': '#334155',
          '--qt-bg': 'rgba(255, 255, 255, 0.98)',
          '--qt-fg': '#0f172a',
          '--qt-muted': 'rgba(15, 23, 42, 0.60)',
          '--qt-border': 'rgba(15, 23, 42, 0.12)',
          '--qt-sep': 'rgba(15, 23, 42, 0.08)',
          '--qd-shell-bg': 'rgba(248, 250, 252, 0.98)',
          '--qd-card-bg': 'rgba(15, 23, 42, 0.035)',
          '--qd-card-border': 'rgba(15, 23, 42, 0.09)',
          '--qd-track': 'rgba(15, 23, 42, 0.12)',
        };
    for (const [k, v] of Object.entries(vars)) {
      host.style.setProperty(k, v);
      tooltipHost.style.setProperty(k, v);
    }
  }

  function updateArc(idPrefix, pool) {
    const topEl = shadow.getElementById(`${idPrefix}-top`);
    const botEl = shadow.getElementById(`${idPrefix}-bot`);
    const topTxt = shadow.getElementById(`${idPrefix}-top-txt`);
    const botTxt = shadow.getElementById(`${idPrefix}-bot-txt`);

    const h5 = clampPct(pool?.h5);
    const wk = clampPct(pool?.wk);

    if (topEl && topTxt) {
      topTxt.textContent = formatRingPct(h5);
      if (h5 === null || h5 <= 0) {
        topEl.setAttribute('stroke-dashoffset', '100');
        topEl.setAttribute('stroke-opacity', '0');
      } else {
        topEl.setAttribute('stroke', pickArcColor(h5, '#38bdf8'));
        topEl.setAttribute('stroke-dashoffset', String(+(100 - h5).toFixed(2)));
        topEl.setAttribute('stroke-opacity', '1');
      }
    }

    if (botEl && botTxt) {
      botTxt.textContent = formatRingPct(wk);
      if (wk === null || wk <= 0) {
        botEl.setAttribute('stroke-dashoffset', '100');
        botEl.setAttribute('stroke-opacity', '0');
      } else {
        botEl.setAttribute('stroke', pickArcColor(wk, '#34d399'));
        botEl.setAttribute('stroke-dashoffset', String(+(100 - wk).toFixed(2)));
        botEl.setAttribute('stroke-opacity', '1');
      }
    }
  }

  function renderTooltip() {
    if (!tipEl) return;
    const g = state.gemini || {};
    const tp = state.thirdParty || {};
    const timeStr = state.updatedAt
      ? new Date(state.updatedAt).toLocaleTimeString('zh-CN', { hour12: false })
      : '--';

    const row = (dotColor, title, pct, resetTime) => `
      <div class="qt-row">
        <span class="qt-k"><span class="qt-dot" style="background:${dotColor}"></span>${title}</span>
        <span class="qt-v">剩余 ${formatDetailPct(pct)} · ${formatResetCountdown(resetTime)}</span>
      </div>
    `;

    tipEl.innerHTML = `
      <div class="qt-group">
        <div class="qt-title">Gemini</div>
        ${row(pickArcColor(clampPct(g.h5), '#38bdf8'), '5h', g.h5, g.h5Reset)}
        ${row(pickArcColor(clampPct(g.wk), '#34d399'), '周限', g.wk, g.wkReset)}
      </div>
      <div class="qt-group">
        <div class="qt-title">Claude & GPT</div>
        ${row(pickArcColor(clampPct(tp.h5), '#38bdf8'), '5h', tp.h5, tp.h5Reset)}
        ${row(pickArcColor(clampPct(tp.wk), '#34d399'), '周限', tp.wk, tp.wkReset)}
      </div>
      <div class="qt-foot">
        <span>更新于 ${timeStr}</span>
        <span>点击卡片刷新 · 右上角查看详情</span>
      </div>
    `;
  }

  function renderDetailPopover() {
    if (!detailPopEl) return;
    const tel = detailState?.telemetry || {};
    const ctx = detailState?.context || {};
    const quota = detailState?.quota || state || {};
    const g = quota.gemini || state.gemini || {};
    const tp = quota.thirdParty || state.thirdParty || {};
    const tierName = detailState?.tierName || 'Google AI';

    const tpsText = tel.latestTps != null ? `${tel.latestTps} tok/s` : '--';
    const ttftText = tel.latestTtftSec != null ? `${tel.latestTtftSec}s` : '--';
    const avgTtftText = tel.avgTtftSec != null ? `均值 ${tel.avgTtftSec}s` : '均值 --';
    const avgTpsText = tel.avgTps != null ? `${tel.avgTps} tok/s` : '--';
    const stepsSub = tel.totalSteps > 0 ? `有效 ${tel.validSteps}/${tel.totalSteps} 步` : '暂无步骤';
    const stepCostText = tel.latestCostUsd != null ? formatCostUsd(tel.latestCostUsd, 3) : '--';
    const totalCostText = tel.totalCostUsd != null ? `累计 ${formatCostUsd(tel.totalCostUsd, 2)}` : '累计 --';

    const usedTok = Number(ctx.usedTokens || 0);
    const maxTok = Number(ctx.maxTokens || 0);
    const ctxSummary = maxTok > 0
      ? `${formatTokensShort(usedTok)} / ${formatTokensShort(maxTok)} (${ctx.pct ?? 0}%)`
      : formatTokensShort(usedTok);
    const cats = Array.isArray(ctx.categories) ? ctx.categories : [];
    const totalBarBase = maxTok > 0 ? maxTok : Math.max(1, cats.reduce((s, c) => s + (c.tokens || 0), 0));

    const segsHtml = cats
      .filter((c) => Number(c.tokens) > 0)
      .map((c) => {
        const w = Math.max(0.4, +((Number(c.tokens) / totalBarBase) * 100).toFixed(2));
        return `<span class="qd-ctx-seg" style="width:${w}%;background:${c.color}" title="${escapeHtml(c.label)}: ${formatTokensShort(c.tokens)}"></span>`;
      })
      .join('');

    const ctxGridHtml = cats
      .map(
        (c) => `
        <div class="qd-ctx-item">
          <span class="qd-ctx-left">
            <span class="qd-ctx-swatch" style="background:${c.color}"></span>
            <span class="qd-ctx-name">${escapeHtml(c.label)}</span>
          </span>
          <span class="qd-ctx-num">${formatTokensShort(c.tokens)}</span>
        </div>
      `
      )
      .join('');

    const quotaRow = (title, pct, resetTime) => {
      const val = clampPct(pct);
      const fillW = val !== null ? +val.toFixed(1) : 0;
      const color = pickBarColor(val);
      return `
        <div class="qd-qrow">
          <div class="qd-qrow-head">
            <span class="qd-qrow-title">${title}</span>
            <span class="qd-qrow-meta">${formatResetCountdown(resetTime)} · 剩余 ${formatDetailPct(val)}</span>
          </div>
          <div class="qd-track">
            <div class="qd-fill" style="width:${fillW}%;background:${color}"></div>
          </div>
        </div>
      `;
    };

    const updatedStr = (detailState?.updatedAt || state.updatedAt)
      ? new Date(detailState?.updatedAt || state.updatedAt).toLocaleTimeString('zh-CN', { hour12: false })
      : '--';

    detailPopEl.innerHTML = `
      <div class="qd-metrics">
        <div class="qd-metric-card">
          <div class="qd-metric-head"><span>输出速度</span><span>●</span></div>
          <div class="qd-metric-val is-green">${tpsText}</div>
          <div class="qd-metric-sub">${escapeHtml(tel.modelShort || '--')}</div>
        </div>
        <div class="qd-metric-card">
          <div class="qd-metric-head"><span>首字延迟</span><span>◷</span></div>
          <div class="qd-metric-val">${ttftText}</div>
          <div class="qd-metric-sub">${avgTtftText}</div>
        </div>
        <div class="qd-metric-card">
          <div class="qd-metric-head"><span>平均速度</span><span>∿</span></div>
          <div class="qd-metric-val is-green">${avgTpsText}</div>
          <div class="qd-metric-sub">${stepsSub}</div>
        </div>
        <div class="qd-metric-card">
          <div class="qd-metric-head"><span>本次费用</span><span>⚡</span></div>
          <div class="qd-metric-val">${stepCostText}</div>
          <div class="qd-metric-sub">${totalCostText}</div>
        </div>
      </div>

      <div class="qd-card">
        <div class="qd-card-head">
          <span class="qd-card-title">上下文窗口</span>
          <span class="qd-card-meta">${ctxSummary}</span>
        </div>
        <div class="qd-ctx-bar">${segsHtml}</div>
        <div class="qd-ctx-grid">${ctxGridHtml}</div>
      </div>

      <div class="qd-card">
        <div class="qd-card-head">
          <span class="qd-card-title">可用额度</span>
          <span class="qd-card-meta">${escapeHtml(tierName)}</span>
        </div>
        <div class="qd-quota-list">
          ${quotaRow('5h (Gemini)', g.h5, g.h5Reset)}
          ${quotaRow('周限 (Gemini)', g.wk, g.wkReset)}
          ${quotaRow('5h (Claude & GPT)', tp.h5, tp.h5Reset)}
          ${quotaRow('周限 (Claude & GPT)', tp.wk, tp.wkReset)}
        </div>
        <div class="qd-q-foot">
          <span class="qd-legend-avail"><span class="qd-legend-bar"></span><span>可用额度 · 更新于 ${updatedStr}</span></span>
          <button type="button" class="qd-refresh-btn" id="qd-refresh-btn">${refreshRequested ? '刷新中…' : '↻ 刷新'}</button>
        </div>
      </div>
    `;

    const refBtn = tooltipShadow.getElementById('qd-refresh-btn');
    refBtn?.addEventListener('click', (ev) => {
      ev.stopPropagation();
      refreshRequested = true;
      render();
    });
  }

  function positionPopup(popEl, fallbackW, fallbackH) {
    if (!popEl) return;
    const rect = cardEl.getBoundingClientRect();
    if (!rect || rect.width <= 0) return;
    const vw = window.innerWidth || 1280;
    const vh = window.innerHeight || 900;
    const tipRect = popEl.getBoundingClientRect();
    const w = tipRect.width || fallbackW;
    const h = tipRect.height || fallbackH;

    let left = rect.right + 10;
    let top = rect.bottom - h;
    if (left + w > vw - 12) {
      left = Math.max(10, rect.left);
      top = Math.max(10, rect.top - h - 8);
    }
    top = Math.max(10, Math.min(vh - h - 10, top));
    popEl.style.left = `${Math.round(left)}px`;
    popEl.style.top = `${Math.round(top)}px`;
  }

  function setDetailOpen(nextOpen) {
    detailOpen = Boolean(nextOpen);
    moreBtn?.classList.toggle('is-active', detailOpen);
    if (detailOpen) {
      isHovering = false;
      tipEl.classList.remove('is-open');
      renderDetailPopover();
      detailPopEl.classList.add('is-open');
      positionPopup(detailPopEl, 436, 460);
    } else {
      detailPopEl.classList.remove('is-open');
    }
  }

  function render() {
    updateArc('gem', state.gemini);
    updateArc('tp', state.thirdParty);
    if (statusEl) {
      statusEl.textContent = refreshRequested ? '刷新中' : '';
    }
    cardEl?.classList.toggle('is-refreshing', refreshRequested);
    if (isHovering && !detailOpen) {
      renderTooltip();
      positionPopup(tipEl, 256, 170);
    }
    if (detailOpen) {
      renderDetailPopover();
      positionPopup(detailPopEl, 436, 460);
    }
  }

  function ensureMounted() {
    if (disposed || !document.body) return false;
    if (!tooltipHost.isConnected) {
      document.body.appendChild(tooltipHost);
    }

    const anchor = findSettingsAnchor();
    if (!anchor) {
      host.style.display = 'none';
      return false;
    }

    applyThemeVars(detectDarkTheme(anchor.el));

    const dock = findSidebarDockTarget(anchor.el);
    if (dock) {
      host.style.position = 'static';
      host.style.left = '';
      host.style.bottom = '';
      host.style.zIndex = '';
      host.style.width = '100%';
      host.style.flexShrink = '0';
      host.style.display = dock.rect.width < 110 ? 'none' : 'block';
      if (host.parentElement !== dock.container || host.nextElementSibling !== dock.beforeEl) {
        dock.container.insertBefore(host, dock.beforeEl);
      }
      return true;
    }

    if (host.parentElement !== document.body) {
      document.body.appendChild(host);
    }
    const width = Math.max(168, Math.min(240, Math.round(anchor.rect.width + 24)));
    host.style.position = 'fixed';
    host.style.left = `${Math.max(4, Math.round(anchor.rect.left - 4))}px`;
    host.style.bottom = `${Math.max(40, Math.round((window.innerHeight || 900) - anchor.rect.top + 8))}px`;
    host.style.width = `${width}px`;
    host.style.zIndex = '2147483640';
    host.style.display = anchor.rect.width < 40 ? 'none' : 'block';
    return true;
  }

  function scheduleMountSync() {
    if (disposed || syncRaf) return;
    syncRaf = requestAnimationFrame(() => {
      syncRaf = 0;
      ensureMounted();
      if (detailOpen) positionPopup(detailPopEl, 436, 460);
    });
  }

  const onDocClick = (ev) => {
    if (!detailOpen) return;
    const path = typeof ev?.composedPath === 'function' ? ev.composedPath() : [];
    if (path.includes(moreBtn) || path.includes(detailPopEl)) return;
    setDetailOpen(false);
  };

  const onDocKeydown = (ev) => {
    if (ev?.key === 'Escape' && detailOpen) {
      setDetailOpen(false);
    }
  };

  moreBtn.addEventListener('click', (ev) => {
    ev.stopPropagation();
    setDetailOpen(!detailOpen);
  });

  cardEl.addEventListener('mouseenter', () => {
    if (detailOpen) return;
    isHovering = true;
    renderTooltip();
    positionPopup(tipEl, 256, 170);
    tipEl.classList.add('is-open');
  });

  cardEl.addEventListener('mouseleave', () => {
    isHovering = false;
    tipEl.classList.remove('is-open');
  });

  cardEl.addEventListener('click', (ev) => {
    const path = typeof ev?.composedPath === 'function' ? ev.composedPath() : [];
    if (path.includes(moreBtn)) return;
    ev.stopPropagation();
    refreshRequested = true;
    render();
  });

  if (typeof MutationObserver === 'function' && document.body) {
    observer = new MutationObserver(() => {
      if (!host.isConnected || !tooltipHost.isConnected) {
        scheduleMountSync();
      }
    });
    observer.observe(document.body, { childList: true, subtree: true });
  }
  window.addEventListener('resize', scheduleMountSync);
  document.addEventListener?.('click', onDocClick, true);
  document.addEventListener?.('keydown', onDocKeydown, true);

  applyThemeVars(true);
  ensureMounted();
  render();

  globalThis[GLOBAL_KEY] = {
    version: WIDGET_VERSION,
    ensureAlive() {
      if (disposed) return false;
      ensureMounted();
      return host.isConnected;
    },
    getClientState() {
      const mounted = this.ensureAlive();
      const refresh = refreshRequested;
      refreshRequested = false;
      return {
        mounted,
        refresh,
        detailOpen,
        cascadeId: extractCascadeId(),
      };
    },
    update(snapshot) {
      if (disposed || !snapshot || typeof snapshot !== 'object') return;
      state = {
        ok: Boolean(snapshot.ok),
        updatedAt: Number(snapshot.updatedAt || Date.now()),
        gemini: snapshot.gemini || state.gemini,
        thirdParty: snapshot.thirdParty || state.thirdParty,
      };
      refreshRequested = false;
      ensureMounted();
      render();
    },
    updateDetail(nextDetail) {
      if (disposed || !nextDetail || typeof nextDetail !== 'object') return;
      detailState = nextDetail;
      if (nextDetail.quota) {
        state = {
          ok: Boolean(nextDetail.quota.ok),
          updatedAt: Number(nextDetail.quota.updatedAt || nextDetail.updatedAt || Date.now()),
          gemini: nextDetail.quota.gemini || state.gemini,
          thirdParty: nextDetail.quota.thirdParty || state.thirdParty,
        };
      }
      refreshRequested = false;
      ensureMounted();
      render();
    },
    consumeRefreshRequest() {
      const requested = refreshRequested;
      refreshRequested = false;
      return requested;
    },
    dispose() {
      disposed = true;
      if (syncRaf) cancelAnimationFrame(syncRaf);
      observer?.disconnect();
      window.removeEventListener('resize', scheduleMountSync);
      document.removeEventListener?.('click', onDocClick, true);
      document.removeEventListener?.('keydown', onDocKeydown, true);
      host.remove();
      tooltipHost.remove();
      delete globalThis[GLOBAL_KEY];
    },
  };
})();
