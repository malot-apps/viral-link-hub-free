'use client';

import React, { useState, useEffect, useCallback, useMemo, useRef } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import {
  ArrowLeft,
  Calendar,
  Eye,
  Newspaper,
  Lock,
  CheckCircle2,
  ExternalLink,
  Share2,
  Copy,
  Check,
  Send,
  Sparkles,
  Play,
  Loader2,
  ShieldCheck,
  AlertCircle,
  Cloud,
} from 'lucide-react';
import {
  IBloggerPost,
  ISettings,
  ITelegramUser,
  IUserProfile,
  IVideo,
  UnifiedCatalogItem,
} from '@/lib/types';
import {
  buildTemplatePostDescription,
  formatBloggerDate,
  isSafeExternalHttpUrl,
} from '@/lib/blogger-utils';
import { isTelegramWebApp, showMonetagRewardedInterstitial, trackAdTelemetry } from '@/lib/ad-manager';
import { AD_NETWORKS } from '@/lib/ad-constants';
import Navbar from '@/components/Navbar';
import AnnouncementBanner from '@/components/AnnouncementBanner';
import MaintenanceScreen from '@/components/MaintenanceScreen';
import MobileBottomNav from '@/components/MobileBottomNav';
import PremiumRewardModal from '@/components/PremiumRewardModal';
import ShareModal from '@/components/ShareModal';
import TelegramUserSelector from '@/components/TelegramUserSelector';
import TelegramJoinCards from '@/components/TelegramJoinCards';
import UnlockModal from '@/components/UnlockModal';
import UnifiedCatalogGrid from '@/components/UnifiedCatalogGrid';
import BloggerPostImage from '@/components/BloggerPostImage';
import GlobalAdManager from '@/components/ads/GlobalAdManager';
import AdsterraNativeBanner from '@/components/ads/AdsterraNativeBanner';
import AdsterraBanner728x90 from '@/components/ads/AdsterraBanner728x90';

interface BloggerPostDetailClientProps {
  post: IBloggerPost;
  initialSettings: ISettings;
  relatedPosts: IBloggerPost[];
  featuredVideos: IVideo[];
}

/**
 * Custom Blogger Post Details Page Client Template.
 *
 * Strictly renders ONLY metadata imported from the feed (title, main thumbnail,
 * publish date, and reference link after template flow) wrapped in the website's
 * own native design system, template description, monetization placements,
 * Telegram community cards, header, and footer.
 */
