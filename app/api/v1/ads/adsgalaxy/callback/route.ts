import { NextRequest, NextResponse } from 'next/server';
import {
  ADSGALAXY_MAX_CALLBACK_BYTES,
  checkAdsGalaxyRateLimit,
  processVerifiedAdsGalaxyReward,
  verifyAdsGalaxyCallbackRequest,
} from '@/lib/adsgalaxy-service';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
export const maxDuration = 30;

const NO_STORE_HEADERS = { 'Cache-Control': 'no-store' };

async function readRawBodyWithLimit(req: NextRequest, maxBytes: number): Promise<{ buffer?: Buffer; tooLarge?: boolean }> {
  const declaredLength = req.headers.get('content-length');
  if (declaredLength) {
    const parsedLength = Number(declaredLength);
    if (Number.isFinite(parsedLength) && parsedLength > maxBytes) {
      return { tooLarge: true };
    }
  }

  if (!req.body) {
    return { buffer: Buffer.alloc(0) };
  }

  const reader = req.body.getReader();
  const chunks: Uint8Array[] = [];
  let totalBytes = 0;

  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if (!value) continue;

      totalBytes += value.byteLength;
      if (totalBytes > maxBytes) {
        await reader.cancel().catch(() => {});
        return { tooLarge: true };
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }

  return { buffer: Buffer.concat(chunks.map((c) => Buffer.from(c))) };
}

/**
 * Server-to-Server AdsGalaxy Signed Reward Callback Endpoint
 *
 * Configure in AdsGalaxy Publisher -> Mini Apps -> Mini App Details:
 *   POST https://<your-domain>/api/v1/ads/adsgalaxy/callback
 *
 * Security guarantees:
 * - Reads exact raw request bytes prior to JSON parsing.
 * - Verifies HMAC-SHA256 over `${x-adsgalaxy-timestamp}.${x-adsgalaxy-event-id}.${rawBody}`
 *   against `process.env.ADSGALAXY_CALLBACK_SECRET` using constant-time comparison.
 * - Enforces event type `reward.eligible`, timestamp freshness window, matching header/body
 *   `event_id`, numeric `mini_app_id` match (default 186), and `status === "completed"`.
 * - Persists `event_id` (and `request_id`) under UNIQUE database constraints and credits the
 *   user inside a single atomic transaction; retries return HTTP 200 without double-crediting.
 */
export async function POST(req: NextRequest) {
  const ip =
    req.headers.get('x-forwarded-for')?.split(',')[0]?.trim() ||
    req.headers.get('x-real-ip') ||
    'unknown';

  const rate = checkAdsGalaxyRateLimit('callback', ip, 120, 60_000);
  if (!rate.allowed) {
    return NextResponse.json(
      { success: false, error: 'Too many requests.' },
      {
        status: 429,
        headers: { ...NO_STORE_HEADERS, 'Retry-After': String(rate.retryAfterSeconds) },
      }
    );
  }

  const rawResult = await readRawBodyWithLimit(req, ADSGALAXY_MAX_CALLBACK_BYTES);
  if (rawResult.tooLarge) {
    return NextResponse.json(
      { success: false, error: 'Callback payload exceeds maximum allowed size.' },
      { status: 413, headers: NO_STORE_HEADERS }
    );
  }

  const rawBodyBuffer = rawResult.buffer || Buffer.alloc(0);
  const verification = verifyAdsGalaxyCallbackRequest({
    rawBodyBuffer,
    headers: req.headers,
  });

  if (!verification.valid || !verification.payload) {
    return NextResponse.json(
      { success: false, error: verification.error || 'Unauthorized callback.' },
      { status: verification.statusCode || 401, headers: NO_STORE_HEADERS }
    );
  }

  try {
    const processed = await processVerifiedAdsGalaxyReward({
      payload: verification.payload,
      eventType: verification.eventType!,
      callbackTimestamp: verification.callbackTimestamp!,
      rawPayloadSha256: verification.rawPayloadSha256!,
    });

    // Return HTTP 200 only after the unique event insert and atomic credit complete.
    return NextResponse.json(
      {
        success: true,
        received: true,
        duplicate: processed.duplicate,
        credited: !processed.duplicate && processed.userCredited,
        event_id: processed.eventId,
        request_id: processed.requestId,
      },
      { status: 200, headers: NO_STORE_HEADERS }
    );
  } catch (error: any) {
    console.error('[AdsGalaxy Callback Processing Error]:', error?.message || 'Unknown error');
    return NextResponse.json(
      { success: false, error: 'Failed to process verified reward callback.' },
      { status: 500, headers: NO_STORE_HEADERS }
    );
  }
}
