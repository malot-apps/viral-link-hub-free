-- ============================================================================
-- VIRAL LINK HUB — Migration: AdsGalaxy Signed Reward Callbacks
-- Migration File: supabase/migrations/20261212_adsgalaxy_reward_callbacks.sql
--
-- Notes:
-- - Keeps all existing tables (videos, settings, users, blogger_posts, etc.)
--   and existing records completely intact.
-- - Enforces database-level uniqueness on both `event_id` and `request_id` so
--   at-least-once webhook retries can never double-credit a reward.
-- - Processes reward event recording and user credit atomically in a single
--   database transaction via `process_adsgalaxy_reward_callback`.
-- - Locks all access strictly to `service_role` / `postgres` via RLS.
-- ============================================================================

CREATE EXTENSION IF NOT EXISTS "pgcrypto";

-- 1. ADSGALAXY VERIFIED REWARD EVENTS TABLE
CREATE TABLE IF NOT EXISTS adsgalaxy_reward_events (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  event_id TEXT NOT NULL UNIQUE,
  request_id TEXT NOT NULL UNIQUE,
  event_type TEXT NOT NULL DEFAULT 'reward.eligible',
  mini_app_id INTEGER NOT NULL,
  user_id TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status = 'completed'),
  completed_at TIMESTAMPTZ NOT NULL,
  callback_timestamp BIGINT NOT NULL,
  raw_payload_sha256 TEXT NOT NULL,
  user_credited BOOLEAN NOT NULL DEFAULT false,
  credited_at TIMESTAMPTZ,
  redeemed_video_id TEXT,
  redeemed_at TIMESTAMPTZ,
  received_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE UNIQUE INDEX IF NOT EXISTS idx_adsgalaxy_reward_events_event_id
  ON adsgalaxy_reward_events(event_id);

CREATE UNIQUE INDEX IF NOT EXISTS idx_adsgalaxy_reward_events_request_id
  ON adsgalaxy_reward_events(request_id);

CREATE INDEX IF NOT EXISTS idx_adsgalaxy_reward_events_user_received
  ON adsgalaxy_reward_events(user_id, received_at DESC);

CREATE INDEX IF NOT EXISTS idx_adsgalaxy_reward_events_request_user
  ON adsgalaxy_reward_events(request_id, user_id);

