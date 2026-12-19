import { expect, test } from '@playwright/test';
import { DEFAULT_TEST_ACCOUNT, injectEip1193Mock } from './fixtures/eip1193-mock.js';

const SHORT_ADDR = `${DEFAULT_TEST_ACCOUNT.slice(0, 6)}…${DEFAULT_TEST_ACCOUNT.slice(-4)}`;

test.describe('Layer 1 — Deterministic EIP-1193 Wallet & UX Regression Suite', () => {
  test('1. Connect Wallet without injected extension opens fallback dialog (no silent dead click)', async ({
    page,
  }) => {
    const pageErrors: string[] = [];
    page.on('pageerror', (err) => pageErrors.push(err.message));

    await page.goto('/');
    await page.getByTestId('connect-wallet').click();

    const dialog = page.getByTestId('no-wallet-dialog');
    await expect(dialog).toBeVisible();
    await expect(dialog).toContainText('No Wallet Extension Detected');
    await page.getByTestId('close-no-wallet').click();
    await expect(dialog).toBeHidden();
    expect(pageErrors).toEqual([]);
  });

  test('2. Connecting EIP-1193 mock wallet displays truncated address and chain badge', async ({
    page,
  }) => {
    await injectEip1193Mock(page, { chainId: '0x2105' });
    await page.goto('/');

    await page.getByTestId('connect-wallet').click();
    await expect(page.getByTestId('wallet-address')).toHaveText(SHORT_ADDR);
    await expect(page.getByTestId('chain-badge')).toContainText('Base (0x2105)');
    await expect(page.getByTestId('wrong-chain-banner')).toBeHidden();
    await expect(page.getByTestId('deposit-btn')).toBeEnabled();
  });

  test('3. Wrong-chain detection (0x1) switches cleanly to Base (0x2105) and enables Deposit', async ({
    page,
  }) => {
    await injectEip1193Mock(page, { chainId: '0x1' });
    await page.goto('/');

    await page.getByTestId('connect-wallet').click();
    await expect(page.getByTestId('wrong-chain-banner')).toBeVisible();
    await expect(page.getByTestId('deposit-btn')).toBeDisabled();

    await page.getByTestId('switch-chain-btn').click();
    await expect(page.getByTestId('chain-badge')).toContainText('Base (0x2105)');
    await expect(page.getByTestId('wrong-chain-banner')).toBeHidden();
    await expect(page.getByTestId('deposit-btn')).toBeEnabled();
  });

  test('4. Deposit flow submits eth_sendTransaction, renders receipt, and resets button state', async ({
    page,
  }) => {
    await injectEip1193Mock(page, {
      chainId: '0x2105',
      anvilRpcUrl: process.env.ANVIL_RPC_URL || '',
    });
    await page.goto('/');

    await page.getByTestId('connect-wallet').click();
    await page.getByTestId('deposit-amount').fill('250');
    await page.getByTestId('deposit-btn').click();

    await expect(page.getByTestId('tx-status')).toBeVisible();
    await expect(page.getByTestId('tx-status')).toContainText('Deposit confirmed: 0x');
    await expect(page.getByTestId('deposit-btn')).toBeEnabled();
    await expect(page.getByTestId('deposit-btn')).toHaveText('Deposit');

    const lastTx = await page.evaluate(() => window.__mockWalletControl?.getLastTx());
    expect(lastTx).toMatchObject({
      from: DEFAULT_TEST_ACCOUNT,
      to: '0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913',
      value: '0xfa',
    });
  });

  test('5. User-rejected signature (4001) recovers cleanly with no stuck spinner or pageerror', async ({
    page,
  }) => {
    const pageErrors: string[] = [];
    page.on('pageerror', (err) => pageErrors.push(err.message));

    await injectEip1193Mock(page, { chainId: '0x2105', rejectNextTx: true });
    await page.goto('/');

    await page.getByTestId('connect-wallet').click();
    await page.getByTestId('deposit-btn').click();

    await expect(page.getByTestId('tx-error')).toBeVisible();
    await expect(page.getByTestId('tx-error')).toContainText('rejected in wallet');
    await expect(page.getByTestId('deposit-btn')).toBeEnabled();
    await expect(page.getByTestId('deposit-btn')).toHaveText('Deposit');

    // Subsequent retry succeeds cleanly
    await page.getByTestId('deposit-btn').click();
    await expect(page.getByTestId('tx-status')).toBeVisible();
    expect(pageErrors).toEqual([]);
  });

  test('6. Simulated RPC 429 renders retryable error banner without crashing the page', async ({
    page,
  }) => {
    const pageErrors: string[] = [];
    page.on('pageerror', (err) => pageErrors.push(err.message));

    await injectEip1193Mock(page, { chainId: '0x2105', simulateRpc429: true });
    await page.goto('/');

    await page.getByTestId('connect-wallet').click();
    await page.getByTestId('deposit-btn').click();

    await expect(page.getByTestId('rpc-error-banner')).toBeVisible();
    await expect(page.getByTestId('rpc-error-banner')).toContainText('429');

    // Retry button completes successfully once rate limit clears
    await page.getByTestId('retry-btn').click();
    await expect(page.getByTestId('rpc-error-banner')).toBeHidden();
    await expect(page.getByTestId('tx-status')).toBeVisible();
    expect(pageErrors).toEqual([]);
  });

  test('7. Mobile 390x844 layout: no overflow, single-line hero TVL, working mobile nav, zero href=# or console errors', async ({
    page,
  }) => {
    const pageErrors: string[] = [];
    const consoleErrors: string[] = [];
    page.on('pageerror', (err) => pageErrors.push(err.message));
    page.on('console', (msg) => {
      if (msg.type() === 'error') consoleErrors.push(msg.text());
    });

    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto('/');

    // Zero horizontal overflow
    const overflow = await page.evaluate(
      () => document.documentElement.scrollWidth > window.innerWidth + 1,
    );
    expect(overflow).toBe(false);

    // Hero TVL stays on a single line (never wraps mid-digit)
    const tvlLineCount = await page.getByTestId('hero-tvl').evaluate((el) => {
      const range = document.createRange();
      range.selectNodeContents(el);
      const rects = Array.from(range.getClientRects()).filter((r) => r.width > 1 && r.height > 1);
      const distinctTops = new Set(rects.map((r) => Math.round(r.top / 4)));
      return distinctTops.size;
    });
    expect(tvlLineCount).toBe(1);

    // Mobile menu opens cleanly
    await expect(page.getByTestId('mobile-menu-toggle')).toBeVisible();
    await page.getByTestId('mobile-menu-toggle').click();
    await expect(page.getByTestId('mobile-nav')).toHaveAttribute('data-open', 'true');
    await expect(page.getByTestId('mobile-nav')).toBeVisible();

    // Zero dead placeholder href="#" links
    const deadLinks = await page.locator('a[href="#"]').count();
    expect(deadLinks).toBe(0);

    expect(pageErrors).toEqual([]);
    expect(consoleErrors).toEqual([]);
  });
});
