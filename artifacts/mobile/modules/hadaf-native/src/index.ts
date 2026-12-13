/**
 * hadaf-native — TypeScript bridge
 *
 * This module wraps the native Kotlin (Android) and Swift (iOS) modules
 * with a unified, type-safe API that your React Native screens import.
 *
 * On the Expo Managed Workflow preview (running in Expo Go / the Replit dev
 * server), all functions fall back to no-ops / mock data so the JS screens
 * still render. Real native behaviour only activates in a dev-client or
 * production build (EAS Build / Android Studio / Xcode).
 */
import { Platform } from "react-native";
import { requireNativeModule, EventEmitter } from "expo";

// ── Types ──────────────────────────────────────────────────────────────────

export interface AppUsageStat {
  appName: string;
  packageName: string; // Android package / iOS bundle ID
  totalMinutes: number;
  category: string;
  iconUri?: string; // Base64 PNG data URI rendered in pure Black & White
}

export interface NativePermissionStatus {
  hasUsagePermission: boolean;
  hasAccessibilityPermission: boolean;
  hasOverlayPermission: boolean;
}

// ── Module resolution ──────────────────────────────────────────────────────

let UsageStatsNative: any = null;
let AppBlockerNative: any = null;

try {
  UsageStatsNative = requireNativeModule("HadafUsageStats");
} catch (e: any) {
  console.log(`[HadafNative] HadafUsageStats module is not available in this build: ${e.message}`);
}

try {
  AppBlockerNative = requireNativeModule("HadafAppBlocker");
} catch (e: any) {
  console.log(`[HadafNative] HadafAppBlocker module is not available in this build: ${e.message}`);
}

export const isNativeAppBlockerSupported = AppBlockerNative !== null;

const isAndroid = Platform.OS === "android";
const isIOS     = Platform.OS === "ios";
const isNative  = isAndroid || isIOS;

// ── Usage Stats ────────────────────────────────────────────────────────────

/**
 * Returns whether the device has granted the Usage Access permission.
 * Android: PACKAGE_USAGE_STATS  |  iOS: FamilyControls authorisation
 */
export function hasUsagePermission(): boolean {
  if (!isNative || !UsageStatsNative) return false;
  return UsageStatsNative.hasUsagePermission() as boolean;
}

/**
 * Opens the OS screen where the user can grant Usage Access.
 * Android → Settings > Special App Access > Usage Access
 * iOS     → shows an in-app FamilyControls system sheet
 */
export async function requestUsagePermission(): Promise<boolean> {
  if (!isNative || !UsageStatsNative) return false;
  if (isIOS && typeof UsageStatsNative.requestUsagePermission === "function") {
    return UsageStatsNative.requestUsagePermission() as Promise<boolean>;
  }
  if (isAndroid && typeof UsageStatsNative.openUsageAccessSettings === "function") {
    UsageStatsNative.openUsageAccessSettings();
  }
  return false;
}

/**
 * Fetch real per-app usage statistics from the device.
 * Returns up to 30 apps sorted by totalMinutes descending.
 * Falls back to an empty array when permission is not granted or on web.
 */
export async function getDeviceUsageStats(
  days: number = 7
): Promise<AppUsageStat[]> {
  if (!isNative || !UsageStatsNative) return [];
  try {
    const raw = await UsageStatsNative.getUsageStats(days) as AppUsageStat[];
    return raw ?? [];
  } catch {
    return [];
  }
}

// ── App Blocker ────────────────────────────────────────────────────────────

/**
 * Check all required permissions in one call.
 */
export function getPermissionStatus(): NativePermissionStatus {
  if (!isNative || !AppBlockerNative) {
    return {
      hasUsagePermission:         false,
      hasAccessibilityPermission: false,
      hasOverlayPermission:       false,
    };
  }
  return {
    hasUsagePermission:         hasUsagePermission(),
    hasAccessibilityPermission: AppBlockerNative.hasAccessibilityPermission() as boolean,
    hasOverlayPermission:       AppBlockerNative.hasOverlayPermission() as boolean,
  };
}

/**
 * Open the Accessibility settings screen (Android only).
 * iOS uses FamilyControls — no Settings redirect needed.
 */
