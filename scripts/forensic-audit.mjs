#!/usr/bin/env node
/**
 * forensic-audit.mjs — Passive Read-Only dApp Forensic QA CLI ($0 Burner / No Wallet Injected)
 * Usage:
 *   node scripts/forensic-audit.mjs --url https://app.example.xyz --out ./audit-output/example --name "Example"
 *
 * Scope: Frontend UX, wallet-flow (no extension), RPC/network telemetry, and responsive layout ONLY.
 * NOT a smart-contract security audit. Never bypasses CAPTCHAs or bot challenges.
 */
import fs from 'node:fs';
import path from 'node:path';
import { chromium } from '@playwright/test';

function parseArgs(argv) {
  const args = {};
  for (let i = 2; i < argv.length; i += 1) {
    const key = argv[i];
    if (!key.startsWith('--')) continue;
    const name = key.slice(2);
    const next = argv[i + 1];
    if (next && !next.startsWith('--')) {
      args[name] = next;
      i += 1;
    } else {
      args[name] = 'true';
    }
  }
  return args;
}

const args = parseArgs(process.argv);
const targetUrl = args.url;
const outDir = path.resolve(args.out || './audit-output');
const protocolName = args.name || targetUrl || 'Target dApp';
const timeoutMs = Number(args.timeout || 25000);

if (!targetUrl || !/^https?:\/\//i.test(targetUrl)) {
  console.error('Usage: node scripts/forensic-audit.mjs --url https://... --out <dir> --name "<Name>"');
  process.exit(1);
}

const shotsDir = path.join(outDir, 'screenshots');
fs.mkdirSync(shotsDir, { recursive: true });

function attachTelemetry(page, bucket) {
  page.on('pageerror', (err) => {
    bucket.pageErrors.push({ message: String(err.message || err), stack: String(err.stack || '').slice(0, 400) });
  });
  page.on('console', (msg) => {
    if (msg.type() === 'error') {
      bucket.consoleErrors.push(msg.text().slice(0, 500));
    }
  });
  page.on('response', (res) => {
    const status = res.status();
    if (status >= 400) {
      bucket.httpErrors.push({
        status,
        url: res.url().slice(0, 300),
        isRateLimit429: status === 429,
      });
    }
  });
  page.on('requestfailed', (req) => {
    bucket.failedRequests.push({
      url: req.url().slice(0, 300),
      method: req.method(),
      failure: req.failure()?.errorText || 'unknown',
    });
  });
}

async function scanDomFindings(page) {
  return page.evaluate(() => {
    const deadLinks = Array.from(document.querySelectorAll('a[href="#"]')).map((a) => ({
      text: (a.textContent || '').trim().slice(0, 80),
    }));

    // Detect numeric wrapping inside prominent metric elements
    const wrappedMetrics = [];
    const candidates = document.querySelectorAll('h1, h2, h3, p, div, span, strong, b');
    for (const el of candidates) {
      if (el.children.length > 0) continue;
      const text = (el.textContent || '').trim();
      if (!text || text.length > 40) continue;
      if (!/[\d][\d,.]{3,}/.test(text)) continue;
      const style = window.getComputedStyle(el);
      const fontSize = parseFloat(style.fontSize || '0');
      if (fontSize < 16) continue;
      const range = document.createRange();
      range.selectNodeContents(el);
      const rects = Array.from(range.getClientRects()).filter((r) => r.width > 1 && r.height > 1);
      const lines = new Set(rects.map((r) => Math.round(r.top / 4)));
      if (lines.size > 1) {
        wrappedMetrics.push({ text, fontSize, lineCount: lines.size });
      }
    }

    // Scan visible text for duplicate case-variant 0x addresses and unresolved hex strings
    const bodyText = document.body?.innerText || '';
    const rawHexMatches = bodyText.match(/\b0x[a-fA-F0-9]{10,42}\b/g) || [];
    const byLower = new Map();
    for (const hex of rawHexMatches) {
      const lower = hex.toLowerCase();
      if (!byLower.has(lower)) byLower.set(lower, new Set());
      byLower.get(lower).add(hex);
    }
    const duplicateCaseHex = [];
    for (const [lower, variants] of byLower.entries()) {
      if (variants.size > 1) {
        duplicateCaseHex.push({ lower, variants: Array.from(variants) });
      }
    }
    const rawHexSamples = Array.from(new Set(rawHexMatches)).slice(0, 12);

    const hasHorizontalOverflow = document.documentElement.scrollWidth > window.innerWidth + 1;
    const scrollWidth = document.documentElement.scrollWidth;
    const innerWidth = window.innerWidth;

    const menuCandidates = Array.from(
      document.querySelectorAll('button[aria-label*="menu" i], button[aria-label*="nav" i], [data-testid*="menu" i], button svg'),
    ).length;

    const bodyLower = bodyText.toLowerCase();
    const botGateDetected =
      bodyLower.includes('verify you are human') ||
      bodyLower.includes('checking your browser') ||
      bodyLower.includes('cf-turnstile') ||
      bodyLower.includes('just a moment...');

    return {
      title: document.title,
      deadLinkCount: deadLinks.length,
      deadLinks: deadLinks.slice(0, 15),
      wrappedMetrics: wrappedMetrics.slice(0, 15),
      duplicateCaseHex: duplicateCaseHex.slice(0, 15),
      rawHexSamples,
      hasHorizontalOverflow,
      scrollWidth,
      innerWidth,
      menuCandidates,
      botGateDetected,
      textSample: bodyText.replace(/\s+/g, ' ').trim().slice(0, 400),
    };
  });
}

