import { config } from './config';

/**
 * Validates that a string is a safe HTTP or HTTPS URL.
 * Rejects javascript:, data:, file:, and other unsafe protocols.
 */
export function isValidHttpUrl(urlString?: string | null): boolean {
  if (!urlString || typeof urlString !== 'string') return false;
  const trimmed = urlString.trim();
  if (!trimmed) return false;

  try {
    const url = new URL(trimmed);
    return url.protocol === 'http:' || url.protocol === 'https:';
  } catch {
    // Relative paths like /images/foo.jpg are allowed for assets
    if (trimmed.startsWith('/') && !trimmed.startsWith('//')) {
      return true;
    }
    return false;
  }
}

/**
 * Validates that a string is a legitimate Telegram link
 * (e.g., https://t.me/..., https://telegram.me/..., or tg://...)
 */
export function isValidTelegramUrl(urlString?: string | null): boolean {
  if (!urlString || typeof urlString !== 'string') return false;
  const trimmed = urlString.trim();
  if (!trimmed) return false;

  if (trimmed.startsWith('tg://')) {
    return true;
  }

  try {
    const url = new URL(trimmed);
    if (url.protocol !== 'http:' && url.protocol !== 'https:') return false;
    const host = url.hostname.toLowerCase();
    return (
      host === 't.me' ||
      host === 'telegram.me' ||
      host === 'telegram.dog' ||
      host.endsWith('.t.me') ||
      host.endsWith('.telegram.org')
    );
  } catch {
    return false;
  }
}

/**
 * Strips script tags and dangerous HTML constructs from user inputs
 */
export function sanitizeString(input?: string | null): string {
  if (!input || typeof input !== 'string') return '';
  return input
    .replace(/<script\b[^<]*(?:(?!<\/script>)<[^<]*)*<\/script>/gi, '')
    .trim();
}

/**
 * Validates CORS origin for admin routes
 */
export function isOriginAllowed(origin?: string | null): boolean {
  if (!origin) return true; // Same origin or non-browser client
  if (!config.adminAllowedOrigin) return true; // Default to permissive if unconfigured

  const allowedOrigins = config.adminAllowedOrigin
    .split(',')
    .map((o) => o.trim().toLowerCase());

  return allowedOrigins.includes(origin.toLowerCase());
}

/**
 * Verifies same-origin or configured allowed origin on state-changing admin requests.
 * Requests carrying a valid Authorization Bearer token (non-cookie) are permitted.
 */
export function isAdminMutationOriginValid(headers: Headers): boolean {
  const authHeader = headers.get('authorization');
  if (authHeader && authHeader.startsWith('Bearer ')) {
    return true;
  }

  const origin = headers.get('origin');
  if (!origin) {
    return true;
  }

  try {
    const originHost = new URL(origin).host.toLowerCase();
    const forwardedHost = headers.get('x-forwarded-host')?.split(',')[0]?.trim().toLowerCase();
    const host = headers.get('host')?.trim().toLowerCase();

    if ((forwardedHost && originHost === forwardedHost) || (host && originHost === host)) {
      return true;
    }
  } catch {
    return false;
  }

  if (config.adminAllowedOrigin) {
    return isOriginAllowed(origin);
  }

  return false;
}

/**
 * Strips PostgREST filter control characters and wildcard syntax from user search input.
 */
export function escapeSearchTerm(input: string, maxLength = 120): string {
  return input
    .trim()
    .slice(0, maxLength)
    .replace(/[%_(),.*\\]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}
