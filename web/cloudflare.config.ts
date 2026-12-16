import { bindings, defineConfig, defineWorker } from 'cf/config';

export default defineConfig({
  worker: defineWorker({
    name: 'poodfun',
    domains: ['poodfun.tiny-farm.xyz'],
    entrypoint: 'vinext/server/fetch-handler',
    compatibilityDate: '2026-12-10',
    compatibilityFlags: ['nodejs_compat'],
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
    },
  }),
});
