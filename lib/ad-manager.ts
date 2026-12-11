'use client';

import { MONETAG_CONFIG, ADSTERRA_CONFIG, AD_NETWORKS } from './ad-constants';
import { AnalyticsEventType } from './types';

export interface AdsGalaxyAdResult {
  request_id: string;
  event_id?: string;
  completed?: boolean;
  reward_eligible?: boolean;
  status?: string;
}

export type AdsGalaxyErrorCode =
  | 'NO_FILL'
  | 'INVALID_INIT_DATA'
  | 'SDK_LOAD_FAILED'
  | 'CONFIRMATION_FAILED'
  | 'DISMISSED'
  | 'IN_PROGRESS'
  | 'UNKNOWN_ERROR';

export interface AdsGalaxyShowOutcome {
  success: boolean;
  result?: AdsGalaxyAdResult;
  code?: AdsGalaxyErrorCode;
  noFill?: boolean;
  invalidContext?: boolean;
  error?: string;
}

declare global {
  interface Window {
    [key: string]: any;
    show_11955914?: (options?: any) => Promise<any>;
    showAdsGalaxy?: () => Promise<AdsGalaxyAdResult>;
  }
}

/**
 * Checks if the current environment is running inside the Telegram Mini App / WebApp.
 */
export function isTelegramWebApp(): boolean {
  if (typeof window === 'undefined') return false;

  try {
    const hasTgObject = Boolean(
      window.Telegram?.WebApp?.initData ||
      window.Telegram?.WebApp?.initDataUnsafe?.user?.id
    );
    if (hasTgObject) return true;

    const urlParams = new URLSearchParams(window.location.search);
    if (urlParams.has('tgWebAppPlatform') || urlParams.has('tgWebAppData')) {
      return true;
    }

    if (window.location.hash.includes('tgWebAppData') || window.location.hash.includes('tgWebAppPlatform')) {
      return true;
    }

    if (typeof navigator !== 'undefined' && /Telegram/i.test(navigator.userAgent)) {
      return true;
    }
  } catch {
    // fallback
  }

  return false;
}

// Singleton state trackers
let monetagSdkPromise: Promise<boolean> | null = null;
let monetagInAppInitialized = false;
let adsGalaxyInFlight = false;

/**
 * Returns the raw signed Telegram WebApp initData query string when running inside Telegram.
 */
export function getTelegramRawInitData(): string {
  if (typeof window === 'undefined') return '';
  try {
    const raw = window.Telegram?.WebApp?.initData;
    return typeof raw === 'string' ? raw.trim() : '';
  } catch {
    return '';
  }
}

/**
 * Waits briefly for the single root-mounted AdsGalaxy <Script id="adsgalaxy-sdk"> to attach window.showAdsGalaxy.
 * Intentionally does NOT inject a duplicate script tag.
 */
function waitForAdsGalaxySdk(timeoutMs = 5000): Promise<boolean> {
  if (typeof window === 'undefined') return Promise.resolve(false);
  if (typeof window.showAdsGalaxy === 'function') return Promise.resolve(true);

  return new Promise((resolve) => {
    const started = Date.now();
    const scriptEl = document.getElementById('adsgalaxy-sdk') as HTMLScriptElement | null;

    let timer: ReturnType<typeof setInterval> | null = null;
    const finish = (ready: boolean) => {
      if (timer) {
        clearInterval(timer);
        timer = null;
      }
      scriptEl?.removeEventListener('load', handleLoad);
      scriptEl?.removeEventListener('error', handleError);
      resolve(ready);
    };

    const handleLoad = () => finish(typeof window.showAdsGalaxy === 'function');
    const handleError = () => finish(false);

    scriptEl?.addEventListener('load', handleLoad, { once: true });
    scriptEl?.addEventListener('error', handleError, { once: true });

    timer = setInterval(() => {
      if (typeof window.showAdsGalaxy === 'function') {
        finish(true);
      } else if (Date.now() - started >= timeoutMs) {
        finish(false);
      }
    }, 120);
  });
}

