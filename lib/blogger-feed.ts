import crypto from 'crypto';
import dns from 'dns/promises';
import net from 'net';

/**
 * Server-only Blogger RSS/Atom feed fetcher and strict metadata-only extractor.
 *
 * Strictly extracts ONLY:
 * - bloggerPostId (stable deduplication identifier)
 * - title (plain text, all HTML stripped)
 * - thumbnailUrl (single main thumbnail image URL, or null)
 * - originalUrl (reference-only canonical post permalink)
 * - publishedAt (normalized UTC ISO-8601 timestamp)
 * - sourceUpdatedAt (optional UTC ISO-8601 feed updated timestamp)
 *
 * Raw Blogger HTML, article bodies, summaries, extra images, scripts, and embeds
 * are NEVER returned, stored, or logged.
 */

export interface ParsedBloggerFeedEntry {
  bloggerPostId: string;
  title: string;
  thumbnailUrl: string | null;
  originalUrl: string;
  publishedAt: string;
  sourceUpdatedAt: string | null;
}

export interface ParsedBloggerFeedResult {
  format: 'atom' | 'rss';
  entries: ParsedBloggerFeedEntry[];
  parseErrors: string[];
}

export interface FetchedBloggerFeedResult extends ParsedBloggerFeedResult {
  normalizedUrl: string;
  finalUrl: string;
  byteLength: number;
}

const MAX_FEED_BYTES = 5 * 1024 * 1024; // 5 MB safety limit
const FETCH_TIMEOUT_MS = 12_000;
const MAX_REDIRECTS = 3;
const MAX_TITLE_LENGTH = 300;
const MAX_ENTRIES_PER_SYNC = 150;

const BLOCKED_HOSTNAMES = new Set([
  'localhost',
  'localhost.localdomain',
  'ip6-localhost',
  'ip6-loopback',
  'broadcasthost',
  'metadata',
  'metadata.google.internal',
  'metadata.goog',
  'instance-data',
]);

const TRACKING_PIXEL_PATTERNS = [
  /feeds\.feedburner\.com\/~r\//i,
  /blogger\.com\/img\/b16-rounded\.gif/i,
  /\.googleusercontent\.com\/.*\/s1(-c)?\//i,
  /bp\.blogspot\.com\/.*\/s1(-c)?\//i,
];

function isPrivateOrReservedIpv4(ip: string): boolean {
  const parts = ip.split('.').map((part) => Number.parseInt(part, 10));
  if (parts.length !== 4 || parts.some((n) => Number.isNaN(n) || n < 0 || n > 255)) {
    return true;
  }
  const [a, b] = parts;

  if (a === 0) return true; // 0.0.0.0/8 "this network"
  if (a === 10) return true; // 10.0.0.0/8 private
  if (a === 100 && b >= 64 && b <= 127) return true; // 100.64.0.0/10 carrier-grade NAT
  if (a === 127) return true; // 127.0.0.0/8 loopback
  if (a === 169 && b === 254) return true; // 169.254.0.0/16 link-local / cloud metadata
  if (a === 172 && b >= 16 && b <= 31) return true; // 172.16.0.0/12 private
  if (a === 192 && b === 0 && (parts[2] === 0 || parts[2] === 2)) return true; // IETF protocol / TEST-NET-1
  if (a === 192 && b === 168) return true; // 192.168.0.0/16 private
  if (a === 198 && (b === 18 || b === 19)) return true; // benchmarking
  if (a === 198 && b === 51 && parts[2] === 100) return true; // TEST-NET-2
  if (a === 203 && b === 0 && parts[2] === 113) return true; // TEST-NET-3
  if (a >= 224) return true; // multicast & reserved
  return false;
}

