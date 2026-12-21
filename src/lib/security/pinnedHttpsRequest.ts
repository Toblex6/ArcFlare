import { isIP } from "node:net";
import { promisify } from "node:util";
import { brotliDecompress, gunzip, inflate } from "node:zlib";
import type { SafeTargetAddress } from "./ssrfGuard";

const gunzipAsync = promisify(gunzip);
const inflateAsync = promisify(inflate);
const brotliDecompressAsync = promisify(brotliDecompress);

// Hard caps keep a malicious or misconfigured upstream from exhausting the
// gateway's memory with a huge or decompression-bomb response.
export const MAX_UPSTREAM_BODY_BYTES = 5 * 1024 * 1024;
export const MAX_UPSTREAM_DECOMPRESSED_BYTES = 10 * 1024 * 1024;

const SUPPORTED_CONTENT_ENCODINGS = new Set([
  "identity",
  "gzip",
  "x-gzip",
  "deflate",
  "br",
]);

/**
 * Build HTTPS options that connect directly to an address returned by the
 * SSRF check while retaining the URL hostname for HTTP Host and TLS SNI.
 */
export function buildPinnedHttpsRequestOptions(
  targetUrl: string,
  address: SafeTargetAddress,
  method: string,
  headers: Record<string, string>
) {
  const url = new URL(targetUrl);
  const hostname = url.hostname.replace(/^\[|\]$/g, "");

  return {
    hostname: address.address,
    family: address.family,
    port: url.port ? Number(url.port) : 443,
    path: `${url.pathname}${url.search}`,
    method,
    headers: { ...headers, host: url.host },
    ...(isIP(hostname) === 0 ? { servername: hostname } : {}),
  };
}

/** Parse and reject unsupported content-encodings before any body decoding. */
export function parseUpstreamContentEncodings(
  contentEncoding: string | null | undefined
): string[] {
  const encodings = (contentEncoding ?? "")
    .split(",")
    .map((encoding) => encoding.trim().toLowerCase())
    .filter((encoding) => encoding && encoding !== "identity");

  for (const encoding of encodings) {
    if (!SUPPORTED_CONTENT_ENCODINGS.has(encoding)) {
      throw new Error(`Unsupported upstream content encoding: ${encoding}`);
    }
  }

  return encodings;
}

/** Validate a response's declared content-encoding without reading its body. */
export function assertSupportedUpstreamContentEncoding(
  contentEncoding: string | null | undefined
): void {
  parseUpstreamContentEncodings(contentEncoding);
}

/** Decode the content encodings supported by fetch before building a Response. */
export async function decompressUpstreamBody(
  body: Buffer,
  contentEncoding: string | null | undefined
): Promise<{ body: Buffer; decompressed: boolean }> {
  const encodings = parseUpstreamContentEncodings(contentEncoding);

  if (encodings.length === 0) return { body, decompressed: false };

  let decoded = body;
  const options = { maxOutputLength: MAX_UPSTREAM_DECOMPRESSED_BYTES };
  for (const encoding of encodings.reverse()) {
    switch (encoding) {
      case "gzip":
      case "x-gzip":
        decoded = await gunzipAsync(decoded, options);
        break;
      case "deflate":
        decoded = await inflateAsync(decoded, options);
        break;
      case "br":
        decoded = await brotliDecompressAsync(decoded, options);
        break;
      default:
        // parseUpstreamContentEncodings already rejected anything else.
        throw new Error(`Unsupported upstream content encoding: ${encoding}`);
    }
  }

  if (decoded.length > MAX_UPSTREAM_DECOMPRESSED_BYTES) {
    throw new Error("Upstream decompressed response body exceeds size limit");
  }

  return { body: decoded, decompressed: true };
}