function normalizeAdsGalaxyError(err: unknown): AdsGalaxyShowOutcome {
  const errObj = (err && typeof err === 'object' ? err : {}) as {
    code?: unknown;
    message?: unknown;
  };
  const rawCode = typeof errObj.code === 'string' ? errObj.code.trim().toUpperCase() : '';
  const rawMessage = typeof errObj.message === 'string' ? errObj.message.trim().slice(0, 180) : '';

  if (rawCode === 'NO_FILL' || /no[\s_-]?fill|no eligible ad/i.test(rawMessage)) {
    return {
      success: false,
      code: 'NO_FILL',
      noFill: true,
      error: 'No AdsGalaxy ads are available right now. Please try again shortly or use the unlock option above.',
    };
  }

  if (rawCode === 'INVALID_INIT_DATA' || /init[\s_-]?data|telegram context/i.test(rawMessage)) {
    return {
      success: false,
      code: 'INVALID_INIT_DATA',
      invalidContext: true,
      error: 'AdsGalaxy rewarded ads require opening this Mini App inside Telegram with an active session.',
    };
  }

  if (rawCode === 'SDK_LOAD_FAILED') {
    return {
      success: false,
      code: 'SDK_LOAD_FAILED',
      error: 'AdsGalaxy SDK failed to load. Please pause any ad-blocker or check your connection and retry.',
    };
  }

  if (rawCode === 'CONFIRMATION_FAILED') {
    return {
      success: false,
      code: 'CONFIRMATION_FAILED',
      error: 'AdsGalaxy could not confirm ad completion. No reward or unlock step was granted.',
    };
  }

  if (
    rawCode === 'DISMISSED' ||
    rawCode === 'AD_CLOSED' ||
    rawCode === 'CANCELLED' ||
    /dismiss|closed|cancel|skip/i.test(rawMessage)
  ) {
    return {
      success: false,
      code: 'DISMISSED',
      error: 'Ad was closed before finishing. Watch the complete ad to unlock a verified step.',
    };
  }

  return {
    success: false,
    code: 'UNKNOWN_ERROR',
    error: rawMessage || 'AdsGalaxy ad could not be displayed. Please try again or use the option above.',
  };
}

/**
 * Triggers window.showAdsGalaxy() strictly in response to an explicit user click.
 * Never grants rewards itself — returns result.request_id so the caller can query
 * the backend for an HMAC-verified server callback.
 */
export async function showAdsGalaxyRewardedAd(): Promise<AdsGalaxyShowOutcome> {
  if (typeof window === 'undefined') {
    return {
      success: false,
      code: 'SDK_LOAD_FAILED',
      error: 'Browser window is unavailable.',
    };
  }

  if (adsGalaxyInFlight) {
    return {
      success: false,
      code: 'IN_PROGRESS',
      error: 'An AdsGalaxy ad is already open.',
    };
  }

  adsGalaxyInFlight = true;
  try {
    const ready = await waitForAdsGalaxySdk(5000);
    if (!ready || typeof window.showAdsGalaxy !== 'function') {
      return {
        success: false,
        code: 'SDK_LOAD_FAILED',
        error: 'AdsGalaxy SDK did not finish loading. Disable ad-blockers or reload and try again.',
      };
    }

    const result = await window.showAdsGalaxy();
    const requestId =
      result && typeof result.request_id === 'string' ? result.request_id.trim() : '';

    if (!requestId) {
      return {
        success: false,
        code: 'CONFIRMATION_FAILED',
        error: 'Ad ended without a verifiable request ID. No unlock step was granted.',
      };
    }

    return {
      success: true,
      result: {
        request_id: requestId,
        event_id: typeof result.event_id === 'string' ? result.event_id.trim() : undefined,
        completed: Boolean(result.completed),
        reward_eligible: Boolean(result.reward_eligible),
        status: typeof result.status === 'string' ? result.status : undefined,
      },
    };
  } catch (err) {
    console.warn('[AdsGalaxy Rewarded Error]:', err);
    return normalizeAdsGalaxyError(err);
  } finally {
    adsGalaxyInFlight = false;
  }
}

/**
 * Loads the Monetag SDK script dynamically with a single-load guard.
 */
