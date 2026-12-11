import { NextRequest, NextResponse } from 'next/server';
import { verifyAdminSession } from '@/lib/admin-auth';
import { isAdminMutationOriginValid } from '@/lib/security';
import { logAdminAction } from '@/lib/data-service';
import { config } from '@/lib/config';
import {
  fetchBloggerPostCounts,
  fetchBloggerSettings,
  fetchBloggerSyncLogs,
  isBloggerUsingSupabase,
  updateBloggerSettings,
} from '@/lib/blogger-service';

export const dynamic = 'force-dynamic';

/**
 * Admin Blogger Auto Publisher Configuration API
 * GET /api/v1/admin/blogger — Returns settings, post counts, recent logs, and storage mode (no secrets)
 * PUT /api/v1/admin/blogger — Updates feedUrl, autoSyncEnabled, and syncIntervalMinutes
 */
export async function GET(req: NextRequest) {
  const admin = verifyAdminSession(req);
  if (!admin) {
    return NextResponse.json(
      { success: false, error: 'Unauthorized: Administrator session required' },
      { status: 401 }
    );
  }

  try {
    const [settings, counts, recentLogs] = await Promise.all([
      fetchBloggerSettings(),
      fetchBloggerPostCounts(),
      fetchBloggerSyncLogs(15),
    ]);

    return NextResponse.json(
      {
        success: true,
        data: {
          settings,
          counts,
          recentLogs,
          storageBackend: isBloggerUsingSupabase() ? 'supabase' : 'memory',
          cronSecretConfigured: Boolean(config.bloggerSyncSecret),
          cronEndpoint: '/api/v1/cron/blogger-sync',
        },
      },
      { headers: { 'Cache-Control': 'no-store' } }
    );
  } catch (error: any) {
    console.error('[Admin Blogger GET Error]:', error?.message);
    return NextResponse.json(
      { success: false, error: error?.message || 'Failed to load Blogger configuration' },
      { status: 500 }
    );
  }
}

export async function PUT(req: NextRequest) {
  const admin = verifyAdminSession(req);
  if (!admin) {
    return NextResponse.json(
      { success: false, error: 'Unauthorized: Administrator session required' },
      { status: 401 }
    );
  }

  if (!isAdminMutationOriginValid(req.headers)) {
    return NextResponse.json(
      { success: false, error: 'Forbidden: Invalid request origin' },
      { status: 403 }
    );
  }

  const ip =
    req.headers.get('x-forwarded-for')?.split(',')[0]?.trim() ||
    req.headers.get('x-real-ip') ||
    '127.0.0.1';
  const userAgent = req.headers.get('user-agent') || 'AdminBrowser/1.0';

  try {
    const body = await req.json();

    const updates: {
      feedUrl?: string;
      autoSyncEnabled?: boolean;
      syncIntervalMinutes?: number;
    } = {};

    if (body.feedUrl !== undefined) {
      if (typeof body.feedUrl !== 'string') {
        return NextResponse.json(
          { success: false, error: 'Feed URL must be a string' },
          { status: 400 }
        );
      }
      updates.feedUrl = body.feedUrl;
    }

    if (body.autoSyncEnabled !== undefined) {
      if (typeof body.autoSyncEnabled !== 'boolean') {
        return NextResponse.json(
          { success: false, error: 'Auto-sync toggle must be a boolean' },
          { status: 400 }
        );
      }
      updates.autoSyncEnabled = body.autoSyncEnabled;
    }

    if (body.syncIntervalMinutes !== undefined) {
      const interval = Number(body.syncIntervalMinutes);
      if (!Number.isFinite(interval)) {
        return NextResponse.json(
          { success: false, error: 'Sync interval must be a valid number of minutes' },
          { status: 400 }
        );
      }
      updates.syncIntervalMinutes = interval;
    }

    const updated = await updateBloggerSettings(updates);

    await logAdminAction({
      admin: admin.username,
      action: 'blogger_settings_updated',
      target: 'Blogger Auto Publisher',
      metadata: {
        hasFeedUrl: Boolean(updated.feedUrl),
        autoSyncEnabled: updated.autoSyncEnabled,
        syncIntervalMinutes: updated.syncIntervalMinutes,
      },
      ip,
      userAgent,
    }).catch(() => {});

    return NextResponse.json({
      success: true,
      message: 'Blogger Auto Publisher settings saved',
      data: updated,
    });
  } catch (error: any) {
    const msg = error?.message || 'Failed to update Blogger settings';
    const isValidation =
      msg.includes('URL') ||
      msg.includes('HTTP') ||
      msg.includes('hostname') ||
      msg.includes('IP') ||
      msg.includes('interval') ||
      msg.includes('domain') ||
      msg.includes('ports') ||
      msg.includes('credentials');

    return NextResponse.json(
      { success: false, error: msg },
      { status: isValidation ? 400 : 500 }
    );
  }
}
