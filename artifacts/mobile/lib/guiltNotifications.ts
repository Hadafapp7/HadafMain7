import AsyncStorage from "@react-native-async-storage/async-storage";
import { customFetch } from "@workspace/api-client-react";
import { useEffect } from "react";
import { AppState, Platform } from "react-native";

import {
  isNativeNetworkConnected,
  requestNotificationPermission,
  showNativeNotification,
} from "../modules/hadaf-native/src";

// expo-notifications may be missing from an older binary - never crash the app over it.
let Notifications: any = null;
try {
  Notifications = require("expo-notifications");
} catch {
  console.log("[Guilt] expo-notifications is not linked in this build");
}

export interface GuiltItem {
  id: string;
  trigger: string;
  title: string;
  body: string;
  source: string;
  fireAt?: string;
}

interface GuiltResponse {
  immediate: GuiltItem[];
  scheduled: GuiltItem[];
}

const PREFIX = "guilt-";
const SHOWN_KEY = "guilt_shown_ids_v3";
const LAST_USER_KEY = "guilt_last_user_id_v1";
const OFFLINE_QUEUE_KEY = "@hadaf/offline_notif_queue_v1";
const CHANNEL_ID = "guilt";
const MIN_GAP_MS = 60_000;

export interface CachedNotificationItem {
  id: string;
  title: string;
  body: string;
  trigger?: string;
  cachedAt: number;
}

/** Saves a notification into local offline cache when mobile internet is OFF. */
export async function queueNotificationOffline(item: CachedNotificationItem): Promise<void> {
  try {
    const raw = await AsyncStorage.getItem(OFFLINE_QUEUE_KEY);
    const list: CachedNotificationItem[] = raw ? JSON.parse(raw) : [];
    if (!list.some((x) => x.id === item.id)) {
      list.push(item);
      await AsyncStorage.setItem(OFFLINE_QUEUE_KEY, JSON.stringify(list.slice(-15)));
    }
  } catch {}
}

/**
 * Flushes any notifications cached while the user was offline FIRST,
 * then triggers regular notification sync once network is back online.
 */
export async function flushOfflineNotificationsThenSync(): Promise<void> {
  if (Platform.OS === "web") return;
  try {
    if ((await AsyncStorage.getItem("local_notifications_enabled")) === "false") return;
    const connected = isNativeNetworkConnected();
    if (connected === false) return;

    const raw = await AsyncStorage.getItem(OFFLINE_QUEUE_KEY);
    const queued: CachedNotificationItem[] = raw ? JSON.parse(raw) : [];
    if (queued.length > 0) {
      await AsyncStorage.removeItem(OFFLINE_QUEUE_KEY);
      ensureHandler();
      for (let i = 0; i < queued.length; i++) {
        const q = queued[i];
        await fireImmediateGuilt(
          {
            id: q.id,
            trigger: q.trigger || "offline_cached",
            title: q.title,
            body: q.body,
            source: "offline_cache",
          },
          `${PREFIX}cached-${q.id}`
        );
        if (i < queued.length - 1) {
          await new Promise((r) => setTimeout(r, 1200));
        }
      }
    }
  } catch (e) {
    console.log("[Guilt] flushOfflineNotifications error:", e);
  }
  // After sending cached offline notifications first, sync regular scheduled notifications
  await syncGuiltNotifications(true);
}

let handlerSet = false;
let lastSync = 0;
let running = false;

function ensureHandler() {
  if (handlerSet || !Notifications) return;
  handlerSet = true;
  try {
    Notifications.setNotificationHandler({
      handleNotification: async () => ({
        shouldShowAlert: true,
        shouldShowBanner: true,
        shouldShowList: true,
        shouldPlaySound: true,
        shouldSetBadge: false,
      }),
    });
  } catch (e) {
    console.log("[Guilt] could not set notification handler:", e);
  }
}

async function cancelAllGuilt() {
  if (!Notifications) return;
  try {
    const scheduled = await Notifications.getAllScheduledNotificationsAsync();
    await Promise.all(
      scheduled
        .filter(
          (n: any) =>
            typeof n.identifier === "string" && n.identifier.startsWith(PREFIX),
        )
        .map((n: any) =>
          Notifications.cancelScheduledNotificationAsync(n.identifier),
        ),
    );
  } catch {}
}

