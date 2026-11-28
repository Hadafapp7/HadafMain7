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
function buildDailyRetentionSchedule(firstName: string): GuiltItem[] {
  const who = firstName ? `${firstName}, ` : "";
  const dailySlots: { hour: number; minute: number; key: string; title: string; body: string }[] = [
    {
      hour: 8,
      minute: 30,
      key: "morning-kickoff",
      title: "Rise & Lock In ☀️",
      body: `${who}new day, zero excuses. Open Hadaf, check your daily goals, and start your first Focus Session.`,
    },
    {
      hour: 11,
      minute: 0,
      key: "midmorning-check",
      title: "Morning Reality Check ⚡",
      body: `${who}half the morning is already gone. Are you building your future or feeding the algorithm?`,
    },
    {
      hour: 13,
      minute: 30,
      key: "midday-doomscore",
      title: "Check Your DoomScore 📊",
      body: `${who}don't let a quick break turn into a 2-hour scroll. Check your screen time and lock in on Hadaf.`,
    },
    {
      hour: 16,
      minute: 0,
      key: "afternoon-slump",
      title: "4 PM Distraction Alert 🎯",
      body: `${who}this is the hour most people lose focus. Run a quick 15-minute Hadaf sprint right now.`,
    },
    {
      hour: 18,
      minute: 30,
      key: "evening-goals",
      title: "Your Goals Are Waiting 🏁",
      body: `${who}don't leave today's goals unfinished. Knock one out now and earn XP toward your next level.`,
    },
    {
      hour: 21,
      minute: 0,
      key: "night-doomscroll",
      title: "Stop Nighttime Doomscrolling 🛑",
      body: `${who}reels at 9 PM steal tomorrow's energy. Open Hadaf, review your screen time, and lock distracting apps.`,
    },
    {
      hour: 22,
      minute: 45,
      key: "streak-saver",
      title: "Protect Your Streak 🔥",
      body: `${who}last chance today — log your daily mood, wrap up your goals, and keep your Hadaf streak alive.`,
    },
  ];

  const now = new Date();
  const nowMs = now.getTime();
  const out: GuiltItem[] = [];

  for (let dayOffset = 0; dayOffset < 3; dayOffset++) {
    for (const slot of dailySlots) {
      const fireDate = new Date(
        now.getFullYear(),
        now.getMonth(),
        now.getDate() + dayOffset,
        slot.hour,
        slot.minute,
        0,
        0,
      );
      if (fireDate.getTime() > nowMs + 60_000) {
        const dayStr = `${fireDate.getFullYear()}-${String(fireDate.getMonth() + 1).padStart(2, "0")}-${String(fireDate.getDate()).padStart(2, "0")}`;
        out.push({
          id: `daily-${slot.key}-${dayStr}`,
          trigger: "daily_retention",
          title: slot.title,
          body: slot.body,
          source: "daily_schedule",
          fireAt: fireDate.toISOString(),
        });
      }
    }
  }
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

    const allScheduled: GuiltItem[] = [
      ...(data.scheduled ?? []),
      ...buildDailyRetentionSchedule(currentFirstName),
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
