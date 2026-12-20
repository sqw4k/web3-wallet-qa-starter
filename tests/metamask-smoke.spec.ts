import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { type BrowserContext, chromium, expect, test } from '@playwright/test';
import { getExtensionId } from '@synthetixio/synpress/playwright';
import basicSetup from '../test/wallet-setup/basic.setup.js';

// Layer 2 (Real MetaMask Extension Smoke — Linux / WSL2 / GitHub Actions ubuntu-latest via Xvfb ONLY)
// Build cache first: xvfb-run --auto-servernum pnpm exec synpress test/wallet-setup
// Then run:          xvfb-run --auto-servernum pnpm exec playwright test --project=metamask-smoke
//
// Why this test launches the Synpress v4 cache directly instead of metaMaskFixtures():
// 1. In @synthetixio/synpress-metamask@0.0.14 (bundled with Synpress 4.1.2 / MetaMask v13.13.1),
//    importWallet() stops before "Open wallet" and unlockForFixture() hangs indefinitely if the
//    cached profile starts unlocked or still on the onboarding completion screen.
// 2. Synthetixio/synpress#1310: MetaMask v13.13.1's Connect popup uses `[data-testid="confirm-btn"]`
//    (and newer confirmation screens use `[data-testid="confirm-footer-button"]`) rather than
//    Synpress's stale `.page-container__footer [data-testid="page-container-footer-next"]` selector.

function findCachedExtensionDir(cacheRoot: string, profileHash: string): string {
  const entries = fs.readdirSync(cacheRoot, { withFileTypes: true });
  for (const entry of entries) {
    if (!entry.isDirectory() || entry.name === profileHash) continue;
    const candidate = path.join(cacheRoot, entry.name);
    if (fs.existsSync(path.join(candidate, 'manifest.json'))) {
      return candidate;
    }
  }
  throw new Error(
    `Cached MetaMask extension directory (with manifest.json) not found in ${cacheRoot}. Run "pnpm exec synpress test/wallet-setup" first.`,
  );
}

async function prepareMetaMaskState(context: BrowserContext, extensionId: string) {
  const extPrefix = `chrome-extension://${extensionId}`;
  const mmPage = context.pages()[0] ?? (await context.newPage());
  await mmPage.goto(`${extPrefix}/home.html`, { waitUntil: 'domcontentloaded' });
  await mmPage.waitForTimeout(2_000);

  const unlockInput = mmPage.locator('[data-testid="unlock-password"]').first();
  if (
    await unlockInput
      .waitFor({ state: 'visible', timeout: 5_000 })
      .then(() => true)
      .catch(() => false)
  ) {
    await unlockInput.fill(basicSetup.walletPassword);
    await mmPage.locator('[data-testid="unlock-submit"]').first().click();
    await mmPage.waitForTimeout(1_500);
  }

  for (const extPage of context.pages()) {
    if (!extPage.url().startsWith(extPrefix) || extPage.isClosed()) continue;

    const openWalletBtn = extPage
      .locator('[data-testid="onboarding-complete-done"], button:has-text("Open wallet")')
      .first();
    if (
      await openWalletBtn
        .waitFor({ state: 'visible', timeout: 3_000 })
        .then(() => true)
        .catch(() => false)
    ) {
      await openWalletBtn.click();
      await extPage.waitForTimeout(1_000);
    }

    for (const selector of [
      '[data-testid="pin-extension-next"]',
      '[data-testid="pin-extension-done"]',
      '[data-testid="popover-close"]',
    ]) {
      const btn = extPage.locator(selector).first();
      if (
        await btn
          .waitFor({ state: 'visible', timeout: 1_500 })
          .then(() => true)
          .catch(() => false)
      ) {
        await btn.click();
      }
    }
  }
}

async function approveMetaMaskConnect(context: BrowserContext, extensionId: string) {
  const isNotification = (url: string) =>
    url.startsWith(`chrome-extension://${extensionId}/notification.html`);

  let popup = context.pages().find((p) => isNotification(p.url()));
  if (!popup) {
    popup = await context.waitForEvent('page', {
      predicate: (p) => isNotification(p.url()),
      timeout: 20_000,
    });
  }

  await popup.waitForLoadState('domcontentloaded');

  const popupUnlock = popup.locator('[data-testid="unlock-password"]').first();
  if (
    await popupUnlock
      .waitFor({ state: 'visible', timeout: 2_000 })
      .then(() => true)
      .catch(() => false)
  ) {
    await popupUnlock.fill(basicSetup.walletPassword);
    await popup.locator('[data-testid="unlock-submit"]').first().click();
    await popup.waitForTimeout(1_000);
  }

  const confirmSelectors = [
    '[data-testid="confirm-btn"]',
    '[data-testid="confirm-footer-button"]',
    '.page-container__footer [data-testid="page-container-footer-next"]',
    'button:has-text("Connect")',
  ];

  let clicked = 0;
  for (let step = 0; step < 2; step++) {
    if (popup.isClosed()) break;
    const btn = popup.locator(confirmSelectors.join(', ')).first();
    const visible = await btn
      .waitFor({ state: 'visible', timeout: step === 0 ? 15_000 : 2_000 })
      .then(() => true)
      .catch(() => false);
    if (!visible) break;
    await btn.click();
    clicked++;
    if (!popup.isClosed()) {
      await popup.waitForTimeout(500);
    }
  }

  if (clicked === 0) {
    const bodyText = popup.isClosed()
      ? '<popup already closed>'
      : await popup.locator('body').innerText().catch(() => '<unreadable>');
    throw new Error(
      `No MetaMask confirm button clicked on ${popup.url()} — body snippet: ${bodyText.slice(0, 500)}`,
    );
  }
}

test('Synpress v4 MetaMask smoke — connect real extension to Starter Vault', async ({
  baseURL,
}) => {
  const cacheRoot = path.join(process.cwd(), '.cache-synpress');
  const profileCache = path.join(cacheRoot, basicSetup.hash);
  if (!fs.existsSync(profileCache)) {
    throw new Error(
      `Synpress wallet cache missing at ${profileCache}. Run "pnpm exec synpress test/wallet-setup" first.`,
    );
  }

  const extensionDir = findCachedExtensionDir(cacheRoot, basicSetup.hash);
  const tmpProfile = fs.mkdtempSync(path.join(os.tmpdir(), 'synpress-mm-'));
  fs.cpSync(profileCache, tmpProfile, { recursive: true });

  let context: BrowserContext | undefined;
  try {
    context = await chromium.launchPersistentContext(tmpProfile, {
      headless: false,
      args: [
        `--disable-extensions-except=${extensionDir}`,
        `--load-extension=${extensionDir}`,
      ],
    });

    const extensionId = await getExtensionId(context, 'MetaMask');
    await prepareMetaMaskState(context, extensionId);

    const dappPage = await context.newPage();
    await dappPage.goto(baseURL || 'http://127.0.0.1:4173');
    await dappPage.waitForFunction(() => Boolean(window.ethereum), undefined, {
      timeout: 15_000,
    });

    await dappPage.getByTestId('connect-wallet').click();
    await approveMetaMaskConnect(context, extensionId);

    await expect(dappPage.getByTestId('wallet-address')).toContainText(/0xf39f/i, {
      timeout: 15_000,
    });
  } finally {
    await context?.close();
    fs.rmSync(tmpProfile, { recursive: true, force: true });
  }
});