export default function BloggerPostDetailClient({
  post,
  initialSettings,
  relatedPosts,
  featuredVideos,
}: BloggerPostDetailClientProps) {
  const router = useRouter();
  const [settings, setSettings] = useState<ISettings>(initialSettings);
  const [viewsCount, setViewsCount] = useState<number>(post.viewsCount);
  const viewRecordedRef = useRef(false);

  const [telegramUser, setTelegramUser] = useState<ITelegramUser>({
    id: 108492041,
    first_name: 'Alex',
    last_name: 'Vance',
    username: 'alex_cyber',
    language_code: 'en',
    is_premium: true,
  });
  const [userProfile, setUserProfile] = useState<IUserProfile | null>(null);
  const [liveUsersCount, setLiveUsersCount] = useState<number>(1);
  const [isTelegram, setIsTelegram] = useState<boolean>(false);
  const [rawInitData, setRawInitData] = useState<string>('');
  const [maintenanceBypassed, setMaintenanceBypassed] = useState(false);

  // Modals (reused directly from the site shell)
  const [isUserModalOpen, setIsUserModalOpen] = useState(false);
  const [isPremiumModalOpen, setIsPremiumModalOpen] = useState(false);
  const [selectedVideo, setSelectedVideo] = useState<IVideo | null>(null);
  const [isUnlockModalOpen, setIsUnlockModalOpen] = useState(false);
  const [shareTargetVideo, setShareTargetVideo] = useState<IVideo | null>(null);
  const [isVideoShareModalOpen, setIsVideoShareModalOpen] = useState(false);
  const [mobileActiveTab, setMobileActiveTab] = useState<string>('home');
  const [videosState, setVideosState] = useState<IVideo[]>(featuredVideos);

  // Post template unlock / sponsor action state (driven purely by dynamic site settings)
  const isPremiumUser = Boolean(userProfile?.isPremiumActive);
  const configuredSponsorLink = useMemo(() => {
    const candidates = [
      settings.adsterraSmartlinkUrl,
      settings.primaryDirectLink,
      settings.globalAdLink,
    ];
    for (const candidate of candidates) {
      if (isSafeExternalHttpUrl(candidate)) {
        return candidate!.trim();
      }
    }
    return '';
  }, [settings.adsterraSmartlinkUrl, settings.primaryDirectLink, settings.globalAdLink]);

  const hasActiveAdFlow = Boolean(
    (isTelegram && settings.monetagEnabled && settings.monetagZoneId) || configuredSponsorLink
  );
  const configuredAdsRequired = Math.max(0, Number(settings.defaultAdsRequired ?? 0));
  const requiredAds =
    isPremiumUser || !hasActiveAdFlow || !(settings.adPlacements?.unlockAction ?? true)
      ? 0
      : configuredAdsRequired;

  const [completedSteps, setCompletedSteps] = useState<number>(0);
  const isUnlocked = requiredAds === 0 || completedSteps >= requiredAds;
  const [isPlayingMonetagAd, setIsPlayingMonetagAd] = useState(false);
  const [isVerifyingSponsor, setIsVerifyingSponsor] = useState(false);
  const [verifyCountdown, setVerifyCountdown] = useState(5);
  const [activeSessionId, setActiveSessionId] = useState<string | null>(null);
  const [actionError, setActionError] = useState('');
  const [copiedLink, setCopiedLink] = useState(false);

  const safeReferenceUrl = isSafeExternalHttpUrl(post.originalUrl) ? post.originalUrl : '';
  const safeTelegramUrl = isSafeExternalHttpUrl(settings.telegramChannelUrl)
    ? settings.telegramChannelUrl!
    : '';
  const templateDescription = buildTemplatePostDescription(settings.appName);

  // Initialize Telegram WebApp state
  useEffect(() => {
    setIsTelegram(isTelegramWebApp());
    const timer = setTimeout(() => {
      if (typeof window !== 'undefined' && window.Telegram?.WebApp) {
        const tg = window.Telegram.WebApp;
        tg.ready();
        tg.expand();
        if (tg.initData) setRawInitData(tg.initData);
        if (tg.initDataUnsafe?.user) setTelegramUser(tg.initDataUnsafe.user);
      }
    }, 0);
    return () => clearTimeout(timer);
  }, []);

  // Record a view once on visit
  useEffect(() => {
    if (viewRecordedRef.current) return;
    viewRecordedRef.current = true;
    fetch(`/api/v1/posts/${encodeURIComponent(post.slug)}/view`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
    })
      .then((res) => res.json())
      .then((json) => {
        if (json.success && typeof json.viewsCount === 'number') {
          setViewsCount(json.viewsCount);
        }
      })
      .catch(() => {});
  }, [post.slug]);

  // Refresh dynamic site config
  useEffect(() => {
    fetch('/api/v1/app-config', { cache: 'no-store' })
      .then((res) => res.json())
      .then((json) => {
        if (json.success && json.data) {
          setSettings(json.data);
        }
      })
      .catch(() => {});
  }, []);

  const sendPing = useCallback(async () => {
    try {
      const res = await fetch('/api/v1/analytics/ping', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'x-telegram-init-data': JSON.stringify(telegramUser),
        },
        body: JSON.stringify({ userId: telegramUser.id }),
      });
      const data = await res.json();
      if (data.success && typeof data.activeUsers === 'number') {
        setLiveUsersCount(data.activeUsers);
      }
    } catch {
      // non-fatal
    }
  }, [telegramUser]);

  const syncUser = useCallback(async () => {
    try {
      const initPayload =
        typeof window !== 'undefined' && window.Telegram?.WebApp?.initData
          ? window.Telegram.WebApp.initData
          : JSON.stringify(telegramUser);

      const res = await fetch('/api/v1/user/sync', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'x-telegram-init-data': initPayload,
        },
        body: JSON.stringify({ initData: initPayload, startParam: '' }),
      });
      const data = await res.json();
      if (data.success && data.data) {
        setUserProfile(data.data);
      }
    } catch {
      // non-fatal
    }
  }, [telegramUser]);

  useEffect(() => {
    sendPing();
    syncUser();
    const interval = setInterval(sendPing, 30000);
    return () => clearInterval(interval);
  }, [sendPing, syncUser]);

  const finalizeStepWithServer = useCallback(
    async (sessionId: string) => {
      try {
        const res = await fetch('/api/v1/ads/claim-reward', {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'x-telegram-init-data': JSON.stringify(telegramUser),
          },
          body: JSON.stringify({
            userId: telegramUser.id,
            videoId: `post:${post.id}`,
            sessionId,
          }),
        });
        const data = await res.json();
        if (!res.ok || !data.success) {
          setActionError(data.error || 'Verification did not complete. Please try again.');
          return;
        }
        setActionError('');
        setCompletedSteps((prev) => prev + 1);
        syncUser();
      } catch {
        setActionError('Network error while verifying sponsor step. Please retry.');
      }
    },
    [post.id, syncUser, telegramUser]
  );

  // Countdown for Web sponsor verification
  useEffect(() => {
    if (!isVerifyingSponsor) return;
    if (verifyCountdown > 0) {
      const timer = setTimeout(() => setVerifyCountdown((c) => c - 1), 1000);
      return () => clearTimeout(timer);
    }
    const done = async () => {
      if (activeSessionId) {
        await finalizeStepWithServer(activeSessionId);
      }
      setIsVerifyingSponsor(false);
      setActiveSessionId(null);
    };
    done();
  }, [activeSessionId, finalizeStepWithServer, isVerifyingSponsor, verifyCountdown]);

  const handleStartSponsorStep = async () => {
    if (isUnlocked || isPlayingMonetagAd || isVerifyingSponsor) return;
    setActionError('');

    const useMonetag = Boolean(
      isTelegram &&
        settings.monetagEnabled &&
        settings.monetagZoneId &&
        (settings.adPlacements?.monetagRewarded ?? true)
    );

    if (useMonetag) {
      setIsPlayingMonetagAd(true);
      try {
        const startRes = await fetch('/api/v1/ads/start', {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'x-telegram-init-data': JSON.stringify(telegramUser),
          },
          body: JSON.stringify({
            userId: telegramUser.id,
            videoId: `post:${post.id}`,
            placement: 'post_details_unlock',
            network: 'monetag',
          }),
        });
        const startData = await startRes.json();
        if (!startRes.ok || !startData.success) {
          setActionError(startData.error || 'Could not start rewarded ad.');
          return;
        }

        const result = await showMonetagRewardedInterstitial(settings.monetagZoneId);
        if (result.success) {
          await finalizeStepWithServer(startData.sessionId);
        } else {
          setActionError(result.error || 'Ad closed early. Watch to completion to unlock.');
        }
      } catch {
        setActionError('Unable to launch rewarded ad right now. Please try again.');
      } finally {
        setIsPlayingMonetagAd(false);
      }
      return;
    }

    if (!configuredSponsorLink) {
      setActionError('Sponsor link is not configured yet.');
      return;
    }

    // Open sponsor URL via explicit anchor navigation inside click handler
    const anchor = document.createElement('a');
    anchor.href = configuredSponsorLink;
    anchor.target = '_blank';
    anchor.rel = 'noopener noreferrer';
    document.body.appendChild(anchor);
    anchor.click();
    anchor.remove();

    trackAdTelemetry({
      event: 'ad_click',
      network: AD_NETWORKS.ADSTERRA,
      placement: 'post_details_unlock',
      userId: telegramUser.id,
    });

    try {
      const startRes = await fetch('/api/v1/ads/start', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'x-telegram-init-data': JSON.stringify(telegramUser),
        },
        body: JSON.stringify({
          userId: telegramUser.id,
          videoId: `post:${post.id}`,
          placement: 'post_details_unlock',
          network: 'adsterra',
        }),
      });
      const startData = await startRes.json();
      if (!startRes.ok || !startData.success) {
        setActionError(startData.error || 'Please wait before starting another sponsor step.');
        return;
      }

      setActiveSessionId(startData.sessionId);
      setVerifyCountdown(Math.max(4, Number(startData.minDurationSeconds) || 5));
      setIsVerifyingSponsor(true);
    } catch {
      setActionError('Network error starting sponsor verification. Please retry.');
    }
  };

  const getCurrentPostUrl = () => {
    if (typeof window === 'undefined') return `/posts/${encodeURIComponent(post.slug)}`;
    return `${window.location.origin}/posts/${encodeURIComponent(post.slug)}`;
  };

  const handleCopyPostUrl = () => {
    if (typeof navigator === 'undefined' || !navigator.clipboard) return;
    navigator.clipboard
      .writeText(getCurrentPostUrl())
      .then(() => {
        setCopiedLink(true);
        setTimeout(() => setCopiedLink(false), 2500);
        fetch('/api/v1/analytics/share', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            userId: telegramUser.id,
            contentId: `post:${post.id}`,
            source: 'post_copy_link',
          }),
        }).catch(() => {});
      })
      .catch(() => {});
  };

  const handleShareTelegram = () => {
    const shareUrl = `https://t.me/share/url?url=${encodeURIComponent(getCurrentPostUrl())}&text=${encodeURIComponent(post.title)}`;
    const tg = typeof window !== 'undefined' ? window.Telegram?.WebApp : undefined;
    if (tg && typeof tg.openTelegramLink === 'function') {
      tg.openTelegramLink(shareUrl);
    } else if (typeof document !== 'undefined') {
      const anchor = document.createElement('a');
      anchor.href = shareUrl;
      anchor.target = '_blank';
      anchor.rel = 'noopener noreferrer';
      document.body.appendChild(anchor);
      anchor.click();
      anchor.remove();
    }
    fetch('/api/v1/analytics/share', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        userId: telegramUser.id,
        contentId: `post:${post.id}`,
        source: 'post_telegram_share',
      }),
    }).catch(() => {});
  };

  const handleSelectCategory = (category: string) => {
    if (category === 'All') {
      router.push('/');
    } else {
      router.push(`/?category=${encodeURIComponent(category)}`);
    }
  };

  const discoveryItems: UnifiedCatalogItem[] = useMemo(() => {
    const mappedPosts: UnifiedCatalogItem[] = relatedPosts.map((item) => ({
      kind: 'post',
      id: item.id,
      sortTimestamp: Date.parse(item.publishedAt) || 0,
      post: item,
    }));
    const mappedVideos: UnifiedCatalogItem[] = videosState.slice(0, 6).map((video) => ({
      kind: 'video',
      id: video._id,
      sortTimestamp: Date.parse(video.createdAt) || 0,
      video,
    }));
    return [...mappedPosts, ...mappedVideos]
      .sort((a, b) => b.sortTimestamp - a.sortTimestamp)
      .slice(0, 10);
  }, [relatedPosts, videosState]);

  return (
    <div className="min-h-screen bg-[#090a0f] text-zinc-100 flex flex-col font-sans">
      {/* Centralized Global Ad Manager */}
      <GlobalAdManager
        settings={settings}
        userProfile={userProfile}
        telegramUserId={telegramUser.id}
      />

      {/* Dynamic Announcement Banner */}
      <AnnouncementBanner text={settings.announcementBannerText} />

      {/* Existing Website Header / Navbar */}
      <Navbar
        appName={settings.appName}
        activeCategory="Posts"
        onSelectCategory={handleSelectCategory}
        telegramUser={telegramUser}
        userProfile={userProfile}
        onOpenUserModal={() => setIsUserModalOpen(true)}
        onOpenPremium={() => setIsPremiumModalOpen(true)}
        isAdminLoggedIn={false}
        liveUsersCount={liveUsersCount}
      />

      {settings.maintenanceMode && !maintenanceBypassed ? (
        <MaintenanceScreen
          appName={settings.appName}
          onBypass={() => setMaintenanceBypassed(true)}
        />
      ) : (
        <main className="flex-1 pb-20">
          {/* Desktop Leaderboard Ad Slot */}
          <AdsterraBanner728x90
            placement="post_details_728x90"
            isTelegram={isTelegram}
            isPremium={userProfile?.isPremiumActive}
            enabled={
              (settings.adPlacements?.contentDetails ?? true) &&
              (settings.adPlacements?.banner728x90Desktop ?? true)
            }
            adKey={settings.adsterraBanner728x90Key}
            userId={telegramUser.id}
          />

          <div className="mx-auto max-w-6xl px-4 pt-6 sm:px-6 lg:px-8 space-y-6">
            {/* Breadcrumb Navigation */}
            <div className="flex flex-wrap items-center justify-between gap-3">
              <Link
                href="/"
                className="inline-flex items-center gap-2 rounded-lg border border-white/10 bg-zinc-900/80 px-3 py-1.5 text-xs font-semibold text-zinc-300 transition hover:border-white/20 hover:bg-zinc-800 hover:text-white"
              >
                <ArrowLeft className="h-3.5 w-3.5" />
                <span>Back to Catalog</span>
              </Link>

              <Link
                href="/?category=Posts"
                className="text-xs font-medium text-amber-400 hover:text-amber-300 transition-colors"
              >
                Browse All Posts
              </Link>
            </div>

            {/* Primary Website-Template Post Details Card */}
            <article className="overflow-hidden rounded-2xl border border-white/10 bg-[#0d0f18] shadow-2xl">
              <div className="grid grid-cols-1 lg:grid-cols-12">
                {/* Main Thumbnail Artwork */}
                <div className="relative aspect-[16/10] lg:aspect-auto lg:min-h-[420px] lg:col-span-6 overflow-hidden bg-zinc-950 border-b lg:border-b-0 lg:border-r border-white/10">
                  <BloggerPostImage
                    src={post.thumbnailUrl}
                    alt={post.title}
                    priority={true}
                    className="h-full w-full object-cover"
                  />
                  <div className="absolute inset-0 bg-gradient-to-t from-[#0d0f18]/90 via-transparent to-black/30 lg:bg-gradient-to-r lg:from-transparent lg:to-[#0d0f18]/40" />

                  <div className="absolute top-4 left-4 inline-flex items-center gap-1.5 rounded-md bg-amber-500 px-2.5 py-1 text-[11px] font-bold uppercase tracking-wider text-zinc-950 shadow-lg">
                    <Newspaper className="h-3.5 w-3.5" />
                    <span>Post</span>
                  </div>
                </div>

                {/* Metadata, Template Description & Monetized Action Controls */}
                <div className="lg:col-span-6 p-5 sm:p-8 flex flex-col justify-between space-y-6">
                  <div className="space-y-4">
                    {/* Meta strip */}
                    <div className="flex flex-wrap items-center gap-3 text-xs text-zinc-400">
                      <span className="inline-flex items-center gap-1.5">
                        <Calendar className="h-3.5 w-3.5 text-amber-400" />
                        <time dateTime={post.publishedAt}>{formatBloggerDate(post.publishedAt)}</time>
                      </span>
                      <span aria-hidden="true" className="text-zinc-600">·</span>
                      <span className="inline-flex items-center gap-1.5 tabular-nums">
                        <Eye className="h-3.5 w-3.5 text-zinc-400" />
                        {viewsCount.toLocaleString()} views
                      </span>
                      <span aria-hidden="true" className="text-zinc-600">·</span>
                      <span className="inline-flex items-center gap-1 text-emerald-400 font-medium">
                        <Cloud className="h-3.5 w-3.5" />
                        Auto-Published
                      </span>
                    </div>

                    {/* Imported Post Title (Safe plain text binding) */}
                    <h1 className="text-2xl sm:text-3xl font-black tracking-tight text-white leading-tight">
                      {post.title}
                    </h1>

                    {/* Website Native Template Description (Never Blogger HTML/body) */}
                    <p className="text-sm leading-relaxed text-zinc-300">
                      {templateDescription}
                    </p>

                    {/* Highlight Info Strip */}
                    <div className="grid grid-cols-2 gap-2.5 pt-1 text-xs">
                      <div className="rounded-xl border border-white/10 bg-zinc-900/70 px-3.5 py-2.5">
                        <p className="text-[10px] uppercase tracking-wider text-zinc-500 font-semibold">
                          Content Type
                        </p>
                        <p className="mt-0.5 font-semibold text-white">Featured Post</p>
                      </div>
                      <div className="rounded-xl border border-white/10 bg-zinc-900/70 px-3.5 py-2.5">
                        <p className="text-[10px] uppercase tracking-wider text-zinc-500 font-semibold">
                          Access Mode
                        </p>
                        <p className="mt-0.5 font-semibold text-emerald-400">
                          {isPremiumUser
                            ? 'VIP Instant Access'
                            : requiredAds === 0
                            ? 'Instant Open'
                            : `${completedSteps}/${requiredAds} Sponsor Steps`}
                        </p>
                      </div>
                    </div>
                  </div>

                  {/* Interactive Unlock & Action Panel */}
                  <div className="space-y-3 rounded-2xl border border-white/10 bg-zinc-900/70 p-4 sm:p-5">
                    {actionError && (
                      <div className="flex items-start gap-2 rounded-lg border border-red-500/30 bg-red-500/10 px-3 py-2 text-xs text-red-300">
                        <AlertCircle className="h-4 w-4 shrink-0 mt-0.5" />
                        <span>{actionError}</span>
                      </div>
                    )}

                    {!isUnlocked ? (
                      <>
                        <div className="flex items-center justify-between text-xs">
                          <span className="inline-flex items-center gap-1.5 font-semibold text-white">
                            <Lock className="h-3.5 w-3.5 text-[#e50914]" />
                            Quick Access Verification
                          </span>
                          <span className="tabular-nums font-bold text-amber-400">
                            Step {Math.min(completedSteps + 1, requiredAds)} of {requiredAds}
                          </span>
                        </div>

                        <div className="h-2 w-full overflow-hidden rounded-full bg-zinc-800">
                          <div
                            className={`h-full rounded-full bg-gradient-to-r from-[#e50914] to-amber-500 transition-all duration-300 ${
                              requiredAds <= 0 || completedSteps >= requiredAds
                                ? 'w-full'
                                : completedSteps <= 0
                                ? 'w-0'
                                : completedSteps / requiredAds >= 0.75
                                ? 'w-3/4'
                                : completedSteps / requiredAds >= 0.66
                                ? 'w-2/3'
                                : completedSteps / requiredAds >= 0.5
                                ? 'w-1/2'
                                : completedSteps / requiredAds >= 0.33
                                ? 'w-1/3'
                                : 'w-1/4'
                            }`}
                          />
                        </div>

                        <button
                          type="button"
                          onClick={handleStartSponsorStep}
                          disabled={isPlayingMonetagAd || isVerifyingSponsor}
                          className="flex w-full items-center justify-center gap-2 rounded-xl bg-[#e50914] px-5 py-3 text-sm font-bold text-white shadow-lg shadow-red-600/25 transition hover:bg-red-700 disabled:cursor-not-allowed disabled:opacity-70"
                        >
                          {isPlayingMonetagAd ? (
                            <>
                              <Loader2 className="h-4 w-4 animate-spin" />
                              <span>Loading Sponsor Video...</span>
                            </>
                          ) : isVerifyingSponsor ? (
                            <>
                              <Loader2 className="h-4 w-4 animate-spin" />
                              <span>Verifying Access ({verifyCountdown}s)...</span>
                            </>
                          ) : (
                            <>
                              <Play className="h-4 w-4 fill-white" />
                              <span>
                                Complete Sponsor Step ({completedSteps}/{requiredAds})
                              </span>
                            </>
                          )}
                        </button>

                        {settings.premiumRewardEnabled !== false && (
                          <button
                            type="button"
                            onClick={() => setIsPremiumModalOpen(true)}
                            className="flex w-full items-center justify-center gap-2 rounded-xl border border-amber-500/30 bg-amber-500/10 px-4 py-2.5 text-xs font-bold text-amber-300 transition hover:bg-amber-500/20"
                          >
                            <Sparkles className="h-3.5 w-3.5 text-amber-400" />
                            <span>Skip Ads with 24-Hour VIP Pass</span>
                          </button>
                        )}
                      </>
                    ) : (
                      <div className="space-y-3">
                        <div className="flex items-center gap-2 text-xs font-semibold text-emerald-400">
                          <CheckCircle2 className="h-4 w-4" />
                          <span>
                            {isPremiumUser
                              ? 'VIP Active — All links unlocked ad-free'
                              : 'Access Unlocked — Choose an action below'}
                          </span>
                        </div>

                        <div className="flex flex-col gap-2 sm:flex-row">
                          {safeReferenceUrl && (
                            <a
                              href={safeReferenceUrl}
                              target="_blank"
                              rel="noopener noreferrer nofollow"
                              className="flex flex-1 items-center justify-center gap-2 rounded-xl bg-[#e50914] px-5 py-3 text-xs sm:text-sm font-bold text-white shadow-lg shadow-red-600/25 transition hover:bg-red-700"
                            >
                              <span>Open Original Reference</span>
                              <ExternalLink className="h-4 w-4" />
                            </a>
                          )}

                          {safeTelegramUrl && (
                            <a
                              href={safeTelegramUrl}
                              target="_blank"
                              rel="noopener noreferrer"
                              className="flex flex-1 items-center justify-center gap-2 rounded-xl border border-sky-500/30 bg-[#0088cc]/20 px-4 py-3 text-xs sm:text-sm font-bold text-sky-300 transition hover:bg-[#0088cc]/30"
                            >
                              <Send className="h-4 w-4 text-[#2AABEE]" />
                              <span>Join Telegram Hub</span>
                            </a>
                          )}
                        </div>
                      </div>
                    )}

                    {/* Share Buttons Row */}
                    <div className="grid grid-cols-2 gap-2 border-t border-white/10 pt-3">
                      <button
                        type="button"
                        onClick={handleCopyPostUrl}
                        className="flex items-center justify-center gap-1.5 rounded-lg border border-white/10 bg-white/5 px-3 py-2 text-xs font-semibold text-zinc-200 transition hover:bg-white/10"
                      >
                        {copiedLink ? (
                          <>
                            <Check className="h-3.5 w-3.5 text-emerald-400" />
                            <span>Link Copied</span>
                          </>
                        ) : (
                          <>
                            <Copy className="h-3.5 w-3.5" />
                            <span>Copy Post Link</span>
                          </>
                        )}
                      </button>
                      <button
                        type="button"
                        onClick={handleShareTelegram}
                        className="flex items-center justify-center gap-1.5 rounded-lg border border-white/10 bg-white/5 px-3 py-2 text-xs font-semibold text-zinc-200 transition hover:bg-[#2AABEE]/20 hover:border-[#2AABEE]/40 hover:text-white"
                      >
                        <Share2 className="h-3.5 w-3.5 text-[#2AABEE]" />
                        <span>Share on Telegram</span>
                      </button>
                    </div>

                    <p className="flex items-center gap-1.5 text-[11px] text-zinc-500">
                      <ShieldCheck className="h-3.5 w-3.5 shrink-0 text-emerald-500/80" />
                      <span>Served safely with {settings.appName}&apos;s native layout and verification controls.</span>
                    </p>
                  </div>
                </div>
              </div>
            </article>

            {/* Sponsor Highlight Bar (Dynamically configured via Admin Settings) */}
            {(settings.adPlacements?.contentDetails ?? true) &&
              !userProfile?.isPremiumActive &&
              configuredSponsorLink && (
                <div className="relative overflow-hidden rounded-xl border border-amber-500/30 bg-gradient-to-r from-amber-950/40 via-zinc-900/90 to-red-950/30 p-3.5 sm:p-4 flex flex-col sm:flex-row items-center justify-between gap-3 shadow-lg">
                  <div className="flex items-center gap-3">
                    <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-gradient-to-br from-amber-500 to-red-600 text-white shadow-md">
                      <Sparkles className="h-5 w-5" />
                    </div>
                    <div>
                      <span className="text-[10px] font-bold uppercase tracking-wider text-amber-400 bg-amber-400/10 px-1.5 py-0.5 rounded border border-amber-400/20">
                        Sponsor Highlight
                      </span>
                      <p className="text-xs font-semibold text-white mt-0.5">
                        Unlock Ultra Fast Direct Mirrors &amp; 24-Hour Ad-Free VIP Access
                      </p>
                    </div>
                  </div>
                  <a
                    href={configuredSponsorLink}
                    target="_blank"
                    rel="noopener noreferrer"
                    onClick={() => {
                      fetch('/api/v1/analytics/ad-event', {
                        method: 'POST',
                        headers: { 'Content-Type': 'application/json' },
                        body: JSON.stringify({
                          userId: telegramUser.id,
                          event: 'ad_click',
                          placement: 'post_details_banner',
                          network: 'adsterra',
                        }),
                      }).catch(() => {});
                    }}
                    className="w-full sm:w-auto flex items-center justify-center gap-1.5 rounded-lg bg-amber-500 hover:bg-amber-400 text-black px-4 py-2 text-xs font-bold transition shadow"
                  >
                    <span>Visit Sponsor</span>
                    <ExternalLink className="h-3.5 w-3.5" />
                  </a>
                </div>
              )}

            {/* Adsterra Native Banner Slot */}
            <AdsterraNativeBanner
              placement="post_details_native_banner"
              isTelegram={isTelegram}
              isPremium={userProfile?.isPremiumActive}
              enabled={
                (settings.adPlacements?.contentDetails ?? true) &&
                (settings.adPlacements?.nativeBannerContent ?? true)
              }
              scriptUrl={settings.adsterraNativeBannerUrl}
              containerId={settings.adsterraNativeBannerContainer}
              userId={telegramUser.id}
            />
          </div>

          {/* Existing Official Telegram Ecosystem Join Cards */}
          <div className="mt-6">
            <TelegramJoinCards
              settings={settings}
              isTelegram={isTelegram}
              telegramUserId={telegramUser.id}
              initData={rawInitData}
            />
          </div>

          {/* Unified Related Discovery Grid */}
          {discoveryItems.length > 0 && (
            <section className="mx-auto max-w-7xl px-4 pt-8 sm:px-6 lg:px-8">
              <div className="mb-4 flex items-center justify-between">
                <h2 className="text-lg font-bold tracking-tight text-white sm:text-xl">
                  More Posts &amp; Featured Videos
                </h2>
                <Link
                  href="/"
                  className="text-xs font-semibold text-[#e50914] hover:underline"
                >
                  View Full Catalog
                </Link>
              </div>
              <UnifiedCatalogGrid
                items={discoveryItems}
                onOpenUnlockModal={(video) => {
                  setSelectedVideo(video);
                  setIsUnlockModalOpen(true);
                }}
                onOpenShare={(video) => {
                  setShareTargetVideo(video);
                  setIsVideoShareModalOpen(true);
                }}
              />
            </section>
          )}
        </main>
      )}

      {/* Existing Video Unlock Modal (for featured videos shown in discovery grid) */}
      <UnlockModal
        video={selectedVideo}
        isOpen={isUnlockModalOpen}
        onClose={() => setIsUnlockModalOpen(false)}
        globalAdLink={settings.globalAdLink}
        telegramUser={telegramUser}
        userProfile={userProfile}
        settings={settings}
        onOpenPremium={() => setIsPremiumModalOpen(true)}
        onOpenShare={() => {
          setShareTargetVideo(selectedVideo);
          setIsVideoShareModalOpen(true);
        }}
        onViewIncremented={(videoId, nextViews) => {
          setVideosState((prev) =>
            prev.map((v) => (v._id === videoId ? { ...v, viewsCount: nextViews } : v))
          );
          syncUser();
        }}
      />

      <PremiumRewardModal
        isOpen={isPremiumModalOpen}
        onClose={() => setIsPremiumModalOpen(false)}
        telegramUser={telegramUser}
        userProfile={userProfile}
        onProfileUpdated={(updated) => setUserProfile(updated)}
        globalAdLink={settings.globalAdLink}
      />

      <ShareModal
        video={shareTargetVideo || selectedVideo || videosState[0] || null}
        isOpen={isVideoShareModalOpen}
        onClose={() => setIsVideoShareModalOpen(false)}
        telegramUser={telegramUser}
        userProfile={userProfile}
        telegramChannelUrl={settings.telegramChannelUrl}
      />

      <TelegramUserSelector
        currentUser={telegramUser}
        onSelectUser={(user) => {
          setTelegramUser(user);
          sendPing();
        }}
        isOpen={isUserModalOpen}
        onClose={() => setIsUserModalOpen(false)}
        onTriggerPing={sendPing}
      />

      {/* Existing Footer */}
      <footer className="border-t border-white/10 bg-[#07080c] py-6 pb-24 sm:pb-6 text-xs text-zinc-500">
        <div className="mx-auto flex max-w-7xl flex-col items-center justify-between gap-4 px-4 sm:flex-row sm:px-6 lg:px-8">
          <div className="flex items-center gap-2">
            <span className="font-bold text-[#e50914]">{settings.appName}</span>
            <span>&copy; {new Date().getFullYear()}</span>
            <span aria-hidden="true">·</span>
            <span>Optimized for Telegram WebApp</span>
          </div>

          {safeTelegramUrl && (
            <div className="flex items-center gap-4">
              <a
                href={safeTelegramUrl}
                target="_blank"
                rel="noopener noreferrer"
                className="flex items-center gap-1.5 text-zinc-400 hover:text-white transition-colors"
              >
                <Send className="h-3.5 w-3.5 text-[#2AABEE]" />
                <span>Official Telegram Channel</span>
              </a>
            </div>
          )}
        </div>
      </footer>

      <MobileBottomNav
        activeTab={mobileActiveTab}
        onSelectTab={setMobileActiveTab}
        activeCategory="Posts"
        onSelectCategory={handleSelectCategory}
        telegramUser={telegramUser}
        onOpenUserModal={() => setIsUserModalOpen(true)}
        onOpenPremiumModal={() => setIsPremiumModalOpen(true)}
      />
    </div>
  );
}
