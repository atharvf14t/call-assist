import type { NextConfig } from 'next';

const config: NextConfig = {
  transpilePackages: ['@estate/shared'],
  images: {
    remotePatterns: [
      { protocol: 'https', hostname: 'images.unsplash.com' },
      { protocol: 'https', hostname: '*.supabase.co' },
    ],
  },
  experimental: { serverActions: { bodySizeLimit: '8mb' } },
};
export default config;