function isPrivateOrReservedIpv6(rawIp: string): boolean {
  const ip = rawIp.toLowerCase().split('%')[0];
  if (ip === '::' || ip === '::1') return true;

  // Handle IPv4-mapped IPv6 addresses such as ::ffff:127.0.0.1
  if (ip.startsWith('::ffff:')) {
    const mapped = ip.slice(7);
    if (net.isIPv4(mapped)) {
      return isPrivateOrReservedIpv4(mapped);
    }
    const hexMatch = mapped.match(/^([0-9a-f]{1,4}):([0-9a-f]{1,4})$/);
    if (hexMatch) {
      const hi = Number.parseInt(hexMatch[1], 16);
      const lo = Number.parseInt(hexMatch[2], 16);
      const ipv4 = `${(hi >> 8) & 255}.${hi & 255}.${(lo >> 8) & 255}.${lo & 255}`;
      return isPrivateOrReservedIpv4(ipv4);
    }
    return true;
  }

  const firstHextet = Number.parseInt(ip.split(':')[0] || '0', 16);
  if (Number.isNaN(firstHextet)) return true;

  if ((firstHextet & 0xfe00) === 0xfc00) return true; // fc00::/7 unique local
  if ((firstHextet & 0xffc0) === 0xfe80) return true; // fe80::/10 link-local
  if ((firstHextet & 0xff00) === 0xff00) return true; // ff00::/8 multicast
  if (firstHextet === 0x0100) return true; // discard prefix
  if (firstHextet === 0x2001 && ip.startsWith('2001:db8:')) return true; // documentation
  return false;
}

export function isNonPublicIp(ip: string): boolean {
  const cleaned = ip.replace(/^\[|\]$/g, '').trim();
  const version = net.isIP(cleaned);
  if (version === 4) return isPrivateOrReservedIpv4(cleaned);
  if (version === 6) return isPrivateOrReservedIpv6(cleaned);
  return true;
}

/**
 * Synchronous structural URL validation for external Blogger feeds, post links, and images.
 */
export function validatePublicHttpUrl(
  rawUrl: string,
  options?: { allowNonStandardPorts?: boolean }
): { valid: true; url: URL } | { valid: false; error: string } {
  if (!rawUrl || typeof rawUrl !== 'string') {
    return { valid: false, error: 'URL is required' };
  }

  const trimmed = rawUrl.trim();
  if (!trimmed || trimmed.length > 2048) {
    return { valid: false, error: 'URL must be between 1 and 2048 characters' };
  }

  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return { valid: false, error: 'Please provide a valid HTTP or HTTPS URL' };
  }

  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    return { valid: false, error: 'Only HTTP and HTTPS URLs are allowed' };
  }

  if (parsed.username || parsed.password) {
    return { valid: false, error: 'URLs with embedded credentials are not allowed' };
  }

  if (!options?.allowNonStandardPorts && parsed.port && parsed.port !== '80' && parsed.port !== '443') {
    return { valid: false, error: 'Only standard web ports (80 and 443) are allowed' };
  }

  const host = parsed.hostname.toLowerCase().replace(/\.$/, '');
  const unbracketedHost = host.replace(/^\[|\]$/g, '');

  if (
    !unbracketedHost ||
    BLOCKED_HOSTNAMES.has(unbracketedHost) ||
    unbracketedHost.endsWith('.localhost') ||
    unbracketedHost.endsWith('.local') ||
    unbracketedHost.endsWith('.internal') ||
    unbracketedHost.endsWith('.localdomain')
  ) {
    return { valid: false, error: 'Local and internal network hostnames are not allowed' };
  }

  if (net.isIP(unbracketedHost) !== 0) {
    if (isNonPublicIp(unbracketedHost)) {
      return { valid: false, error: 'Private, loopback, and reserved IP addresses are not allowed' };
    }
  } else if (!unbracketedHost.includes('.')) {
    return { valid: false, error: 'URL must use a fully qualified public domain name' };
  }

  parsed.hash = '';
  return { valid: true, url: parsed };
}

/**
 * Resolves DNS for a target hostname and rejects any domain resolving to non-public IPs.
 */
async function assertHostnameResolvesPublicly(hostname: string): Promise<void> {
  const unbracketed = hostname.replace(/^\[|\]$/g, '').toLowerCase();

  if (net.isIP(unbracketed) !== 0) {
    if (isNonPublicIp(unbracketed)) {
      throw new Error('Target address resolves to a restricted network range');
    }
    return;
  }

  let addresses: Array<{ address: string; family: number }>;
  try {
    addresses = await dns.lookup(unbracketed, { all: true, verbatim: true });
  } catch {
    throw new Error(`Could not resolve hostname "${unbracketed}". Verify the Blogger Feed URL.`);
  }

  if (!addresses || addresses.length === 0) {
    throw new Error(`Hostname "${unbracketed}" returned no DNS records.`);
  }

  for (const record of addresses) {
    if (isNonPublicIp(record.address)) {
      throw new Error('Target hostname resolves to a restricted private or local network address');
    }
  }
}

