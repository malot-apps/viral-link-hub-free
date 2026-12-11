/**
 * Isomorphic (client + server safe) Blogger helper utilities.
 * Contains zero Node-only imports and zero hardcoded Blogger feed URLs or ad links.
 */

export const BLOGGER_SYNC_INTERVAL_OPTIONS = [
  { value: 5, label: 'Every 5 minutes' },
  { value: 10, label: 'Every 10 minutes' },
  { value: 15, label: 'Every 15 minutes' },
  { value: 30, label: 'Every 30 minutes' },
  { value: 60, label: 'Every 1 hour' },
  { value: 180, label: 'Every 3 hours' },
  { value: 360, label: 'Every 6 hours' },
  { value: 720, label: 'Every 12 hours' },
  { value: 1440, label: 'Every 24 hours' },
] as const;

export const MIN_SYNC_INTERVAL_MINUTES = 5;
export const MAX_SYNC_INTERVAL_MINUTES = 1440;

/**
 * Validates that a URL uses an explicit http: or https: scheme without embedded credentials.
 * Safe for guarding external href/src bindings in browser components.
 */
export function isSafeExternalHttpUrl(raw?: string | null): boolean {
  if (!raw || typeof raw !== 'string') return false;
  const trimmed = raw.trim();
  if (!trimmed || trimmed.length > 2048) return false;

  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      return false;
    }
    if (parsed.username || parsed.password) {
      return false;
    }
    return Boolean(parsed.hostname);
  } catch {
    return false;
  }
}

/**
 * Normalizes a blog homepage URL into Blogger's default Atom feed path for convenience in Admin UI.
 * Returns the trimmed input untouched if it already references a feed endpoint.
 */
export function suggestBloggerFeedUrl(rawUrl: string): string {
  const trimmed = rawUrl.trim();
  if (!trimmed) return '';

  try {
    const withProtocol = /^https?:\/\//i.test(trimmed) ? trimmed : `https://${trimmed}`;
    const parsed = new URL(withProtocol);
    const lowerPath = parsed.pathname.toLowerCase();

    if (
      lowerPath.includes('/feeds/') ||
      lowerPath.endsWith('.xml') ||
      lowerPath.endsWith('/rss') ||
      lowerPath.endsWith('/atom') ||
      parsed.searchParams.has('alt')
    ) {
      return parsed.toString();
    }

    parsed.pathname = `${parsed.pathname.replace(/\/+$/, '')}/feeds/posts/default`;
    parsed.search = '';
    parsed.hash = '';
    return parsed.toString();
  } catch {
    return trimmed;
  }
}

/**
 * Formats an ISO date string into a concise display label (e.g. "Dec 11, 2026").
 */
export function formatBloggerDate(isoDate?: string | null): string {
  if (!isoDate) return '—';
  const parsed = new Date(isoDate);
  if (Number.isNaN(parsed.getTime())) return '—';

  return new Intl.DateTimeFormat('en-US', {
    month: 'short',
    day: 'numeric',
    year: 'numeric',
  }).format(parsed);
}

/**
 * Formats an ISO date string with time for Admin operational dashboards and sync logs.
 */
export function formatBloggerDateTime(isoDate?: string | null): string {
  if (!isoDate) return 'Never';
  const parsed = new Date(isoDate);
  if (Number.isNaN(parsed.getTime())) return 'Never';

  return new Intl.DateTimeFormat('en-US', {
    month: 'short',
    day: 'numeric',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  }).format(parsed);
}

/**
 * Generates website-native template copy for imported Blogger post pages.
 * Strictly avoids displaying any Blogger article text, HTML, or embedded content.
 */
export function buildTemplatePostDescription(appName?: string): string {
  const brand = (appName || 'VIRAL LINK HUB').trim();
  return `Published directly inside the ${brand} streaming hub template. Complete the quick sponsor verification step below to unlock fast-track access, or activate a 24-Hour VIP Pass for an ad-free experience across every video and post.`;
}
