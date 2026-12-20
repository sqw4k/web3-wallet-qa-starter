import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { type BrowserContext, type Page, chromium, expect, test } from '@playwright/test';

// Layer 2 (Real MetaMask v13.39.1 Extension Smoke — Windows, Linux / WSL2 & GitHub Actions Xvfb)
// Fetch extension first: node scripts/fetch-metamask.mjs
// Then run:              pnpm run test:metamask (use `xvfb-run --auto-servernum` on headless Linux)
//
// Why MetaMask v13.39.1 is driven directly via Playwright persistent context:
// Synpress 4.1.2 hardcodes MetaMask v13.13.1, which ships regressions tracked in
// Synthetixio/synpress#1310 and MetaMask/metamask-extension#44598 (fixed in v13.39.1).
// Strictly public Hardhat/Anvil $0 test seed — NEVER put real funds or a personal seed here!
const TEST_SEED_PHRASE =
  'test test test test test test test test test test test junk';
const TEST_PASSWORD = 'Password123!';
const METAMASK_VERSION = process.env.METAMASK_VERSION || '13.39.1';
const IS_HEADLESS = Boolean(process.env.HEADLESS);

async function launchContext(profileDir: string, extensionDir: string): Promise<BrowserContext> {
  const args = [
    '--lang=en-US',
    '--disable-dev-shm-usage',
    `--disable-extensions-except=${extensionDir}`,
    `--load-extension=${extensionDir}`,
  ];
  if (IS_HEADLESS) {
    args.push('--headless=new');
  }
  return chromium.launchPersistentContext(profileDir, {
    headless: false,
    locale: 'en-US',
    viewport: { width: 1280, height: 720 },
    args,
  });
}

async function waitUntilRendered(page: Page, totalMs = 90_000): Promise<void> {
  const deadline = Date.now() + totalMs;
  let lastReload = Date.now();

  while (Date.now() < deadline) {
    if (page.isClosed()) return;
    const count = await page.locator('[data-testid]').count().catch(() => 0);
    if (count > 0) return;

    await page.waitForTimeout(1_000).catch(() => {});
    if (Date.now() - lastReload > 45_000) {
      await page.reload({ waitUntil: 'domcontentloaded', timeout: 15_000 }).catch(() => {});
      lastReload = Date.now();
    }
  }
  throw new Error(`MetaMask UI never rendered [data-testid] within ${totalMs}ms on ${page.url()}`);
}

async function clickIfVisible(page: Page, testId: string): Promise<boolean> {
  const el = page.getByTestId(testId).first();
  if (!(await el.isVisible().catch(() => false))) return false;
  if (!(await el.isEnabled().catch(() => false))) return false;
  await el.click({ timeout: 5_000 }).catch(() => {});
  return true;
}

