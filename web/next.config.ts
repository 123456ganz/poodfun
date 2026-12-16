import type { NextConfig } from 'next';

const nextConfig: NextConfig = {
  images: {
    unoptimized: true,
  },
  serverExternalPackages: ['cloudflare:workers'],
  webpack: (config, { isServer }) => {
    if (isServer) {
      const prev = config.externals;
      const cfExt = { 'cloudflare:workers': 'commonjs cloudflare:workers' };
      config.externals = Array.isArray(prev) ? [...prev, cfExt] : prev ? [prev, cfExt] : [cfExt];
    }
    return config;
  },
};

export default nextConfig;
