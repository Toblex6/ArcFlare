// src/proxy.ts
//
// Enforces the public-feature allowlist (src/lib/config/publicFeatures.ts).
// Hidden pages render the "Not available yet" page; hidden API routes answer
// 404. Route code is untouched, so enabling a feature is a config change only.

import { NextResponse, type NextRequest } from 'next/server';
import { featureForPath, isPathHidden } from '@/lib/config/publicFeatures';

export function proxy(request: NextRequest) {
  const { pathname } = request.nextUrl;
  if (!isPathHidden(pathname)) return NextResponse.next();

  if (featureForPath(pathname)?.kind === 'api') {
    return NextResponse.json({ success: false, error: 'Not found' }, { status: 404 });
  }
  return NextResponse.rewrite(new URL('/unavailable', request.url));
}

export const config = {
  matcher: [
    '/((?!_next/static|_next/image|favicon.ico|.*\\.(?:css|js|map|png|jpe?g|gif|svg|webp|avif|ico|woff2?|ttf|otf)$).*)',
  ],
};
