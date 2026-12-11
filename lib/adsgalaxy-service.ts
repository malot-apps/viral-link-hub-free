import crypto from 'crypto';
import { createClient, SupabaseClient } from '@supabase/supabase-js';
import { config, isProduction } from './config';
import { demoStore } from './demo-store';
import { ADSGALAXY_CONFIG } from './ad-constants';

export const ADSGALAXY_MAX_CALLBACK_BYTES = 64 * 1024; // 64 KB cap
export const ADSGALAXY_EXPECTED_EVENT = 'reward.eligible';

export interface AdsGalaxyCallbackPayload {
  event_id: string;
  request_id: string;
  mini_app_id: number;
  user_id: string;
  status: 'completed';
  completed_at: string;
}

export interface AdsGalaxyVerificationResult {
  valid: boolean;
  statusCode?: number;
  error?: string;
  eventType?: string;
  callbackTimestamp?: number;
  rawPayloadSha256?: string;
  payload?: AdsGalaxyCallbackPayload;
}

export interface AdsGalaxyCallbackProcessResult {
  inserted: boolean;
  duplicate: boolean;
  userCredited: boolean;
  adActionsCompleted: number;
  eventId: string;
  requestId: string;
  storage: 'supabase' | 'memory';
}

export interface AdsGalaxyRedemptionResult {
  verified: boolean;
  found: boolean;
  newlyRedeemed: boolean;
  alreadyRedeemed: boolean;
  redeemedVideoId: string | null;
  eventId: string | null;
  completedAt: string | null;
  adActionsCompleted: number;
  storage: 'supabase' | 'memory';
}

interface StoredAdsGalaxyRewardEvent {
  eventId: string;
  requestId: string;
  eventType: string;
  miniAppId: number;
  userId: string;
  status: 'completed';
  completedAt: string;
  callbackTimestamp: number;
  rawPayloadSha256: string;
  userCredited: boolean;
  creditedAt: string | null;
  redeemedVideoId: string | null;
  redeemedAt: string | null;
  receivedAt: string;
}

interface MemoryAdsGalaxyStore {
  byEventId: Map<string, StoredAdsGalaxyRewardEvent>;
  byRequestId: Map<string, StoredAdsGalaxyRewardEvent>;
}

interface RateLimitBucket {
  count: number;
  resetAt: number;
}

declare global {
  var __ADSGALAXY_REWARD_STORE__: MemoryAdsGalaxyStore | undefined;
  var __ADSGALAXY_RATE_LIMITS__: Map<string, RateLimitBucket> | undefined;
}

let serviceRoleClient: SupabaseClient | null = null;

function getMemoryStore(): MemoryAdsGalaxyStore {
  if (!globalThis.__ADSGALAXY_REWARD_STORE__) {
    globalThis.__ADSGALAXY_REWARD_STORE__ = {
      byEventId: new Map(),
      byRequestId: new Map(),
    };
  }
  return globalThis.__ADSGALAXY_REWARD_STORE__;
}

/**
 * Returns a Supabase client strictly authenticated with SUPABASE_SERVICE_ROLE_KEY.
 * Never falls back to the publishable anon key for sensitive reward callback writes/reads.
 */
function getServiceRoleSupabaseClient(): SupabaseClient | null {
  const url = config.supabaseUrl.trim();
  const serviceKey = config.supabaseServiceRoleKey.trim();

  if (!url || !serviceKey || !url.startsWith('http')) {
    return null;
  }

  if (!serviceRoleClient) {
    serviceRoleClient = createClient(url, serviceKey, {
      auth: {
        persistSession: false,
        autoRefreshToken: false,
      },
    });
  }

  return serviceRoleClient;
}

/**
 * Lightweight sliding-window rate limiter keyed by endpoint bucket + client IP.
 */
export function checkAdsGalaxyRateLimit(
  bucket: string,
  ip: string,
  maxRequests: number,
  windowMs: number
): { allowed: boolean; retryAfterSeconds: number } {
  if (!globalThis.__ADSGALAXY_RATE_LIMITS__) {
    globalThis.__ADSGALAXY_RATE_LIMITS__ = new Map();
  }
  const map = globalThis.__ADSGALAXY_RATE_LIMITS__;
  const now = Date.now();
  const key = `${bucket}:${ip}`;
  const current = map.get(key);

  if (!current || current.resetAt <= now) {
    map.set(key, { count: 1, resetAt: now + windowMs });
    // Opportunistic sweep to keep memory bounded
    if (map.size > 2000) {
      for (const [entryKey, entryVal] of map.entries()) {
        if (entryVal.resetAt <= now) {
          map.delete(entryKey);
        }
      }
    }
    return { allowed: true, retryAfterSeconds: 0 };
  }

  if (current.count >= maxRequests) {
    return {
      allowed: false,
      retryAfterSeconds: Math.max(1, Math.ceil((current.resetAt - now) / 1000)),
    };
  }

  current.count += 1;
  return { allowed: true, retryAfterSeconds: 0 };
}

