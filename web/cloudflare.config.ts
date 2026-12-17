import { bindings, defineConfig, defineWorker, triggers } from 'cf/config';

export default defineConfig({
  worker: defineWorker({
    name: 'poodfun',
    domains: ['poodfun.xyz', 'www.poodfun.xyz'],
    entrypoint: './worker/index.ts',
    compatibilityDate: '2026-12-10',
    compatibilityFlags: ['nodejs_compat'],
    triggers: [
      triggers.scheduled({ schedule: '*/5 * * * *' }),
    ],
    observability: {
      enabled: true,
      traces: {
        enabled: true,
      },
    },
    assets: {
      htmlHandling: 'none',
      notFoundHandling: 'none',
      runWorkerFirst: [
        '/*',
        '!/_next/static/*',
        '!/*/_next/static/*',
        '!/tokens/*',
        '!/zk/*',
        '!/poodfun-logo*.png',
        '!/favicon.png',
        '!/favicon.ico',
      ],
    },
    env: {
      ASSETS: bindings.assets(),
      DB: bindings.d1({
        id: '14fc4639-cf64-48e4-8e9b-751b4d8032a9',
        name: 'poodfun-history-db',
      }),
      RELAYER_PRIVATE_KEY: bindings.secret(),
    },
  }),
});