export function openAccessibilitySettings(): void {
  if (!isNative || !AppBlockerNative) return;
  AppBlockerNative.openAccessibilitySettings();
}

/**
 * Open the Overlay / Draw over other apps settings screen (Android only).
 */
export function openOverlaySettings(): void {
  if (!isNative || !AppBlockerNative) return;
  AppBlockerNative.openOverlaySettings();
}

/**
 * Start a focus session — instructs the native layer to begin blocking the
 * specified apps/packages.
 *
 * @param identifiers  On Android: package names (e.g. "com.instagram.android")
 *                     On iOS: bundle IDs (e.g. "com.burbn.instagram")
 * @param durationMinutes  Session length in minutes
 */
export async function startNativeSession(
  identifiers: string[],
  durationMinutes: number,
  exactEndMs?: number
): Promise<void> {
  if (!isNative || !AppBlockerNative) return;
  try {
    if (isAndroid) {
      if (exactEndMs && exactEndMs > Date.now() && typeof AppBlockerNative.startSessionWithEndMs === "function") {
        AppBlockerNative.startSessionWithEndMs(identifiers, exactEndMs);
      } else {
        AppBlockerNative.startSession(identifiers, durationMinutes);
      }
    } else {
      await AppBlockerNative.startSession(identifiers, durationMinutes);
    }
  } catch (e) {
    console.warn("[HadafNative] startSession failed:", e);
  }
}

/**
 * End the current focus session — removes all app blocks.
 */
export async function stopNativeSession(): Promise<void> {
  if (!isNative || !AppBlockerNative) return;
  try {
    if (isAndroid) {
      AppBlockerNative.stopSession();
    } else {
      await AppBlockerNative.stopSession();
    }
  } catch (e) {
    console.warn("[HadafNative] stopSession failed:", e);
  }
}

/**
 * Start a dedicated Goal Session blocker (strictly separate from Focus Session!).
 */
export async function startNativeGoalSession(
  identifiers: string[],
  durationMinutes: number,
  goalTitle: string,
  exactEndMs?: number
): Promise<void> {
  if (!isNative || !AppBlockerNative) return;
  try {
    if (isAndroid) {
      if (exactEndMs && exactEndMs > Date.now() && typeof AppBlockerNative.startGoalSessionWithEndMs === "function") {
        AppBlockerNative.startGoalSessionWithEndMs(identifiers, exactEndMs, goalTitle || "Goal Session");
      } else if (typeof AppBlockerNative.startGoalSession === "function") {
        AppBlockerNative.startGoalSession(identifiers, durationMinutes, goalTitle || "Goal Session");
      }
    } else if (isIOS) {
      await AppBlockerNative.startSession(identifiers, durationMinutes);
    }
  } catch (e) {
    console.warn("[HadafNative] startGoalSession failed:", e);
  }
}

export function setNativeCustomPenaltyPackages(packageNames: string[]): void {
  if (!isAndroid || !AppBlockerNative || typeof AppBlockerNative.setCustomPenaltyPackages !== "function") {
    return;
  }
  try {
    AppBlockerNative.setCustomPenaltyPackages(packageNames);
  } catch {}
}

export async function stopNativeGoalSession(): Promise<void> {
  if (!isNative || !AppBlockerNative) return;
  try {
    if (isAndroid && typeof AppBlockerNative.stopGoalSession === "function") {
      AppBlockerNative.stopGoalSession();
    } else if (isIOS) {
      await AppBlockerNative.stopSession();
    }
  } catch (e) {
    console.warn("[HadafNative] stopGoalSession failed:", e);
  }
}

export function isNativeGoalSessionActive(): boolean {
  if (!isNative || !AppBlockerNative) return false;
  try {
    if (typeof AppBlockerNative.isGoalSessionActive === "function") {
      return Boolean(AppBlockerNative.isGoalSessionActive());
    }
    return false;
  } catch {
    return false;
  }
}

/**
 * Returns true if a native focus session is currently active.
 */
export function isNativeSessionActive(): boolean {
  if (!isNative || !AppBlockerNative) return false;
  return AppBlockerNative.isSessionActive() as boolean;
}

// ── Scheduled blocking windows (used by goals) ──────────────────────────────