async function snapshotInteractionSurface(page) {
  return page.evaluate(() => {
    const dialogs = document.querySelectorAll('[role="dialog"], dialog[open], [aria-modal="true"], [data-radix-portal], w3m-modal').length;
    const bodyLen = (document.body?.innerText || '').trim().length;
    const htmlLen = document.body?.innerHTML.length || 0;
    const activeTag = document.activeElement?.tagName || '';
    return { dialogs, bodyLen, htmlLen, activeTag };
  });
}

const report = {
  header: 'Unofficial QA Preview — Not Affiliated',
  protocol: protocolName,
  url: targetUrl,
  generatedAt: new Date().toISOString(),
  scope: 'Passive read-only frontend UX, no-wallet click behavior, RPC/network telemetry, and responsive layout check (NOT a smart-contract security audit).',
  blockedByBotGate: false,
  desktop: {
    status: null,
    loadError: null,
    pageErrors: [],
    consoleErrors: [],
    httpErrors: [],
    failedRequests: [],
    dom: null,
    connectWalletCheck: {
      found: false,
      buttonText: null,
      silentDeadClick: null,
      popupOpened: false,
      before: null,
      after: null,
      error: null,
    },
  },
  mobile: {
    status: null,
    loadError: null,
    pageErrors: [],
    consoleErrors: [],
    httpErrors: [],
    failedRequests: [],
    dom: null,
  },
  screenshots: {},
};