async function fireImmediateGuilt(item: GuiltItem, identifier: string) {
  // 1. Fire via expo-notifications with trigger: null (immediate heads-up alert)
  if (Notifications) {
    try {
      await Notifications.scheduleNotificationAsync({
        identifier,
        content: {
          title: item.title,
          body: item.body,
          sound: true,
          priority:
            Notifications.AndroidNotificationPriority?.MAX ?? "max",
          data: { guilt: true, trigger: item.trigger },
        },
        trigger: Platform.OS === "android" ? { channelId: CHANNEL_ID } : null,
      });
      return;
    } catch {
      try {
        await Notifications.scheduleNotificationAsync({
          identifier,
          content: {
            title: item.title,
            body: item.body,
            sound: true,
            data: { guilt: true, trigger: item.trigger },
          },
          trigger: null,
        });
        return;
      } catch (e) {
        console.log("[Guilt] immediate expo notification fallback:", e);
      }
    }
  }

  // 2. Native Android notification bridge fallback
  try {
    showNativeNotification(item.title, item.body, false, 0);
  } catch {}
}

async function scheduleFutureGuilt(
  item: GuiltItem,
  at: Date,
  identifier: string,
) {
  if (!Notifications) return;
  const secondsFromNow = Math.max(
    60,
    Math.round((at.getTime() - Date.now()) / 1000),
  );
  const dateType = Notifications.SchedulableTriggerInputTypes?.DATE ?? "date";
  const timeIntervalType =
    Notifications.SchedulableTriggerInputTypes?.TIME_INTERVAL ?? "timeInterval";

  // Prefer exact wall-clock DATE trigger (uses Android AlarmManager so notifications fire ON TIME
  // in the background even when Hadaf is closed — instead of firing late when the user opens the app!)
  try {
    await Notifications.scheduleNotificationAsync({
      identifier,
      content: {
        title: item.title,
        body: item.body,
        sound: true,
        priority: Notifications.AndroidNotificationPriority?.MAX ?? "max",
        data: { guilt: true, trigger: item.trigger },
      },
      trigger: {
        type: dateType,
        date: at,
        channelId: CHANNEL_ID,
      },
    });
  } catch {
    try {
      await Notifications.scheduleNotificationAsync({
        identifier,
        content: {
          title: item.title,
          body: item.body,
          sound: true,
          data: { guilt: true, trigger: item.trigger },
        },
        trigger: {
          type: timeIntervalType,
          seconds: secondsFromNow,
          repeats: false,
          channelId: CHANNEL_ID,
        },
      });
    } catch (e) {
      console.log("[Guilt] could not schedule future guilt notification:", e);
    }
  }
}