/**
 * Reads a Fetch Response body up to maxBytes to guard against oversized payloads.
 */
async function readResponseTextWithLimit(res: Response, maxBytes: number): Promise<{ text: string; byteLength: number }> {
  const declaredLen = res.headers.get('content-length');
  if (declaredLen) {
    const parsedLen = Number.parseInt(declaredLen, 10);
    if (!Number.isNaN(parsedLen) && parsedLen > maxBytes) {
      throw new Error(`Feed response exceeds maximum supported size (${Math.round(maxBytes / (1024 * 1024))} MB)`);
    }
  }

  if (!res.body) {
    const text = await res.text();
    const byteLength = Buffer.byteLength(text, 'utf8');
    if (byteLength > maxBytes) {
      throw new Error(`Feed response exceeds maximum supported size (${Math.round(maxBytes / (1024 * 1024))} MB)`);
    }
    return { text, byteLength };
  }

  const reader = res.body.getReader();
  const chunks: Uint8Array[] = [];
  let totalBytes = 0;

  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if (value) {
        totalBytes += value.byteLength;
        if (totalBytes > maxBytes) {
          await reader.cancel().catch(() => {});
          throw new Error(`Feed response exceeds maximum supported size (${Math.round(maxBytes / (1024 * 1024))} MB)`);
        }
        chunks.push(value);
      }
    }
  } finally {
    reader.releaseLock();
  }

  const merged = Buffer.concat(chunks.map((c) => Buffer.from(c)));
  return { text: merged.toString('utf8'), byteLength: totalBytes };
}

/**
 * Decodes XML/HTML character entities into plain Unicode text.
 */
export function decodeXmlEntities(input: string): string {
  if (!input) return '';

  const named: Record<string, string> = {
    amp: '&',
    lt: '<',
    gt: '>',
    quot: '"',
    apos: "'",
    nbsp: ' ',
    ndash: '–',
    mdash: '—',
    hellip: '…',
    lsquo: '‘',
    rsquo: '’',
    ldquo: '“',
    rdquo: '”',
    copy: '©',
    reg: '®',
    trade: '™',
    bull: '•',
    middot: '·',
  };

  return input.replace(/&(#x[0-9a-fA-F]+|#[0-9]+|[a-zA-Z]+);/g, (match, entity: string) => {
    if (entity.startsWith('#x') || entity.startsWith('#X')) {
      const code = Number.parseInt(entity.slice(2), 16);
      if (code >= 0x20 && code <= 0x10ffff && !(code >= 0xd800 && code <= 0xdfff)) {
        return String.fromCodePoint(code);
      }
      return '';
    }
    if (entity.startsWith('#')) {
      const code = Number.parseInt(entity.slice(1), 10);
      if (code >= 0x20 && code <= 0x10ffff && !(code >= 0xd800 && code <= 0xdfff)) {
        return String.fromCodePoint(code);
      }
      return '';
    }
    const lower = entity.toLowerCase();
    return Object.prototype.hasOwnProperty.call(named, lower) ? named[lower] : match;
  });
}

function unwrapCdata(raw: string): string {
  return raw.replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1');
}

/**
 * Strips every HTML/XML tag and normalizes plain-text output (used strictly for titles/IDs).
 */
export function stripHtmlToPlainText(raw: string, maxLength = MAX_TITLE_LENGTH): string {
  if (!raw) return '';
  let text = unwrapCdata(raw);

  // Decode twice at most to neutralize double-encoded tags in RSS/Atom title fields
  text = decodeXmlEntities(text);
  let previous = '';
  let passes = 0;
  while (text !== previous && passes < 4) {
    previous = text;
    text = text
      .replace(/<script\b[\s\S]*?<\/script>/gi, ' ')
      .replace(/<style\b[\s\S]*?<\/style>/gi, ' ')
      .replace(/<[^>]*>/g, ' ');
    passes += 1;
  }

  text = decodeXmlEntities(text)
    .replace(/[<>]/g, '')
    .replace(/[\u0000-\u001F\u007F]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();

  if (text.length > maxLength) {
    return text.slice(0, maxLength).trim();
  }
  return text;
}

/**
 * Parses XML element attributes into a lowercase key-value map.
 */
function parseXmlAttributes(attrString: string): Record<string, string> {
  const attrs: Record<string, string> = {};
  const attrRegex = /([a-zA-Z_][\w:.-]*)\s*=\s*(?:"([^"]*)"|'([^']*)')/g;
  let match: RegExpExecArray | null;
  while ((match = attrRegex.exec(attrString)) !== null) {
    const key = match[1].toLowerCase();
    const val = decodeXmlEntities(match[2] ?? match[3] ?? '').trim();
    attrs[key] = val;
  }
  return attrs;
}

