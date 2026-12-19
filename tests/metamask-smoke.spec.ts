import { testWithSynpress } from '@synthetixio/synpress';
import { MetaMask, metaMaskFixtures } from '@synthetixio/synpress/playwright';
import basicSetup from '../test/wallet-setup/basic.setup.js';

// Layer 2 (Real MetaMask Extension Smoke — Linux / WSL2 / GitHub Actions ubuntu-latest via Xvfb ONLY)
// Build cache first: xvfb-run --auto-servernum pnpm exec synpress test/wallet-setup
// Then run:          xvfb-run --auto-servernum pnpm exec playwright test --project=metamask-smoke
const test = testWithSynpress(metaMaskFixtures(basicSetup));
const { expect } = test;

test('Synpress v4 MetaMask smoke — connect real extension to Starter Vault', async ({
  context,
  page,
  metamaskPage,
  extensionId,
}) => {
  const metamask = new MetaMask(context, metamaskPage, basicSetup.walletPassword, extensionId);

  await page.goto('/');
  await page.getByTestId('connect-wallet').click();
  await metamask.connectToDapp();

  await expect(page.getByTestId('wallet-address')).toContainText('0x');
});
