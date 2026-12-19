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
});
