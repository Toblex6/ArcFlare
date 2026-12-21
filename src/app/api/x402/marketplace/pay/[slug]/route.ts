// src/app/api/x402/marketplace/pay/[slug]/route.ts
//
// The marketplace's paid entrypoint. Same job as /api/nano/pay/[endpoint],
// except the price + upstream handler come from the ApiListing table instead
// of the hardcoded PRICE_TABLE / RESOURCE_HANDLERS maps in that file.
//
// withGateway() itself is untouched — this route just resolves a listing,
// builds a proxy handler for it, and hands both to the existing gateway.

import { NextRequest, NextResponse } from 'next/server';
import { request as httpsRequest } from 'node:https';
import type { IncomingHttpHeaders } from 'node:http';
import { prisma } from '@/lib/prisma';
import { withGateway } from '@/lib/x402';
import { x402UnavailableResponse } from '@/lib/x402/availability';
import { assertSafeTargetUrl, type SafeTargetAddress } from '@/lib/security/ssrfGuard';
import {
    assertSupportedUpstreamContentEncoding,
    buildPinnedHttpsRequestOptions,
    decompressUpstreamBody,
    MAX_UPSTREAM_BODY_BYTES,
} from '@/lib/security/pinnedHttpsRequest';
import { checkRateLimit } from '@/lib/ratelimit';

const UPSTREAM_TIMEOUT_MS = 15000;
const PREFLIGHT_TIMEOUT_MS = 5000;

// Headers that must not be forwarded upstream (either hop-by-hop, or ours to strip
// so the provider never sees the buyer's x402 payment proof).
const STRIP_REQUEST_HEADERS = new Set([
    'host',
    'connection',
    'content-length',
    'transfer-encoding',
    'payment-signature',
]);

// Hop-by-hop response headers are not valid on the synthetic Response we hand
// back to the caller (Node already de-chunks the upstream body).
const STRIP_RESPONSE_HEADERS = [
    'connection',
    'keep-alive',
    'proxy-authenticate',
    'proxy-authorization',
    'te',
    'trailer',
    'transfer-encoding',
    'upgrade',
];

type PinnedUpstreamResponse = {
    status: number;
    statusText: string | undefined;
    headers: Headers;
    body: Buffer | null;
};

function headersFromIncoming(raw: IncomingHttpHeaders): Headers {
    const headers = new Headers();
    for (const [name, value] of Object.entries(raw)) {
        if (Array.isArray(value)) {
            for (const item of value) headers.append(name, item);
        } else if (value !== undefined) {
            headers.append(name, String(value));
        }
    }
    return headers;
}

function requestPinnedOnce(
    targetUrl: string,
    address: SafeTargetAddress,
    method: string,
    headers: Record<string, string>,
    body: Buffer | undefined,
    timeoutMs: number
): Promise<PinnedUpstreamResponse> {
    return new Promise<PinnedUpstreamResponse>((resolve, reject) => {
        let settled = false;
        let responseStarted = false;
        const fail = (err: Error) => {
            if (settled) return;
            settled = true;
            reject(err);
        };
        const failAfterResponse = (err: Error) => {
            // Once an upstream response has started, retrying a (possibly
            // non-idempotent) request on another address could duplicate the
            // operation. Only pre-response connection failures fall back.
            (err as Error & { noFallback?: boolean }).noFallback = true;
            fail(err);
        };

        const requestOptions = buildPinnedHttpsRequestOptions(
            targetUrl,
            address,
            method,
            headers
        );
        const upstreamReq = httpsRequest(
            { ...requestOptions, signal: AbortSignal.timeout(timeoutMs) },
            (response) => {
                responseStarted = true;
                const responseHeaders = headersFromIncoming(response.headers);
                const status = response.statusCode ?? 502;
                const statusText = response.statusMessage;

                if (method === 'HEAD' || [204, 205, 304].includes(status)) {
                    response.resume();
                    response.on('end', () => {
                        if (settled) return;
                        settled = true;
                        resolve({ status, statusText, headers: responseHeaders, body: null });
                    });
                    response.on('error', failAfterResponse);
                    return;
                }

                const chunks: Buffer[] = [];
                let total = 0;
                response.on('data', (chunk: Buffer | string) => {
                    if (settled) return;
                    const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
                    total += buffer.length;
                    if (total > MAX_UPSTREAM_BODY_BYTES) {
                        const err = new Error(
                            `Upstream response body exceeds ${MAX_UPSTREAM_BODY_BYTES} bytes`
                        );
                        failAfterResponse(err);
                        upstreamReq.destroy(err);
                        return;
                    }
                    chunks.push(buffer);
                });
                response.on('error', failAfterResponse);
                response.on('end', () => {
                    if (settled) return;
                    settled = true;
                    resolve({
                        status,
                        statusText,
                        headers: responseHeaders,
                        body: Buffer.concat(chunks),
                    });
                });
            }
        );
        upstreamReq.on('error', (err) => {
            if (responseStarted) failAfterResponse(err);
            else fail(err);
        });
        upstreamReq.end(body);
    });
}

