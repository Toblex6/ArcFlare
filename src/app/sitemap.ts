import type { MetadataRoute } from 'next';
import { isHrefHidden } from '@/lib/config/publicFeatures';

export default function sitemap(): MetadataRoute.Sitemap {
  const base = 'https://flarehq.xyz';
  // Hidden features (src/lib/config/publicFeatures.ts) are not advertised.
  // `/streams` is never listed: it has no public navigation entry.
  return ['', '/marketplace', '/agents', '/flarehq-jobs', '/terms', '/privacy']
    .filter((path) => !isHrefHidden(path))
    .map((path) => ({ url: `${base}${path}`, lastModified: new Date('2026-12-01'), changeFrequency: path === '/terms' || path === '/privacy' ? 'monthly' as const : 'weekly' as const, priority: path === '' ? 1 : path === '/terms' || path === '/privacy' ? 0.3 : 0.7 }));
}
