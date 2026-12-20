import type { BrowserContext } from '@playwright/test';
import { testWithSynpress } from '@synthetixio/synpress';
import { metaMaskFixtures } from '@synthetixio/synpress/playwright';
import basicSetup from '../test/wallet-setup/basic.setup.js';

// Layer 2 (Real MetaMask Extension Smoke — Linux / WSL2 / GitHub Actions ubuntu-latest via Xvfb ONLY)
// Build cache first: xvfb-run --auto-servernum pnpm exec synpress test/wallet-setup
// Then run:          xvfb-run --auto-servernum pnpm exec playwright test --project=metamask-smoke
//
// Upstream note (Synthetixio/synpress#1310):
// Synpress 4.1.2 bundles MetaMask v13.13.1, where the Connect popup uses `[data-testid="confirm-btn"]`
// (and subsequent confirmation screens may use `[data-testid="confirm-footer-button"]`) instead of
// Synpress's stale `.page-container__footer [data-testid="page-container-footer-next"]` selector.
const test = testWithSynpress(metaMaskFixtures(basicSetup));
const { expect } = test;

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

  const confirmSelectors = [
    '[data-testid="confirm-btn"]',
    '[data-testid="confirm-footer-button"]',
    '.page-container__footer [data-testid="page-container-footer-next"]',
  ];

  // Step 1 (and optional Step 2 if MetaMask renders a two-step permission flow)
  for (let step = 0; step < 2; step++) {
    if (popup.isClosed()) break;
    const btn = popup.locator(confirmSelectors.join(', ')).first();
    const visible = await btn
      .waitFor({ state: 'visible', timeout: step === 0 ? 15_000 : 2_000 })
      .then(() => true)
      .catch(() => false);
    if (!visible) break;
    await btn.click();
    if (!popup.isClosed()) {
      await popup.waitForTimeout(500);
    }
  }
}

test('Synpress v4 MetaMask smoke — connect real extension to Starter Vault', async ({
  context,
  page,
  extensionId,
}) => {
  test.setTimeout(60_000);

  await page.goto('/');
  await page.getByTestId('connect-wallet').click();
  await approveMetaMaskConnect(context, extensionId);

  await expect(page.getByTestId('wallet-address')).toContainText('0x', { timeout: 15_000 });
});