async function requestPinnedUpstream(
    targetUrl: string,
    addresses: SafeTargetAddress[],
    method: string,
    headers: Record<string, string>,
    body: Buffer | undefined
): Promise<PinnedUpstreamResponse> {
    const deadline = Date.now() + UPSTREAM_TIMEOUT_MS;
    let lastError: unknown = null;

    for (const address of addresses) {
        const remaining = deadline - Date.now();
        if (remaining <= 0) break;
        try {
            return await requestPinnedOnce(
                targetUrl,
                address,
                method,
                headers,
                body,
                remaining
            );
        } catch (err) {
            lastError = err;
            if ((err as { noFallback?: boolean } | null)?.noFallback) throw err;
        }
    }

    throw lastError instanceof Error
        ? lastError
        : new Error('Upstream request failed on every validated address');
}

/**
 * HEAD probe BEFORE withGateway settles the buyer's payment. A provider that
 * sends a content-encoding the proxy cannot decode is refused uncharged
 * rather than charged and then failing delivery.
 */
async function preflightContentEncoding(
    targetUrl: string,
    addresses: SafeTargetAddress[]
): Promise<{ ok: true } | { ok: false; reason: string }> {
    for (const address of addresses) {
        try {
            const headers = await new Promise<Headers>((resolve, reject) => {
                const requestOptions = buildPinnedHttpsRequestOptions(
                    targetUrl,
                    address,
                    'HEAD',
                    { 'accept-encoding': 'gzip, deflate, br' }
                );
                const upstreamReq = httpsRequest(
                    { ...requestOptions, signal: AbortSignal.timeout(PREFLIGHT_TIMEOUT_MS) },
                    (response) => {
                        response.resume();
                        resolve(headersFromIncoming(response.headers));
                    }
                );
                upstreamReq.on('error', reject);
                upstreamReq.end();
            });
            try {
                assertSupportedUpstreamContentEncoding(headers.get('content-encoding'));
                return { ok: true };
            } catch (err: any) {
                return { ok: false, reason: err?.message ?? 'unsupported upstream content encoding' };
            }
        } catch {
            // Network/HEAD failure on this address: try the next validated
            // address. If none can be probed, let the paid path enforce its
            // decode limits and report upstream failure in its envelope.
        }
    }
    return { ok: true };
}

function buildProxyHandler(targetUrl: string, addresses: SafeTargetAddress[]) {
    return async (req: NextRequest): Promise<NextResponse> => {
        const upstreamHeaders = new Headers();
        req.headers.forEach((value, key) => {
            if (!STRIP_REQUEST_HEADERS.has(key.toLowerCase())) {
                upstreamHeaders.set(key, value);
            }
        });

        const hasBody = req.method !== 'GET' && req.method !== 'HEAD';

        // The pre-charge check supplies these addresses. Connecting to one of
        // them directly prevents a second DNS lookup from rebinding the host
        // after validation. The URL hostname remains the TLS identity and Host.
        if (addresses.length === 0) {
            return NextResponse.json({
                paymentStatus: 'settled',
                upstreamOk: false,
                upstreamStatus: null,
                error: 'Upstream target rejected by SSRF guard: no validated addresses',
                data: null,
            });
        }

        // From here on, the buyer has already paid (this handler only runs after
        // withGateway settles). An upstream problem is the merchant's problem to
        // fix, not a reason to fail the payment transaction at the HTTP layer —
        // so this always returns 200 with a JSON envelope, and the real outcome
        // is embedded in the body. This also fixes the buyer's x402 client
        // crashing on non-JSON/error responses from misconfigured upstreams.
        let upstreamRes: Response;
        try {
            // Native HTTPS does not transparently decompress response bodies
            // like fetch(), so advertise and decode the same common encodings.
            upstreamHeaders.set('accept-encoding', 'gzip, deflate, br');
            const body = hasBody ? Buffer.from(await req.arrayBuffer()) : undefined;
            const upstream = await requestPinnedUpstream(
                targetUrl,
                addresses,
                req.method,
                Object.fromEntries(upstreamHeaders.entries()),
                body
            );
            const responseHeaders = upstream.headers;
            let responseBody = upstream.body;
            if (responseBody) {
                const decoded = await decompressUpstreamBody(
                    responseBody,
                    responseHeaders.get('content-encoding')
                );
                responseBody = decoded.body;
                if (decoded.decompressed) {
                    responseHeaders.delete('content-encoding');
                    responseHeaders.delete('content-length');
                }
            }
            for (const name of STRIP_RESPONSE_HEADERS) responseHeaders.delete(name);
            if (responseBody === null) responseHeaders.delete('content-length');
            upstreamRes = new Response(
                responseBody && upstream.status !== 204 && upstream.status !== 205 && upstream.status !== 304
                    ? Uint8Array.from(responseBody)
                    : null,
                {
                    status: upstream.status,
                    statusText: upstream.statusText,
                    headers: responseHeaders,
                }
            );
        } catch (err: any) {
            return NextResponse.json({
                paymentStatus: 'settled',
                upstreamOk: false,
                upstreamStatus: null,
                error: `Upstream provider request failed: ${err.message}`,
                data: null,
            });
        }

        const bodyText = await upstreamRes.text();
        const contentType = upstreamRes.headers.get('content-type') || '';
        let parsedData: unknown = bodyText;
        if (contentType.includes('application/json')) {
            try {
                parsedData = JSON.parse(bodyText);
            } catch {
                // upstream claimed JSON but didn't send valid JSON — fall back to raw text
                parsedData = bodyText;
            }
        }

        return NextResponse.json({
            paymentStatus: 'settled',
            upstreamOk: upstreamRes.ok,
            upstreamStatus: upstreamRes.status,
            error: upstreamRes.ok ? null : `Upstream responded with ${upstreamRes.status}.`,
            data: parsedData,
        });
    };
}