async function resolveExtensionId(context: BrowserContext): Promise<string> {
  const extract = (url: string) => {
    const match = url.match(/^chrome-extension:\/\/([a-z]{32})\//);
    return match ? match[1] : null;
  };

  for (const sw of context.serviceWorkers()) {
    const id = extract(sw.url());
    if (id) return id;
  }
  for (const p of context.pages()) {
    const id = extract(p.url());
    if (id) return id;
  }

  const sw = await context.waitForEvent('serviceworker', {
    predicate: (w) => Boolean(extract(w.url())),
    timeout: 20_000,
  });
  const id = extract(sw.url());
  if (!id) throw new Error(`Could not resolve MetaMask extension ID from ${sw.url()}`);
  return id;
}

async function importWallet(context: BrowserContext, extensionId: string): Promise<Page> {
  const homePrefix = `chrome-extension://${extensionId}/home.html`;
  let page = context.pages().find((p) => p.url().startsWith(homePrefix));
  if (!page) {
    page = await context
      .waitForEvent('page', {
        predicate: (p) => p.url().startsWith(homePrefix),
        timeout: 10_000,
      })
      .catch(() => undefined);
  }
  if (!page) {
    page = context.pages()[0] ?? (await context.newPage());
    await page.goto(`${homePrefix}#onboarding/welcome`, {
      waitUntil: 'domcontentloaded',
      timeout: 20_000,
    });
  }

  await waitUntilRendered(page, 60_000);

  await page.getByTestId('onboarding-import-wallet').click();
  await page.getByTestId('onboarding-import-with-srp-button').click();

  // Controlled React input ignores fill() — must type sequentially
  const srp = page.getByTestId('srp-input-import__srp-note');
  await srp.waitFor({ state: 'visible', timeout: 30_000 });
  await srp.click();
  await srp.pressSequentially(TEST_SEED_PHRASE, { delay: 12 });
  await page.waitForTimeout(800);

  await page.getByTestId('import-srp-confirm').click();

  const newPassword = page
    .locator('[data-testid="create-password-new"], [data-testid="create-password-new-input"]')
    .first();
  await newPassword.waitFor({ state: 'visible', timeout: 30_000 });
  await newPassword.fill(TEST_PASSWORD);

  const confirmPassword = page
    .locator(
      '[data-testid="create-password-confirm"], [data-testid="create-password-confirm-input"]',
    )
    .first();
  if (await confirmPassword.isVisible().catch(() => false)) {
    await confirmPassword.fill(TEST_PASSWORD);
  }

  await clickIfVisible(page, 'create-password-terms');
  await page.getByTestId('create-password-submit').click();

  const gateTestIds = [
    'passkey-maybe-later-button',
    'metametrics-i-agree',
    'metametrics-no-thanks',
    'onboarding-complete-done',
    'pin-extension-next',
    'pin-extension-done',
    'popover-close',
  ];

  for (let i = 0; i < 12; i++) {
    await page.waitForTimeout(1_500);
    let clicked = false;
    for (const testId of gateTestIds) {
      if (await clickIfVisible(page, testId)) {
        clicked = true;
        break;
      }
    }
    if (!clicked) {
      const homeVisible = await page
        .locator('[data-testid="account-menu-icon"], [data-testid="app-header-logo"]')
        .first()
        .isVisible()
        .catch(() => false);
      if (homeVisible) break;
      if (i >= 4) break;
    }
  }

  // Flush MetaMask vault cleanly to disk before reopening context
  await page.waitForTimeout(4_000);
  return page;
}

async function unlockAfterReopen(context: BrowserContext, extensionId: string): Promise<void> {
  const extPrefix = `chrome-extension://${extensionId}/`;
  const homeUrl = `${extPrefix}home.html`;

  let homePage = context.pages().find((p) => p.url().startsWith(homeUrl));
  if (!homePage) {
    homePage = context.pages().find((p) => p.url().startsWith(extPrefix));
  }
  if (!homePage) {
    homePage = context.pages()[0] ?? (await context.newPage());
    await homePage.goto(homeUrl, { waitUntil: 'domcontentloaded', timeout: 20_000 }).catch(() => {});
  }

  await waitUntilRendered(homePage, 60_000);

  const gateSelectors = [
    '[data-testid="passkey-maybe-later-button"]',
    'button:has-text("Maybe later")',
    '[data-testid="metametrics-i-agree"]',
    '[data-testid="metametrics-no-thanks"]',
    '[data-testid="onboarding-complete-done"]',
    '[data-testid="pin-extension-next"]',
    '[data-testid="pin-extension-done"]',
    '[data-testid="popover-close"]',
  ];

  for (let i = 0; i < 15; i++) {
    let acted = false;
    const extPages = context.pages().filter((p) => !p.isClosed() && p.url().startsWith(extPrefix));

    for (const extPage of extPages) {
      const unlockInput = extPage.getByTestId('unlock-password').first();
      if (await unlockInput.isVisible().catch(() => false)) {
        await unlockInput.fill(TEST_PASSWORD);
        await extPage.getByTestId('unlock-submit').first().click({ timeout: 5_000 }).catch(() => {});
        await unlockInput.waitFor({ state: 'hidden', timeout: 15_000 }).catch(() => {});
        acted = true;
        break;
      }

      for (const selector of gateSelectors) {
        const btn = extPage.locator(selector).first();
        if (
          (await btn.isVisible().catch(() => false)) &&
          (await btn.isEnabled().catch(() => false))
        ) {
          await btn.click({ timeout: 5_000 }).catch(() => {});
          acted = true;
          break;
        }
      }
      if (acted) break;
    }

    if (!acted) {
      const hasReadyHome = await Promise.all(
        extPages.map(async (p) => {
          const url = p.url().toLowerCase();
          if (!url.startsWith(homeUrl.toLowerCase())) return false;
          if (url.includes('onboarding') || url.includes('unlock')) return false;
          return (await p.locator('[data-testid]').count().catch(() => 0)) > 0;
        }),
      ).then((flags) => flags.some(Boolean));

      if (hasReadyHome) break;
    }

    await homePage.waitForTimeout(1_200).catch(() => {});
  }

  for (const extPage of context.pages().filter((p) => !p.isClosed() && p.url().startsWith(extPrefix))) {
    if (await extPage.getByTestId('unlock-password').first().isVisible().catch(() => false)) {
      throw new Error(`MetaMask remained locked on ${extPage.url()} after unlock loop.`);
    }
  }
}

async function approveMetaMaskConnect(context: BrowserContext, extensionId: string): Promise<void> {
  const notificationUrl = `chrome-extension://${extensionId}/notification.html`;
  const isNotification = (url: string) => url.startsWith(notificationUrl);

  // Give MetaMask a moment to register eth_requestAccounts
  await new Promise((resolve) => setTimeout(resolve, 2_000));

  let popup: Page | undefined;
  if (!IS_HEADLESS) {
    // Poll context.pages() instead of waitForEvent('page', { predicate }) because
    // a newly spawned popup initially has url === "" / "about:blank" on 2-vCPU CI runners.
    const deadline = Date.now() + 30_000;
    while (Date.now() < deadline && !popup) {
      popup = context.pages().find((p) => !p.isClosed() && isNotification(p.url()));
      if (!popup) await new Promise((resolve) => setTimeout(resolve, 250));
    }
  }

  if (!popup) {
    // Under --headless=new (CI), MetaMask does not create a popup window;
    // opening notification.html directly renders the pending request.
    popup = await context.newPage();
    await popup.goto(notificationUrl, { waitUntil: 'domcontentloaded', timeout: 15_000 }).catch(() => {});
  } else {
    await popup.waitForLoadState('domcontentloaded').catch(() => {});
  }

  await waitUntilRendered(popup, 60_000);
  if (popup.isClosed()) {
    throw new Error(`MetaMask notification popup closed immediately before rendering confirm button.`);
  }
  await popup.bringToFront().catch(() => {});
  await popup.waitForTimeout(1_000).catch(() => {});

  const confirmSelector = '[data-testid="confirm-btn"], [data-testid="confirm-footer-button"]';
  const roleNames = [/^connect$/i, /^confirm$/i, /^approve$/i, /^next$/i];
  let clicked = 0;

  for (let step = 0; step < 6; step++) {
    if (popup.isClosed()) {
      if (clicked > 0) return;
      break;
    }

    let stepClicked = false;
    const testIdBtn = popup.locator(confirmSelector).first();
    const hasTestId = await testIdBtn
      .waitFor({ state: 'visible', timeout: step === 0 ? 15_000 : 2_000 })
      .then(() => true)
      .catch(() => false);

    if (hasTestId) {
      await testIdBtn.click({ timeout: 5_000 }).catch(() => {});
      clicked++;
      stepClicked = true;
      if (!popup.isClosed()) {
        await popup.waitForTimeout(1_500).catch(() => {});
      }
    }

    if (!popup.isClosed()) {
      for (const name of roleNames) {
        const labelled = popup.getByRole('button', { name }).last();
        if (
          (await labelled.isVisible().catch(() => false)) &&
          (await labelled.isEnabled().catch(() => false))
        ) {
          await labelled.click({ timeout: 5_000 }).catch(() => {});
          clicked++;
          stepClicked = true;
          if (!popup.isClosed()) {
            await popup.waitForTimeout(1_500).catch(() => {});
          }
          break;
        }
      }
    }

    if (!stepClicked) break;
  }

  if (clicked === 0) {
    const bodyText = popup.isClosed()
      ? '<popup already closed>'
      : await popup.locator('body').innerText().catch(() => '<unreadable>');
    throw new Error(
      `No MetaMask confirm button clicked on ${popup.url()} — body snippet: ${bodyText.slice(0, 500)}`,
    );
  }

  if (IS_HEADLESS && !popup.isClosed()) {
    await popup.close().catch(() => {});
  }
}

test('MetaMask v13.39.1 real extension smoke — connect to Starter Vault', async ({ baseURL }) => {
  const extensionDir = path.join(
    process.cwd(),
    '.cache-metamask',
    `metamask-chrome-${METAMASK_VERSION}`,
  );
  if (!fs.existsSync(path.join(extensionDir, 'manifest.json'))) {
    throw new Error(
      `MetaMask extension not found at ${extensionDir}. Run "node scripts/fetch-metamask.mjs" first.`,
    );
  }

  const tmpProfile = fs.mkdtempSync(path.join(os.tmpdir(), 'metamask-smoke-'));
  let context: BrowserContext | undefined;

  try {
    // Phase 1: import test seed and flush vault cleanly to disk
    context = await launchContext(tmpProfile, extensionDir);
    const extensionId = await resolveExtensionId(context);
    console.log(`[metamask-smoke] Phase 1 extensionId=${extensionId}`);
    await importWallet(context, extensionId);
    console.log('[metamask-smoke] Phase 1 wallet imported');
    await context.close();
    context = undefined;

    // Phase 2: reopen profile cleanly (guarantees MetaMask exits onboarding/completion) & unlock
    context = await launchContext(tmpProfile, extensionDir);
    const reopenedExtId = await resolveExtensionId(context);
    await unlockAfterReopen(context, reopenedExtId);
    console.log('[metamask-smoke] Phase 2 reopened & unlocked');

    const dappPage = await context.newPage();
    await dappPage.goto(baseURL || 'http://127.0.0.1:4173');
    await dappPage.waitForFunction(() => Boolean(window.ethereum), undefined, {
      timeout: 15_000,
    });

    await dappPage.bringToFront().catch(() => {});
    await dappPage.getByTestId('connect-wallet').click();
    await approveMetaMaskConnect(context, reopenedExtId);
    console.log('[metamask-smoke] Connect popup approved');

    await expect(dappPage.getByTestId('wallet-address')).toContainText(/0xf39f/i, {
      timeout: 20_000,
    });
  } finally {
    await context?.close();
    fs.rmSync(tmpProfile, { recursive: true, force: true });
  }
});