export interface ScheduledBlockWindow {
  /** Free-form id, e.g. "goalId:2026-11-14" */
  id: string;
  /** Window start, epoch milliseconds */
  start: number;
  /** Window end, epoch milliseconds */
  end: number;
  /** Android package names to block while the window is open */
  pkgs: string[];
}

/**
 * True when this binary can enforce blocking windows on its own
 * (Android AccessibilityService or iOS DeviceActivityCenter),
 * even while the Hadaf app process is not running.
 */
export const isScheduledBlockingSupported: boolean =
  isNative && !!AppBlockerNative && typeof AppBlockerNative.setScheduledBlocks === "function";

/**
 * iOS-only: Opens Apple's native Screen Time FamilyActivityPicker sheet so the user
 * can choose which apps/categories Hadaf should shield during Focus & Goal sessions.
 */
export async function presentIOSAppPicker(): Promise<{
  appCount?: number;
  categoryCount?: number;
  webDomainCount?: number;
  cancelled?: boolean;
} | null> {
  if (!isIOS || !AppBlockerNative || typeof AppBlockerNative.presentAppPicker !== "function") {
    return null;
  }
  try {
    return await AppBlockerNative.presentAppPicker();
  } catch (e) {
    console.warn("[HadafNative] presentIOSAppPicker failed:", e);
    return null;
  }
}

/**
 * Replace the full list of scheduled blocking windows. Pass an empty array to clear everything.
 */
export function setScheduledBlocks(windows: ScheduledBlockWindow[]): void {
  if (!isScheduledBlockingSupported) return;
  try {
    if (windows.length === 0 && typeof AppBlockerNative.clearScheduledBlocks === "function") {
      AppBlockerNative.clearScheduledBlocks();
    } else {
      AppBlockerNative.setScheduledBlocks(JSON.stringify(windows));
    }
  } catch (e) {
    console.warn("[HadafNative] setScheduledBlocks failed:", e);
  }
}

// ── Package → App name lookup table ───────────────────────────────────────
// Maps common Android package names and iOS bundle IDs to human-readable
// app names and categories so the UI can display them nicely.

export const KNOWN_APPS: Record<string, { name: string; category: string }> = {
  // Android packages
  "com.instagram.android":          { name: "Instagram",  category: "Social"         },
  "com.zhiliaoapp.musically":       { name: "TikTok",     category: "Entertainment"  },
  "com.ss.android.ugc.trill":       { name: "TikTok",     category: "Entertainment"  },
  "com.google.android.youtube":     { name: "YouTube",    category: "Entertainment"  },
  "com.twitter.android":            { name: "Twitter",    category: "Social"         },
  "com.reddit.frontpage":           { name: "Reddit",     category: "Social"         },
  "com.facebook.katana":            { name: "Facebook",   category: "Social"         },
  "com.snapchat.android":           { name: "Snapchat",   category: "Social"         },
  "com.netflix.mediaclient":        { name: "Netflix",    category: "Entertainment"  },
  "com.discord":                    { name: "Discord",    category: "Social"         },
  "tv.twitch.android.app":          { name: "Twitch",     category: "Entertainment"  },
  "com.whatsapp":                   { name: "WhatsApp",   category: "Social"         },
  "com.spotify.music":              { name: "Spotify",    category: "Entertainment"  },
  "com.linkedin.android":           { name: "LinkedIn",   category: "Productivity"   },
  "com.pinterest":                  { name: "Pinterest",  category: "Social"         },
  "com.amazon.mShop.android.shopping": { name: "Amazon", category: "Shopping"       },
  // iOS bundle IDs
  "com.burbn.instagram":            { name: "Instagram",  category: "Social"         },
  "com.zhiliaoapp.musically.ios":   { name: "TikTok",     category: "Entertainment"  },
  "com.google.ios.youtube":         { name: "YouTube",    category: "Entertainment"  },
  "com.atebits.Tweetie2":           { name: "Twitter",    category: "Social"         },
  "com.reddit.Reddit":              { name: "Reddit",     category: "Social"         },
  "com.facebook.Facebook":          { name: "Facebook",   category: "Social"         },
  "com.toyopagroup.picaboo":        { name: "Snapchat",   category: "Social"         },
  "com.netflix.Netflix":            { name: "Netflix",    category: "Entertainment"  },
  "com.hammerandchisel.discord":    { name: "Discord",    category: "Social"         },
  "tv.twitch":                      { name: "Twitch",     category: "Entertainment"  },
  "net.whatsapp.WhatsApp":          { name: "WhatsApp",   category: "Social"         },
  "com.spotify.client":             { name: "Spotify",    category: "Entertainment"  },
};

