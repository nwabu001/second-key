// Every setting, read once. The site has three modes:
//   copy     no key: a built-in copy of Vibed's sandbox answers
//   sandbox  a vbd_test_ key: Vibed's real sandbox, test money
//   live     a vbd_live_ key AND LIVE_MONEY=yes: real money
export type Mode = 'copy' | 'sandbox' | 'live';

export interface Config {
  mode: Mode;
  port: number;
  publicUrl: string;
  dataDir: string;
  vibedKey: string;
  vibedBase: string;
  webhookSecret: string;
  windowMs: number;
  maxPayCents: number;
  countFrom: number;
  repoUrl: string;
  seal: { secret: string; rpc: string; cluster: string; byVisitor: boolean } | null;
}

export function readConfig(env: Record<string, string | undefined>): Config {
  const vibedKey = (env.VIBED_API_KEY ?? '').trim();
  let mode: Mode = 'copy';
  if (vibedKey.startsWith('vbd_test_')) mode = 'sandbox';
  else if (vibedKey.startsWith('vbd_live_')) {
    // A live key alone is not enough. Turning on real money is a decision,
    // so it has its own switch.
    if (env.LIVE_MONEY !== 'yes') {
      throw new Error('VIBED_API_KEY is a live key. Use a vbd_test_ key, or set LIVE_MONEY=yes if you mean to take real money.');
    }
    mode = 'live';
  } else if (vibedKey) throw new Error('VIBED_API_KEY should start with vbd_test_ or vbd_live_.');

  if (mode === 'live' && !env.VIBED_WEBHOOK_SECRET) throw new Error('Set VIBED_WEBHOOK_SECRET before taking real money.');

  const minutes = Number(env.WINDOW_MINUTES ?? 10);
  if (!(minutes >= 1 && minutes <= 60)) throw new Error('WINDOW_MINUTES should be between 1 and 60.');

  return {
    mode,
    port: Number(env.PORT ?? 8080),
    publicUrl: (env.PUBLIC_URL ?? '').replace(/\/+$/, ''),
    dataDir: env.DATA_DIR ?? './data',
    vibedKey,
    vibedBase: (env.VIBED_API_BASE ?? 'https://vibed.cards/api/v1').replace(/\/+$/, ''),
    webhookSecret: env.VIBED_WEBHOOK_SECRET ?? '',
    windowMs: minutes * 60_000,
    countFrom: Date.parse(env.COUNT_FROM ?? '') || 0,
    maxPayCents: Math.round(Number(env.MAX_PAY_USD ?? 500) * 100),
    repoUrl: env.REPO_URL ?? '',
    seal: env.SEAL_SECRET
      ? {
          secret: env.SEAL_SECRET,
          rpc: env.SEAL_RPC ?? 'https://api.devnet.solana.com',
          cluster: env.SEAL_CLUSTER ?? 'devnet',
          byVisitor: env.SEAL_BY === 'visitor',
        }
      : null,
  };
}
