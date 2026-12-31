import { serve } from '@hono/node-server';
import { makeApp } from './app.ts';
import { readConfig } from './config.ts';
import { publicFiles, views } from './files.ts';
import { CALM, Keeper } from './keeper.ts';
import { nodeDb } from './nodedb.ts';
import { readSealKey, rpcTo, Sealer } from './seal.ts';
import { Store } from './store.ts';
import { Vibed } from './vibed/client.ts';
import { Lane } from './vibed/lane.ts';
import { standin } from './vibed/standin.ts';

const config = readConfig(process.env);
// The built-in copy forgets its cards when it stops, so its groups go with it.
const store = new Store(nodeDb(config.mode === 'copy' ? null : config.dataDir));
const vibed =
  config.mode === 'copy'
    ? new Vibed({ base: 'http://standin/api/v1', key: 'vbd_test_standin', fetch: standin().fetch })
    : new Vibed({ base: config.vibedBase, key: config.vibedKey, lane: config.mode === 'sandbox' ? new Lane() : null });
const sealer = config.seal && !config.seal.byVisitor
  ? new Sealer({ store, key: readSealKey(config.seal.secret), rpc: rpcTo(config.seal.rpc), cluster: config.seal.cluster })
  : null;
const keeper = new Keeper({ store, vibed, windowMs: config.windowMs, sealer, ...(config.mode === 'sandbox' ? { every: CALM } : {}) });
keeper.start();

const server = serve({ fetch: makeApp({ config, store, vibed, keeper, views: views(), files: publicFiles() }).fetch, port: config.port }, (info) => {
  console.log(`Second Key on port ${info.port}, ${{ copy: 'no Vibed key, using the built-in copy of its sandbox', sandbox: 'Vibed sandbox, test money', live: 'LIVE, real money' }[config.mode]}`);
});

for (const signal of ['SIGINT', 'SIGTERM'] as const) {
  process.on(signal, () => {
    server.close();
    // Let a lock that's on its way finish before the process goes.
    void keeper.stop().then(() => {
      store.close();
      process.exit(0);
    });
    setTimeout(() => process.exit(0), 8000).unref();
  });
}