function constantTimeHexEqual(suppliedHex: string, expectedHex: string): boolean {
  const normalizedSupplied = suppliedHex.trim().toLowerCase();
  const normalizedExpected = expectedHex.trim().toLowerCase();

  if (!/^[0-9a-f]{64}$/.test(normalizedSupplied) || !/^[0-9a-f]{64}$/.test(normalizedExpected)) {
    return false;
  }

  const a = Buffer.from(normalizedSupplied, 'hex');
  const b = Buffer.from(normalizedExpected, 'hex');
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

/**
 * Verifies an incoming AdsGalaxy reward callback strictly according to the
 * official AdsGalaxy Mini App documentation:
 *
 * - Headers:
 *     x-adsgalaxy-event: reward.eligible
 *     x-adsgalaxy-timestamp: Unix timestamp in seconds (within tolerance window)
 *     x-adsgalaxy-event-id: unique reward event ID (must match JSON payload.event_id)
 *     x-adsgalaxy-signature: hex HMAC-SHA256 of `${timestamp}.${eventId}.${rawBody}`
 * - Uses the exact raw request bytes prior to JSON parsing.
 * - Uses constant-time digest comparison via crypto.timingSafeEqual.
 */
export function verifyAdsGalaxyCallbackRequest({
  rawBodyBuffer,
  headers,
  secret = config.adsgalaxyCallbackSecret,
  expectedMiniAppId = config.adsgalaxyMiniAppId,
  toleranceSeconds = config.adsgalaxyTimestampToleranceSeconds,
  nowMs = Date.now(),
}: {
  rawBodyBuffer: Buffer;
  headers: Headers;
  secret?: string;
  expectedMiniAppId?: number;
  toleranceSeconds?: number;
  nowMs?: number;
}): AdsGalaxyVerificationResult {
  if (!secret || !secret.trim()) {
    return {
      valid: false,
      statusCode: 503,
      error: 'AdsGalaxy callback signing secret is not configured on the server.',
    };
  }

  if (rawBodyBuffer.length === 0) {
    return {
      valid: false,
      statusCode: 400,
      error: 'Empty callback payload.',
    };
  }

  if (rawBodyBuffer.length > ADSGALAXY_MAX_CALLBACK_BYTES) {
    return {
      valid: false,
      statusCode: 413,
      error: 'Callback payload exceeds maximum allowed size.',
    };
  }

  const eventType = (headers.get('x-adsgalaxy-event') || '').trim();
  const timestampHeader = (headers.get('x-adsgalaxy-timestamp') || '').trim();
  const eventIdHeader = (headers.get('x-adsgalaxy-event-id') || '').trim();
  const signatureHeader = (headers.get('x-adsgalaxy-signature') || '').trim();

  if (!timestampHeader || !eventIdHeader || !signatureHeader) {
    return {
      valid: false,
      statusCode: 401,
      error: 'Missing required AdsGalaxy signature headers.',
    };
  }

  if (eventType !== ADSGALAXY_EXPECTED_EVENT) {
    return {
      valid: false,
      statusCode: 400,
      error: 'Unsupported AdsGalaxy callback event type.',
    };
  }

  if (eventIdHeader.length > 200 || !/^[A-Za-z0-9._:-]+$/.test(eventIdHeader)) {
    return {
      valid: false,
      statusCode: 400,
      error: 'Malformed AdsGalaxy event identifier header.',
    };
  }

  // Strictly validate Unix timestamp in seconds
  if (!/^\d{9,13}(\.\d{1,6})?$/.test(timestampHeader)) {
    return {
      valid: false,
      statusCode: 401,
      error: 'Malformed AdsGalaxy timestamp header.',
    };
  }

  const parsedTimestamp = Number(timestampHeader);
  const nowSeconds = nowMs / 1000;
  if (!Number.isFinite(parsedTimestamp) || Math.abs(nowSeconds - parsedTimestamp) > toleranceSeconds) {
    return {
      valid: false,
      statusCode: 401,
      error: 'AdsGalaxy callback timestamp is outside the allowed tolerance window.',
    };
  }

  // Verify HMAC-SHA256 over exact prefix + raw unparsed body bytes
  const prefixBuffer = Buffer.from(`${timestampHeader}.${eventIdHeader}.`, 'utf8');
  const expectedSignature = crypto
    .createHmac('sha256', secret.trim())
    .update(Buffer.concat([prefixBuffer, rawBodyBuffer]))
    .digest('hex');

  // Support raw hex signature (official spec); strip an optional leading "sha256=" prefix only if exact 64 hex follows
  const normalizedSignature = signatureHeader.toLowerCase().startsWith('sha256=')
    ? signatureHeader.slice(7)
    : signatureHeader;

  if (!constantTimeHexEqual(normalizedSignature, expectedSignature)) {
    return {
      valid: false,
      statusCode: 401,
      error: 'Invalid AdsGalaxy HMAC signature.',
    };
  }

  // Parse JSON ONLY after the cryptographic signature succeeds
  let parsed: unknown;
  try {
    parsed = JSON.parse(rawBodyBuffer.toString('utf8'));
  } catch {
    return {
      valid: false,
      statusCode: 400,
      error: 'Callback body is not valid JSON.',
    };
  }

  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    return {
      valid: false,
      statusCode: 400,
      error: 'Callback payload must be a JSON object.',
    };
  }

  const body = parsed as Record<string, unknown>;
  const eventId = typeof body.event_id === 'string' ? body.event_id.trim() : '';
  const requestId = typeof body.request_id === 'string' ? body.request_id.trim() : '';
  const miniAppId = body.mini_app_id;
  const userId = typeof body.user_id === 'string' ? body.user_id.trim() : '';
  const status = typeof body.status === 'string' ? body.status.trim() : '';
  const completedAt = typeof body.completed_at === 'string' ? body.completed_at.trim() : '';

  if (!eventId || eventId !== eventIdHeader) {
    return {
      valid: false,
      statusCode: 400,
      error: 'Payload event_id does not match x-adsgalaxy-event-id header.',
    };
  }

  if (!requestId || requestId.length > 200 || !/^[A-Za-z0-9._:-]+$/.test(requestId)) {
    return {
      valid: false,
      statusCode: 400,
      error: 'Invalid or missing request_id in callback payload.',
    };
  }

  const resolvedMiniAppId =
    Number.isInteger(expectedMiniAppId) && expectedMiniAppId > 0
      ? expectedMiniAppId
      : ADSGALAXY_CONFIG.MINI_APP_ID;

  if (typeof miniAppId !== 'number' || !Number.isInteger(miniAppId) || miniAppId !== resolvedMiniAppId) {
    return {
      valid: false,
      statusCode: 400,
      error: 'Callback mini_app_id does not match this Mini App.',
    };
  }

  // Per AdsGalaxy docs, user_id is the verified Telegram user ID encoded as a decimal string
  if (!userId || !/^\d{1,32}$/.test(userId)) {
    return {
      valid: false,
      statusCode: 400,
      error: 'Invalid or missing user_id in callback payload.',
    };
  }

  if (status !== 'completed') {
    return {
      valid: false,
      statusCode: 400,
      error: 'Callback reward status must be completed.',
    };
  }

  const completedAtMs = Date.parse(completedAt);
  if (!completedAt || completedAt.length > 64 || Number.isNaN(completedAtMs)) {
    return {
      valid: false,
      statusCode: 400,
      error: 'Invalid or missing completed_at timestamp in callback payload.',
    };
  }

  const rawPayloadSha256 = crypto.createHash('sha256').update(rawBodyBuffer).digest('hex');

  return {
    valid: true,
    eventType,
    callbackTimestamp: Math.floor(parsedTimestamp),
    rawPayloadSha256,
    payload: {
      event_id: eventId,
      request_id: requestId,
      mini_app_id: miniAppId,
      user_id: userId,
      status: 'completed',
      completed_at: new Date(completedAtMs).toISOString(),
    },
  };
}