async function handleRequest(req: NextRequest, slug: string): Promise<NextResponse> {
    const listing = await (prisma as any).apiListing.findUnique({ where: { slug } });

    if (!listing || listing.status !== 'PUBLISHED') {
        return NextResponse.json(
            { success: false, error: `No published API listing found for "${slug}".` },
            { status: 404 }
        );
    }

    // Agent listing: redirect to hire endpoint
    if (listing.agentRegistryId) {
        return NextResponse.json(
            {
                success: false,
                error: 'Agent listings use the hire endpoint',
                hireEndpoint: `/api/agents/${listing.agentRegistryId}/hire`,
                cardEndpoint: `/api/agents/${listing.agentRegistryId}/card`,
            },
            { status: 400 }
        );
    }

    // ── PRE-CHARGE SAFETY CHECK ────────────────────────────────────────────
    // withGateway settles the buyer's USDC BEFORE the proxy handler runs,
    // so a legacy listing whose targetUrl now fails the SSRF guard used to
    // charge the buyer and then fail delivery ("paid but upstream failed").
    // Check up-front instead: refuse BEFORE charging, and auto-suspend the
    // listing so it disappears from the public feed until the provider
    // fixes the URL. The proxy connects to one of these validated addresses
    // directly, so it cannot trigger a second DNS lookup after payment.
    const preCharge = await assertSafeTargetUrl(listing.targetUrl);
    if (!preCharge.ok) {
        await (prisma as any).apiListing.update({
            where: { id: listing.id },
            data: { status: 'SUSPENDED' },
        });
        console.warn(
            `[marketplace pay] Auto-suspended listing "${slug}" (${listing.id}): targetUrl failed safety check — ${preCharge.reason}`
        );
        return NextResponse.json(
            {
                success: false,
                charged: false,
                suspended: true,
                error:
                    `This listing is unavailable: its endpoint URL failed a safety check (${preCharge.reason}). ` +
                    `You were NOT charged — no payment was attempted.`,
            },
            { status: 422 }
        );
    }

    const encodingPreflight = await preflightContentEncoding(
        listing.targetUrl,
        preCharge.addresses
    );
    if (!encodingPreflight.ok) {
        return NextResponse.json(
            {
                success: false,
                charged: false,
                error:
                    `This listing is unavailable: upstream response encoding is not supported ` +
                    `(${encodingPreflight.reason}). You were NOT charged — no payment was attempted.`,
            },
            { status: 422 }
        );
    }

    const proxyHandler = buildProxyHandler(listing.targetUrl, preCharge.addresses);

    const protectedHandler = withGateway(
        proxyHandler,
        listing.pricePerRequest,
        `/api/x402/marketplace/pay/${slug}`,
        listing.id,
        listing.merchantId ?? undefined
    );

    return protectedHandler(req);
}

async function route(req: NextRequest, { params }: { params: Promise<{ slug: string }> }) {
    const unavailable = x402UnavailableResponse();
    if (unavailable) return unavailable;
    const { slug } = await params;
    const { allowed, response: limitResponse } = await checkRateLimit(req, 'payments');
    if (!allowed) return limitResponse;
    return handleRequest(req, slug);
}

export const GET = route;
export const POST = route;
export const PUT = route;
export const DELETE = route;