function extractFirstTagInner(block: string, tagName: string): string {
  const escaped = tagName.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const regex = new RegExp(`<${escaped}(?:\\s[^>]*)?>([\\s\\S]*?)<\\/${escaped}>`, 'i');
  const match = regex.exec(block);
  return match ? match[1] : '';
}

function normalizeAndUpgradeThumbnail(rawCandidate?: string | null): string | null {
  if (!rawCandidate || typeof rawCandidate !== 'string') return null;

  let candidate = decodeXmlEntities(rawCandidate).trim();
  if (!candidate) return null;

  if (candidate.startsWith('//')) {
    candidate = `https:${candidate}`;
  }

  const checked = validatePublicHttpUrl(candidate);
  if (!checked.valid) return null;

  const url = checked.url;
  const full = url.toString();

  if (TRACKING_PIXEL_PATTERNS.some((pattern) => pattern.test(full))) {
    return null;
  }

  const host = url.hostname.toLowerCase();
  const isGoogleBloggerCdn =
    host === 'blogger.googleusercontent.com' ||
    host.endsWith('.googleusercontent.com') ||
    host.endsWith('.bp.blogspot.com');

  if (isGoogleBloggerCdn) {
    url.protocol = 'https:';
    // Blogger default RSS/Atom media:thumbnail emits low-res s72-c or w72-h72-p-k-no-nu
    url.pathname = url.pathname
      .replace(/\/s\d+(?:-[a-z0-9]+)*(?=\/[^/]+$)/i, '/s1200')
      .replace(/\/w\d+-h\d+(?:-[a-z0-9]+)*(?=\/[^/]+$)/i, '/s1200')
      .replace(/=s\d+(?:-[a-z0-9]+)*$/i, '=s1200')
      .replace(/=w\d+-h\d+(?:-[a-z0-9]+)*$/i, '=s1200');
  }

  return url.toString();
}

/**
 * Extracts at most ONE thumbnail image URL from a feed item/entry.
 * Raw body markup is scanned strictly in memory ONLY when no structured media element
 * is present, and the markup itself is immediately discarded.
 */
function extractSingleMainThumbnail(entryXml: string): string | null {
  // 1. <media:thumbnail url="..." />
  const mediaThumbRegex = /<media:thumbnail\b([^>]*?)\/?>/gi;
  let match: RegExpExecArray | null;
  while ((match = mediaThumbRegex.exec(entryXml)) !== null) {
    const attrs = parseXmlAttributes(match[1]);
    const normalized = normalizeAndUpgradeThumbnail(attrs.url);
    if (normalized) return normalized;
  }

  // 2. <media:content url="..." medium="image" ... />
  const mediaContentRegex = /<media:content\b([^>]*?)\/?>/gi;
  while ((match = mediaContentRegex.exec(entryXml)) !== null) {
    const attrs = parseXmlAttributes(match[1]);
    const isImage =
      attrs.medium?.toLowerCase() === 'image' ||
      attrs.type?.toLowerCase().startsWith('image/') ||
      /\.(?:jpe?g|png|webp|gif|avif)(?:$|\?)/i.test(attrs.url || '');
    if (isImage) {
      const normalized = normalizeAndUpgradeThumbnail(attrs.url);
      if (normalized) return normalized;
    }
  }

  // 3. <enclosure url="..." type="image/..." />
  const enclosureRegex = /<enclosure\b([^>]*?)\/?>/gi;
  while ((match = enclosureRegex.exec(entryXml)) !== null) {
    const attrs = parseXmlAttributes(match[1]);
    if (attrs.type?.toLowerCase().startsWith('image/')) {
      const normalized = normalizeAndUpgradeThumbnail(attrs.url);
      if (normalized) return normalized;
    }
  }

  // 4. <itunes:image href="..." />
  const itunesImageRegex = /<itunes:image\b([^>]*?)\/?>/gi;
  while ((match = itunesImageRegex.exec(entryXml)) !== null) {
    const attrs = parseXmlAttributes(match[1]);
    const normalized = normalizeAndUpgradeThumbnail(attrs.href || attrs.url);
    if (normalized) return normalized;
  }

  // 5. Fallback: locate ONLY the first <img> URL attribute inside transient encoded content
  //    (HTML body is never retained, returned, or persisted).
  const transientTagNames = ['content:encoded', 'content', 'summary', 'description'];
  for (const tag of transientTagNames) {
    const rawBlock = extractFirstTagInner(entryXml, tag);
    if (!rawBlock) continue;
    const decodedSnippet = decodeXmlEntities(unwrapCdata(rawBlock));
    const imgRegex = /<img\b[^>]*?\b(?:src|data-src)\s*=\s*(?:"([^"]+)"|'([^']+)')/i;
    const imgMatch = imgRegex.exec(decodedSnippet);
    if (imgMatch) {
      const normalized = normalizeAndUpgradeThumbnail(imgMatch[1] || imgMatch[2]);
      if (normalized) return normalized;
    }
  }

  return null;
}

