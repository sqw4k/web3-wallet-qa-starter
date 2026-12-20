import { defineWalletSetup } from '@synthetixio/synpress';
import { MetaMask, getExtensionId } from '@synthetixio/synpress/playwright';

// WARNING: Strictly public Hardhat/Anvil $0 test seed — NEVER put real funds or a personal seed here!
const TEST_SEED_PHRASE =
  'test test test test test test test test test test test junk';
const TEST_PASSWORD = 'Password123!';

export default defineWalletSetup(TEST_PASSWORD, async (context, walletPage) => {
  const extensionId = await getExtensionId(context, 'MetaMask');
  const metamask = new MetaMask(context, walletPage, TEST_PASSWORD, extensionId);
  await metamask.importWallet(TEST_SEED_PHRASE);

  // @synthetixio/synpress-metamask@0.0.14 stops right after confirmOptOut and never clicks
  // "Open wallet" on MetaMask v13.13.1's completion screen, leaving completedOnboarding=false.
  const openWalletBtn = walletPage
    .locator('[data-testid="onboarding-complete-done"], button:has-text("Open wallet")')
    .first();
  if (
    await openWalletBtn
      .waitFor({ state: 'visible', timeout: 10_000 })
      .then(() => true)
      .catch(() => false)
  ) {
    await openWalletBtn.click();
  }

  for (const selector of [
    '[data-testid="pin-extension-next"]',
    '[data-testid="pin-extension-done"]',
    '[data-testid="popover-close"]',
  ]) {
    const btn = walletPage.locator(selector).first();
    if (
      await btn
        .waitFor({ state: 'visible', timeout: 2_000 })
        .then(() => true)
        .catch(() => false)
    ) {
      await btn.click();
    }
  }

  await walletPage.waitForTimeout(1500);
});