/**
 * Constant-time Telegram WebApp initData HMAC-SHA256 verification.
 * Extracts the verified Telegram numeric user ID string when authentic.
 */
export function verifyTelegramWebAppInitDataStrict(
  initData: string,
  botToken: string,
  maxAgeSeconds = 24 * 60 * 60
): { valid: boolean; userId?: string; reason?: string } {
  const trimmed = initData.trim();
  if (!trimmed || !botToken.trim()) {
    return { valid: false, reason: 'Missing Telegram authentication data.' };
  }

  try {
    const params = new URLSearchParams(trimmed);
    const suppliedHash = (params.get('hash') || '').trim();
    if (!/^[0-9a-f]{64}$/i.test(suppliedHash)) {
      return { valid: false, reason: 'Invalid Telegram initData signature format.' };
    }

    const authDateStr = (params.get('auth_date') || '').trim();
    const authDate = Number(authDateStr);
    if (!authDateStr || !Number.isFinite(authDate)) {
      return { valid: false, reason: 'Missing Telegram auth_date.' };
    }

    const nowSec = Math.floor(Date.now() / 1000);
    if (Math.abs(nowSec - authDate) > maxAgeSeconds) {
      return { valid: false, reason: 'Telegram session has expired. Please reopen the Mini App.' };
    }

    params.delete('hash');
    const sortedEntries = Array.from(params.entries()).sort(([a], [b]) => a.localeCompare(b));
    const dataCheckString = sortedEntries.map(([k, v]) => `${k}=${v}`).join('\n');

    const secretKey = crypto.createHmac('sha256', 'WebAppData').update(botToken.trim()).digest();
    const calculatedHash = crypto.createHmac('sha256', secretKey).update(dataCheckString).digest('hex');

    if (!constantTimeHexEqual(suppliedHash, calculatedHash)) {
      return { valid: false, reason: 'Invalid Telegram initData signature.' };
    }

    const userRaw = params.get('user');
    if (!userRaw) {
      return { valid: false, reason: 'Telegram user payload missing from initData.' };
    }

    const parsedUser = JSON.parse(userRaw) as { id?: string | number };
    const userId = parsedUser?.id !== undefined && parsedUser?.id !== null ? String(parsedUser.id).trim() : '';
    if (!/^\d{1,32}$/.test(userId)) {
      return { valid: false, reason: 'Invalid Telegram user ID in initData.' };
    }

    return { valid: true, userId };
  } catch {
    return { valid: false, reason: 'Unable to parse Telegram initData.' };
  }
}