export function showNativeNotification(title: string, body: string, sticky: boolean, secondsRemaining: number): void {
  if (!isNative || !AppBlockerNative) return;
  try {
    AppBlockerNative.showNotification(title, body, sticky, secondsRemaining);
  } catch (e) {
    console.warn("[HadafNative] showNotification failed:", e);
  }
}

export function requestNotificationPermission(): void {
  if (!isNative || !AppBlockerNative) return;
  try {
    if (typeof AppBlockerNative.requestNotificationPermission === "function") {
      AppBlockerNative.requestNotificationPermission();
    }
  } catch (e) {
    console.warn("[HadafNative] requestNotificationPermission failed:", e);
  }
}

export function dismissNativeNotification(): void {
  if (!isNative || !AppBlockerNative) return;
  try {
    AppBlockerNative.dismissNotification();
  } catch (e) {
    console.warn("[HadafNative] dismissNotification failed:", e);
  }
}

export function playNativeCompletionAlarm(title = "Session Complete ⏰", body = "Your timer has finished!"): void {
  if (!isNative || !AppBlockerNative) return;
  try {
    if (typeof AppBlockerNative.playCompletionAlarm === "function") {
      AppBlockerNative.playCompletionAlarm(title, body);
      return;
    }
    // Fallback for older binaries: trigger a non-sticky high-priority notification
    AppBlockerNative.showNotification(title, body, false, 0);
  } catch (e) {
    console.warn("[HadafNative] playCompletionAlarm failed:", e);
  }
}

export function stopNativeCompletionAlarm(): void {
  if (!isNative || !AppBlockerNative) return;
  try {
    if (typeof AppBlockerNative.stopCompletionAlarm === "function") {
      AppBlockerNative.stopCompletionAlarm();
    }
  } catch (e) {
    console.warn("[HadafNative] stopCompletionAlarm failed:", e);
  }
}

export function getDevicePhoneNumber(): string {
  if (!isNative || !AppBlockerNative) return "";
  try {
    return AppBlockerNative.getDevicePhoneNumber() || "";
  } catch (e) {
    return "";
  }
}

const emitter = AppBlockerNative ? new EventEmitter(AppBlockerNative) : null;

export function addPhoneNumberListener(listener: (event: { phoneNumber: string }) => void) {
  if (!emitter) return { remove: () => {} };
  return (emitter as any).addListener("onPhoneNumberFetched", listener);
}

export function requestPhoneNumberHint(): void {
  if (!isNative || !AppBlockerNative) return;
  try {
    AppBlockerNative.requestPhoneNumberHint();
  } catch (e) {
    console.warn("[HadafNative] requestPhoneNumberHint failed:", e);
  }
}

export interface DailyUsageBreakdownItem {
  date: string; // "YYYY-MM-DD"
  appName: string;
  packageName: string;
  category: string;
  totalMinutes: number;
}

export async function getDailyUsageBreakdown(days: number = 7): Promise<DailyUsageBreakdownItem[]> {
  if (!isNative || !UsageStatsNative || typeof UsageStatsNative.getDailyUsageBreakdown !== "function") {
    return [];
  }
  try {
    const res = await UsageStatsNative.getDailyUsageBreakdown(days);
    return Array.isArray(res) ? res : [];
  } catch {
    return [];
  }
}

export interface InstalledAppInfo {
  appName: string;
  packageName: string;
  category: string;
}

export async function getInstalledDeviceApps(): Promise<InstalledAppInfo[]> {
  if (!isNative || !UsageStatsNative || typeof UsageStatsNative.getInstalledApps !== "function") {
    return [];
  }
  try {
    const res = await UsageStatsNative.getInstalledApps();
    return Array.isArray(res) ? res : [];
  } catch {
    return [];
  }
}

