import { NextRequest, NextResponse } from 'next/server';
import {
  checkAdsGalaxyRateLimit,
  checkAndRedeemAdsGalaxyReward,
  verifyTelegramWebAppInitDataStrict,
} from '@/lib/adsgalaxy-service';
import { config, isProduction } from '@/lib/config';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
export const maxDuration = 15;

const NO_STORE_HEADERS = { 'Cache-Control': 'no-store' };
const SAFE_ID_PATTERN = /^[A-Za-z0-9._:-]{1,200}$/;

/**
 * Checks whether AdsGalaxy's signed server-to-server reward callback has been
 * verified for a given `request_id` and atomically redeems it once for a single
 * video unlock step.
 *
 * CRITICAL: This route NEVER accepts frontend completion claims (`completed`,
 * `reward_eligible`, `status`) and NEVER creates or approves a reward record.
 * Rewards exist ONLY when `POST /api/v1/ads/adsgalaxy/callback` succeeds after
 * full HMAC-SHA256 signature validation.
 */
export async function POST(req: NextRequest) {
  const ip =
    req.headers.get('x-forwarded-for')?.split(',')[0]?.trim() ||
    req.headers.get('x-real-ip') ||
    'unknown';

  const rate = checkAdsGalaxyRateLimit('verify-status', ip, 60, 60_000);
  if (!rate.allowed) {
    return NextResponse.json(
      { success: false, verified: false, error: 'Too many verification checks. Please wait a moment.' },
      {
        status: 429,
        headers: { ...NO_STORE_HEADERS, 'Retry-After': String(rate.retryAfterSeconds) },
      }
    );
  }

  let body: Record<string, unknown>;
  try {
    const parsed = await req.json();
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      return NextResponse.json(
        { success: false, verified: false, error: 'Invalid request body.' },
        { status: 400, headers: NO_STORE_HEADERS }
      );
    }
    body = parsed as Record<string, unknown>;
  } catch {
    return NextResponse.json(
      { success: false, verified: false, error: 'Request body must be valid JSON.' },
      { status: 400, headers: NO_STORE_HEADERS }
    );
  }

  const requestId = typeof body.requestId === 'string' ? body.requestId.trim() : '';
  const eventId = typeof body.eventId === 'string' ? body.eventId.trim() : '';
  const videoId = typeof body.videoId === 'string' ? body.videoId.trim() : '';

  if (!requestId || !SAFE_ID_PATTERN.test(requestId)) {
    return NextResponse.json(
      { success: false, verified: false, error: 'A valid AdsGalaxy requestId is required.' },
      { status: 400, headers: NO_STORE_HEADERS }
    );
  }

  if (eventId && !SAFE_ID_PATTERN.test(eventId)) {
    return NextResponse.json(
      { success: false, verified: false, error: 'Invalid AdsGalaxy eventId format.' },
      { status: 400, headers: NO_STORE_HEADERS }
    );
  }

  if (!videoId || !SAFE_ID_PATTERN.test(videoId)) {
    return NextResponse.json(
      { success: false, verified: false, error: 'A valid videoId is required.' },
      { status: 400, headers: NO_STORE_HEADERS }
    );
  }

  // Fail clearly when the server cannot receive signed callbacks yet
  if (!config.adsgalaxyCallbackSecret) {
    return NextResponse.json(
      {
        success: false,
        verified: false,
        pending: false,
        status: 'unconfigured',
        error: 'AdsGalaxy server reward callback is not configured yet (ADSGALAXY_CALLBACK_SECRET missing).',
      },
      { status: 503, headers: NO_STORE_HEADERS }
    );
  }

  // Resolve and authenticate the Telegram user ID so users can only redeem their own callbacks
  const rawInitData = (req.headers.get('x-telegram-init-data-raw') || '').trim();
  const botToken = config.telegramBotToken.trim();
  let authenticatedUserId = '';

  if (botToken) {
    const auth = verifyTelegramWebAppInitDataStrict(rawInitData, botToken);
    if (!auth.valid || !auth.userId) {
      return NextResponse.json(
        {
          success: false,
          verified: false,
          pending: false,
          error: auth.reason || 'Valid Telegram Mini App authentication is required to verify AdsGalaxy rewards.',
        },
        { status: 401, headers: NO_STORE_HEADERS }
      );
    }
    authenticatedUserId = auth.userId;
  } else if (isProduction()) {
    return NextResponse.json(
      {
        success: false,
        verified: false,
        pending: false,
        status: 'unconfigured',
        error: 'TELEGRAM_BOT_TOKEN must be configured on the server to confirm AdsGalaxy rewards securely.',
      },
      { status: 503, headers: NO_STORE_HEADERS }
    );
  } else {
    // Non-production preview fallback: still strictly requires a matching HMAC-verified callback row
    const candidateUserId = typeof body.userId === 'string' || typeof body.userId === 'number'
      ? String(body.userId).trim()
      : '';
    if (!/^\d{1,32}$/.test(candidateUserId)) {
      return NextResponse.json(
        { success: false, verified: false, error: 'A numeric Telegram userId is required.' },
        { status: 400, headers: NO_STORE_HEADERS }
      );
    }
    authenticatedUserId = candidateUserId;
  }

  try {
    const result = await checkAndRedeemAdsGalaxyReward({
      requestId,
      userId: authenticatedUserId,
      videoId,
      eventId: eventId || undefined,
    });

    if (!result.found) {
      return NextResponse.json(
        {
          success: true,
          verified: false,
          pending: true,
          status: 'pending_callback',
          message: 'Waiting for AdsGalaxy signed server reward callback.',
        },
        { status: 200, headers: NO_STORE_HEADERS }
      );
    }

    return NextResponse.json(
      {
        success: true,
        verified: true,
        pending: false,
        newlyRedeemed: result.newlyRedeemed,
        alreadyRedeemed: result.alreadyRedeemed,
        redeemedVideoId: result.redeemedVideoId,
        eventId: result.eventId,
        completedAt: result.completedAt,
        adActionsCompleted: result.adActionsCompleted,
        status: result.newlyRedeemed ? 'verified' : 'already_redeemed',
      },
      { status: 200, headers: NO_STORE_HEADERS }
    );
  } catch (error: any) {
    console.error('[AdsGalaxy Verify Status Error]:', error?.message || 'Unknown error');
    return NextResponse.json(
      {
        success: false,
        verified: false,
        error: 'Unable to check reward verification status right now.',
      },
      { status: 500, headers: NO_STORE_HEADERS }
    );
  }
}