function currentDaySlotKey(): string {
  const now = new Date();
  const dateStr = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(
    2,
    "0",
  )}-${String(now.getDate()).padStart(2, "0")}`;
  const h = now.getHours();
  const slot = h < 12 ? "am" : h < 17 ? "pm" : "eve";
  return `${dateStr}:${slot}`;
}

/**
 * Fallback consistency guilt builder using the LLM `/api/coach/evaluate-forfeit` or `/api/coach/reality-check`
 * if the backend `/api/notifications/guilt` returned empty (e.g. before backend redeploy).
 */
async function buildClientConsistencyGuilt(
  shownIds: string[],
): Promise<{ immediate: GuiltItem[]; scheduled: GuiltItem[] }> {
  const slotKey = currentDaySlotKey();
  const immediateId = `inconsistent:${slotKey}`;
  const immediate: GuiltItem[] = [];

  if (!shownIds.includes(immediateId)) {
    try {
      // Ask the LLM endpoint to craft a sharp consistency guilt message
      const llmRes = await customFetch<{
        roast?: string;
        title?: string;
      }>("/api/coach/evaluate-forfeit", {
        method: "POST",
        body: JSON.stringify({
          type: "goal",
          reason:
            "Not being consistent with daily focus sessions and procrastinating on goals",
          context: {
            title: "Daily Consistency & Focus",
            plannedMinutes: 30,
          },
        }),
      });

      if (llmRes?.roast) {
        immediate.push({
          id: immediateId,
          trigger: "inconsistent",
          title: "Where is your consistency? ⚠️",
          body: llmRes.roast,
          source: "bedrock",
        });
      }
    } catch {}

    if (immediate.length === 0) {
      immediate.push({
        id: immediateId,
        trigger: "inconsistent",
        title: "Consistency check: 0 excuses left",
        body: "You promised yourself discipline, yet your focus goals are still waiting. Stop scrolling and lock in one focus session right now.",
        source: "fallback",
      });
    }
  }

  const threeHoursLater = new Date(Date.now() + 3 * 3600 * 1000);
  const tomorrow = new Date(Date.now() + 22 * 3600 * 1000);

  const scheduled: GuiltItem[] = [
    {
      id: `inconsistent_later:${slotKey}`,
      trigger: "inconsistent",
      title: "Still procrastinating today?",
      body: immediate[0]?.body ||
        "Hours have passed and your focus timer hasn't moved. Consistency is built today, not tomorrow—lock in now.",
      source: immediate[0]?.source || "fallback",
      fireAt: threeHoursLater.toISOString(),
    },
    {
      id: `inconsistent_tomorrow:${slotKey}`,
      trigger: "inconsistent",
      title: "Don't break your consistency chain 🔥",
      body: "Skipping one day makes skipping two easy. Open Hadaf and complete one focus session to stay consistent.",
      source: "fallback",
      fireAt: tomorrow.toISOString(),
    },
  ];

  return { immediate, scheduled };
}

/**
 * Schedules 7 high-impact daily Hadaf notifications across the next 3 days (21 rolling slots)
 * so the user stays engaged and never forgets about Hadaf.
 */
/**
 * Point 4 & Point 12: Deeply dynamic, creative, multi-signal notification engine.
 * Combines:
 *   - Analytics & screen time (top culprit app, weekly avg vs target, peak doomscroll window)
 *   - Goals data (pending, completed, forfeited goals, next goal title)
 *   - Previous Focus Sessions (completed, forfeited, total minutes)
 *   - Achievements, Level, XP & Streak
 *   - 3-day inactivity guard (72h rolling)
 */
async function buildDailyRetentionSchedule(firstName: string): Promise<GuiltItem[]> {
  const who = firstName ? `${firstName}, ` : "";
  let topAppName = "social media";
  let weeklyAvgMins = 0;
  let targetMins = 180;
  let peakLabel = "";
  let pendingGoals = 0;
  let doneGoals = 0;
  let forfeitedGoals = 0;
  let nextGoalTitle = "";
  let completedSessions = 0;
  let forfeitedSessions = 0;
  let totalFocusMins = 0;
  let streak = 0;
  let level = 1;
  let xp = 0;

  try {
    const [appsRaw, targetRaw, peakRaw, goalsRaw, meRes, sessionsRes] = await Promise.allSettled([
      AsyncStorage.getItem("hadaf_most_used_apps_v4"),
      AsyncStorage.getItem("hadaf_daily_target_min"),
      AsyncStorage.getItem("@hadaf/daily_peak_usage_v1"),
      AsyncStorage.getItem("@hadaf/local_goals_backup_v1"),
      customFetch<any>("/api/users/me"),
      customFetch<any[]>("/api/focus-sessions"),
    ]);

    if (targetRaw.status === "fulfilled" && targetRaw.value) {
      const t = parseInt(targetRaw.value, 10);
      if (!isNaN(t) && t > 0) targetMins = Math.min(300, t);
    }
    if (peakRaw.status === "fulfilled" && peakRaw.value) {
      const p = JSON.parse(peakRaw.value);
      if (p?.label) peakLabel = String(p.label);
    }
    if (appsRaw.status === "fulfilled" && appsRaw.value) {
      const parsed = JSON.parse(appsRaw.value);
      if (Array.isArray(parsed) && parsed.length > 0) {
        topAppName = parsed[0]?.appName || topAppName;
        weeklyAvgMins = parsed.reduce(
          (sum: number, a: any) => sum + (Number(a.weeklyAvgMinutes) || 0),
          0
        );
      }
    }
    if (goalsRaw.status === "fulfilled" && goalsRaw.value) {
      const gs = JSON.parse(goalsRaw.value);
      if (Array.isArray(gs)) {
        for (const g of gs) {
          if (g?.status === "done") doneGoals++;
          else if (g?.status === "forfeited") forfeitedGoals++;
          else if (g?.status === "pending") {
            pendingGoals++;
            if (!nextGoalTitle && g?.title) nextGoalTitle = String(g.title);
          }
        }
      }
    }
    if (meRes.status === "fulfilled" && meRes.value) {
      streak = Number(meRes.value.currentStreak) || 0;
      level = Number(meRes.value.level) || 1;
      xp = Number(meRes.value.xp) || 0;
      completedSessions = Number(meRes.value.completedSessionsCount) || 0;
      totalFocusMins = Number(meRes.value.totalFocusMinutes) || 0;
    }
    if (sessionsRes.status === "fulfilled" && Array.isArray(sessionsRes.value)) {
      const weekAgo = Date.now() - 7 * 86_400_000;
      for (const s of sessionsRes.value) {
        if (new Date(s.startedAt).getTime() >= weekAgo && s.status === "stopped") {
          forfeitedSessions++;
        }
      }
    }
  } catch {}

  const fmtM = (m: number) => {
    const h = Math.floor(m / 60);
    const r = m % 60;
    return h > 0 ? (r > 0 ? `${h}h ${r}m` : `${h}h`) : `${m}m`;
  };

  const dynamicPool: { key: string; title: string; body: string }[] = [
    {
      key: "top-app-callout",
      title: `${topAppName} Is Stealing Your Hours 👀`,
      body: `${who}${topAppName} topped your screen time this week. Lock it out with a Focus Session before it eats today too.`,
    },
    weeklyAvgMins > targetMins
      ? {
          key: "over-target-history",
          title: "Screen Time Running Hot ⚠️",
          body: `${who}your weekly average (${fmtM(weeklyAvgMins)}/day) is past your ${fmtM(targetMins)} limit. Beat your past self today.`,
        }
      : {
          key: "under-target-push",
          title: "Protect Your Lead 🎯",
          body: `${who}you're tracking near your ${fmtM(targetMins)} daily target. Stay sharp — one scroll session can flip the day.`,
        },
    nextGoalTitle
      ? {
          key: "specific-goal-nudge",
          title: `Goal Waiting: ${nextGoalTitle} 🏁`,
          body: `${who}"${nextGoalTitle}" is still pending (${pendingGoals} goal${pendingGoals === 1 ? "" : "s"} left). Finish it and claim your XP!`,
        }
      : {
          key: "goals-create-push",
          title: "No Goal Locked In Yet 🧭",
          body: `${who}you've finished ${doneGoals} goal${doneGoals === 1 ? "" : "s"} so far. Add today's #1 priority in Hadaf before distractions choose for you.`,
        },
    forfeitedSessions > 0 || forfeitedGoals > 0
      ? {
          key: "redemption-arc",
          title: "Time for a Comeback 🔥",
          body: `${who}you forfeited ${forfeitedSessions + forfeitedGoals} commitment${forfeitedSessions + forfeitedGoals === 1 ? "" : "s"} recently. Prove you finish what you start with one clean 25m sprint.`,
        }
      : {
          key: "focus-momentum",
          title: `${completedSessions > 0 ? `${fmtM(totalFocusMins)} Focused` : "Start Your First Focus"} ⚡`,
          body: `${who}${completedSessions > 0 ? `you've banked ${completedSessions} focus sessions` : "your focus timer is waiting"}. Stack another win today.`,
        },
    {
      key: "achievements-level",
      title: `Level ${level} · ${streak > 0 ? `${streak}-Day Streak 🔥` : `${xp} XP`} 🏆`,
      body: `${who}${streak > 0 ? `don't let your ${streak}-day streak die tonight` : `you're at ${xp} XP on Level ${level}`}. One focus session pushes you closer to your next achievement.`,
    },
    peakLabel
      ? {
          key: "peak-window-guard",
          title: `Danger Window: ${peakLabel} 🛡️`,
          body: `${who}analytics show ${peakLabel} is your heaviest doomscroll window. Pre-lock ${topAppName} before it hits.`,
        }
      : {
          key: "night-guard",
          title: "Protect Tomorrow's Focus 🌙",
          body: `${who}late scrolling on ${topAppName} wrecks tomorrow's energy. Put the phone down and win tomorrow morning.`,
        },
  ];

  // Candidate clock windows; rotate & shuffle uniquely per day using date + XP/streak entropy
  const clockWindows = [
    { hour: 10, minute: 15 },
    { hour: 14, minute: 30 },
    { hour: 18, minute: 45 },
    { hour: 21, minute: 30 },
  ];

  const now = new Date();
  const nowMs = now.getTime();
  const out: GuiltItem[] = [];

  for (let dayOffset = 0; dayOffset < 3; dayOffset++) {
    const dayDate = new Date(now.getFullYear(), now.getMonth(), now.getDate() + dayOffset);
    const seed =
      dayDate.getFullYear() * 1000 +
      dayDate.getMonth() * 31 +
      dayDate.getDate() * 13 +
      xp +
      completedSessions * 7;
    const rotated = [...dynamicPool].sort((a, b) => {
      const ha = (a.key.charCodeAt(0) * 37 + a.key.length * 19 + seed) % 101;
      const hb = (b.key.charCodeAt(0) * 37 + b.key.length * 19 + seed) % 101;
      return ha - hb;
    });

    const chosen = rotated.slice(0, clockWindows.length);
    for (let i = 0; i < chosen.length; i++) {
      const win = clockWindows[i];
      const msg = chosen[i];
      const minuteJitter = ((seed + i * 17) % 25) - 10;
      const fireDate = new Date(
        dayDate.getFullYear(),
        dayDate.getMonth(),
        dayDate.getDate(),
        win.hour,
        Math.max(0, Math.min(59, win.minute + minuteJitter)),
        0,
        0
      );
      if (fireDate.getTime() > nowMs + 60_000) {
        const dayStr = `${dayDate.getFullYear()}-${String(dayDate.getMonth() + 1).padStart(2, "0")}-${String(dayDate.getDate()).padStart(2, "0")}`;
        out.push({
          id: `dynamic-${msg.key}-${dayStr}`,
          trigger: "daily_dynamic",
          title: msg.title,
          body: msg.body,
          source: "analytics_dynamic",
          fireAt: fireDate.toISOString(),
        });
      }
    }
  }

  // 3-Day Inactivity Notification (fires ONLY if 72 hours pass without opening Hadaf!)
  const threeDaysLater = new Date(nowMs + 72 * 3600 * 1000);
  out.push({
    id: `inactivity-3d`,
    trigger: "inactivity_3d",
    title: "3 Days Without Hadaf ⚠️",
    body: `${who}it's been 3 days since you checked in. ${topAppName} is winning while you're away — open Hadaf and reset your focus.`,
    source: "inactivity_guard",
    fireAt: threeDaysLater.toISOString(),
  });

  return out;
}