export async function getPeakSocialUsageWindow(): Promise<{ label: string; durationMinutes: number } | null> {
  if (!isNative || !UsageStatsNative || typeof UsageStatsNative.getPeakSocialUsageWindow !== "function") {
    return null;
  }
  try {
    const res = await UsageStatsNative.getPeakSocialUsageWindow();
    if (res && typeof res.label === "string") {
      return { label: res.label, durationMinutes: Number(res.durationMinutes) || 0 };
    }
    return null;
  } catch {
    return null;
  }
}

export function isNativeNetworkConnected(): boolean | null {
  if (!isNative || !AppBlockerNative || typeof AppBlockerNative.isNetworkConnected !== "function") {
    return null;
  }
  try {
    return Boolean(AppBlockerNative.isNetworkConnected());
  } catch {
    return null;
  }
}

// ── Notification Blocker (NotificationListenerService) ────────────────────

export function hasNotificationListenerPermission(): boolean {
  if (!isAndroid || !AppBlockerNative || typeof AppBlockerNative.hasNotificationListenerPermission !== "function") {
    return true;
  }
  try {
    return Boolean(AppBlockerNative.hasNotificationListenerPermission());
  } catch {
    return false;
  }
}

export function openNotificationListenerSettings(): void {
  if (!isAndroid || !AppBlockerNative || typeof AppBlockerNative.openNotificationListenerSettings !== "function") {
    return;
  }
  try {
    AppBlockerNative.openNotificationListenerSettings();
  } catch {}
}

// ── Penalty Timer & Continuous Live DoomScore ─────────────────────────────

export interface NativePenaltyStatus {
  active: boolean;
  remainingMs: number;
  endMs: number;
  durationMinutes: number;
  reason: string;
  title: string;
  doomStrikes: number;
  forfeitStrikes: number;
}

export function getNativePenaltyStatus(): NativePenaltyStatus {
  const empty: NativePenaltyStatus = {
    active: false,
    remainingMs: 0,
    endMs: 0,
    durationMinutes: 0,
    reason: "",
    title: "PENALTY",
    doomStrikes: 0,
    forfeitStrikes: 0,
  };
  if (!isNative || !AppBlockerNative || typeof AppBlockerNative.getPenaltyStatus !== "function") {
    return empty;
  }
  try {
    const res = AppBlockerNative.getPenaltyStatus();
    if (!res) return empty;
    return {
      active: Boolean(res.active),
      remainingMs: Number(res.remainingMs) || 0,
      endMs: Number(res.endMs) || 0,
      durationMinutes: Number(res.durationMinutes) || 0,
      reason: String(res.reason || ""),
      title: String(res.title || "PENALTY"),
      doomStrikes: Number(res.doomStrikes) || 0,
      forfeitStrikes: Number(res.forfeitStrikes) || 0,
    };
  } catch {
    return empty;
  }
}

export function recordForfeitAndStartPenalty(reason: string): {
  durationMinutes: number;
  endMs: number;
  strikes: number;
} {
  if (!isNative || !AppBlockerNative || typeof AppBlockerNative.recordForfeitAndStartPenalty !== "function") {
    return { durationMinutes: 30, endMs: Date.now() + 30 * 60_000, strikes: 1 };
  }
  try {
    const res = AppBlockerNative.recordForfeitAndStartPenalty(reason);
    return {
      durationMinutes: Number(res?.durationMinutes) || 30,
      endMs: Number(res?.endMs) || Date.now() + 30 * 60_000,
      strikes: Number(res?.strikes) || 1,
    };
  } catch {
    return { durationMinutes: 30, endMs: Date.now() + 30 * 60_000, strikes: 1 };
  }
}

export function getLiveDoomScore(): {
  score: number;
  target: number;
  doomStrikes: number;
  forfeitStrikes: number;
} | null {
  if (!isNative || !AppBlockerNative || typeof AppBlockerNative.getLiveDoomScore !== "function") {
    return null;
  }
  try {
    const res = AppBlockerNative.getLiveDoomScore();
    if (!res) return null;
    return {
      score: Number(res.score) || 0,
      target: Number(res.target) || 60,
      doomStrikes: Number(res.doomStrikes) || 0,
      forfeitStrikes: Number(res.forfeitStrikes) || 0,
    };
  } catch {
    return null;
  }
}

