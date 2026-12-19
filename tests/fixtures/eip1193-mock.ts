import type { Page } from '@playwright/test';

export interface MockWalletOptions {
  accounts?: string[];
  chainId?: string;
  rejectNextTx?: boolean;
  simulateRpc429?: boolean;
  anvilRpcUrl?: string;
}

export interface MockWalletControl {
  setRejectNextTx(value: boolean): void;
  setSimulateRpc429(value: boolean): void;
  setChainId(chainId: string): void;
  getLastTx(): Record<string, unknown> | null;
}

declare global {
  interface Window {
    __mockWalletControl?: MockWalletControl;
    ethereum?: {
      isMetaMask?: boolean;
      request(args: { method: string; params?: unknown[] }): Promise<unknown>;
      on?(event: string, listener: (...args: unknown[]) => void): void;
      removeListener?(event: string, listener: (...args: unknown[]) => void): void;
    };
  }
}

export const DEFAULT_TEST_ACCOUNT = '0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266';

export async function injectEip1193Mock(
  page: Page,
  options: MockWalletOptions = {},
): Promise<void> {
  const initialConfig = {
    accounts: options.accounts ?? [DEFAULT_TEST_ACCOUNT],
    chainId: (options.chainId ?? '0x1').toLowerCase(),
    rejectNextTx: Boolean(options.rejectNextTx),
    simulateRpc429: Boolean(options.simulateRpc429),
    anvilRpcUrl: options.anvilRpcUrl ?? '',
  };

  await page.addInitScript((cfg) => {
    let chainId = cfg.chainId;
    let rejectNextTx = cfg.rejectNextTx;
    let simulateRpc429 = cfg.simulateRpc429;
    let txCounter = 1;
    let lastTx: Record<string, unknown> | null = null;
    const listeners = new Map<string, Set<(...args: unknown[]) => void>>();

    const emit = (event: string, payload: unknown) => {
      const set = listeners.get(event);
      if (!set) return;
      for (const fn of set) {
        fn(payload);
      }
    };

    const makeError = (code: number, message: string, status?: number) => {
      const err = new Error(message) as Error & { code: number; status?: number };
      err.code = code;
      if (status !== undefined) err.status = status;
      return err;
    };

    const forwardToAnvil = async (method: string, params: unknown[] = []) => {
      const response = await fetch(cfg.anvilRpcUrl, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ jsonrpc: '2.0', id: Date.now(), method, params }),
      });
      const json = (await response.json()) as { result?: unknown; error?: { code?: number; message?: string } };
      if (json.error) {
        throw makeError(json.error.code ?? -32000, json.error.message ?? 'Anvil RPC error');
      }
      return json.result;
    };

    const provider = {
      isMetaMask: true,
      async request({ method, params = [] }: { method: string; params?: unknown[] }) {
        switch (method) {
          case 'eth_requestAccounts':
          case 'eth_accounts':
            return [...cfg.accounts];
          case 'eth_chainId':
            return chainId;
          case 'net_version':
            return String(parseInt(chainId, 16));
          case 'wallet_switchEthereumChain': {
            const first = params[0] as { chainId?: string } | undefined;
            if (!first?.chainId) {
              throw makeError(-32602, 'Missing chainId');
            }
            chainId = first.chainId.toLowerCase();
            emit('chainChanged', chainId);
            return null;
          }
          case 'eth_sendTransaction': {
            if (rejectNextTx) {
              rejectNextTx = false;
              throw makeError(4001, 'User rejected the request.');
            }
            if (simulateRpc429) {
              simulateRpc429 = false;
              throw makeError(-32603, 'HTTP 429 Too Many Requests', 429);
            }
            lastTx = (params[0] as Record<string, unknown>) ?? null;
            const hexSeq = (txCounter++).toString(16).padStart(64, '0');
            return `0x${hexSeq}`;
          }
          default: {
            if (cfg.anvilRpcUrl) {
              return forwardToAnvil(method, params);
            }
            if (method === 'eth_blockNumber') return '0x1';
            if (method === 'eth_getBalance') return '0xde0b6b3a7640000';
            throw makeError(4200, `Unsupported mock method: ${method}`);
          }
        }
      },
      on(event: string, listener: (...args: unknown[]) => void) {
        if (!listeners.has(event)) listeners.set(event, new Set());
        listeners.get(event)!.add(listener);
      },
      removeListener(event: string, listener: (...args: unknown[]) => void) {
        listeners.get(event)?.delete(listener);
      },
    };

    window.ethereum = provider;
    window.__mockWalletControl = {
      setRejectNextTx(value: boolean) {
        rejectNextTx = value;
      },
      setSimulateRpc429(value: boolean) {
        simulateRpc429 = value;
      },
      setChainId(nextChainId: string) {
        chainId = nextChainId.toLowerCase();
        emit('chainChanged', chainId);
      },
      getLastTx() {
        return lastTx;
      },
    };
  }, initialConfig);
}