function extractAtomAlternateUrl(entryXml: string): string | null {
  const linkRegex = /<link\b([^>]*?)(?:\/>|><\/link>)/gi;
  let match: RegExpExecArray | null;
  let fallbackAlternate: string | null = null;
  let fallbackAny: string | null = null;

  while ((match = linkRegex.exec(entryXml)) !== null) {
    const attrs = parseXmlAttributes(match[1]);
    const href = attrs.href;
    if (!href) continue;

    const checked = validatePublicHttpUrl(href);
    if (!checked.valid) continue;

    const rel = (attrs.rel || 'alternate').toLowerCase();
    const type = (attrs.type || '').toLowerCase();

    if (rel === 'alternate' && type.includes('text/html')) {
      return checked.url.toString();
    }
    if (rel === 'alternate' && !fallbackAlternate) {
      fallbackAlternate = checked.url.toString();
    }
    if (!fallbackAny && rel !== 'self' && rel !== 'edit' && rel !== 'replies' && rel !== 'hub') {
      fallbackAny = checked.url.toString();
    }
  }

  return fallbackAlternate || fallbackAny;
}

function parseIsoTimestamp(raw?: string | null): string | null {
  if (!raw) return null;
  const cleaned = stripHtmlToPlainText(raw, 100);
  if (!cleaned) return null;
  const ms = Date.parse(cleaned);
  if (Number.isNaN(ms)) return null;
  return new Date(ms).toISOString();
}

/**
 * Parses a Blogger Atom 1.0 or RSS 2.0 XML payload strictly into metadata-only records.
 */