/**
 * Persists an already HMAC-verified AdsGalaxy reward event and atomically credits
 * the user inside a single transaction (deduplicated on both event_id and request_id).
 */
export async function processVerifiedAdsGalaxyReward(input: {
  payload: AdsGalaxyCallbackPayload;
  eventType: string;
  callbackTimestamp: number;
  rawPayloadSha256: string;
}): Promise<AdsGalaxyCallbackProcessResult> {
  const client = getServiceRoleSupabaseClient();

  if (isProduction() && !client) {
    throw new Error('SUPABASE_SERVICE_ROLE_KEY is required in production to persist AdsGalaxy reward callbacks.');
  }

  if (client) {
    const { data, error } = await client.rpc('process_adsgalaxy_reward_callback', {
      p_event_id: input.payload.event_id,
      p_request_id: input.payload.request_id,
      p_event_type: input.eventType,
      p_mini_app_id: input.payload.mini_app_id,
      p_user_id: input.payload.user_id,
      p_status: input.payload.status,
      p_completed_at: input.payload.completed_at,
      p_callback_timestamp: input.callbackTimestamp,
      p_raw_payload_sha256: input.rawPayloadSha256,
    });

    if (error) {
      throw new Error(`Database error saving AdsGalaxy reward event: ${error.message}`);
    }

    const row = Array.isArray(data) ? data[0] : data;
    if (!row) {
      throw new Error('Unexpected empty response from process_adsgalaxy_reward_callback RPC.');
    }

    return {
      inserted: Boolean(row.inserted),
      duplicate: Boolean(row.duplicate),
      userCredited: Boolean(row.user_credited),
      adActionsCompleted: Number(row.ad_actions_completed || 0),
      eventId: String(row.event_id || input.payload.event_id),
      requestId: String(row.request_id || input.payload.request_id),
      storage: 'supabase',
    };
  }

  // Local non-production preview store (strictly populated only after HMAC verification)
  const store = getMemoryStore();
  const existing =
    store.byEventId.get(input.payload.event_id) ||
    store.byRequestId.get(input.payload.request_id);

  if (existing) {
    const demoUser = demoStore.users.get(existing.userId);
    return {
      inserted: false,
      duplicate: true,
      userCredited: existing.userCredited,
      adActionsCompleted: demoUser?.adActionsCompleted || 0,
      eventId: existing.eventId,
      requestId: existing.requestId,
      storage: 'memory',
    };
  }

  const nowIso = new Date().toISOString();
  const demoUser = demoStore.users.get(input.payload.user_id);
  let userCredited = false;
  let adActionsCompleted = 0;

  if (demoUser) {
    demoUser.adActionsCompleted = (demoUser.adActionsCompleted || 0) + 1;
    demoUser.lastSeenAt = nowIso;
    userCredited = true;
    adActionsCompleted = demoUser.adActionsCompleted;
  }

  const record: StoredAdsGalaxyRewardEvent = {
    eventId: input.payload.event_id,
    requestId: input.payload.request_id,
    eventType: input.eventType,
    miniAppId: input.payload.mini_app_id,
    userId: input.payload.user_id,
    status: 'completed',
    completedAt: input.payload.completed_at,
    callbackTimestamp: input.callbackTimestamp,
    rawPayloadSha256: input.rawPayloadSha256,
    userCredited,
    creditedAt: userCredited ? nowIso : null,
    redeemedVideoId: null,
    redeemedAt: null,
    receivedAt: nowIso,
  };

  store.byEventId.set(record.eventId, record);
  store.byRequestId.set(record.requestId, record);

  return {
    inserted: true,
    duplicate: false,
    userCredited,
    adActionsCompleted,
    eventId: record.eventId,
    requestId: record.requestId,
    storage: 'memory',
  };
}

