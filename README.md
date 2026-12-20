# web3-wallet-qa-starter

[![Web3 dApp E2E CI](https://github.com/sqw4k/web3-wallet-qa-starter/actions/workflows/e2e-wallet.yml/badge.svg)](https://github.com/sqw4k/web3-wallet-qa-starter/actions/workflows/e2e-wallet.yml)

Dual-layer, zero-flake Web3 dApp frontend regression & passive forensic QA starter built for **\$0 GitHub Actions Free** (`ubuntu-latest`, 2 000 free mins/month).

> **Disclaimer:** Frontend UX, wallet-flow, and RPC regression QA only — **NOT** a smart-contract security audit.

## Architecture

```text
Layer 1 (80% of suite, <60s, Windows + Linux + CI)
  Playwright + Deterministic EIP-1193 Mock (+ optional Foundry Anvil fork)
    ├── Connect Wallet with NO extension (catches silent dead clicks)
    ├── Connect Wallet with EIP-1193 mock
    ├── Wrong-chain detection (0x1) → switch to Base (0x2105)
    ├── Deposit eth_sendTransaction receipt & button reset
    ├── Rejected signature (code 4001) recovery
    ├── Simulated RPC 429 rate-limit error banner & retry
    └── Mobile 390×844 overflow, single-line hero TVL, mobile menu, dead href="#"

Layer 2 (20% smoke, Linux / WSL2 / GitHub Actions ubuntu-latest via Xvfb)
  @synthetixio/synpress@4.1.2 + real MetaMask extension (ESM-only; Windows unsupported)
```

## Quickstart

```bash
pnpm install
pnpm exec playwright install chromium
pnpm run typecheck
pnpm test                    # Layer 1 — works on Windows, macOS, Linux, WSL2
```

Run Layer 2 (real MetaMask v13.39.1 extension — works on Linux / WSL2 with `xvfb-run` and headed Windows):

```bash
pnpm run fetch:metamask
xvfb-run --auto-servernum pnpm run test:metamask   # omit xvfb-run on Windows/macOS
```

> **CI Architecture Split:**
> - `e2e-wallet.yml` (Layer 1) runs on every push/PR — fast, deterministic, 0% flake (`<45s`) PR merge gate with Foundry `anvil` + EIP-1193 mock.
> - `metamask-smoke.yml` (Layer 2) runs on-demand (`workflow_dispatch`) and weekly (`schedule`) against real MetaMask `v13.39.1` (`pnpm run fetch:metamask && pnpm run test:metamask`), separated from PR merge gating due to upstream MetaMask v13 extension boot/popup latency (`Synthetixio/synpress#1310`, `MetaMask/metamask-extension#44598`). `test/wallet-setup/basic.setup.ts` is kept as a Synpress v4 cache template for reference.

> **Security note:** `test/wallet-setup/basic.setup.ts` uses **strictly** the public Hardhat/Anvil \$0 test seed (`test test test ... junk`). Never use a real wallet seed.

## Passive Forensic Audit CLI

Run a read-only audit (zero wallet extension injected) across Desktop `1440×900` and Mobile `390×844`:

```bash
node scripts/forensic-audit.mjs \
  --url https://app.example.xyz \
  --out ./audit-output/example \
  --name "Example Protocol"
```

Outputs:
- `report.md` (labeled `Unofficial QA Preview — Not Affiliated`)
- `report.json` (telemetry: `pageerror`, `console.error`, HTTP `>=400`/`429`, dead `href="#"`, wrapped metrics, duplicate case-variant `0x` hex addresses, mobile overflow, silent `Connect Wallet` dead-click detection)
- `screenshots/desktop.png`, `screenshots/desktop-after-connect.png`, `screenshots/mobile.png`
