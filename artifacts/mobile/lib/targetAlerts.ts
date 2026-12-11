import AsyncStorage from "@react-native-async-storage/async-storage";
import { Platform, Vibration } from "react-native";

import {
  isNativeNetworkConnected,
  isNativeSessionActive,
  KNOWN_APPS,
  showNativeNotification,
  startNativeSession,
  triggerNativeCoolDown,
  vibrateThreeTimesNative,
} from "../modules/hadaf-native/src";
import { queueNotificationOffline } from "./guiltNotifications";
import { localDayKey } from "./usageStats";

export const SCREENTIME_EXCEED_BLOCK_KEY = "@hadaf/screentime_exceed_block_v1";

export interface ScreenTimeExceedBlockConfig {
  enabled: boolean;
  apps: string[]; // app names like ["Instagram", "YouTube", "Snapchat"]
}

let Notifications: any = null;
try {
  Notifications = require("expo-notifications");
} catch {}

const ALERT_STATE_KEY = "@hadaf/target_alerts_sent_v1";

interface AlertState {
  day: string;
  screenTimeAlerted: boolean;
  doomScoreAlerted: boolean;
}

function fmtMins(mins: number): string {
  const h = Math.floor(mins / 60);
  const m = mins % 60;
  if (h > 0 && m > 0) return `${h}h ${m}m`;
  if (h > 0) return `${h}h`;
  return `${m}m`;
}

async function fireAlertNotification(title: string, body: string): Promise<void> {
  if (Platform.OS === "web") return;
  try {
    const enabled = await AsyncStorage.getItem("local_notifications_enabled");
    if (enabled === "false") return;
  } catch {}

  // If mobile internet is OFF, cache this alert so it fires FIRST when internet returns!
  if (isNativeNetworkConnected() === false) {
    await queueNotificationOffline({
      id: `target-${Date.now()}`,
      title,
      body,
      trigger: "target_exceeded",
      cachedAt: Date.now(),
    });
    return;
  }

  // Point 9: Buzz phone 3 times, but pop up ONLY ONE single notification (no duplicates!)
  try {
    vibrateThreeTimesNative();
  } catch {
    try {
      Vibration.vibrate([0, 350, 200, 350, 200, 350]);
    } catch {}
  }

  if (Notifications && typeof Notifications.scheduleNotificationAsync === "function") {
    try {
      await Notifications.scheduleNotificationAsync({
        content: {
          title,
          body,
          sound: true,
          priority: "max",
        },
        trigger: null,
      });
      return;
    } catch {}
  }

  // Fallback to native notification ONLY if expo-notifications wasn't available
  try {
    showNativeNotification(title, body, false, 0);
  } catch {}
}

/**
 * Checks if today's Screen Time exceeded the user's daily target OR DoomScore exceeded
 * the user's target DoomScore, and fires a high-priority alert notification (at most once per day per threshold).
 */
export async function checkAndNotifyTargetAlerts(params: {
  totalScreenMinutes: number;
  targetDailyMinutes: number;
  doomScore: number;
  targetDoomScore: number | null;
}): Promise<void> {
  if (Platform.OS === "web") return;
  const { totalScreenMinutes, targetDailyMinutes, doomScore, targetDoomScore } = params;
  const today = localDayKey(new Date());

  let state: AlertState = {
    day: today,
    screenTimeAlerted: false,
    doomScoreAlerted: false,
  };

  try {
    const raw = await AsyncStorage.getItem(ALERT_STATE_KEY);
    if (raw) {
      const parsed = JSON.parse(raw) as AlertState;
      if (parsed && parsed.day === today) {
        state = parsed;
      }
    }
  } catch {}

  let changed = false;

  if (
    targetDailyMinutes > 0 &&
    totalScreenMinutes > targetDailyMinutes
  ) {
    // Auto-block user-selected apps if they opted into target-exceeded blocking on Analytics
    try {
      const cfgRaw = await AsyncStorage.getItem(SCREENTIME_EXCEED_BLOCK_KEY);
      if (cfgRaw) {
        const cfg = JSON.parse(cfgRaw) as ScreenTimeExceedBlockConfig;
        if (cfg?.enabled && Array.isArray(cfg.apps) && cfg.apps.length > 0 && !isNativeSessionActive()) {
          const pkgIds = Array.from(
            new Set(
              cfg.apps.flatMap((name) =>
                Object.entries(KNOWN_APPS)
                  .filter(([, v]) => v.name.toLowerCase() === name.toLowerCase())
                  .map(([pkg]) => pkg)
              )
            )
          );
          if (pkgIds.length > 0) {
            const now = new Date();
            const midnight = new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1, 0, 0, 0);
            const minsUntilMidnight = Math.max(15, Math.ceil((midnight.getTime() - now.getTime()) / 60_000));
            await startNativeSession(pkgIds, minsUntilMidnight);
          }
        }
      }
    } catch {}

    if (!state.screenTimeAlerted) {
      state.screenTimeAlerted = true;
      changed = true;
      await fireAlertNotification(
        "⚠️ Screen Time Target Exceeded",
        `You've spent ${fmtMins(totalScreenMinutes)} on social/gaming apps today — past your ${fmtMins(targetDailyMinutes)} daily limit. Lock in a Focus Session!`
      );
    }
  }

  if (
    targetDoomScore !== null &&
    targetDoomScore > 0 &&
    doomScore > targetDoomScore &&
    !state.doomScoreAlerted
  ) {
    state.doomScoreAlerted = true;
    changed = true;
    await fireAlertNotification(
      "🔥 DoomScore Limit Exceeded",
      `Your DoomScore reached ${doomScore} pts today, exceeding your target of ≤ ${targetDoomScore} pts. Put your phone down and protect your focus!`
    );
  }

  if (changed) {
    try {
      await AsyncStorage.setItem(ALERT_STATE_KEY, JSON.stringify(state));
    } catch {}
  }
}