/**
 * Checks whether an HMAC-verified AdsGalaxy callback exists for (requestId, userId)
 * and, when videoId is supplied with redeem=true, atomically marks the reward as
 * redeemed once for that video unlock step.
 *
 * NEVER inserts or approves a reward from frontend state alone.
 */
export async function checkAndRedeemAdsGalaxyReward(input: {
  requestId: string;
  userId: string;
  videoId: string;
  eventId?: string;
}): Promise<AdsGalaxyRedemptionResult> {
  const client = getServiceRoleSupabaseClient();

  if (isProduction() && !client) {
    throw new Error('SUPABASE_SERVICE_ROLE_KEY is required in production to verify AdsGalaxy rewards.');
  }

  if (client) {
    const { data, error } = await client.rpc('redeem_adsgalaxy_reward_for_video', {
      p_request_id: input.requestId,
      p_user_id: input.userId,
      p_video_id: input.videoId,
      p_event_id: input.eventId || null,
    });

    if (error) {
      throw new Error(`Database error checking AdsGalaxy reward status: ${error.message}`);
    }

    const row = Array.isArray(data) ? data[0] : data;
    if (!row || !row.found) {
      return {
        verified: false,
        found: false,
        newlyRedeemed: false,
        alreadyRedeemed: false,
        redeemedVideoId: null,
        eventId: null,
        completedAt: null,
        adActionsCompleted: 0,
        storage: 'supabase',
      };
    }

    return {
      verified: true,
      found: true,
      newlyRedeemed: Boolean(row.newly_redeemed),
      alreadyRedeemed: Boolean(row.already_redeemed),
      redeemedVideoId: row.redeemed_video_id ? String(row.redeemed_video_id) : null,
      eventId: row.event_id ? String(row.event_id) : null,
      completedAt: row.completed_at ? String(row.completed_at) : null,
      adActionsCompleted: Number(row.ad_actions_completed || 0),
      storage: 'supabase',
    };
  }

  // Local non-production preview store
  const store = getMemoryStore();
  const record = store.byRequestId.get(input.requestId);

  if (
    !record ||
    record.userId !== input.userId ||
    record.status !== 'completed' ||
    (input.eventId && record.eventId !== input.eventId)
  ) {
    return {
      verified: false,
      found: false,
      newlyRedeemed: false,
      alreadyRedeemed: false,
      redeemedVideoId: null,
      eventId: null,
      completedAt: null,
      adActionsCompleted: 0,
      storage: 'memory',
    };
  }

  const demoUser = demoStore.users.get(input.userId);
  if (!record.userCredited && demoUser) {
    demoUser.adActionsCompleted = (demoUser.adActionsCompleted || 0) + 1;
    record.userCredited = true;
    record.creditedAt = new Date().toISOString();
  }

  if (record.redeemedAt) {
    return {
      verified: true,
      found: true,
      newlyRedeemed: false,
      alreadyRedeemed: true,
      redeemedVideoId: record.redeemedVideoId,
      eventId: record.eventId,
      completedAt: record.completedAt,
      adActionsCompleted: demoUser?.adActionsCompleted || 0,
      storage: 'memory',
    };
  }

  record.redeemedAt = new Date().toISOString();
  record.redeemedVideoId = input.videoId;

  return {
    verified: true,
    found: true,
    newlyRedeemed: true,
    alreadyRedeemed: false,
    redeemedVideoId: record.redeemedVideoId,
    eventId: record.eventId,
    completedAt: record.completedAt,
    adActionsCompleted: demoUser?.adActionsCompleted || 0,
    storage: 'memory',
  };
}