let browser;
try {
  browser = await chromium.launch({ headless: true });

  // --- DESKTOP 1440x900 ---
  const desktopCtx = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  const dPage = await desktopCtx.newPage();
  attachTelemetry(dPage, report.desktop);

  try {
    const res = await dPage.goto(targetUrl, { waitUntil: 'domcontentloaded', timeout: timeoutMs });
    report.desktop.status = res ? res.status() : null;
    await dPage.waitForTimeout(4500);
  } catch (err) {
    report.desktop.loadError = String(err.message || err);
  }

  const dShot = path.join(shotsDir, 'desktop.png');
  await dPage.screenshot({ path: dShot, fullPage: true }).catch(() => {});
  if (fs.existsSync(dShot)) report.screenshots.desktop = 'screenshots/desktop.png';

  report.desktop.dom = await scanDomFindings(dPage).catch(() => null);
  if (report.desktop.dom?.botGateDetected) {
    report.blockedByBotGate = true;
  }

  // Test clicking Connect Wallet with ZERO injected extension
  if (!report.blockedByBotGate) {
    const connectBtn = dPage
      .locator('button, a, [role="button"]')
      .filter({ hasText: /connect(\s+wallet)?/i })
      .first();

    const count = await connectBtn.count().catch(() => 0);
    if (count > 0 && (await connectBtn.isVisible().catch(() => false))) {
      report.desktop.connectWalletCheck.found = true;
      report.desktop.connectWalletCheck.buttonText = ((await connectBtn.innerText().catch(() => '')) || '').trim().slice(0, 60);
      const before = await snapshotInteractionSurface(dPage).catch(() => null);
      report.desktop.connectWalletCheck.before = before;

      const urlBefore = dPage.url();
      let popupOpened = false;
      const popupPromise = desktopCtx.waitForEvent('page', { timeout: 2500 }).then(() => {
        popupOpened = true;
      }).catch(() => {});

      try {
        await connectBtn.click({ timeout: 5000 });
        await dPage.waitForTimeout(2000);
        await popupPromise;
      } catch (err) {
        report.desktop.connectWalletCheck.error = String(err.message || err);
      }

      const after = await snapshotInteractionSurface(dPage).catch(() => null);
      report.desktop.connectWalletCheck.after = after;
      report.desktop.connectWalletCheck.popupOpened = popupOpened;

      const afterShot = path.join(shotsDir, 'desktop-after-connect.png');
      await dPage.screenshot({ path: afterShot, fullPage: false }).catch(() => {});
      if (fs.existsSync(afterShot)) report.screenshots.desktopAfterConnect = 'screenshots/desktop-after-connect.png';

      if (before && after) {
        const dialogAppeared = after.dialogs > before.dialogs;
        const urlChanged = dPage.url() !== urlBefore;
        const textDelta = Math.abs(after.bodyLen - before.bodyLen);
        const htmlDelta = Math.abs(after.htmlLen - before.htmlLen);
        report.desktop.connectWalletCheck.silentDeadClick =
          !popupOpened && !dialogAppeared && !urlChanged && textDelta < 15 && htmlDelta < 120;
      }
    }
  }
  await desktopCtx.close();

  // --- MOBILE 390x844 ---
  if (!report.blockedByBotGate) {
    const mobileCtx = await browser.newContext({
      viewport: { width: 390, height: 844 },
      isMobile: true,
      hasTouch: true,
    });
    const mPage = await mobileCtx.newPage();
    attachTelemetry(mPage, report.mobile);

    try {
      const res = await mPage.goto(targetUrl, { waitUntil: 'domcontentloaded', timeout: timeoutMs });
      report.mobile.status = res ? res.status() : null;
      await mPage.waitForTimeout(4500);
    } catch (err) {
      report.mobile.loadError = String(err.message || err);
    }

    const mShot = path.join(shotsDir, 'mobile.png');
    await mPage.screenshot({ path: mShot, fullPage: true }).catch(() => {});
    if (fs.existsSync(mShot)) report.screenshots.mobile = 'screenshots/mobile.png';

    report.mobile.dom = await scanDomFindings(mPage).catch(() => null);
    if (report.mobile.dom?.botGateDetected) report.blockedByBotGate = true;
    await mobileCtx.close();
  }
} finally {
  if (browser) await browser.close();
}

const jsonPath = path.join(outDir, 'report.json');
fs.writeFileSync(jsonPath, JSON.stringify(report, null, 2), 'utf8');

