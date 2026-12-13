import { Router, type IRouter } from "express";
import { sql } from "drizzle-orm";
import { db } from "@workspace/db";
import { requireAuth } from "../middlewares/requireAuth";
import { ensureSchema } from "../lib/schema-sync";
import {
  getIsoWeekKey,
  getPreviousIsoWeekKey,
  isDefaultOrExemptPenaltyApp,
  pickWeeklyPenaltySuggestions,
} from "../lib/penalty-apps-logic";

export {
  getIsoWeekKey,
  getPreviousIsoWeekKey,
  isDefaultOrExemptPenaltyApp,
  pickWeeklyPenaltySuggestions,
};

const router: IRouter = Router();

/**
 * POST /api/penalty-apps/weekly-sync
 * Upserts the user's top 5 most used apps for the current ISO week into `weekly_top_apps`.
 */
router.post("/penalty-apps/weekly-sync", requireAuth, async (req, res): Promise<void> => {
  await ensureSchema();
  const userId = req.userId!;
  const rawApps = Array.isArray(req.body?.apps) ? req.body.apps : [];
  const weekKey = getIsoWeekKey();

  const top5 = rawApps
    .filter((a: any) => a && typeof a.appName === "string" && a.appName.trim().length > 0)
    .map((a: any) => ({
      appName: String(a.appName).trim().slice(0, 80),
      packageName: typeof a.packageName === "string" ? a.packageName.trim().slice(0, 140) : null,
      category: typeof a.category === "string" ? a.category.trim().slice(0, 40) : null,
      weeklyTotalMinutes: Math.max(0, Math.round(Number(a.weeklyMinutes ?? a.totalMinutes) || 0)),
      dailyAvgMinutes: Math.max(
        0,
        Math.round(Number(a.dailyAvgMinutes) || Math.round((Number(a.weeklyMinutes ?? a.totalMinutes) || 0) / 7))
      ),
    }))
    .sort((a: any, b: any) => b.weeklyTotalMinutes - a.weeklyTotalMinutes)
    .slice(0, 5);

  try {
    for (const item of top5) {
      await db.execute(sql`
        INSERT INTO weekly_top_apps (user_id, week_key, app_name, package_name, category, weekly_total_minutes, daily_avg_minutes, updated_at)
        VALUES (${userId}, ${weekKey}, ${item.appName}, ${item.packageName}, ${item.category}, ${item.weeklyTotalMinutes}, ${item.dailyAvgMinutes}, now())
        ON CONFLICT (user_id, week_key, app_name)
        DO UPDATE SET
          package_name = COALESCE(EXCLUDED.package_name, weekly_top_apps.package_name),
          category = COALESCE(EXCLUDED.category, weekly_top_apps.category),
          weekly_total_minutes = GREATEST(weekly_top_apps.weekly_total_minutes, EXCLUDED.weekly_total_minutes),
          daily_avg_minutes = GREATEST(weekly_top_apps.daily_avg_minutes, EXCLUDED.daily_avg_minutes),
          updated_at = now()
      `);
    }
    res.json({ ok: true, weekKey, savedCount: top5.length });
  } catch (err: any) {
    res.status(500).json({ error: err?.message || "Failed to sync weekly top apps" });
  }
});

/**
 * GET /api/penalty-apps/suggestions
 * Returns up to 3 high-usage (>5h) apps from the completed previous week that are NOT
 * default-blocked and NOT already added by the user, plus the user's current custom penalty apps.
 */
router.get("/penalty-apps/suggestions", requireAuth, async (req, res): Promise<void> => {
  await ensureSchema();
  const userId = req.userId!;
  const prevWeekKey = getPreviousIsoWeekKey();

  try {
    const prevRows = await db.execute(sql`
      SELECT app_name, package_name, category, weekly_total_minutes, daily_avg_minutes
      FROM weekly_top_apps
      WHERE user_id = ${userId} AND week_key = ${prevWeekKey}
      ORDER BY weekly_total_minutes DESC
      LIMIT 5
    `);
    const customRows = await db.execute(sql`
      SELECT app_name, package_name
      FROM user_penalty_apps
      WHERE user_id = ${userId}
      ORDER BY added_at DESC
    `);

    const customApps = ((customRows as any).rows ?? []).map((r: any) => ({
      appName: String(r.app_name),
      packageName: r.package_name ? String(r.package_name) : null,
    }));

    const weeklyTop = ((prevRows as any).rows ?? []).map((r: any) => ({
      appName: String(r.app_name),
      packageName: r.package_name ? String(r.package_name) : null,
      category: r.category ? String(r.category) : null,
      weeklyTotalMinutes: Number(r.weekly_total_minutes) || 0,
      dailyAvgMinutes: Number(r.daily_avg_minutes) || 0,
    }));

    const suggestions = pickWeeklyPenaltySuggestions(
      weeklyTop,
      customApps.map((c: any) => c.appName)
    );

    res.json({
      weekKey: prevWeekKey,
      suggestions,
      customApps,
    });
  } catch (err: any) {
    res.status(500).json({ error: err?.message || "Failed to load weekly suggestions" });
  }
});

/**
 * POST /api/penalty-apps/add
 * Persists user-chosen extra apps into `user_penalty_apps` so they are blocked during
 * Penalty & Cool Down timers and never suggested again.
 */
router.post("/penalty-apps/add", requireAuth, async (req, res): Promise<void> => {
  await ensureSchema();
  const userId = req.userId!;
  const rawApps = Array.isArray(req.body?.apps) ? req.body.apps : [];

  try {
    for (const a of rawApps) {
      const appName = typeof a?.appName === "string" ? a.appName.trim().slice(0, 80) : "";
      const pkg = typeof a?.packageName === "string" ? a.packageName.trim().slice(0, 140) : null;
      if (!appName) continue;
      if (appName.toLowerCase().includes("whatsapp")) continue;
      await db.execute(sql`
        INSERT INTO user_penalty_apps (user_id, app_name, package_name)
        VALUES (${userId}, ${appName}, ${pkg})
        ON CONFLICT (user_id, app_name) DO UPDATE SET
          package_name = COALESCE(EXCLUDED.package_name, user_penalty_apps.package_name)
      `);
    }

    const customRows = await db.execute(sql`
      SELECT app_name, package_name
      FROM user_penalty_apps
      WHERE user_id = ${userId}
      ORDER BY added_at DESC
    `);
    const customApps = ((customRows as any).rows ?? []).map((r: any) => ({
      appName: String(r.app_name),
      packageName: r.package_name ? String(r.package_name) : null,
    }));

    res.json({ ok: true, customApps });
  } catch (err: any) {
    res.status(500).json({ error: err?.message || "Failed to add custom penalty apps" });
  }
});

router.get("/penalty-apps/custom", requireAuth, async (req, res): Promise<void> => {
  await ensureSchema();
  const userId = req.userId!;
  try {
    const customRows = await db.execute(sql`
      SELECT app_name, package_name
      FROM user_penalty_apps
      WHERE user_id = ${userId}
      ORDER BY added_at DESC
    `);
    const customApps = ((customRows as any).rows ?? []).map((r: any) => ({
      appName: String(r.app_name),
      packageName: r.package_name ? String(r.package_name) : null,
    }));
    res.json({ customApps });
  } catch (err: any) {
    res.status(500).json({ error: err?.message || "Failed to fetch custom penalty apps" });
  }
});

export default router;