export function parseBloggerFeedXml(xmlText: string): ParsedBloggerFeedResult {
  if (!xmlText || typeof xmlText !== 'string') {
    throw new Error('Feed response was empty');
  }

  const trimmed = xmlText.trim();
  if (!trimmed) {
    throw new Error('Feed response was empty');
  }

  // Reject XML entity declarations to eliminate entity-expansion payloads
  if (/<!ENTITY\b/i.test(trimmed)) {
    throw new Error('Feed XML contains unsupported entity declarations and was rejected');
  }

  const isAtom = /<feed(?:\s|>)/i.test(trimmed);
  const isRss = !isAtom && (/<rss(?:\s|>)/i.test(trimmed) || /<channel(?:\s|>)/i.test(trimmed));

  if (!isAtom && !isRss) {
    throw new Error(
      'The URL did not return a valid RSS or Atom feed. For Blogger, use https://yourblog.blogspot.com/feeds/posts/default'
    );
  }

  const entries: ParsedBloggerFeedEntry[] = [];
  const parseErrors: string[] = [];
  const seenIds = new Set<string>();

  if (isAtom) {
    const entryRegex = /<entry(?:\s[^>]*)?>([\s\S]*?)<\/entry>/gi;
    let match: RegExpExecArray | null;
    let index = 0;

    while ((match = entryRegex.exec(trimmed)) !== null && entries.length < MAX_ENTRIES_PER_SYNC) {
      index += 1;
      const entryXml = match[1];

      const originalUrl = extractAtomAlternateUrl(entryXml);
      const rawId = stripHtmlToPlainText(extractFirstTagInner(entryXml, 'id'), 500);
      const bloggerPostId = rawId || originalUrl || '';
      const title = stripHtmlToPlainText(extractFirstTagInner(entryXml, 'title'), MAX_TITLE_LENGTH);
      const publishedAt =
        parseIsoTimestamp(extractFirstTagInner(entryXml, 'published')) ||
        parseIsoTimestamp(extractFirstTagInner(entryXml, 'updated')) ||
        new Date().toISOString();
      const sourceUpdatedAt = parseIsoTimestamp(extractFirstTagInner(entryXml, 'updated'));
      const thumbnailUrl = extractSingleMainThumbnail(entryXml);

      if (!bloggerPostId) {
        parseErrors.push(`Atom entry #${index}: missing post ID and permalink`);
        continue;
      }
      if (!originalUrl) {
        parseErrors.push(`Atom entry "${title || bloggerPostId}": missing valid HTTP/HTTPS permalink`);
        continue;
      }
      if (!title) {
        parseErrors.push(`Atom entry "${bloggerPostId}": missing post title`);
        continue;
      }
      if (seenIds.has(bloggerPostId)) {
        continue;
      }

      seenIds.add(bloggerPostId);
      entries.push({
        bloggerPostId,
        title,
        thumbnailUrl,
        originalUrl,
        publishedAt,
        sourceUpdatedAt,
      });
    }

    return { format: 'atom', entries, parseErrors };
  }

  // RSS 2.0
  const itemRegex = /<item(?:\s[^>]*)?>([\s\S]*?)<\/item>/gi;
  let match: RegExpExecArray | null;
  let index = 0;

  while ((match = itemRegex.exec(trimmed)) !== null && entries.length < MAX_ENTRIES_PER_SYNC) {
    index += 1;
    const itemXml = match[1];

    const rawLink = decodeXmlEntities(unwrapCdata(extractFirstTagInner(itemXml, 'link'))).trim();
    const linkCheck = validatePublicHttpUrl(rawLink);
    const originalUrl = linkCheck.valid ? linkCheck.url.toString() : null;
    const rawGuid = stripHtmlToPlainText(extractFirstTagInner(itemXml, 'guid'), 500);
    const bloggerPostId = rawGuid || originalUrl || '';
    const title = stripHtmlToPlainText(extractFirstTagInner(itemXml, 'title'), MAX_TITLE_LENGTH);
    const publishedAt =
      parseIsoTimestamp(extractFirstTagInner(itemXml, 'pubDate')) ||
      parseIsoTimestamp(extractFirstTagInner(itemXml, 'dc:date')) ||
      parseIsoTimestamp(extractFirstTagInner(itemXml, 'atom:updated')) ||
      new Date().toISOString();
    const sourceUpdatedAt = parseIsoTimestamp(extractFirstTagInner(itemXml, 'atom:updated'));
    const thumbnailUrl = extractSingleMainThumbnail(itemXml);

    if (!bloggerPostId) {
      parseErrors.push(`RSS item #${index}: missing guid and link`);
      continue;
    }
    if (!originalUrl) {
      parseErrors.push(`RSS item "${title || bloggerPostId}": missing valid HTTP/HTTPS link`);
      continue;
    }
    if (!title) {
      parseErrors.push(`RSS item "${bloggerPostId}": missing post title`);
      continue;
    }
    if (seenIds.has(bloggerPostId)) {
      continue;
    }

    seenIds.add(bloggerPostId);
    entries.push({
      bloggerPostId,
      title,
      thumbnailUrl,
      originalUrl,
      publishedAt,
      sourceUpdatedAt,
    });
  }

  return { format: 'rss', entries, parseErrors };
}

/**
 * Fetches and parses an external Blogger RSS/Atom feed with strict host validation,
 * DNS resolution guards on every redirect hop, timeout enforcement, and payload byte caps.
 */