const lines = [
  `# Forensic QA Report — ${protocolName}`,
  ``,
  `> **Unofficial QA Preview — Not Affiliated**`,
  `> **Scope:** ${report.scope}`,
  ``,
  `- **URL:** ${targetUrl}`,
  `- **Generated:** ${report.generatedAt}`,
  `- **Bot Gate / CAPTCHA Detected:** ${report.blockedByBotGate ? 'YES (audit stopped — no bypass attempted)' : 'No'}`,
  ``,
  `## Desktop (1440×900)`,
  `- **HTTP status:** ${report.desktop.status ?? 'N/A'}${report.desktop.loadError ? ` (load error: ${report.desktop.loadError})` : ''}`,
  `- **Page title:** ${report.desktop.dom?.title ?? 'N/A'}`,
  `- **pageerror count:** ${report.desktop.pageErrors.length}`,
  `- **console.error count:** ${report.desktop.consoleErrors.length}`,
  `- **HTTP >=400 count:** ${report.desktop.httpErrors.length} (429 rate-limits: ${report.desktop.httpErrors.filter((e) => e.isRateLimit429).length})`,
  `- **Failed requests:** ${report.desktop.failedRequests.length}`,
  `- **Dead placeholder links (\`href="#"\`):** ${report.desktop.dom?.deadLinkCount ?? 'N/A'}`,
  `- **Wrapped numeric metrics:** ${report.desktop.dom?.wrappedMetrics?.length ?? 0}`,
  `- **Duplicate case-variant hex addresses:** ${report.desktop.dom?.duplicateCaseHex?.length ?? 0}`,
  `- **Connect Wallet check (no extension):** found=${report.desktop.connectWalletCheck.found}, text="${report.desktop.connectWalletCheck.buttonText ?? ''}", popup=${report.desktop.connectWalletCheck.popupOpened}, silentDeadClick=${report.desktop.connectWalletCheck.silentDeadClick}`,
  ``,
  `## Mobile (390×844)`,
  `- **HTTP status:** ${report.mobile.status ?? 'N/A'}${report.mobile.loadError ? ` (load error: ${report.mobile.loadError})` : ''}`,
  `- **Horizontal overflow:** ${report.mobile.dom ? `${report.mobile.dom.hasHorizontalOverflow} (scrollWidth=${report.mobile.dom.scrollWidth}, innerWidth=${report.mobile.dom.innerWidth})` : 'N/A'}`,
  `- **Menu button candidates detected:** ${report.mobile.dom?.menuCandidates ?? 'N/A'}`,
  `- **Wrapped numeric metrics:** ${report.mobile.dom?.wrappedMetrics?.length ?? 0}`,
  `- **pageerror / console.error:** ${report.mobile.pageErrors.length} / ${report.mobile.consoleErrors.length}`,
  ``,
];

if (report.desktop.dom?.wrappedMetrics?.length) {
  lines.push('### Desktop Wrapped Metrics');
  for (const m of report.desktop.dom.wrappedMetrics) {
    lines.push(`- \`${m.text}\` (${m.lineCount} lines, ${m.fontSize}px)`);
  }
  lines.push('');
}

if (report.mobile.dom?.wrappedMetrics?.length) {
  lines.push('### Mobile Wrapped Metrics');
  for (const m of report.mobile.dom.wrappedMetrics) {
    lines.push(`- \`${m.text}\` (${m.lineCount} lines, ${m.fontSize}px)`);
  }
  lines.push('');
}

if (report.desktop.dom?.duplicateCaseHex?.length) {
  lines.push('### Duplicate Case-Variant Hex Addresses');
  for (const d of report.desktop.dom.duplicateCaseHex) {
    lines.push(`- \`${d.lower}\` → ${d.variants.map((v) => `\`${v}\``).join(', ')}`);
  }
  lines.push('');
}

if (report.desktop.httpErrors.length) {
  lines.push('### Desktop HTTP Errors (>=400)');
  for (const e of report.desktop.httpErrors.slice(0, 15)) {
    lines.push(`- \`${e.status}\` ${e.url}`);
  }
  lines.push('');
}

if (report.desktop.consoleErrors.length) {
  lines.push('### Desktop Console Errors');
  for (const c of report.desktop.consoleErrors.slice(0, 15)) {
    lines.push(`- \`${c.replace(/`/g, "'")}\``);
  }
  lines.push('');
}

if (report.desktop.failedRequests.length) {
  lines.push('### Desktop Failed Requests');
  for (const f of report.desktop.failedRequests.slice(0, 15)) {
    lines.push(`- \`${f.method}\` ${f.url} (${f.failure})`);
  }
  lines.push('');
}

lines.push('## Screenshots');
for (const [k, rel] of Object.entries(report.screenshots)) {
  lines.push(`- **${k}:** \`${rel}\``);
}

const mdPath = path.join(outDir, 'report.md');
fs.writeFileSync(mdPath, lines.join('\n') + '\n', 'utf8');

console.log(`Audit complete -> ${mdPath}`);
console.log(`JSON report    -> ${jsonPath}`);