/**
 * Asks the backend (AWS Bedrock) for guilt messages based on the user's goals, focus sessions
 * and app usage, then shows / schedules them as local notifications.
 * Safe to call as often as you like - it is throttled and fully error-tolerant.
 */
export async function syncGuiltNotifications(force = false): Promise<void> {
  if (Platform.OS === "web" || running) return;
  if (!force && Date.now() - lastSync < MIN_GAP_MS) return;
  running = true;
  lastSync = Date.now();
  try {
    ensureHandler();

    // Respect the master switch from the Notifications settings screen.
    if (
      (await AsyncStorage.getItem("local_notifications_enabled")) === "false"
    ) {
      await cancelAllGuilt();
      return;
    }

    try {
      requestNotificationPermission();
    } catch {}

    if (Notifications) {
      let perm = await Notifications.getPermissionsAsync();
      if (!perm.granted && perm.canAskAgain) {
        perm = await Notifications.requestPermissionsAsync();
      }
      if (!perm.granted) return;

      if (Platform.OS === "android") {
        await Notifications.setNotificationChannelAsync(CHANNEL_ID, {
          name: "Hadaf Reality Checks & Guilt Nudges",
          importance: Notifications.AndroidImportance?.MAX ?? 5,
          enableVibrate: true,
          vibrationPattern: [0, 300, 150, 300],
          sound: "default",
        });
      }
    }

    // If mobile internet is OFF, cache any due notification locally so it fires FIRST when network returns!
    const isOnline = isNativeNetworkConnected();
    if (isOnline === false) {
      const slotKey = currentDaySlotKey();
      await queueNotificationOffline({
        id: `offline-nudge-${slotKey}`,
        title: "Hadaf Check-In 🎯",
        body: "You were offline earlier — open Hadaf to sync your screen time, goals, and keep your streak alive.",
        trigger: "offline_cached",
        cachedAt: Date.now(),
      });
      return;
    }

    // Fetch current logged-in user so we scope notifications strictly to this user and their actual name
    let currentUserId = "anon";
    let currentFirstName = "";
    try {
      const me = await customFetch<{ id?: string; name?: string | null }>("/api/users/me");
      if (me?.id) currentUserId = me.id;
      if (me?.name) currentFirstName = me.name.trim().split(/\s+/)[0] || "";
    } catch {}

    const prevUserId = await AsyncStorage.getItem(LAST_USER_KEY);
    if (prevUserId && prevUserId !== currentUserId) {
      await cancelAllGuilt();
    }
    await AsyncStorage.setItem(LAST_USER_KEY, currentUserId);

    const userShownKey = `${SHOWN_KEY}:${currentUserId}`;
    const shown: string[] = JSON.parse(
      (await AsyncStorage.getItem(userShownKey)) ?? "[]",
    );

    const sanitizeName = (text: string): string => {
      if (!currentFirstName || !text) return text;
      return text.replace(/\bAman\b/gi, currentFirstName);
    };

    const tz = -new Date().getTimezoneOffset();
    let data: GuiltResponse = { immediate: [], scheduled: [] };
    try {
      data = await customFetch<GuiltResponse>(
        `/api/notifications/guilt?tz=${tz}`,
      );
    } catch (fetchErr) {
      console.log("[Guilt] Backend guilt fetch failed, using LLM fallback:", fetchErr);
    }

    // If the server returned no immediate or scheduled items (e.g. older backend deployment),
    // generate a consistency guilt notification via the LLM coach endpoint so the user always gets nudged!
    if (
      (!data.immediate || data.immediate.length === 0) &&
      (!data.scheduled || data.scheduled.length <= 1)
    ) {
      const fallbackData = await buildClientConsistencyGuilt(shown);
      if (!data.immediate || data.immediate.length === 0) {
        data.immediate = fallbackData.immediate;
      }
      data.scheduled = [
        ...(data.scheduled ?? []),
        ...fallbackData.scheduled,
      ];
    }

    await cancelAllGuilt();

    // Do NOT pop up old/immediate guilt notifications while the user just opened Hadaf!
    // Instead, schedule them 15 minutes ahead so notifications arrive in the background when the user leaves the app.
    const fresh = (data.immediate ?? [])
      .map((i) => ({ ...i, title: sanitizeName(i.title), body: sanitizeName(i.body) }))
      .filter((i) => !shown.includes(i.id))
      .slice(0, 1);

    for (const item of fresh) {
      shown.push(item.id);
      const laterDate = new Date(Date.now() + 15 * 60_000);
      await scheduleFutureGuilt(item, laterDate, `${PREFIX}bg-${item.id}`);
    }
    await AsyncStorage.setItem(userShownKey, JSON.stringify(shown.slice(-100)));

    const dynamicScheduled = await buildDailyRetentionSchedule(currentFirstName);
    const allScheduled: GuiltItem[] = [
      ...(data.scheduled ?? []),
      ...dynamicScheduled,
    ];

    for (const rawItem of allScheduled) {
      const item = {
        ...rawItem,
        title: sanitizeName(rawItem.title),
        body: sanitizeName(rawItem.body),
      };
      if (!item.fireAt) continue;
      const at = new Date(item.fireAt);
      if (at.getTime() > Date.now() + 30_000) {
        await scheduleFutureGuilt(item, at, `${PREFIX}${item.id}`);
      }
    }
  } catch (e) {
    console.log("[Guilt] sync skipped:", e);
  } finally {
    running = false;
  }
}

/** Mount once inside the signed-in area: syncs on launch and every time the app returns to foreground. */
export function useGuiltNotifications() {
  useEffect(() => {
    const first = setTimeout(() => void syncGuiltNotifications(true), 2500);
    const sub = AppState.addEventListener("change", (state) => {
      if (state === "active") void syncGuiltNotifications();
    });
    return () => {
      clearTimeout(first);
      sub.remove();
    };
  }, []);
}