-- 2. ATOMIC CALLBACK PROCESSING RPC (Single Transaction + Idempotent Deduplication)
CREATE OR REPLACE FUNCTION process_adsgalaxy_reward_callback(
  p_event_id TEXT,
  p_request_id TEXT,
  p_event_type TEXT,
  p_mini_app_id INTEGER,
  p_user_id TEXT,
  p_status TEXT,
  p_completed_at TIMESTAMPTZ,
  p_callback_timestamp BIGINT,
  p_raw_payload_sha256 TEXT
)
RETURNS TABLE (
  inserted BOOLEAN,
  duplicate BOOLEAN,
  user_credited BOOLEAN,
  ad_actions_completed INTEGER,
  event_id TEXT,
  request_id TEXT
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_row_id UUID;
  v_ad_actions INTEGER := 0;
  v_credited BOOLEAN := false;
  v_credited_at TIMESTAMPTZ := NULL;
BEGIN
  IF p_status IS DISTINCT FROM 'completed' THEN
    RAISE EXCEPTION 'Invalid AdsGalaxy reward status: %', p_status;
  END IF;

  -- Insert under UNIQUE constraints on event_id and request_id.
  -- Duplicate deliveries exit cleanly with inserted = false, duplicate = true.
  INSERT INTO adsgalaxy_reward_events (
    event_id,
    request_id,
    event_type,
    mini_app_id,
    user_id,
    status,
    completed_at,
    callback_timestamp,
    raw_payload_sha256
  )
  VALUES (
    p_event_id,
    p_request_id,
    p_event_type,
    p_mini_app_id,
    p_user_id,
    p_status,
    p_completed_at,
    p_callback_timestamp,
    p_raw_payload_sha256
  )
  ON CONFLICT DO NOTHING
  RETURNING id INTO v_row_id;

  IF v_row_id IS NULL THEN
    SELECT
      e.user_credited,
      COALESCE(u.ad_actions_completed, 0),
      e.event_id,
      e.request_id
    INTO v_credited, v_ad_actions, p_event_id, p_request_id
    FROM adsgalaxy_reward_events e
    LEFT JOIN users u ON u.telegram_user_id = e.user_id
    WHERE e.event_id = p_event_id OR e.request_id = p_request_id
    LIMIT 1;

    RETURN QUERY SELECT false, true, COALESCE(v_credited, false), COALESCE(v_ad_actions, 0), p_event_id, p_request_id;
    RETURN;
  END IF;

  -- Credit the verified Telegram user inside the exact same transaction
  UPDATE users
  SET
    ad_actions_completed = COALESCE(users.ad_actions_completed, 0) + 1,
    last_seen_at = NOW()
  WHERE telegram_user_id = p_user_id
  RETURNING users.ad_actions_completed INTO v_ad_actions;

  IF FOUND THEN
    v_credited := true;
    v_credited_at := NOW();

    UPDATE adsgalaxy_reward_events
    SET
      user_credited = true,
      credited_at = v_credited_at
    WHERE id = v_row_id;

    -- Qualify pending referral atomically if the user was referred
    UPDATE referrals
    SET
      status = 'qualified',
      qualified_at = NOW()
    WHERE referred_user_id = p_user_id
      AND status = 'pending';
  END IF;

  -- Record verified server-side telemetry events
  INSERT INTO analytics_events (event, user_id, placement, metadata)
  VALUES
    (
      'ad_complete',
      p_user_id,
      'adsgalaxy_rewarded',
      jsonb_build_object(
        'network', 'adsgalaxy',
        'event_id', p_event_id,
        'request_id', p_request_id,
        'mini_app_id', p_mini_app_id,
        'verified_via', 'hmac_callback'
      )
    ),
    (
      'reward_granted',
      p_user_id,
      'adsgalaxy_rewarded',
      jsonb_build_object(
        'network', 'adsgalaxy',
        'event_id', p_event_id,
        'request_id', p_request_id,
        'mini_app_id', p_mini_app_id,
        'user_credited', v_credited,
        'reward_type', 'adsgalaxy_verified_callback'
      )
    );

  RETURN QUERY SELECT true, false, v_credited, COALESCE(v_ad_actions, 0), p_event_id, p_request_id;
END;
$$;

-- 3. ATOMIC SINGLE-USE UNLOCK STEP REDEMPTION RPC
-- Only matches rows already written by the HMAC-verified reward callback.
CREATE OR REPLACE FUNCTION redeem_adsgalaxy_reward_for_video(
  p_request_id TEXT,
  p_user_id TEXT,
  p_video_id TEXT,
  p_event_id TEXT DEFAULT NULL
)
RETURNS TABLE (
  found BOOLEAN,
  newly_redeemed BOOLEAN,
  already_redeemed BOOLEAN,
  redeemed_video_id TEXT,
  event_id TEXT,
  completed_at TIMESTAMPTZ,
  ad_actions_completed INTEGER
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_event adsgalaxy_reward_events%ROWTYPE;
  v_ad_actions INTEGER := 0;
BEGIN
  -- Lock matching verified row to prevent concurrent double redemption
  SELECT *
  INTO v_event
  FROM adsgalaxy_reward_events e
  WHERE e.request_id = p_request_id
    AND e.user_id = p_user_id
    AND e.status = 'completed'
    AND (p_event_id IS NULL OR p_event_id = '' OR e.event_id = p_event_id)
  FOR UPDATE;

  IF NOT FOUND THEN
    RETURN QUERY SELECT false, false, false, NULL::TEXT, NULL::TEXT, NULL::TIMESTAMPTZ, 0;
    RETURN;
  END IF;

  -- If the user record was synced after the callback arrived, apply the single credit now
  IF NOT v_event.user_credited THEN
    UPDATE users
    SET
      ad_actions_completed = COALESCE(users.ad_actions_completed, 0) + 1,
      last_seen_at = NOW()
    WHERE telegram_user_id = p_user_id
    RETURNING users.ad_actions_completed INTO v_ad_actions;

    IF FOUND THEN
      UPDATE adsgalaxy_reward_events
      SET
        user_credited = true,
        credited_at = NOW()
      WHERE id = v_event.id;
    END IF;
  ELSE
    SELECT COALESCE(u.ad_actions_completed, 0)
    INTO v_ad_actions
    FROM users u
    WHERE u.telegram_user_id = p_user_id;
  END IF;

  IF v_event.redeemed_at IS NOT NULL THEN
    RETURN QUERY SELECT
      true,
      false,
      true,
      v_event.redeemed_video_id,
      v_event.event_id,
      v_event.completed_at,
      COALESCE(v_ad_actions, 0);
    RETURN;
  END IF;

  UPDATE adsgalaxy_reward_events
  SET
    redeemed_at = NOW(),
    redeemed_video_id = p_video_id
  WHERE id = v_event.id;

  INSERT INTO analytics_events (event, user_id, content_id, placement, metadata)
  VALUES (
    'ad_completion',
    p_user_id,
    p_video_id,
    'adsgalaxy_rewarded',
    jsonb_build_object(
      'network', 'adsgalaxy',
      'event_id', v_event.event_id,
      'request_id', v_event.request_id,
      'verified_via', 'hmac_callback'
    )
  );

  RETURN QUERY SELECT
    true,
    true,
    false,
    p_video_id,
    v_event.event_id,
    v_event.completed_at,
    COALESCE(v_ad_actions, 0);
END;
$$;

-- Restrict RPC execution strictly to privileged server role
REVOKE ALL ON FUNCTION process_adsgalaxy_reward_callback(TEXT, TEXT, TEXT, INTEGER, TEXT, TEXT, TIMESTAMPTZ, BIGINT, TEXT) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION process_adsgalaxy_reward_callback(TEXT, TEXT, TEXT, INTEGER, TEXT, TEXT, TIMESTAMPTZ, BIGINT, TEXT) TO service_role;

REVOKE ALL ON FUNCTION redeem_adsgalaxy_reward_for_video(TEXT, TEXT, TEXT, TEXT) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION redeem_adsgalaxy_reward_for_video(TEXT, TEXT, TEXT, TEXT) TO service_role;

-- 4. ROW LEVEL SECURITY (Strictly Private — Server Service Role Only)
ALTER TABLE adsgalaxy_reward_events ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "Service Role Full AdsGalaxy Reward Events" ON adsgalaxy_reward_events;
CREATE POLICY "Service Role Full AdsGalaxy Reward Events" ON adsgalaxy_reward_events
  FOR ALL
  USING (auth.role() = 'service_role' OR current_user = 'postgres')
  WITH CHECK (auth.role() = 'service_role' OR current_user = 'postgres');