export async function fetchBloggerFeed(rawFeedUrl: string): Promise<FetchedBloggerFeedResult> {
  const initialCheck = validatePublicHttpUrl(rawFeedUrl);
  if (!initialCheck.valid) {
    throw new Error(initialCheck.error);
  }

  let currentUrl = initialCheck.url;
  const normalizedUrl = currentUrl.toString();

  for (let redirectCount = 0; redirectCount <= MAX_REDIRECTS; redirectCount++) {
    await assertHostnameResolvesPublicly(currentUrl.hostname);

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), FETCH_TIMEOUT_MS);

    let res: Response;
    try {
      res = await fetch(currentUrl.toString(), {
        method: 'GET',
        redirect: 'manual',
        cache: 'no-store',
        signal: controller.signal,
        headers: {
          Accept: 'application/atom+xml, application/rss+xml, application/xml, text/xml;q=0.9',
          'User-Agent': 'ViralLinkHub-BloggerAutoPublisher/1.0 (+https://nextjs.org)',
        },
      });
    } catch (err: any) {
      clearTimeout(timer);
      if (err?.name === 'AbortError') {
        throw new Error(`Feed request timed out after ${FETCH_TIMEOUT_MS / 1000} seconds`);
      }
      throw new Error(`Unable to fetch Blogger feed: ${err?.message || 'network failure'}`);
    }

    // Handle 3xx redirects explicitly so every hop is checked against public IP rules
    if (res.status >= 300 && res.status < 400) {
      clearTimeout(timer);
      const location = res.headers.get('location');
      if (!location) {
        throw new Error(`Feed returned redirect status ${res.status} without a Location header`);
      }
      if (redirectCount === MAX_REDIRECTS) {
        throw new Error('Feed URL exceeded the maximum number of redirects');
      }

      let resolvedNext: string;
      try {
        resolvedNext = new URL(location, currentUrl).toString();
      } catch {
        throw new Error('Feed returned an invalid redirect URL');
      }

      const nextCheck = validatePublicHttpUrl(resolvedNext);
      if (!nextCheck.valid) {
        throw new Error(`Blocked unsafe redirect target: ${nextCheck.error}`);
      }
      currentUrl = nextCheck.url;
      continue;
    }

    if (!res.ok) {
      clearTimeout(timer);
      throw new Error(`Feed server responded with HTTP ${res.status} (${res.statusText || 'Error'})`);
    }

    try {
      const { text, byteLength } = await readResponseTextWithLimit(res, MAX_FEED_BYTES);
      clearTimeout(timer);
      const parsed = parseBloggerFeedXml(text);
      return {
        normalizedUrl,
        finalUrl: currentUrl.toString(),
        byteLength,
        ...parsed,
      };
    } catch (err) {
      clearTimeout(timer);
      throw err;
    }
  }

  throw new Error('Feed fetch failed after following redirects');
}

/**
 * Generates a deterministic short suffix from a Blogger Post ID for fallback/collision slugs.
 */
export function buildBloggerIdSuffix(bloggerPostId: string): string {
  const postNumMatch = bloggerPostId.match(/post-(\d+)/i);
  if (postNumMatch?.[1]) {
    return postNumMatch[1].slice(-8);
  }
  return crypto.createHash('sha256').update(bloggerPostId).digest('hex').slice(0, 8);
}

/**
 * Builds a clean, URL-safe base slug from a post title (with safe fallback for non-Latin titles).
 */
export function generateBaseSlug(title: string, bloggerPostId: string): string {
  const normalized = title
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 76)
    .replace(/-+$/g, '');

  if (normalized.length >= 2) {
    return normalized;
  }

  return `post-${buildBloggerIdSuffix(bloggerPostId)}`;
}

/**
 * Guarantees a slug does not collide with any existing slug in the provided set.
 */
export function allocateUniqueSlug(
  title: string,
  bloggerPostId: string,
  usedSlugs: Set<string>
): string {
  const base = generateBaseSlug(title, bloggerPostId);
  if (!usedSlugs.has(base)) {
    usedSlugs.add(base);
    return base;
  }

  for (let counter = 2; counter <= 100; counter++) {
    const candidate = `${base}-${counter}`;
    if (!usedSlugs.has(candidate)) {
      usedSlugs.add(candidate);
      return candidate;
    }
  }

  const fallback = `${base}-${buildBloggerIdSuffix(bloggerPostId)}`;
  usedSlugs.add(fallback);
  return fallback;
}
