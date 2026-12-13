import { sql } from "drizzle-orm";
import { db } from "@workspace/db";
import { logger } from "./logger";

/**
 * Idempotent, additive schema fix-ups that run on every boot.
 *
 * The production database was created before some columns were added to the Drizzle
 * schema. Because Drizzle selects EVERY column listed in the schema, a single missing
 * column makes `SELECT * FROM goals` / `INSERT ... RETURNING` fail with a 500 — which
 * is exactly why goals could not be listed or created. Each statement below only ever
 * ADDS something (`IF NOT EXISTS`), so it is safe to run repeatedly and in parallel
 * across several ECS tasks.
 */
const STATEMENTS: string[] = [
  // pgcrypto extension for Supabase-compatible PII encryption/decryption
  `CREATE EXTENSION IF NOT EXISTS pgcrypto`,
  // goals
  `ALTER TABLE goals ADD COLUMN IF NOT EXISTS forfeit_reason text`,
  `ALTER TABLE goals ADD COLUMN IF NOT EXISTS forfeit_roast text`,
  `ALTER TABLE goals ADD COLUMN IF NOT EXISTS block_apps boolean NOT NULL DEFAULT true`,
  `ALTER TABLE goals ADD COLUMN IF NOT EXISTS blocked_apps jsonb NOT NULL DEFAULT '[]'::jsonb`,
  `ALTER TABLE goals ADD COLUMN IF NOT EXISTS archived boolean NOT NULL DEFAULT false`,
  // focus sessions
  `ALTER TABLE focus_sessions ADD COLUMN IF NOT EXISTS forfeit_reason text`,
  `ALTER TABLE focus_sessions ADD COLUMN IF NOT EXISTS forfeit_roast text`,
  // users
  `ALTER TABLE users ADD COLUMN IF NOT EXISTS country text`,
  `ALTER TABLE users ADD COLUMN IF NOT EXISTS latitude double precision`,
  `ALTER TABLE users ADD COLUMN IF NOT EXISTS longitude double precision`,
  `ALTER TABLE users ADD COLUMN IF NOT EXISTS location_city text`,
  `ALTER TABLE users ADD COLUMN IF NOT EXISTS location_updated_at timestamptz`,
  `ALTER TABLE users ADD COLUMN IF NOT EXISTS last_active_at timestamptz`,
  `ALTER TABLE users ADD COLUMN IF NOT EXISTS current_streak integer NOT NULL DEFAULT 0`,
  `ALTER TABLE users ADD COLUMN IF NOT EXISTS best_streak integer NOT NULL DEFAULT 0`,
  // notifications history
  `CREATE TABLE IF NOT EXISTS notifications (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id text NOT NULL,
    type text NOT NULL DEFAULT 'guilt',
    trigger text NOT NULL,
    title text NOT NULL,
    body text NOT NULL,
    metadata jsonb,
    sent_at timestamptz NOT NULL DEFAULT now()
  )`,
  // Weekly top-5 most used apps table (drives next-week >5h penalty/cooldown suggestion popup)
  `CREATE TABLE IF NOT EXISTS weekly_top_apps (
    id serial PRIMARY KEY,
    user_id text NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    week_key text NOT NULL,
    app_name text NOT NULL,
    package_name text,
    category text,
    weekly_total_minutes integer NOT NULL DEFAULT 0,
    daily_avg_minutes integer NOT NULL DEFAULT 0,
    updated_at timestamptz NOT NULL DEFAULT now(),
    UNIQUE (user_id, week_key, app_name)
  )`,
  // Extra apps the user chose to include in Penalty & Cool Down timers (excluded from future suggestions)
  `CREATE TABLE IF NOT EXISTS user_penalty_apps (
    id serial PRIMARY KEY,
    user_id text NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    app_name text NOT NULL,
    package_name text,
    added_at timestamptz NOT NULL DEFAULT now(),
    UNIQUE (user_id, app_name)
  )`,
  `ALTER TABLE public.weekly_top_apps ENABLE ROW LEVEL SECURITY`,
  `ALTER TABLE public.user_penalty_apps ENABLE ROW LEVEL SECURITY`,
];

let done: Promise<void> | null = null;

export function ensureSchema(): Promise<void> {
  if (done) return done;
  done = (async () => {
    let failed = false;
    for (const statement of STATEMENTS) {
      try {
        await db.execute(sql.raw(statement));
      } catch (err: any) {
        failed = true;
        // Never crash the API over a migration problem, but make it very visible.
        logger.error({ statement, err: err?.message ?? err }, "[schema-sync] statement failed");
      }
    }
    if (failed) {
      // Let the next request / boot retry (e.g. the database was still waking up).
      done = null;
    } else {
      logger.info("[schema-sync] schema is up to date");
    }
  })();
  return done;
}