export function loadMonetagSdk(zoneId: string = MONETAG_CONFIG.ZONE_ID): Promise<boolean> {
  if (typeof window === 'undefined') return Promise.resolve(false);

  const sdkFnName = `show_${zoneId}`;
  if (typeof window[sdkFnName] === 'function') {
    return Promise.resolve(true);
  }

  if (monetagSdkPromise) {
    return monetagSdkPromise;
  }

  monetagSdkPromise = new Promise((resolve) => {
    // Check if script element already exists
    const existing = document.querySelector(`script[data-zone="${zoneId}"]`);
    if (existing) {
      if (typeof window[sdkFnName] === 'function') {
        resolve(true);
        return;
      }
    }

    const script = document.createElement('script');
    script.src = MONETAG_CONFIG.SDK_URL;
    script.dataset.zone = zoneId;
    script.dataset.sdk = sdkFnName;
    script.async = true;

    let timeoutId: any = null;

    script.onload = () => {
      if (timeoutId) clearTimeout(timeoutId);
      resolve(true);
    };

    script.onerror = () => {
      if (timeoutId) clearTimeout(timeoutId);
      console.warn(`[Monetag] Failed to load SDK for zone ${zoneId} (ad-blocker may be active).`);
      resolve(false);
    };

    // 6-second timeout failsafe so caller isn't hung forever
    timeoutId = setTimeout(() => {
      const ready = typeof window[sdkFnName] === 'function';
      resolve(ready);
    }, 6000);

    document.head.appendChild(script);
  });

  return monetagSdkPromise;
}

/**
 * Executes Monetag Rewarded Interstitial for explicit 'Watch Ad to Unlock' action.
 * Returns a Promise that resolves ONLY when the ad completion callback resolves.
 */
export async function showMonetagRewardedInterstitial(
  zoneId: string = MONETAG_CONFIG.ZONE_ID
): Promise<{ success: boolean; error?: string }> {
  if (typeof window === 'undefined') {
    return { success: false, error: 'Browser window unavailable' };
  }

  await loadMonetagSdk(zoneId);
  const sdkFn = window[`show_${zoneId}`];

  if (typeof sdkFn !== 'function') {
    return {
      success: false,
      error: 'Monetag SDK not loaded. Ad-blocker may be active.',
    };
  }

  try {
    // Calling show_11955914() returns a Promise per Monetag specifications
    const result = await sdkFn();
    return { success: true };
  } catch (err: any) {
    console.warn('[Monetag Rewarded Error]:', err?.message || err);
    return {
      success: false,
      error: err?.message || 'Ad playback was interrupted or skipped.',
    };
  }
}

/**
 * Executes Monetag Rewarded Popup: show_11955914('pop')
 */
export async function showMonetagRewardedPopup(
  zoneId: string = MONETAG_CONFIG.ZONE_ID
): Promise<{ success: boolean; error?: string }> {
  if (typeof window === 'undefined') {
    return { success: false, error: 'Browser window unavailable' };
  }

  await loadMonetagSdk(zoneId);
  const sdkFn = window[`show_${zoneId}`];

  if (typeof sdkFn !== 'function') {
    return {
      success: false,
      error: 'Monetag SDK not loaded.',
    };
  }

  try {
    await sdkFn('pop');
    return { success: true };
  } catch (err: any) {
    return {
      success: false,
      error: err?.message || 'Rewarded popup was dismissed.',
    };
  }
}

/**
 * Initializes Monetag In-App Interstitial inside Telegram Mini App.
 * show_11955914({ type: 'inApp', inAppSettings: { frequency, capping, interval, timeout, everyPage } })
 */
export async function initMonetagInAppInterstitial(
  options?: Partial<{
    frequency: number;
    capping: number;
    interval: number;
    timeout: number;
    everyPage: boolean;
  }>,
  zoneId: string = MONETAG_CONFIG.ZONE_ID
): Promise<boolean> {
  if (monetagInAppInitialized || typeof window === 'undefined') return true;

  await loadMonetagSdk(zoneId);
  const sdkFn = window[`show_${zoneId}`];

  if (typeof sdkFn !== 'function') return false;

  try {
    const inAppSettings = {
      ...MONETAG_CONFIG.DEFAULT_IN_APP_SETTINGS,
      ...options,
    };

    sdkFn({
      type: 'inApp',
      inAppSettings,
    });

    monetagInAppInitialized = true;
    return true;
  } catch (err) {
    console.warn('[Monetag In-App Interstitial Error]:', err);
    return false;
  }
}

/**
 * Centralized telemetry dispatcher
 */
export async function trackAdTelemetry({
  event,
  network,
  placement,
  contentId,
  userId,
  metadata = {},
}: {
  event: AnalyticsEventType;
  network: string;
  placement: string;
  contentId?: string | null;
  userId?: string | number | null;
  metadata?: Record<string, any>;
}): Promise<void> {
  try {
    await fetch('/api/v1/analytics/ad-event', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        event,
        network,
        placement,
        contentId: contentId || null,
        userId: userId ? String(userId) : null,
        metadata: {
          isTelegram: isTelegramWebApp(),
          ...metadata,
        },
      }),
    });
  } catch {
    // Non-fatal telemetry error
  }
}