export function setNativeDoomScoreTarget(target: number): void {
  if (!isNative || !AppBlockerNative || typeof AppBlockerNative.setDoomScoreTarget !== "function") {
    return;
  }
  try {
    AppBlockerNative.setDoomScoreTarget(Math.max(10, Math.min(90, Math.round(target))));
  } catch {}
}

export function syncInitialNativeDoomScore(score: number): void {
  if (!isNative || !AppBlockerNative || typeof AppBlockerNative.syncInitialDoomScore !== "function") {
    return;
  }
  try {
    AppBlockerNative.syncInitialDoomScore(Math.max(0, Math.min(100, Math.round(score))));
  } catch {}
}

export function resetNativeDoomScoreForNewUser(): void {
  if (!isNative || !AppBlockerNative || typeof AppBlockerNative.resetDoomScoreForNewUser !== "function") {
    return;
  }
  try {
    AppBlockerNative.resetDoomScoreForNewUser();
  } catch {}
}

export function setNativeScreenTimeTarget(minutes: number): void {
  if (!isNative || !AppBlockerNative || typeof AppBlockerNative.setDailyScreenTimeTarget !== "function") {
    return;
  }
  try {
    AppBlockerNative.setDailyScreenTimeTarget(Math.max(30, Math.min(300, Math.round(minutes))));
  } catch {}
}

export function syncNativeScreenTimeMinutes(minutes: number): void {
  if (!isNative || !AppBlockerNative || typeof AppBlockerNative.syncDailyScreenTimeMinutes !== "function") {
    return;
  }
  try {
    AppBlockerNative.syncDailyScreenTimeMinutes(Math.max(0, Math.round(minutes)));
  } catch {}
}

export function triggerNativeCoolDown(reason: string): {
  durationMinutes: number;
  endMs: number;
  strikes: number;
} {
  if (!isNative || !AppBlockerNative || typeof AppBlockerNative.triggerCoolDownNow !== "function") {
    return { durationMinutes: 30, endMs: Date.now() + 30 * 60_000, strikes: 1 };
  }
  try {
    const res = AppBlockerNative.triggerCoolDownNow(reason);
    return {
      durationMinutes: Number(res?.durationMinutes) || 30,
      endMs: Number(res?.endMs) || Date.now() + 30 * 60_000,
      strikes: Number(res?.strikes) || 1,
    };
  } catch {
    return { durationMinutes: 30, endMs: Date.now() + 30 * 60_000, strikes: 1 };
  }
}

export function vibrateThreeTimesNative(): void {
  if (!isNative || !AppBlockerNative || typeof AppBlockerNative.vibrateThreeTimes !== "function") {
    return;
  }
  try {
    AppBlockerNative.vibrateThreeTimes();
  } catch {}
}

export function consumePendingCompletedSession(): boolean {
  if (!isNative || !AppBlockerNative || typeof AppBlockerNative.consumePendingCompletedSession !== "function") {
    return false;
  }
  try {
    return Boolean(AppBlockerNative.consumePendingCompletedSession());
  } catch {
    return false;
  }
}

/**
 * Starts Android Google Play Services SMS User Consent API listener.
 * Automatically prompts 1-tap OTP autofill for incoming verification SMS from ANY sender
 * (including Twilio Verify / Indian DLT shortcodes) and returns an unsubscribe cleanup function.
 */
export function startSmsOtpListener(onOtp: (otp: string) => void): () => void {
  if (!isAndroid || !AppBlockerNative || typeof AppBlockerNative.startSmsOtpListener !== "function") {
    return () => {};
  }
  let sub: { remove?: () => void } | null = null;
  try {
    const emitter = new EventEmitter(AppBlockerNative);
    sub = (emitter as any).addListener("onSmsOtpReceived", (event: { otp?: string }) => {
      if (event?.otp && /^\d{6}$/.test(event.otp)) {
        onOtp(event.otp);
      }
    });
    AppBlockerNative.startSmsOtpListener();
  } catch {}
  return () => {
    try {
      sub?.remove?.();
      if (typeof AppBlockerNative.stopSmsOtpListener === "function") {
        AppBlockerNative.stopSmsOtpListener();
      }
    } catch {}
  };
}
