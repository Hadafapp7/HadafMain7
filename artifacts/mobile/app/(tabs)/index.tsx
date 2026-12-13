import AsyncStorage from "@react-native-async-storage/async-storage";
import AiCoachWidget from "@/components/AiCoachWidget";
import { router, useFocusEffect } from "expo-router";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { customFetch, getListGoalsQueryKey } from "@workspace/api-client-react";
import { MaterialIcons } from "@expo/vector-icons";
import { BlurView } from "expo-blur";
import * as Haptics from "expo-haptics";
import React, { useEffect, useState } from "react";
import {
  AppState,
  ActivityIndicator,
  Dimensions,
  Image,
  Modal,
  Platform,
  RefreshControl,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  TouchableOpacity,
  View,
} from "react-native";
import Svg, { Circle as SvgCircle, Path as SvgPath, Rect as SvgRect } from "react-native-svg";
import Animated, {
  Easing,
  FadeInDown,
  runOnJS,
  useAnimatedReaction,
  useAnimatedStyle,
  useSharedValue,
  withDelay,
  withSpring,
  withTiming,
} from "react-native-reanimated";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import AnimatedBackground from "@/components/AnimatedBackground";
import { HadafInlineLoader } from "@/components/AppLoadingScreen";
import { CardSkeleton, StatCardRowSkeleton } from "@/components/CardSkeletonLoader";
import PermissionBottomSheet from "@/components/PermissionBottomSheet";
import WeeklyPenaltySuggestionModal, {
  type WeeklySuggestedApp,
} from "@/components/WeeklyPenaltySuggestionModal";
import { useColors } from "@/hooks/useColors";
import { useSubscription } from "@/hooks/useSubscription";
import { checkAndNotifyTargetAlerts } from "@/lib/targetAlerts";
import { syncGoalAutomation } from "@/lib/goalAutomation";
import {
  pickTop3FromTop5MostUsed,
  SIGNUP_GOAL_NEEDS_TOP3_KEY,
} from "@/lib/signupWizardState";
import {
  computeDoomScoreFromApps,
  isCoreDoomScoreApp,
  isSocialOrGameApp,
  isTargetLockedForDay,
  localDayKey,
  MAX_TARGET,
  MIN_TARGET,
  resolveDailyTargetUpdate,
  TARGET_STEP,
  useTargetMinutes,
} from "@/lib/usageStats";
import {
  type AppUsageSummaryItem,
  type FocusSession,
  type Goal,
  useCreateAppUsageEntry,
  useGetAppUsageSummary,
  useGetMe,
  useGetUserSettings,
  useListAppUsageEntries,
  useListFocusSessions,
  useListGoals,
  useUpdateUserSettings,
} from "@workspace/api-client-react";
import {
  type AppUsageStat,
  getDeviceUsageStats,
  getLiveDoomScore,
  getPermissionStatus,
  hasUsagePermission,
  isNativeAppBlockerSupported,
  openAccessibilitySettings,
  openOverlaySettings,
  requestUsagePermission,
  resetNativeDoomScoreForNewUser,
  setNativeCustomPenaltyPackages,
  setNativeDoomScoreTarget,
  syncInitialNativeDoomScore,
  syncNativeScreenTimeMinutes,
} from "../../modules/hadaf-native/src";

const isWeb    = Platform.OS === "web";
const SCREEN_W = Dimensions.get("window").width;
const CAL_W    = SCREEN_W * 0.92;
const CELL_W   = (CAL_W - 40) / 7;

const MONTH_NAMES = [
  "January","February","March","April","May","June",
  "July","August","September","October","November","December",
];
const DAY_HDRS = ["M","T","W","T","F","S","S"];

const TODAY_YEAR  = 2026;
const TODAY_MONTH = 4;
const TODAY_DAY   = 31;

type DayState = "complete" | "missed" | "partial";

// ─── Streak helper ────────────────────────────────────────────────────────────

function computeStreak(sessions: FocusSession[]): number {
  const completedDays = new Set<string>();
  for (const s of sessions) {
    if (s.status === "completed") completedDays.add(s.startedAt.slice(0, 10));
  }
  let streak = 0;
  const checkDate = new Date();
  for (let i = 0; i < 366; i++) {
    const dateStr = checkDate.toISOString().slice(0, 10);
    if (completedDays.has(dateStr)) {
      streak++;
      checkDate.setDate(checkDate.getDate() - 1);
    } else if (i === 0) {
      // today has no session yet — don't break streak, check yesterday
      checkDate.setDate(checkDate.getDate() - 1);
    } else {
      break;
    }
  }
  return streak;
}

// ─── Calendar helpers ─────────────────────────────────────────────────────────

function getMonthStart(year: number, month: number) {
  return (new Date(year, month, 1).getDay() + 6) % 7;
}
function getDaysInMonth(year: number, month: number) {
  return new Date(year, month + 1, 0).getDate();
}
function getDotState(year: number, mIdx: number, day: number): DayState | null {
  if (year !== 2026) return null;
  if (mIdx > TODAY_MONTH || (mIdx === TODAY_MONTH && day > TODAY_DAY)) return null;
  const s = ((mIdx + 1) * 100 + day) * 31;
  if (s % 13 === 0) return "missed";
  if (s % 7  === 0) return "partial";
  return "complete";
}

// ─── Calendar Modal (kept from previous — accessible via Goals Progress) ──────

function CalDot({ state }: { state: DayState }) {
  const c = state === "complete" ? "#16a34a" : state === "missed" ? "#dc2626" : "#a3a3a3";
  return <View style={[styles.calDot, { backgroundColor: c }]} />;
}

function CalendarModal({ visible, onClose }: { visible: boolean; onClose: () => void }) {
  const colors  = useColors();
  const scale   = useSharedValue(0.88);
  const opacity = useSharedValue(0);
  const slideX  = useSharedValue(0);

  const [viewMonth, setViewMonth] = useState(TODAY_MONTH);
  const [viewYear,  setViewYear]  = useState(TODAY_YEAR);

  useEffect(() => {
    if (visible) {
      scale.value   = withSpring(1, { damping: 18, stiffness: 120 });
      opacity.value = withTiming(1, { duration: 180 });
      setViewMonth(TODAY_MONTH);
      setViewYear(TODAY_YEAR);
      slideX.value = 0;
    } else {
      scale.value   = 0.88;
      opacity.value = 0;
    }
  }, [visible]);

  const sheetStyle = useAnimatedStyle(() => ({
    transform: [{ scale: scale.value }],
    opacity:   opacity.value,
  }));
  const gridStyle = useAnimatedStyle(() => ({
    transform: [{ translateX: slideX.value }],
  }));

  const stepMonth = (dir: number) => {
    setViewMonth((prev) => {
      const next = prev + dir;
      if (next < 0)  { setViewYear((y) => y - 1); return 11; }
      if (next > 11) { setViewYear((y) => y + 1); return 0;  }
      return next;
    });
  };

  const navigate = (dir: number) => {
    slideX.value = withTiming(dir > 0 ? -280 : 280, { duration: 170 }, () => {
      runOnJS(stepMonth)(dir);
      slideX.value = dir > 0 ? 280 : -280;
      slideX.value = withTiming(0, { duration: 170 });
    });
  };

  const startDay = getMonthStart(viewYear, viewMonth);
  const dayCount = getDaysInMonth(viewYear, viewMonth);
  const cells: (number | null)[] = [];
  for (let i = 0; i < startDay; i++) cells.push(null);
  for (let d = 1; d <= dayCount; d++) cells.push(d);
  while (cells.length % 7 !== 0) cells.push(null);

  return (
    <Modal visible={visible} transparent animationType="none">
      <View style={styles.calOuter}>
        <BlurView intensity={20} tint="dark" style={StyleSheet.absoluteFill} />
        <TouchableOpacity style={StyleSheet.absoluteFill} onPress={onClose} activeOpacity={1} />
        <Animated.View
          style={[styles.calSheet, { backgroundColor: colors.card }, sheetStyle]}
          onStartShouldSetResponder={() => true}
        >
          <View style={styles.calNavRow}>
            <View style={styles.yearSelector}>
              <TouchableOpacity onPress={() => setViewYear((y) => y - 1)} hitSlop={12}>
                <MaterialIcons name="keyboard-arrow-up"   size={18} color={colors.outline} />
              </TouchableOpacity>
              <Text style={[styles.calYearTxt, { color: colors.onSurface }]}>{viewYear}</Text>
              <TouchableOpacity onPress={() => setViewYear((y) => y + 1)} hitSlop={12}>
                <MaterialIcons name="keyboard-arrow-down" size={18} color={colors.outline} />
              </TouchableOpacity>
            </View>
            <View style={styles.monthNav}>
              <TouchableOpacity onPress={() => navigate(-1)} hitSlop={12}>
                <MaterialIcons name="chevron-left"  size={26} color={colors.onSurface} />
              </TouchableOpacity>
              <Text style={[styles.calMonthTxt, { color: colors.onSurface }]}>{MONTH_NAMES[viewMonth]}</Text>
              <TouchableOpacity onPress={() => navigate(1)} hitSlop={12}>
                <MaterialIcons name="chevron-right" size={26} color={colors.onSurface} />
              </TouchableOpacity>
            </View>
            <TouchableOpacity onPress={onClose} hitSlop={14}>
              <MaterialIcons name="close" size={20} color={colors.outline} />
            </TouchableOpacity>
          </View>

          <View style={styles.calLegend}>
            {(["complete","missed","partial"] as DayState[]).map((s) => (
              <View key={s} style={styles.calLegendItem}>
                <CalDot state={s} />
                <Text style={[styles.calLegendTxt, { color: colors.outline }]}>
                  {s === "complete" ? "Done" : s === "missed" ? "Missed" : "Partial"}
                </Text>
              </View>
            ))}
          </View>

          <View style={styles.calDayHdrs}>
            {DAY_HDRS.map((l, i) => (
              <Text key={i} style={[styles.calDayHdr, { color: colors.outline, width: CELL_W }]}>{l}</Text>
            ))}
          </View>

          <View style={{ overflow: "hidden" }}>
            <Animated.View style={[styles.calGrid, gridStyle]}>
              {cells.map((day, idx) => {
                if (!day) return <View key={idx} style={[styles.calCell, { width: CELL_W }]} />;
                const dot      = getDotState(viewYear, viewMonth, day);
                const isToday  = viewYear === TODAY_YEAR && viewMonth === TODAY_MONTH && day === TODAY_DAY;
                const isFuture = (viewYear > TODAY_YEAR)
                  || (viewYear === TODAY_YEAR && viewMonth > TODAY_MONTH)
                  || (viewYear === TODAY_YEAR && viewMonth === TODAY_MONTH && day > TODAY_DAY);
                return (
                  <View key={idx} style={[
                    styles.calCell, { width: CELL_W },
                    isToday && { backgroundColor: "#e8e8e8", borderRadius: 8 },
                  ]}>
                    <Text style={[
                      styles.calDayNum,
                      { color: isFuture ? "#ccc" : colors.onSurface },
                      isToday && { color: colors.primary, fontFamily: "Inter_700Bold" },
                    ]}>
                      {day}
                    </Text>
                    {dot && <CalDot state={dot} />}
                  </View>
                );
              })}
            </Animated.View>
          </View>
        </Animated.View>
      </View>
    </Modal>
  );
}

// ─── Animated progress bar ────────────────────────────────────────────────────

function AnimatedProgressBar({ percent, delay = 0, trackColor, fillColor, height = 5, radius = 3, animKey = 0 }: {
  percent: number; delay?: number; trackColor?: string; fillColor?: string; height?: number; radius?: number; animKey?: number;
}) {
  const progress = useSharedValue(0);
  useEffect(() => {
    progress.value = 0;
    progress.value = withDelay(delay, withSpring(percent, { damping: 20, stiffness: 90 }));
  }, [percent, delay, animKey]);
  const barStyle = useAnimatedStyle(() => ({ width: `${progress.value * 100}%` as any }));
  return (
    <View style={[styles.progressTrack, { backgroundColor: trackColor ?? "#e8e8e8", height, borderRadius: radius }]}>
      <Animated.View style={[{ height: "100%", borderRadius: radius, backgroundColor: fillColor ?? "#222" }, barStyle]} />
    </View>
  );
}

// ─── Counter number & ScreenTime counter ──────────────────────────────────────

function CounterNumber({ target, delay = 0, style: textStyle, animKey = 0 }: { target: number; delay?: number; style?: any; animKey?: number }) {
  const count = useSharedValue(isWeb ? target : 0);
  const [display, setDisplay] = useState(isWeb ? target : 0);
  useAnimatedReaction(
    () => Math.round(count.value),
    (cur, prev) => { if (cur !== prev) runOnJS(setDisplay)(cur); }
  );
  useEffect(() => {
    if (!isWeb) {
      count.value = 0;
      setDisplay(0);
      count.value = withDelay(
        delay,
        withTiming(target, { duration: 700, easing: Easing.out(Easing.cubic) })
      );
    } else {
      setDisplay(target);
    }
  }, [target, delay, animKey]);
  return (
    <Text
      style={[textStyle, { fontVariant: ["tabular-nums"] }]}
      numberOfLines={1}
      adjustsFontSizeToFit
      minimumFontScale={0.75}
    >
      {display}
    </Text>
  );
}

function ScreenTimeCounter({ targetMinutes, delay = 0, style: textStyle, animKey = 0 }: { targetMinutes: number; delay?: number; style?: any; animKey?: number }) {
  const count = useSharedValue(isWeb ? targetMinutes : 0);
  const [displayMins, setDisplayMins] = useState(isWeb ? targetMinutes : 0);
  useAnimatedReaction(
    () => Math.round(count.value),
    (cur, prev) => { if (cur !== prev) runOnJS(setDisplayMins)(cur); }
  );
  useEffect(() => {
    if (!isWeb) {
      count.value = 0;
      setDisplayMins(0);
      count.value = withDelay(
        delay,
        withTiming(targetMinutes, { duration: 700, easing: Easing.out(Easing.cubic) })
      );
    } else {
      setDisplayMins(targetMinutes);
    }
  }, [targetMinutes, delay, animKey]);
  return (
    <Text
      style={[textStyle, { fontVariant: ["tabular-nums"] }]}
      numberOfLines={1}
      adjustsFontSizeToFit
      minimumFontScale={0.7}
    >
      {formatDuration(displayMins)}
    </Text>
  );
}

// ─── App row ──────────────────────────────────────────────────────────────────

function formatDuration(totalMinutes: number): string {
  const h = Math.floor(totalMinutes / 60);
  const m = totalMinutes % 60;
  if (h <= 0) return `${m}m`;
  if (m <= 0) return `${h}h`;
  return `${h}h ${m}m`;
}

const APP_ICONS: Record<string, React.ComponentProps<typeof MaterialIcons>["name"]> = {
  social: "photo-camera",
  entertainment: "play-circle-filled",
  games: "sports-esports",
  gaming: "sports-esports",
  browser: "public",
  productivity: "work",
  other: "apps",
};

function normalizeAppCategory(appName?: string | null, category?: string | null, pkg?: string | null): string {
  const n = (appName || "").trim().toLowerCase();
  const p = (pkg || "").trim().toLowerCase();
  if (
    n === "chrome" ||
    n === "brave" ||
    n === "firefox" ||
    n === "opera" ||
    n === "edge" ||
    n.includes("browser") ||
    p.includes("chrome") ||
    p.includes("brave") ||
    p.includes("firefox") ||
    p.includes("sbrowser") ||
    p.includes("browser")
  ) {
    return "Browser";
  }
  return category || "Other";
}

function isCallOrSystemNoise(appName?: string | null, pkg?: string | null): boolean {
  const n = (appName || "").trim().toLowerCase();
  const p = (pkg || "").trim().toLowerCase();
  return (
    n === "call" ||
    n === "phone" ||
    n === "incallui" ||
    n === "dialer" ||
    p.includes("incallui") ||
    p.includes("telephonyui") ||
    p.endsWith(".dialer") ||
    p.endsWith(".phone")
  );
}

const POPULAR_APPS: { name: string; icon: React.ComponentProps<typeof MaterialIcons>["name"]; category: string }[] = [
  { name: "Instagram", icon: "photo-camera",       category: "social"         },
  { name: "TikTok",    icon: "music-video",         category: "entertainment"  },
  { name: "YouTube",   icon: "play-circle-filled",  category: "entertainment"  },
  { name: "Twitter",   icon: "alternate-email",     category: "social"         },
  { name: "Reddit",    icon: "forum",               category: "social"         },
  { name: "Facebook",  icon: "people",              category: "social"         },
  { name: "Snapchat",  icon: "camera-alt",          category: "social"         },
  { name: "Netflix",   icon: "tv",                  category: "entertainment"  },
  { name: "Discord",   icon: "headset",             category: "social"         },
  { name: "Twitch",    icon: "videogame-asset",     category: "entertainment"  },
  { name: "WhatsApp",  icon: "chat",                category: "social"         },
  { name: "Spotify",   icon: "library-music",       category: "entertainment"  },
];

const QUICK_TIMES = [
  { label: "30m", mins: 30  },
  { label: "1h",  mins: 60  },
  { label: "2h",  mins: 120 },
  { label: "3h",  mins: 180 },
];

const AppRow = React.memo(function AppRow({ app, index, last, maxMinutes, animKey = 0 }: {
  app: any; index: number; last: boolean; maxMinutes: number; animKey?: number;
}) {
  const percent  = maxMinutes > 0 ? Math.min(1, app.dailyMinutes / maxMinutes) : 0;
  const progress = useSharedValue(0);
  useEffect(() => {
    progress.value = 0;
    progress.value = withDelay(280 + index * 110, withSpring(percent, { damping: 20 }));
  }, [percent, animKey]);
  const barStyle = useAnimatedStyle(() => ({ width: `${progress.value * 100}%` as any }));
  const icon = APP_ICONS[(app.category ?? "").toLowerCase()] ?? "apps";

  return (
    <View>
      <View style={styles.appRow}>
        <View style={styles.appIconWrap}>
          <MaterialIcons name={icon} size={20} color="#fff" />
        </View>
        <View style={styles.appInfo}>
          <Text style={styles.appName}>{app.appName}</Text>
          <Text style={styles.appCategory}>{(app.category ?? "OTHER").toUpperCase()}</Text>
        </View>
        <View style={styles.appRight}>
          <Text style={styles.appTime}>{formatDuration(app.dailyMinutes)}</Text>
          <Text style={{ fontSize: 10, color: "#888", marginTop: 1, fontFamily: "Inter_500Medium" }}>
            weekly avg: {formatDuration(app.weeklyAvgMinutes ?? Math.max(1, Math.round((app.totalMinutes || app.dailyMinutes) / 7)))}/d
          </Text>
          <View style={[styles.appBarTrack, { marginTop: 4 }]}>
            <Animated.View style={[styles.appBarFill, barStyle]} />
          </View>
        </View>
      </View>
      {!last && <View style={styles.appDivider} />}
    </View>
  );
});

// ─── Select Apps Modal ────────────────────────────────────────────────────────

function SelectAppsModal({ visible, onClose, onSubmit, submitting }: {
  visible: boolean;
  onClose: () => void;
  onSubmit: (apps: { name: string; category: string; minutes: number }[]) => void;
  submitting: boolean;
}) {
  const [selected,   setSelected]   = useState<string[]>([]);
  const [minsPerApp, setMinsPerApp] = useState(60);

  useEffect(() => {
    if (!visible) { setSelected([]); setMinsPerApp(60); }
  }, [visible]);

  const toggle = (name: string) => {
    Haptics.selectionAsync();
    setSelected(prev => prev.includes(name) ? prev.filter(n => n !== name) : [...prev, name]);
  };

  const handleSubmit = () => {
    if (selected.length === 0) return;
    Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success);
    onSubmit(selected.map(name => {
      const app = POPULAR_APPS.find(a => a.name === name)!;
      return { name: app.name, category: app.category, minutes: minsPerApp };
    }));
  };

  return (
    <Modal visible={visible} transparent animationType="slide" statusBarTranslucent onRequestClose={onClose}>
      <View style={[styles.selectModalOuter, { backgroundColor: "rgba(0,0,0,0.42)" }]}>
        <TouchableOpacity style={StyleSheet.absoluteFill} activeOpacity={1} onPress={onClose} />
        <View
          style={{
            backgroundColor: "#FFFFFF",
            borderTopLeftRadius: 32,
            borderTopRightRadius: 32,
            paddingHorizontal: 18,
            paddingTop: 12,
            paddingBottom: 28,
            maxHeight: "82%",
            gap: 12,
            shadowColor: "#000000",
            shadowOffset: { width: 0, height: -10 },
            shadowOpacity: 0.14,
            shadowRadius: 24,
            elevation: 18,
          }}
        >
          <View style={{ width: 38, height: 4, borderRadius: 2, backgroundColor: "#E4E4E7", alignSelf: "center", marginBottom: 4 }} />

          {/* Header Summary Module Card */}
          <View style={{ backgroundColor: "#F6F6F7", borderRadius: 20, padding: 14, gap: 12 }}>
            <View style={{ flexDirection: "row", alignItems: "center", gap: 12 }}>
              <View style={{ width: 44, height: 44, borderRadius: 14, backgroundColor: "#FFFFFF", alignItems: "center", justifyContent: "center" }}>
                <MaterialIcons name="apps" size={21} color="#0B0D14" />
              </View>
              <View style={{ flex: 1 }}>
                <Text style={{ fontSize: 16, fontFamily: "Inter_700Bold", color: "#0B0D14", letterSpacing: -0.2 }}>
                  Log most used apps
                </Text>
                <Text style={{ fontSize: 12.5, fontFamily: "Inter_400Regular", color: "#71717A", marginTop: 2 }}>
                  Pick the apps you spend the most time on
                </Text>
              </View>
              <View style={{ backgroundColor: "#FFFFFF", borderWidth: 1.2, borderColor: "#18181B", borderRadius: 10, paddingHorizontal: 10, paddingVertical: 5 }}>
                <Text style={{ fontSize: 12, fontFamily: "Inter_600SemiBold", color: "#0B0D14" }}>
                  {selected.length} picked
                </Text>
              </View>
            </View>

            <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: 8 }}>
              <Text style={{ fontSize: 12, fontFamily: "Inter_600SemiBold", color: "#71717A" }}>
                Time per app
              </Text>
              <View style={{ flexDirection: "row", gap: 6 }}>
                {QUICK_TIMES.map(qt => (
                  <TouchableOpacity
                    key={qt.mins}
                    style={{
                      paddingHorizontal: 10,
                      paddingVertical: 6,
                      borderRadius: 10,
                      backgroundColor: minsPerApp === qt.mins ? "#0B0D14" : "#FFFFFF",
                      borderWidth: 1,
                      borderColor: minsPerApp === qt.mins ? "#0B0D14" : "#E4E4E7",
                    }}
                    onPress={() => { Haptics.selectionAsync(); setMinsPerApp(qt.mins); }}
                    activeOpacity={0.8}
                  >
                    <Text style={{ fontSize: 12, fontFamily: "Inter_600SemiBold", color: minsPerApp === qt.mins ? "#FFFFFF" : "#0B0D14" }}>
                      {qt.label}
                    </Text>
                  </TouchableOpacity>
                ))}
              </View>
            </View>
          </View>

          {/* Apps List Module Card */}
          <View style={{ backgroundColor: "#F6F6F7", borderRadius: 20, paddingHorizontal: 12, paddingVertical: 6, flexShrink: 1 }}>
            <ScrollView scrollEventThrottle={16} decelerationRate="normal" style={{ maxHeight: 280 }} showsVerticalScrollIndicator={false}>
              {POPULAR_APPS.map((app, i) => {
                const isSel = selected.includes(app.name);
                return (
                  <TouchableOpacity
                    key={app.name}
                    style={{
                      flexDirection: "row",
                      alignItems: "center",
                      gap: 12,
                      paddingVertical: 11,
                      paddingHorizontal: 6,
                      borderBottomWidth: i < POPULAR_APPS.length - 1 ? 1 : 0,
                      borderBottomColor: "#E9E9EC",
                    }}
                    onPress={() => toggle(app.name)}
                    activeOpacity={0.75}
                  >
                    <View style={{ width: 40, height: 40, borderRadius: 12, backgroundColor: isSel ? "#0B0D14" : "#FFFFFF", alignItems: "center", justifyContent: "center" }}>
                      <MaterialIcons name={app.icon} size={19} color={isSel ? "#FFFFFF" : "#0B0D14"} />
                    </View>
                    <View style={{ flex: 1 }}>
                      <Text style={{ fontSize: 14.5, fontFamily: "Inter_600SemiBold", color: "#0B0D14" }}>{app.name}</Text>
                      <Text style={{ fontSize: 12, fontFamily: "Inter_400Regular", color: "#71717A", marginTop: 1 }}>{app.category}</Text>
                    </View>
                    <View
                      style={{
                        width: 28,
                        height: 28,
                        borderRadius: 10,
                        backgroundColor: isSel ? "#0B0D14" : "#FFFFFF",
                        borderWidth: 1.2,
                        borderColor: isSel ? "#0B0D14" : "#D4D4D8",
                        alignItems: "center",
                        justifyContent: "center",
                      }}
                    >
                      {isSel && <MaterialIcons name="check" size={15} color="#FFFFFF" />}
                    </View>
                  </TouchableOpacity>
                );
              })}
            </ScrollView>
          </View>

          {/* Bottom Split CTA Row */}
          <View style={{ flexDirection: "row", alignItems: "center", gap: 10, marginTop: 2 }}>
            <TouchableOpacity
              style={{
                flex: 1,
                height: 54,
                borderRadius: 18,
                backgroundColor: "#0B0D14",
                flexDirection: "row",
                alignItems: "center",
                justifyContent: "center",
                gap: 8,
                opacity: selected.length === 0 ? 0.4 : 1,
              }}
              disabled={selected.length === 0 || submitting}
              onPress={handleSubmit}
              activeOpacity={0.86}
            >
              <Text style={{ fontSize: 15, fontFamily: "Inter_600SemiBold", color: "#FFFFFF" }}>
                {submitting
                  ? "Saving..."
                  : selected.length === 0
                    ? "Select apps"
                    : `Log ${selected.length} app${selected.length > 1 ? "s" : ""}`}
              </Text>
            </TouchableOpacity>
            <TouchableOpacity
              style={{ width: 54, height: 54, borderRadius: 18, backgroundColor: "#F4F4F5", alignItems: "center", justifyContent: "center" }}
              activeOpacity={0.8}
              onPress={onClose}
            >
              <MaterialIcons name="close" size={20} color="#0B0D14" />
            </TouchableOpacity>
          </View>
        </View>
      </View>
    </Modal>
  );
}

// ─── Usage Tracking Opt-In Modal ──────────────────────────────────────────────

function UsageOptInModal({ visible, onClose, onEnable, enabling }: {
  visible: boolean; onClose: () => void; onEnable: () => void; enabling: boolean;
}) {
  if (!visible) return null;
  return (
    <Modal visible={visible} transparent animationType="fade" onRequestClose={onClose}>
      <TouchableOpacity style={styles.calOuter} activeOpacity={1} onPress={onClose}>
        <BlurView intensity={20} tint="dark" style={StyleSheet.absoluteFill} />
        <View style={styles.optInCard} onStartShouldSetResponder={() => true} onTouchEnd={e => e.stopPropagation()}>
          <View style={styles.optInIcon}>
            <MaterialIcons name="privacy-tip" size={26} color="#222" />
          </View>
          <Text style={styles.optInTitle}>Enable Usage Tracking</Text>
          <Text style={styles.optInSub}>
            To log app usage, turn on usage tracking. You can disable it anytime in Privacy & Security settings.
          </Text>
          <TouchableOpacity style={styles.logSubmitBtn} activeOpacity={0.85} onPress={onEnable} disabled={enabling}>
            <Text style={styles.logSubmitBtnText}>{enabling ? "ENABLING…" : "ENABLE & CONTINUE"}</Text>
          </TouchableOpacity>
          <TouchableOpacity onPress={onClose} style={{ marginTop: 12 }}>
            <Text style={styles.optInCancel}>Not now</Text>
          </TouchableOpacity>
        </View>
      </TouchableOpacity>
    </Modal>
  );
}

// ─── Target DoomScore Modal (Max 1.5 hours / 90 mins cap) ──────────────────────

const DOOM_TARGET_STORAGE_KEY = "@hadaf/target_doom_score_v1";
const DOOM_TARGET_LOCKED_DAY_KEY = "@hadaf/target_doom_score_locked_day_v1";
const MAX_DOOM_TARGET = 90; // 1.5 hours (90 mins / 90 pts max)
const DOOM_PRESETS = [30, 45, 60, 75, 90];

function TargetDoomScoreModal({
  visible,
  currentTarget,
  currentDoomScore,
  lockedToday,
  onSave,
  onClose,
}: {
  visible: boolean;
  currentTarget: number | null;
  currentDoomScore: number;
  lockedToday: boolean;
  onSave: (target: number) => void;
  onClose: () => void;
}) {
  const [draft, setDraft] = useState<number>(Math.min(MAX_DOOM_TARGET, currentTarget ?? 60));

  useEffect(() => {
    if (visible) {
      setDraft(Math.min(MAX_DOOM_TARGET, currentTarget ?? 60));
    }
  }, [visible, currentTarget]);

  if (!visible) return null;

  return (
    <Modal visible={visible} transparent animationType="fade" onRequestClose={onClose}>
      <TouchableOpacity style={styles.calOuter} activeOpacity={1} onPress={onClose}>
        <BlurView intensity={24} tint="dark" style={StyleSheet.absoluteFill} />
        <View
          style={styles.doomModalCard}
          onStartShouldSetResponder={() => true}
          onTouchEnd={(e) => e.stopPropagation()}
        >
          <View style={styles.goalsSheetHeader}>
            <View style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
              <MaterialIcons name={lockedToday ? "lock" : "speed"} size={20} color="#000" />
              <Text style={styles.goalsSheetTitle}>TARGET DOOMSCORE</Text>
            </View>
            <TouchableOpacity onPress={onClose} hitSlop={14}>
              <MaterialIcons name="close" size={20} color="#777" />
            </TouchableOpacity>
          </View>

          {/* Accurate current DoomScore logic */}
          <View style={styles.doomInfoBox}>
            <Text style={styles.doomInfoText}>
              DoomScore increases as you spend time on social media (Instagram, Snapchat, Facebook, X) and never decreases on its own during the day. Exceeding your target (max 1h 30m / 90 pts) triggers a 1-min warning &amp; Cool Down (30m → 1h → 3h), resetting DoomScore to 30 / 50 / 70 — and fully resets to 0 at midnight.
            </Text>
          </View>

          {lockedToday ? (
            <View
              style={{
                flexDirection: "row",
                alignItems: "center",
                gap: 8,
                backgroundColor: "#F4F4F5",
                borderRadius: 12,
                paddingHorizontal: 12,
                paddingVertical: 10,
                borderWidth: 1,
                borderColor: "#E4E4E7",
              }}
            >
              <MaterialIcons name="lock" size={16} color="#0B0D14" />
              <Text style={{ flex: 1, fontSize: 12, fontFamily: "Inter_600SemiBold", color: "#0B0D14", lineHeight: 16 }}>
                Target locked for today. You can update it again tomorrow.
              </Text>
            </View>
          ) : null}

          {/* Stepper (capped strictly at 90 = 1.5 hours; disabled when locked for today) */}
          <View style={[styles.doomStepperRow, lockedToday && { opacity: 0.45 }]}>
            <TouchableOpacity
              style={[styles.doomStepperBtn, (lockedToday || draft <= 15) && { opacity: 0.35 }]}
              disabled={lockedToday || draft <= 15}
              onPress={() => {
                Haptics.selectionAsync();
                setDraft((v) => Math.max(15, v - 5));
              }}
              activeOpacity={0.8}
            >
              <MaterialIcons name="remove" size={22} color="#000" />
            </TouchableOpacity>

            <View style={{ alignItems: "center", minWidth: 120 }}>
              <Text style={styles.doomTargetBigNum}>{formatDuration(draft)}</Text>
              <Text style={styles.doomTargetUnit}>
                {lockedToday ? `LOCKED TODAY · ${draft} PTS` : `MAX ${draft} PTS · CAP 1.5H`}
              </Text>
            </View>

            <TouchableOpacity
              style={[styles.doomStepperBtn, (lockedToday || draft >= MAX_DOOM_TARGET) && { opacity: 0.35 }]}
              disabled={lockedToday || draft >= MAX_DOOM_TARGET}
              onPress={() => {
                Haptics.selectionAsync();
                setDraft((v) => Math.min(MAX_DOOM_TARGET, v + 5));
              }}
              activeOpacity={0.8}
            >
              <MaterialIcons name="add" size={22} color="#000" />
            </TouchableOpacity>
          </View>

          {/* Quick presets */}
          <View style={[styles.doomPresetsRow, lockedToday && { opacity: 0.45 }]}>
            {DOOM_PRESETS.map((p) => {
              const active = draft === p;
              return (
                <TouchableOpacity
                  key={p}
                  disabled={lockedToday}
                  style={[styles.doomPresetChip, active && styles.doomPresetChipActive]}
                  onPress={() => {
                    Haptics.selectionAsync();
                    setDraft(p);
                  }}
                  activeOpacity={0.8}
                >
                  <Text style={[styles.doomPresetChipText, active && { color: "#fff" }]}>
                    {formatDuration(p)}
                  </Text>
                </TouchableOpacity>
              );
            })}
          </View>

          <Text style={styles.doomCurrentCompare}>
            Current DoomScore: <Text style={{ fontFamily: "Inter_700Bold", color: currentDoomScore <= draft ? "#16a34a" : "#dc2626" }}>{currentDoomScore} pts</Text> ({currentDoomScore <= draft ? "Within Target" : "Above Target"})
          </Text>

          {!lockedToday ? (
            <Text style={{ fontSize: 11.5, fontFamily: "Inter_500Medium", color: "#71717A", textAlign: "center" }}>
              Once set, your DoomScore target stays locked for the rest of today.
            </Text>
          ) : null}

          <TouchableOpacity
            style={[styles.logSubmitBtn, lockedToday && { backgroundColor: "#E4E4E7" }]}
            activeOpacity={0.85}
            onPress={() => {
              if (lockedToday) {
                onClose();
                return;
              }
              Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success);
              onSave(Math.min(MAX_DOOM_TARGET, draft));
              onClose();
            }}
          >
            <Text style={[styles.logSubmitBtnText, lockedToday && { color: "#0B0D14" }]}>
              {lockedToday ? "LOCKED FOR TODAY · CLOSE" : `SET & LOCK TARGET (≤ ${formatDuration(draft)})`}
            </Text>
          </TouchableOpacity>
        </View>
      </TouchableOpacity>
    </Modal>
  );
}

// ─── Target Screen Time Modal (Max 5 hours / 300 mins cap, locked once set per day) ───

const SCREEN_TIME_PRESETS = [60, 120, 180, 240, 300];

function TargetScreenTimeModal({
  visible,
  currentTarget,
  currentScreenMinutes,
  lockedToday,
  onSave,
  onClose,
}: {
  visible: boolean;
  currentTarget: number;
  currentScreenMinutes: number;
  lockedToday: boolean;
  onSave: (targetMinutes: number) => void;
  onClose: () => void;
}) {
  const [draft, setDraft] = useState<number>(Math.min(MAX_TARGET, Math.max(MIN_TARGET, currentTarget)));

  useEffect(() => {
    if (visible) {
      setDraft(Math.min(MAX_TARGET, Math.max(MIN_TARGET, currentTarget)));
    }
  }, [visible, currentTarget]);

  if (!visible) return null;

  return (
    <Modal visible={visible} transparent animationType="fade" onRequestClose={onClose}>
      <TouchableOpacity style={styles.calOuter} activeOpacity={1} onPress={onClose}>
        <BlurView intensity={24} tint="dark" style={StyleSheet.absoluteFill} />
        <View
          style={styles.doomModalCard}
          onStartShouldSetResponder={() => true}
          onTouchEnd={(e) => e.stopPropagation()}
        >
          <View style={styles.goalsSheetHeader}>
            <View style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
              <MaterialIcons name={lockedToday ? "lock" : "schedule"} size={20} color="#000" />
              <Text style={styles.goalsSheetTitle}>TARGET SCREEN TIME</Text>
            </View>
            <TouchableOpacity onPress={onClose} hitSlop={14}>
              <MaterialIcons name="close" size={20} color="#777" />
            </TouchableOpacity>
          </View>

          <View style={styles.doomInfoBox}>
            <Text style={styles.doomInfoText}>
              Set your daily screen time limit across all apps (max 5h). Syncs automatically with Analytics and the floating Hadaf mini-player. Once set, it cannot be changed for the rest of the day.
            </Text>
          </View>

          {lockedToday ? (
            <View
              style={{
                flexDirection: "row",
                alignItems: "center",
                gap: 8,
                backgroundColor: "#F4F4F5",
                borderRadius: 12,
                paddingHorizontal: 12,
                paddingVertical: 10,
                borderWidth: 1,
                borderColor: "#E4E4E7",
              }}
            >
              <MaterialIcons name="lock" size={16} color="#0B0D14" />
              <Text style={{ flex: 1, fontSize: 12, fontFamily: "Inter_600SemiBold", color: "#0B0D14", lineHeight: 16 }}>
                Target locked for today. You can update it again tomorrow.
              </Text>
            </View>
          ) : null}

          <View style={[styles.doomStepperRow, lockedToday && { opacity: 0.45 }]}>
            <TouchableOpacity
              style={[styles.doomStepperBtn, (lockedToday || draft <= MIN_TARGET) && { opacity: 0.35 }]}
              disabled={lockedToday || draft <= MIN_TARGET}
              onPress={() => {
                Haptics.selectionAsync();
                setDraft((v) => Math.max(MIN_TARGET, v - TARGET_STEP));
              }}
              activeOpacity={0.8}
            >
              <MaterialIcons name="remove" size={22} color="#000" />
            </TouchableOpacity>

            <View style={{ alignItems: "center", minWidth: 120 }}>
              <Text style={styles.doomTargetBigNum}>{formatDuration(draft)}</Text>
              <Text style={styles.doomTargetUnit}>
                {lockedToday ? "LOCKED TODAY · CAP 5H" : "DAILY LIMIT · CAP 5H"}
              </Text>
            </View>

            <TouchableOpacity
              style={[styles.doomStepperBtn, (lockedToday || draft >= MAX_TARGET) && { opacity: 0.35 }]}
              disabled={lockedToday || draft >= MAX_TARGET}
              onPress={() => {
                Haptics.selectionAsync();
                setDraft((v) => Math.min(MAX_TARGET, v + TARGET_STEP));
              }}
              activeOpacity={0.8}
            >
              <MaterialIcons name="add" size={22} color="#000" />
            </TouchableOpacity>
          </View>

          <View style={[styles.doomPresetsRow, lockedToday && { opacity: 0.45 }]}>
            {SCREEN_TIME_PRESETS.map((p) => {
              const active = draft === p;
              return (
                <TouchableOpacity
                  key={p}
                  disabled={lockedToday}
                  style={[styles.doomPresetChip, active && styles.doomPresetChipActive]}
                  onPress={() => {
                    Haptics.selectionAsync();
                    setDraft(p);
                  }}
                  activeOpacity={0.8}
                >
                  <Text style={[styles.doomPresetChipText, active && { color: "#fff" }]}>
                    {formatDuration(p)}
                  </Text>
                </TouchableOpacity>
              );
            })}
          </View>

          <Text style={styles.doomCurrentCompare}>
            Today&apos;s Screen Time:{" "}
            <Text style={{ fontFamily: "Inter_700Bold", color: currentScreenMinutes <= draft ? "#16a34a" : "#dc2626" }}>
              {formatDuration(currentScreenMinutes)}
            </Text>{" "}
            ({currentScreenMinutes <= draft ? "Within Target" : "Above Target"})
          </Text>

          <TouchableOpacity
            style={[styles.logSubmitBtn, lockedToday && { backgroundColor: "#E4E4E7" }]}
            activeOpacity={0.85}
            onPress={() => {
              if (lockedToday) {
                onClose();
                return;
              }
              Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success);
              onSave(Math.min(MAX_TARGET, Math.max(MIN_TARGET, draft)));
              onClose();
            }}
          >
            <Text style={[styles.logSubmitBtnText, lockedToday && { color: "#0B0D14" }]}>
              {lockedToday ? "LOCKED FOR TODAY · CLOSE" : `SET & LOCK TARGET (${formatDuration(draft)})`}
            </Text>
          </TouchableOpacity>
        </View>
      </TouchableOpacity>
    </Modal>
  );
}

// ─── Goals Status Modal ───────────────────────────────────────────────────────

function GoalsStatusModal({ visible, onClose, goals }: {
  visible: boolean; onClose: () => void; goals: Goal[];
}) {
  const scale   = useSharedValue(0.88);
  const opacity = useSharedValue(0);
  useEffect(() => {
    if (visible) {
      scale.value   = withSpring(1,    { damping: 18, stiffness: 160 });
      opacity.value = withTiming(1, { duration: 180 });
    } else {
      scale.value   = withSpring(0.88, { damping: 18, stiffness: 160 });
      opacity.value = withTiming(0,  { duration: 140 });
    }
  }, [visible]);
  const cardStyle = useAnimatedStyle(() => ({ transform: [{ scale: scale.value }], opacity: opacity.value }));

  if (!visible) return null;

  // Prefer daily goals, or show all added goals if user added scheduled goals
  const dailyGoals = goals.filter((g) => g.type === "daily");
  const displayGoals = dailyGoals.length > 0 ? dailyGoals : goals;
  const done  = displayGoals.filter((g) => g.status === "done").length;
  const total = displayGoals.length;

  return (
    <Modal visible={visible} transparent animationType="none" onRequestClose={onClose}>
      <TouchableOpacity style={styles.calOuter} activeOpacity={1} onPress={onClose}>
        <BlurView intensity={20} tint="dark" style={StyleSheet.absoluteFill} />
        <Animated.View
          style={[styles.goalsSheet, cardStyle]}
          onStartShouldSetResponder={() => true}
          onTouchEnd={e => e.stopPropagation()}
        >
          <View style={styles.goalsSheetHeader}>
            <View style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
              <View style={{ width: 28, height: 28, borderRadius: 14, backgroundColor: "#DBEAFE", alignItems: "center", justifyContent: "center" }}>
                <MaterialIcons name="checklist" size={16} color="#0284C7" />
              </View>
              <Text style={styles.goalsSheetTitle}>DAILY GOALS</Text>
            </View>
            <TouchableOpacity onPress={onClose} hitSlop={14}>
              <MaterialIcons name="close" size={20} color="#777" />
            </TouchableOpacity>
          </View>
          <Text style={styles.goalsSheetSub}>
            {total > 0 ? `${done} of ${total} completed today` : "No daily goals added yet"}
          </Text>
          <ScrollView style={{ maxHeight: 310 }} showsVerticalScrollIndicator={false}>
            <View style={styles.goalsList}>
              {total === 0 && (
                <Text style={[styles.goalsListName, { color: "#999", paddingVertical: 14, textAlign: "center" }]}>
                  No daily goals added yet — tap below to add your first daily goal.
                </Text>
              )}
              {displayGoals.map((g, i) => {
                const isDone = g.status === "done";
                const isForfeited = (g.status as string) === "forfeited";
                return (
                  <View key={g.id} style={[styles.goalsListRow, i < displayGoals.length - 1 && styles.goalsListDivider]}>
                    <View
                      style={[
                        styles.goalsListDot,
                        {
                          backgroundColor: isDone
                            ? "#16a34a"
                            : isForfeited
                              ? "#fee2e2"
                              : "#DBEAFE",
                        },
                      ]}
                    >
                      {isDone ? (
                        <MaterialIcons name="check" size={13} color="#fff" />
                      ) : isForfeited ? (
                        <MaterialIcons name="close" size={13} color="#dc2626" />
                      ) : (
                        <MaterialIcons name="schedule" size={12} color="#0284C7" />
                      )}
                    </View>
                    <View style={{ flex: 1 }}>
                      <Text style={[styles.goalsListName, { color: isDone ? "#111" : "#222" }]}>
                        {g.title}
                      </Text>
                      <Text style={{ fontSize: 11, fontFamily: "Inter_500Medium", color: "#64748b", marginTop: 2 }}>
                        {g.startTime} · {g.durationMinutes}m · {(g.priority || "medium").toUpperCase()}
                      </Text>
                    </View>
                    <View
                      style={{
                        paddingHorizontal: 8,
                        paddingVertical: 4,
                        borderRadius: 999,
                        backgroundColor: isDone ? "#dcfce7" : isForfeited ? "#fee2e2" : "#E0F2FE",
                      }}
                    >
                      <Text
                        style={[
                          styles.goalsListStatus,
                          {
                            color: isDone ? "#15803d" : isForfeited ? "#dc2626" : "#0284C7",
                          },
                        ]}
                      >
                        {isDone ? "Done" : isForfeited ? "Forfeited" : "Pending"}
                      </Text>
                    </View>
                  </View>
                );
              })}
            </View>
          </ScrollView>

          <TouchableOpacity
            style={[styles.logSubmitBtn, { backgroundColor: "#0284C7", marginTop: 14, height: 46 }]}
            activeOpacity={0.85}
            onPress={() => {
              onClose();
              router.push("/(tabs)/goals" as any);
            }}
          >
            <Text style={styles.logSubmitBtnText}>OPEN GOALS TAB</Text>
          </TouchableOpacity>
        </Animated.View>
      </TouchableOpacity>
    </Modal>
  );
}

// ─── Oval accent card (Daily Tasks / Mood Check / Streaks) ────────────────────


// ── Mood Check Modal ────────────────────────────────────────────────────────────
function MoodCheckModal({
  visible,
  onClose,
  initialMood,
  onSave,
  isSaving,
}: {
  visible: boolean;
  onClose: () => void;
  initialMood?: { moodScore: number; moodLabel: string; note?: string } | null;
  onSave: (score: number, label: string, note: string) => void;
  isSaving: boolean;
}) {
  const [selectedScore, setSelectedScore] = React.useState<number>(initialMood?.moodScore || 4);
  const [note, setNote] = React.useState<string>(initialMood?.note || "");

  React.useEffect(() => {
    if (initialMood) {
      setSelectedScore(initialMood.moodScore);
      setNote(initialMood.note || "");
    }
  }, [initialMood, visible]);

  const moods = [
    { score: 5, label: "Great", emoji: "🤩" },
    { score: 4, label: "Good", emoji: "😊" },
    { score: 3, label: "Okay", emoji: "😐" },
    { score: 2, label: "Low", emoji: "😔" },
    { score: 1, label: "Bad", emoji: "😫" },
  ];

  const handleSave = () => {
    const selected = moods.find((m) => m.score === selectedScore) || moods[1];
    Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success);
    onSave(selected.score, selected.label, note);
  };

  return (
    <Modal visible={visible} transparent animationType="fade" onRequestClose={onClose}>
      <View style={styles.modalBackdropOverlay}>
        <View style={styles.moodModalCard}>
          <View style={styles.moodModalHeader}>
            <View>
              <Text style={styles.moodModalTitle}>Daily Mood Check</Text>
              <Text style={styles.moodModalSub}>How are you feeling today?</Text>
            </View>
            <TouchableOpacity onPress={onClose} hitSlop={12} style={styles.moodModalCloseBtn}>
              <MaterialIcons name="close" size={22} color="#555" />
            </TouchableOpacity>
          </View>

          <View style={styles.moodOptionsRow}>
            {moods.map((m) => {
              const isSelected = selectedScore === m.score;
              return (
                <TouchableOpacity
                  key={m.score}
                  style={[
                    styles.moodOptionItem,
                    isSelected && styles.moodOptionSelected,
                  ]}
                  onPress={() => {
                    Haptics.selectionAsync();
                    setSelectedScore(m.score);
                  }}
                  activeOpacity={0.8}
                >
                  <Text style={styles.moodOptionEmoji}>{m.emoji}</Text>
                  <Text style={[styles.moodOptionLabel, isSelected && styles.moodOptionLabelSelected]}>
                    {m.label}
                  </Text>
                </TouchableOpacity>
              );
            })}
          </View>

          <TextInput
            style={styles.moodNoteInput}
            placeholder="Add a reflection note (optional)..."
            placeholderTextColor="#999"
            value={note}
            onChangeText={setNote}
            multiline
            numberOfLines={3}
          />

          <TouchableOpacity
            style={[styles.moodSaveBtn, isSaving && { opacity: 0.7 }]}
            onPress={handleSave}
            disabled={isSaving}
            activeOpacity={0.85}
          >
            {isSaving ? (
              <ActivityIndicator color="#fff" size="small" />
            ) : (
              <Text style={styles.moodSaveBtnText}>Save Today's Mood (+15 XP)</Text>
            )}
          </TouchableOpacity>
        </View>
      </View>
    </Modal>
  );
}

// ── Oval accent card (Daily Tasks / Mood Check / Streaks) ─────────────────────
function OvalCard({ bg, iconColor, icon, label1, label2, badgeText, badgeBg, onPress, disabled = false }: {
  bg: string; iconColor: string;
  icon: React.ComponentProps<typeof MaterialIcons>["name"];
  label1: string; label2?: string;
  badgeText?: string; badgeBg?: string;
  onPress?: () => void;
  disabled?: boolean;
}) {
  return (
    <TouchableOpacity
      style={[styles.ovalCard, { backgroundColor: bg }]}
      onPress={disabled ? undefined : onPress}
      disabled={disabled}
      activeOpacity={disabled ? 1 : 0.8}
    >
      <MaterialIcons name={icon} size={30} color={iconColor} />
      <Text style={[styles.ovalLabel, { color: iconColor }]}>{label1}</Text>
      {label2 ? <Text style={[styles.ovalLabel, { color: iconColor }]}>{label2}</Text> : null}
      {badgeText ? (
        <View style={[styles.ovalBadge, { backgroundColor: badgeBg ?? iconColor }]}>
          <Text style={styles.ovalBadgeText}>{badgeText}</Text>
        </View>
      ) : (
        <Text style={[styles.ovalEmpty, { color: iconColor }]}>EMPTY</Text>
      )}
    </TouchableOpacity>
  );
}

// ── Home screen ───────────────────────────────────────────────────────────────
interface MergedAppUsage {
  appName: string;
  packageName: string;
  category?: string | null;
  dailyMinutes: number;
  totalMinutes: number;
  weeklyAvgMinutes?: number;
  iconUri?: string;
}
let memoryMostUsedCache: MergedAppUsage[] = [];
const MOST_USED_CACHE_KEY = "hadaf_most_used_apps_v4";

export default function HomeScreen() {
  const colors = useColors();
  const sub = useSubscription();
  const queryClient = useQueryClient();
  const insets = useSafeAreaInsets();
  const topPad = isWeb ? 24 : insets.top;
  const [showCal,   setShowCal]   = useState(false);
  const [showGoals, setShowGoals] = useState(false);
  const [showLogUsage, setShowLogUsage] = useState(false);
  const [showOptIn, setShowOptIn] = useState(false);
  const [showDoomTargetModal, setShowDoomTargetModal] = useState(false);
  const [showScreenTargetModal, setShowScreenTargetModal] = useState(false);
  const [targetDoomScore, setTargetDoomScore] = useState<number | null>(null);
  const [doomTargetLockedDay, setDoomTargetLockedDay] = useState<string | null>(null);
  const [refreshAnimKey, setRefreshAnimKey] = useState(0);
  const [localGoalsBackup, setLocalGoalsBackup] = useState<Goal[]>([]);
  const [dismissedGoalIds, setDismissedGoalIds] = useState<string[]>([]);
  const [targetDailyMinutes, setTargetDailyMinutes, isScreenTargetLockedToday] = useTargetMinutes();

  const loadLocalGoalSyncState = React.useCallback(async () => {
    try {
      const [backupRaw, dismissedRaw] = await Promise.all([
        AsyncStorage.getItem("@hadaf/local_goals_backup_v1"),
        AsyncStorage.getItem("@hadaf/dismissed_goal_cards_v1"),
      ]);
      if (backupRaw) {
        const parsed = JSON.parse(backupRaw);
        if (Array.isArray(parsed)) setLocalGoalsBackup(parsed);
      }
      if (dismissedRaw) {
        const parsedDismissed = JSON.parse(dismissedRaw);
        if (Array.isArray(parsedDismissed)) setDismissedGoalIds(parsedDismissed);
      } else {
        setDismissedGoalIds([]);
      }
    } catch {}
  }, []);

  const [liveNativeDoom, setLiveNativeDoom] = useState<number | null>(null);
  const activeDayRef = React.useRef<string>(localDayKey(new Date()));

  useEffect(() => {
    Promise.all([
      AsyncStorage.getItem(DOOM_TARGET_STORAGE_KEY),
      AsyncStorage.getItem(DOOM_TARGET_LOCKED_DAY_KEY),
    ])
      .then(([val, lockedDay]) => {
        if (val) {
          const num = Math.min(MAX_DOOM_TARGET, parseInt(val, 10));
          if (!isNaN(num) && num > 0) {
            setTargetDoomScore(num);
            setNativeDoomScoreTarget(num);
          }
        }
        if (isTargetLockedForDay(lockedDay)) {
          setDoomTargetLockedDay(lockedDay);
        }
      })
      .catch(() => {});

    const refreshLiveDoom = () => {
      // Midnight / new-day rollover check: immediately reset DoomScore & refresh fresh daily stats!
      const nowDay = localDayKey(new Date());
      if (nowDay !== activeDayRef.current) {
        activeDayRef.current = nowDay;
        setLiveNativeDoom(0);
        memoryMostUsedCache = [];
        setDeviceUsage([]);
        checkAndLoadStatsRef.current();
      }
      const live = getLiveDoomScore();
      if (live) setLiveNativeDoom(live.score);
    };
    refreshLiveDoom();
    // Point 2: Stream-sync DoomScore every 2s so Home card & floating mini-player stay 100% in sync on every phone
    const doomPoll = setInterval(refreshLiveDoom, 2000);

    void loadLocalGoalSyncState();
    return () => clearInterval(doomPoll);
  }, [loadLocalGoalSyncState]);

  const isDoomTargetLockedToday = isTargetLockedForDay(doomTargetLockedDay);

  const handleSaveTargetDoomScore = (target: number) => {
    const res = resolveDailyTargetUpdate({
      currentTarget: targetDoomScore ?? 60,
      nextTarget: target,
      lockedDay: doomTargetLockedDay,
      min: 15,
      max: MAX_DOOM_TARGET,
    });
    if (!res.allowed) return;
    setTargetDoomScore(res.target);
    setDoomTargetLockedDay(res.lockedDay);
    setNativeDoomScoreTarget(res.target);
    AsyncStorage.setItem(DOOM_TARGET_STORAGE_KEY, String(res.target)).catch(() => {});
    if (res.lockedDay) {
      AsyncStorage.setItem(DOOM_TARGET_LOCKED_DAY_KEY, res.lockedDay).catch(() => {});
    }
  };

  // Native device usage state
  const [deviceUsage, setDeviceUsage] = useState<MergedAppUsage[]>(memoryMostUsedCache);

  useEffect(() => {
    const todayKey = localDayKey(new Date());
    AsyncStorage.getItem(MOST_USED_CACHE_KEY).then((raw) => {
      if (raw) {
        try {
          const parsed = JSON.parse(raw);
          // Only hydrate daily cache if it belongs to TODAY so yesterday's usage never leaks into a new day's DoomScore
          const list = Array.isArray(parsed)
            ? null
            : parsed?.day === todayKey && Array.isArray(parsed?.items)
              ? parsed.items
              : null;
          if (list && list.length > 0) {
            const cleaned = list
              .filter((x: any) => !isCallOrSystemNoise(x?.appName, x?.packageName))
              .map((x: any) => ({
                ...x,
                category: normalizeAppCategory(x?.appName, x?.category, x?.packageName),
              }));
            memoryMostUsedCache = cleaned;
            setDeviceUsage(cleaned);
          }
        } catch {}
      }
    });
  }, []);
  const [nativePermGranted, setNativePermGranted] = useState(false);
  const [a11yGranted, setA11yGranted] = useState(true);
  const [overlayGranted, setOverlayGranted] = useState(true);
  const [showHomePermSheet, setShowHomePermSheet] = useState(false);
  const homePermPromptedRef = React.useRef(false);
  const [weeklySuggestions, setWeeklySuggestions] = useState<WeeklySuggestedApp[]>([]);
  const [weeklySuggestionKey, setWeeklySuggestionKey] = useState<string>("");
  const [showWeeklySuggestion, setShowWeeklySuggestion] = useState(false);
  const [savingWeeklyApps, setSavingWeeklyApps] = useState(false);
  const weeklySyncedRef = React.useRef(false);
  const [loadingStats, setLoadingStats] = useState(false);
  const [refreshing, setRefreshing] = useState(false);

  const { data: me, refetch: refetchMe } = useGetMe();
  const { data: rawGoals, refetch: refetchGoals } = useListGoals();
  const goals = React.useMemo(() => {
    const serverList = Array.isArray(rawGoals) ? rawGoals : [];
    const dismissedSet = new Set(dismissedGoalIds);
    const byId = new Map<string, Goal>();
    for (const g of serverList) byId.set(g.id, g);
    for (const lg of localGoalsBackup) {
      const matched = serverList.find(
        (s) => s.id === lg.id || (s.title === lg.title && s.startTime === lg.startTime)
      );
      if (matched) {
        const localUpdated = new Date(lg.updatedAt || 0).getTime();
        const serverUpdated = new Date(matched.updatedAt || 0).getTime();
        byId.set(
          matched.id,
          localUpdated >= serverUpdated ? { ...matched, status: lg.status, updatedAt: lg.updatedAt } : matched
        );
      } else {
        byId.set(lg.id, lg);
      }
    }
    // Filter out goals deleted/dismissed on the Goals page so Home Daily Goals stays 100% synced!
    return Array.from(byId.values()).filter((g) => {
      if ((g as any).archived === true) return false;
      if (dismissedSet.has(g.id) || dismissedSet.has(`${g.title}|${g.startTime}`)) {
        return false;
      }
      return true;
    });
  }, [rawGoals, localGoalsBackup, dismissedGoalIds]);

  useFocusEffect(
    React.useCallback(() => {
      void loadLocalGoalSyncState();
      void refetchGoals();
    }, [loadLocalGoalSyncState, refetchGoals])
  );
  const { data: rawAppUsage, refetch: refetchAppUsage } = useGetAppUsageSummary();
  const appUsage = Array.isArray(rawAppUsage) ? rawAppUsage : [];
  const { data: settings } = useGetUserSettings();
  const { data: rawFocusSessions, refetch: refetchFocusSessions } = useListFocusSessions();
  const focusSessions = Array.isArray(rawFocusSessions) ? rawFocusSessions : [];
  const { data: rawEntries, refetch: refetchEntries } = useListAppUsageEntries();
  const entries = Array.isArray(rawEntries) ? rawEntries : [];
  const updateSettings = useUpdateUserSettings();
  const createUsageEntry = useCreateAppUsageEntry();

  const { data: userProfile, refetch: refetchProfile } = useQuery({
    queryKey: ["userMe"],
    queryFn: () => customFetch<any>("/api/users/me"),
  });

  const { data: todayMoodData, refetch: refetchTodayMood } = useQuery({
    queryKey: ["todayMood"],
    queryFn: () => customFetch<any>("/api/mood-logs/today"),
  });

  const [showMoodModal, setShowMoodModal] = React.useState(false);
  const [isSavingMood, setIsSavingMood] = React.useState(false);
  const [moodLoggedLocal, setMoodLoggedLocal] = React.useState<{ day: string; label: string } | null>(null);

  useEffect(() => {
    const today = localDayKey(new Date());
    AsyncStorage.getItem("@hadaf/mood_logged_day_v1")
      .then((raw) => {
        if (raw) {
          const parsed = JSON.parse(raw);
          if (parsed?.day === today) {
            setMoodLoggedLocal(parsed);
          }
        }
      })
      .catch(() => {});
  }, []);

  const isMoodLoggedToday = Boolean(
    todayMoodData?.logged || (moodLoggedLocal && moodLoggedLocal.day === localDayKey(new Date()))
  );
  const loggedMoodLabel = (
    todayMoodData?.log?.moodLabel ||
    moodLoggedLocal?.label ||
    "LOGGED"
  ).toUpperCase();

  const handleSaveMood = async (score: number, label: string, note: string) => {
    setIsSavingMood(true);
    try {
      await customFetch("/api/mood-logs", {
        method: "POST",
        body: JSON.stringify({ moodScore: score, moodLabel: label, note }),
      });
      const rec = { day: localDayKey(new Date()), label };
      setMoodLoggedLocal(rec);
      AsyncStorage.setItem("@hadaf/mood_logged_day_v1", JSON.stringify(rec)).catch(() => {});
      setShowMoodModal(false);
      refetchTodayMood();
      refetchProfile();
    } catch (err) {
      console.error("[Home] Save mood error:", err);
    } finally {
      setIsSavingMood(false);
    }
  };

  const calculatedStreak = computeStreak(focusSessions);
  const streak = (userProfile?.currentStreak !== undefined && userProfile.currentStreak > 0)
    ? userProfile.currentStreak
    : calculatedStreak;

  const checkAndLoadStats = React.useCallback(async () => {
    console.log("[Home] checkAndLoadStats: Checking native device permission...");
    const perm = hasUsagePermission();
    console.log(`[Home] checkAndLoadStats: hasUsagePermission returned: ${perm}`);
    setNativePermGranted(perm);
    if (Platform.OS === "android" && isNativeAppBlockerSupported) {
      const pStatus = getPermissionStatus();
      setA11yGranted(pStatus.hasAccessibilityPermission);
      setOverlayGranted(pStatus.hasOverlayPermission);
      if ((!pStatus.hasAccessibilityPermission || !pStatus.hasOverlayPermission) && !homePermPromptedRef.current) {
        homePermPromptedRef.current = true;
        setTimeout(() => setShowHomePermSheet(true), 450);
      }
    }

    if (perm) {
      if (memoryMostUsedCache.length === 0) {
        setLoadingStats(true);
      }
      console.log("[Home] checkAndLoadStats: Loading native usage stats (daily & weekly)...");
      try {
        const daily = await getDeviceUsageStats(1);
        const weekly = await getDeviceUsageStats(7);
        console.log(`[Home] checkAndLoadStats: Fetched ${daily.length} daily and ${weekly.length} weekly apps`);

        // Merge union of today's apps and weekly apps, sorted by today's daily screen time descending
        const pkgMap = new Map<string, MergedAppUsage>();
        for (const d of daily) {
          if (isCallOrSystemNoise(d.appName, d.packageName)) continue;
          const w = weekly.find((x) => x.packageName === d.packageName || x.appName === d.appName);
          const total7 = w ? Math.max(w.totalMinutes, d.totalMinutes) : d.totalMinutes;
          const normCat = normalizeAppCategory(d.appName, d.category, d.packageName);
          pkgMap.set(d.packageName || d.appName, {
            appName: d.appName,
            packageName: d.packageName,
            category: normCat,
            dailyMinutes: d.totalMinutes,
            totalMinutes: total7,
            weeklyAvgMinutes: Math.max(1, Math.round(total7 / 7)),
            iconUri: d.iconUri || w?.iconUri || undefined,
          });
        }
        for (const w of weekly) {
          if (isCallOrSystemNoise(w.appName, w.packageName)) continue;
          const key = w.packageName || w.appName;
          if (!pkgMap.has(key)) {
            const d = daily.find((x) => x.packageName === w.packageName || x.appName === w.appName);
            const normCat = normalizeAppCategory(w.appName, w.category, w.packageName);
            pkgMap.set(key, {
              appName: w.appName,
              packageName: w.packageName,
              category: normCat,
              dailyMinutes: d ? d.totalMinutes : 0,
              totalMinutes: w.totalMinutes,
              weeklyAvgMinutes: Math.max(1, Math.round(w.totalMinutes / 7)),
              iconUri: w.iconUri || d?.iconUri || undefined,
            });
          }
        }
        const combined: MergedAppUsage[] = Array.from(pkgMap.values()).sort(
          (a, b) => b.dailyMinutes - a.dailyMinutes || b.totalMinutes - a.totalMinutes
        );

        setDeviceUsage(combined);
        memoryMostUsedCache = combined;
        setLoadingStats(false);
        AsyncStorage.setItem(
          MOST_USED_CACHE_KEY,
          JSON.stringify({ day: localDayKey(new Date()), items: combined })
        ).catch(() => {});

        // Non-blocking background sync to backend database so UI / pull-to-refresh never waits or freezes!
        const activeTodayApps = combined.filter((a) => a.dailyMinutes > 0).slice(0, 8);
        if (activeTodayApps.length > 0) {
          void (async () => {
            try {
              await Promise.allSettled(
                activeTodayApps.map((app) =>
                  customFetch("/api/app-usage", {
                    method: "POST",
                    body: JSON.stringify({
                      appName: app.appName,
                      category: app.category ?? undefined,
                      durationMinutes: app.dailyMinutes,
                    }),
                  })
                )
              );
              void refetchAppUsage();
            } catch {}
          })();
        }

        // Weekly Top-5 sync & next-week >5h Penalty/Cool Down suggestion check
        if (!weeklySyncedRef.current && combined.length > 0) {
          weeklySyncedRef.current = true;
          const top5Weekly = [...combined]
            .sort((a, b) => (b.totalMinutes || b.dailyMinutes) - (a.totalMinutes || a.dailyMinutes))
            .slice(0, 5)
            .map((a) => ({
              appName: a.appName,
              packageName: a.packageName,
              category: a.category,
              weeklyMinutes: a.totalMinutes || a.dailyMinutes,
              dailyAvgMinutes: a.weeklyAvgMinutes || Math.round((a.totalMinutes || a.dailyMinutes) / 7),
            }));
          void (async () => {
            try {
              await customFetch("/api/penalty-apps/weekly-sync", {
                method: "POST",
                body: JSON.stringify({ apps: top5Weekly }),
              });
              const res = await customFetch<{
                weekKey?: string;
                suggestions?: WeeklySuggestedApp[];
                customApps?: { appName: string; packageName?: string | null }[];
              }>("/api/penalty-apps/suggestions");

              const customPkgs = (res?.customApps ?? [])
                .map((c) => c.packageName)
                .filter((p): p is string => Boolean(p));
              if (customPkgs.length > 0) {
                setNativeCustomPenaltyPackages(customPkgs);
              }

              if (res?.weekKey && Array.isArray(res.suggestions) && res.suggestions.length > 0) {
                const seenKey = await AsyncStorage.getItem("@hadaf/weekly_penalty_prompt_seen_v1");
                if (seenKey !== res.weekKey) {
                  setWeeklySuggestionKey(res.weekKey);
                  setWeeklySuggestions(res.suggestions);
                  setShowWeeklySuggestion(true);
                }
              }
            } catch {}
          })();
        }
      } catch (err: any) {
        console.error("[Home] checkAndLoadStats: Failed to query native stats:", err.message || err);
      } finally {
        setLoadingStats(false);
        console.log("[Home] checkAndLoadStats: Loading complete.");
      }
    }
  }, [refetchAppUsage]);

  const checkAndLoadStatsRef = React.useRef(checkAndLoadStats);
  useEffect(() => {
    checkAndLoadStatsRef.current = checkAndLoadStats;
  }, [checkAndLoadStats]);

  // Monitor mount and app foreground resumes (returning from Settings)
  useEffect(() => {
    console.log("[Home] App mounted. Performing initial stats and permission check...");
    checkAndLoadStatsRef.current();

    const sub = AppState.addEventListener("change", (nextState) => {
      console.log(`[Home] AppState changed to: ${nextState}`);
      if (nextState === "active") {
        console.log("[Home] App resumed. Re-checking permission and stats...");
        checkAndLoadStatsRef.current();
      }
    });

    return () => {
      console.log("[Home] App unmounted. Removing AppState listener.");
      sub.remove();
    };
  }, []);

  // Merge device usage with server usage — device data takes priority when available
  interface DisplayAppUsage {
    appName: string;
    packageName?: string;
    category?: string | null;
    dailyMinutes: number;
    totalMinutes: number;
    weeklyAvgMinutes: number;
    iconUri?: string;
  }

  const todayKeyStr = localDayKey(new Date());
  const weekCutoffMs = Date.now() - 7 * 86_400_000;

  // Build accurate fallback daily & weekly avg per app from server entries (deduped per day)
  const fallbackServerUsage = React.useMemo<DisplayAppUsage[]>(() => {
    if (entries.length > 0) {
      const perAppDay = new Map<string, { appName: string; category?: string | null; day: string; mins: number }>();
      for (const e of entries) {
        const ts = new Date(e.loggedAt).getTime();
        if (ts < weekCutoffMs) continue;
        const day = localDayKey(new Date(e.loggedAt));
        const key = `${e.appName.toLowerCase()}|${day}`;
        const prev = perAppDay.get(key);
        if (!prev || e.durationMinutes >= prev.mins) {
          perAppDay.set(key, { appName: e.appName, category: e.category, day, mins: e.durationMinutes });
        }
      }
      const activeDaysSet = new Set<string>();
      const byApp = new Map<string, { appName: string; category?: string | null; todayMins: number; weekMins: number }>();
      for (const item of perAppDay.values()) {
        activeDaysSet.add(item.day);
        const k = item.appName.toLowerCase();
        const cur = byApp.get(k) ?? { appName: item.appName, category: item.category, todayMins: 0, weekMins: 0 };
        cur.weekMins += item.mins;
        if (item.day === todayKeyStr) cur.todayMins = Math.max(cur.todayMins, item.mins);
        byApp.set(k, cur);
      }
      const numDays = Math.max(1, activeDaysSet.size);
      return Array.from(byApp.values())
        .map((a) => ({
          appName: a.appName,
          category: a.category,
          dailyMinutes: a.todayMins,
          totalMinutes: a.weekMins,
          weeklyAvgMinutes: Math.max(1, Math.round(a.weekMins / numDays)),
        }))
        .sort((a, b) => b.dailyMinutes - a.dailyMinutes || b.totalMinutes - a.totalMinutes);
    }
    return appUsage.map((a) => ({
      appName: a.appName,
      category: a.category,
      dailyMinutes: a.totalMinutes,
      totalMinutes: a.totalMinutes,
      weeklyAvgMinutes: Math.max(1, Math.round(a.totalMinutes / 7)),
    }));
  }, [entries, appUsage, todayKeyStr, weekCutoffMs]);

  const mergedUsage: DisplayAppUsage[] =
    deviceUsage.length > 0
      ? deviceUsage
          .filter((d) => !isCallOrSystemNoise(d.appName, d.packageName))
          .map((d) => ({
            appName: d.appName,
            packageName: d.packageName,
            category: normalizeAppCategory(d.appName, d.category, d.packageName),
            dailyMinutes: d.dailyMinutes,
            totalMinutes: d.totalMinutes,
            weeklyAvgMinutes: d.weeklyAvgMinutes || Math.max(1, Math.round((d.totalMinutes || d.dailyMinutes) / 7)),
            iconUri: d.iconUri,
          }))
      : fallbackServerUsage
          .filter((d) => !isCallOrSystemNoise(d.appName, d.packageName))
          .map((d) => ({
            ...d,
            category: normalizeAppCategory(d.appName, d.category, d.packageName),
          }));

  const handlePullRefresh = React.useCallback(async () => {
    setRefreshing(true);
    Haptics.selectionAsync();
    try {
      await loadLocalGoalSyncState();
      // Refresh all Home cards (screen time, DoomScore, most used apps, goals, mood, streak) EXCEPT AI messages
      await Promise.allSettled([
        checkAndLoadStats(),
        refetchMe(),
        refetchProfile(),
        refetchTodayMood(),
        refetchGoals(),
        refetchFocusSessions(),
        refetchAppUsage(),
        refetchEntries(),
      ]);
    } finally {
      setRefreshing(false);
      // Replay fresh counter, progress bar, and card entrance animations!
      setRefreshAnimKey((k) => k + 1);
    }
  }, [
    checkAndLoadStats,
    refetchMe,
    refetchProfile,
    refetchTodayMood,
    refetchGoals,
    refetchFocusSessions,
    refetchAppUsage,
    refetchEntries,
  ]);

  const handleOpenLogUsage = () => {
    Haptics.selectionAsync();
    console.log(`[Home] handleOpenLogUsage called. nativePermGranted: ${nativePermGranted}`);
    if (nativePermGranted) {
      // Already have real data — refresh and auto-sync in background, no modal needed!
      checkAndLoadStats();
    } else {
      // Permission not granted — open settings directly!
      handleRequestPermission();
    }
  };

  const handleRequestPermission = () => {
    console.log("[Home] handleRequestPermission: Requesting native permission (redirecting to Settings)...");
    void requestUsagePermission();

    // Set server flag to opted-in
    console.log("[Home] handleRequestPermission: Saving opt-in flag to backend server settings...");
    updateSettings.mutate(
      { data: { usageTrackingOptIn: true } },
      {
        onSuccess: () => {
          console.log("[Home] handleRequestPermission: Saved opt-in to server successfully.");
          setShowOptIn(false);
        },
        onError: (err) => {
          console.error("[Home] handleRequestPermission: Failed to save opt-in to server:", err);
        }
      }
    );
  };

  const handleLogUsage = (apps: { name: string; category: string; minutes: number }[]) => {
    let remaining = apps.length;
    apps.forEach(app => {
      createUsageEntry.mutate(
        { data: { appName: app.name, category: app.category, durationMinutes: app.minutes } },
        {
          onSuccess: () => {
            remaining--;
            if (remaining === 0) { refetchAppUsage(); setShowLogUsage(false); }
          },
        }
      );
    });
  };

  const firstName = (me?.name ?? me?.email ?? "there").split(" ")[0].split("@")[0];
  const hour = new Date().getHours();
  const timeOfDay = hour < 12 ? "Morning" : hour < 18 ? "Afternoon" : "Evening";

  const pendingGoals = goals.filter(g => g.status === "pending").length;
  const doneGoals    = goals.filter(g => g.status === "done").length;

  // Most Used Apps list: sorted strictly by today's daily screen time activity (with weekly average below each app)
  const sortedByToday = [...mergedUsage].sort(
    (a, b) => b.dailyMinutes - a.dailyMinutes || b.totalMinutes - a.totalMinutes
  );
  const usedTodayApps = sortedByToday.filter((a) => a.dailyMinutes > 0);
  const topApps = (usedTodayApps.length > 0 ? usedTodayApps : sortedByToday).slice(0, 5);
  const maxAppMinutes = Math.max(1, ...topApps.map((a) => a.dailyMinutes));

  // Total Screen Time: accurate sum of ALL apps used today (matches Android Digital Wellbeing & Analytics)
  const totalScreenMinutes = mergedUsage.reduce((sum, app) => sum + app.dailyMinutes, 0);

  // Sync live daily screen time down to native so the floating mini-player stays 100% accurate
  useEffect(() => {
    if (totalScreenMinutes >= 0) {
      syncNativeScreenTimeMinutes(totalScreenMinutes);
    }
  }, [totalScreenMinutes]);

  // Auto-attach top 3 apps from the top 5 most used apps to the first Daily Goal created during Sign-Up
  // as soon as the user grants Screen Time / Usage Access permission!
  const signupGoalAttachedRef = React.useRef(false);
  useEffect(() => {
    if (signupGoalAttachedRef.current) return;
    if (!nativePermGranted || topApps.length === 0 || goals.length === 0) return;

    const top3 = pickTop3FromTop5MostUsed(topApps);
    if (top3.length === 0) return;

    void (async () => {
      try {
        const pendingGoalId = await AsyncStorage.getItem(SIGNUP_GOAL_NEEDS_TOP3_KEY);
        if (!pendingGoalId) return;
        const target =
          goals.find((g) => g.id === pendingGoalId) ??
          goals.find((g) => g.type === "daily" && g.status === "pending" && (!g.blockedApps || g.blockedApps.length === 0));
        if (!target) return;

        signupGoalAttachedRef.current = true;
        const updatedGoals = goals.map((g) =>
          g.id === target.id ? { ...g, blockApps: true, blockedApps: top3 } : g
        );
        await AsyncStorage.setItem("@hadaf/local_goals_backup_v1", JSON.stringify(updatedGoals)).catch(() => {});
        queryClient.setQueryData(getListGoalsQueryKey(), updatedGoals);
        void syncGoalAutomation(updatedGoals);

        if (!target.id.startsWith("local-")) {
          await customFetch(`/api/goals/${target.id}`, {
            method: "PATCH",
            body: JSON.stringify({ blockApps: true, blockedApps: top3 }),
          }).catch(() => {});
        }
        await AsyncStorage.removeItem(SIGNUP_GOAL_NEEDS_TOP3_KEY).catch(() => {});
        void refetchGoals();
      } catch {}
    })();
  }, [nativePermGranted, topApps, goals, queryClient, refetchGoals]);

  // DoomScore baseline for brand-new users: starts at 0 from the moment they first log in!
  const [newUserDoomBaseline, setNewUserDoomBaseline] = useState<{
    firstLoginDay: string;
    baselineMinutes: number;
  } | null>(null);
  const [baselineLoaded, setBaselineLoaded] = useState(false);

  // Returning users: DoomScore is calculated strictly from Instagram, Snapchat, Facebook, and X (Twitter).
  // New users on Day 1: starts at 0 at login; only post-login social scrolling increases DoomScore.
  const coreDoomApps = mergedUsage.filter((app) =>
    isCoreDoomScoreApp(app.appName, app.packageName)
  );
  const coreDoomMinutesToday = coreDoomApps.reduce((sum, app) => sum + app.dailyMinutes, 0);

  const userIdForBaseline = me?.id || userProfile?.id || null;
  const userCreatedAtStr = (me as any)?.createdAt || userProfile?.createdAt || null;

  useEffect(() => {
    if (!userIdForBaseline) return;
    let cancelled = false;
    const key = `@hadaf/new_user_doom_baseline_v1:${userIdForBaseline}`;
    AsyncStorage.getItem(key)
      .then((raw) => {
        if (cancelled) return;
        if (raw) {
          try {
            const parsed = JSON.parse(raw);
            if (parsed && typeof parsed.firstLoginDay === "string") {
              setNewUserDoomBaseline(parsed);
              setBaselineLoaded(true);
              return;
            }
          } catch {}
        }
        // Check if this user signed up today (new user)
        const isBrandNewToday = Boolean(
          userCreatedAtStr && localDayKey(new Date(userCreatedAtStr)) === todayKeyStr
        );
        if (isBrandNewToday) {
          const record = {
            firstLoginDay: todayKeyStr,
            baselineMinutes: coreDoomMinutesToday,
          };
          setNewUserDoomBaseline(record);
          setBaselineLoaded(true);
          AsyncStorage.setItem(key, JSON.stringify(record)).catch(() => {});
          // Immediately reset native DoomScore to 0 so new users NEVER start at 100!
          resetNativeDoomScoreForNewUser();
          setLiveNativeDoom(0);
        } else {
          // Existing user: mark sentinel so we don't treat them as a new user
          const record = { firstLoginDay: "existing", baselineMinutes: 0 };
          setNewUserDoomBaseline(record);
          setBaselineLoaded(true);
          AsyncStorage.setItem(key, JSON.stringify(record)).catch(() => {});
        }
      })
      .catch(() => {
        if (!cancelled) setBaselineLoaded(true);
      });
    return () => {
      cancelled = true;
    };
  }, [userIdForBaseline, userCreatedAtStr, todayKeyStr, coreDoomMinutesToday]);

  const isNewUserFirstDay = Boolean(
    newUserDoomBaseline && newUserDoomBaseline.firstLoginDay === todayKeyStr
  );

  // If new user on Day 1 and baseline was saved as 0 before native usage finished loading,
  // capture the initial pre-login social minutes once so pre-login scrolling doesn't jump DoomScore to 100.
  useEffect(() => {
    if (
      isNewUserFirstDay &&
      userIdForBaseline &&
      newUserDoomBaseline &&
      newUserDoomBaseline.baselineMinutes === 0 &&
      coreDoomMinutesToday > 0 &&
      (liveNativeDoom === null || liveNativeDoom === 0)
    ) {
      const updated = {
        firstLoginDay: todayKeyStr,
        baselineMinutes: coreDoomMinutesToday,
      };
      setNewUserDoomBaseline(updated);
      AsyncStorage.setItem(
        `@hadaf/new_user_doom_baseline_v1:${userIdForBaseline}`,
        JSON.stringify(updated)
      ).catch(() => {});
      resetNativeDoomScoreForNewUser();
      setLiveNativeDoom(0);
    }
  }, [isNewUserFirstDay, userIdForBaseline, newUserDoomBaseline, coreDoomMinutesToday, liveNativeDoom, todayKeyStr]);

  const { score: computedDoomScore } = computeDoomScoreFromApps(mergedUsage, {
    isNewUserFirstDay,
    baselineMinutes: newUserDoomBaseline?.baselineMinutes ?? 0,
    maxMinutesScale: 120,
  });

  // Sync DoomScore with native AccessibilityService & mini-player (ONLY for returning users or post-login new user increments)
  useEffect(() => {
    if (!baselineLoaded) return;
    if (isNewUserFirstDay) return; // New user starts strictly at 0; live AccessibilityService increments from 0 as they scroll!
    if (computedDoomScore > 0 && (liveNativeDoom === null || liveNativeDoom === 0)) {
      syncInitialNativeDoomScore(computedDoomScore);
      const updated = getLiveDoomScore();
      if (updated) setLiveNativeDoom(updated.score);
    }
  }, [baselineLoaded, isNewUserFirstDay, computedDoomScore, liveNativeDoom]);

  const doomScore = isNewUserFirstDay
    ? (liveNativeDoom !== null ? liveNativeDoom : 0)
    : (liveNativeDoom !== null && liveNativeDoom > 0 ? Math.max(liveNativeDoom, computedDoomScore) : computedDoomScore);

  // Weekly average screen time (ALL apps, matching Total Screen Time)
  const avgScreenTime = React.useMemo(() => {
    if (mergedUsage.length > 0 && deviceUsage.length > 0) {
      const totalWeeklyAllApps = mergedUsage.reduce(
        (sum, app) => sum + (app.totalMinutes || app.dailyMinutes),
        0
      );
      return Math.round(totalWeeklyAllApps / 7);
    }
    const perDayAll = new Map<string, number>();
    const perAppDayMax = new Map<string, { day: string; mins: number }>();
    for (const entry of entries) {
      const entryDate = new Date(entry.loggedAt);
      const diffDays = Math.ceil(Math.abs(Date.now() - entryDate.getTime()) / 86_400_000);
      if (diffDays <= 7) {
        const dayStr = localDayKey(entryDate);
        const key = `${dayStr}|${entry.appName.toLowerCase()}`;
        const prev = perAppDayMax.get(key);
        if (!prev || entry.durationMinutes >= prev.mins) {
          perAppDayMax.set(key, { day: dayStr, mins: entry.durationMinutes });
        }
      }
    }
    for (const item of perAppDayMax.values()) {
      perDayAll.set(item.day, (perDayAll.get(item.day) ?? 0) + item.mins);
    }
    if (perDayAll.size === 0) return totalScreenMinutes;
    const sum = Array.from(perDayAll.values()).reduce((a, b) => a + b, 0);
    return Math.round(sum / perDayAll.size);
  }, [mergedUsage, deviceUsage.length, entries, totalScreenMinutes]);

  // Weekly average core social (Instagram, Snapchat, Facebook, X) minutes for avgDoomScore
  const avgSocialMinutes = React.useMemo(() => {
    if (coreDoomApps.length > 0 && deviceUsage.length > 0) {
      const totalWeeklyCore = coreDoomApps.reduce(
        (sum, app) => sum + (app.totalMinutes || app.dailyMinutes),
        0
      );
      return Math.round(totalWeeklyCore / 7);
    }
    return isNewUserFirstDay ? 0 : coreDoomMinutesToday;
  }, [coreDoomApps, deviceUsage.length, coreDoomMinutesToday, isNewUserFirstDay]);

  const avgDoomScore = avgSocialMinutes <= 0 ? 0 : Math.min(100, Math.round((avgSocialMinutes / 120) * 100));

  const progressColor = doomScore < 30 ? "#4ade80" : doomScore < 70 ? "#facc15" : "#f87171";

  // Point 11: Alert notification whenever daily screen time exceeds target OR DoomScore exceeds target DoomScore
  useEffect(() => {
    if (totalScreenMinutes <= 0 && doomScore <= 0) return;
    void checkAndNotifyTargetAlerts({
      totalScreenMinutes,
      targetDailyMinutes,
      doomScore,
      targetDoomScore,
    });
  }, [totalScreenMinutes, targetDailyMinutes, doomScore, targetDoomScore]);

  const dailyGoalsOnly = goals.filter((g) => g.type === "daily");
  const displayDailyGoals = dailyGoalsOnly.length > 0 ? dailyGoalsOnly : goals;
  const doneDailyCount = displayDailyGoals.filter((g) => g.status === "done").length;

  return (
    <View style={[styles.root, { backgroundColor: colors.background }]}>
      <AnimatedBackground />
      <CalendarModal visible={showCal} onClose={() => setShowCal(false)} />
      <GoalsStatusModal visible={showGoals} onClose={() => setShowGoals(false)} goals={goals} />
      <TargetDoomScoreModal
        visible={showDoomTargetModal}
        currentTarget={targetDoomScore}
        currentDoomScore={doomScore}
        lockedToday={isDoomTargetLockedToday}
        onSave={handleSaveTargetDoomScore}
        onClose={() => setShowDoomTargetModal(false)}
      />
      <TargetScreenTimeModal
        visible={showScreenTargetModal}
        currentTarget={targetDailyMinutes}
        currentScreenMinutes={totalScreenMinutes}
        lockedToday={isScreenTargetLockedToday}
        onSave={(mins) => { setTargetDailyMinutes(mins); }}
        onClose={() => setShowScreenTargetModal(false)}
      />
      <SelectAppsModal
        visible={showLogUsage}
        onClose={() => setShowLogUsage(false)}
        onSubmit={handleLogUsage}
        submitting={createUsageEntry.isPending}
      />
      <UsageOptInModal
        visible={showOptIn}
        onClose={() => setShowOptIn(false)}
        onEnable={handleRequestPermission}
        enabling={updateSettings.isPending}
      />
      <PermissionBottomSheet
        visible={showHomePermSheet}
        title="Enable Hadaf Protections"
        subtitle="Allow Accessibility & Overlay so the floating DoomScore mini-player and instant app blocking work seamlessly."
        items={["accessibility", "overlay"]}
        onAllGranted={() => {
          setA11yGranted(true);
          setOverlayGranted(true);
        }}
        onClose={() => {
          setShowHomePermSheet(false);
          if (Platform.OS === "android" && isNativeAppBlockerSupported) {
            const pStatus = getPermissionStatus();
            setA11yGranted(pStatus.hasAccessibilityPermission);
            setOverlayGranted(pStatus.hasOverlayPermission);
          }
        }}
      />
      <WeeklyPenaltySuggestionModal
        visible={showWeeklySuggestion}
        apps={weeklySuggestions}
        saving={savingWeeklyApps}
        onConfirm={async (selected) => {
          setSavingWeeklyApps(true);
          try {
            const res = await customFetch<{
              customApps?: { appName: string; packageName?: string | null }[];
            }>("/api/penalty-apps/add", {
              method: "POST",
              body: JSON.stringify({
                apps: selected.map((a) => ({ appName: a.appName, packageName: a.packageName })),
              }),
            });
            const allPkgs = (res?.customApps ?? [])
              .map((c) => c.packageName)
              .filter((p): p is string => Boolean(p));
            if (allPkgs.length > 0) setNativeCustomPenaltyPackages(allPkgs);
            if (weeklySuggestionKey) {
              await AsyncStorage.setItem("@hadaf/weekly_penalty_prompt_seen_v1", weeklySuggestionKey);
            }
          } catch {}
          setSavingWeeklyApps(false);
          setShowWeeklySuggestion(false);
        }}
        onDismiss={() => {
          if (weeklySuggestionKey) {
            AsyncStorage.setItem("@hadaf/weekly_penalty_prompt_seen_v1", weeklySuggestionKey).catch(() => {});
          }
          setShowWeeklySuggestion(false);
        }}
      />

      <ScrollView scrollEventThrottle={16} decelerationRate="normal" 
        style={styles.scroll}
        contentContainerStyle={[
          styles.content,
          { paddingTop: topPad + 20, paddingBottom: isWeb ? 34 + 84 : 100 },
        ]}
        showsVerticalScrollIndicator={false}
        refreshControl={
          <RefreshControl
            refreshing={refreshing}
            onRefresh={handlePullRefresh}
            tintColor="#000"
            colors={["#000000"]}
          />
        }
      >

        {/* ── Free Trial Ended Notice (only Home & Focus remain unlocked) ── */}
        {sub.isLimited && (
          <TouchableOpacity
            activeOpacity={0.86}
            onPress={() => {
              Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Medium);
              router.push("/subscription" as any);
            }}
            style={{
              backgroundColor: "#FFFFFF",
              borderRadius: 20,
              padding: 14,
              flexDirection: "row",
              alignItems: "center",
              gap: 12,
              borderWidth: 1,
              borderColor: "rgba(0,0,0,0.06)",
            }}
          >
            <View style={{ width: 40, height: 40, borderRadius: 12, backgroundColor: "#F4F4F5", alignItems: "center", justifyContent: "center" }}>
              <MaterialIcons name="lock" size={19} color="#0B0D14" />
            </View>
            <View style={{ flex: 1 }}>
              <Text style={{ fontSize: 14, fontFamily: "Inter_700Bold", color: "#0B0D14" }}>
                Free trial ended
              </Text>
              <Text style={{ fontSize: 12, fontFamily: "Inter_400Regular", color: "#71717A", marginTop: 1 }}>
                Home &amp; Focus stay unlocked · Upgrade for Pro
              </Text>
            </View>
            <View style={{ backgroundColor: "#0B0D14", borderRadius: 10, paddingHorizontal: 11, paddingVertical: 6 }}>
              <Text style={{ fontSize: 12, fontFamily: "Inter_600SemiBold", color: "#FFFFFF" }}>
                Upgrade
              </Text>
            </View>
          </TouchableOpacity>
        )}

        {/* ── AI Coach Reality Check & Motivation Widget (auto-refreshes every 1m, not on manual swipe) ── */}
        <AiCoachWidget firstName={firstName} />

        {/* ── Two stat cards (Screen Time & Clickable DoomScore with Target) ── */}
        {refreshing ? (
          <StatCardRowSkeleton />
        ) : (
        <Animated.View
          key={`stat-row-${refreshAnimKey}`}
          entering={isWeb ? undefined : FadeInDown.delay(60).springify()}
          style={styles.statRow}
        >
          {/* Screen Time (Clickable to set Daily Target Screen Time) */}
          <TouchableOpacity
            style={styles.statCard}
            activeOpacity={0.85}
            onPress={() => {
              Haptics.selectionAsync();
              if (sub.isLimited) {
                router.push("/subscription" as any);
                return;
              }
              setShowScreenTargetModal(true);
            }}
          >
            <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between" }}>
              <Text style={styles.statLabel}>SCREEN TIME</Text>
              <MaterialIcons name="tune" size={13} color="rgba(255,255,255,0.65)" />
            </View>
            <ScreenTimeCounter
              targetMinutes={totalScreenMinutes}
              delay={120}
              animKey={refreshAnimKey}
              style={styles.statNumber}
            />
            <View style={{ borderTopWidth: 1, borderTopColor: "rgba(255,255,255,0.12)", paddingTop: 7, marginTop: 7, gap: 4 }}>
              <View style={{ flexDirection: "row", justifyContent: "space-between", alignItems: "center" }}>
                <Text style={{ fontSize: 9, fontFamily: "Inter_600SemiBold", color: "rgba(255,255,255,0.5)", letterSpacing: 0.8 }}>
                  DAILY TARGET
                </Text>
                <Text style={{ fontSize: 9, fontFamily: "Inter_700Bold", color: totalScreenMinutes > targetDailyMinutes ? "#f87171" : "#4ade80" }}>
                  {formatDuration(targetDailyMinutes)}
                </Text>
              </View>
              <View style={{ flexDirection: "row", justifyContent: "space-between", alignItems: "center" }}>
                <Text style={{ fontSize: 9, fontFamily: "Inter_600SemiBold", color: "rgba(255,255,255,0.5)", letterSpacing: 0.8 }}>
                  WEEKLY AVG
                </Text>
                <Text style={{ fontSize: 9, fontFamily: "Inter_700Bold", color: "#fff" }}>
                  {formatDuration(avgScreenTime)}
                </Text>
              </View>
            </View>
          </TouchableOpacity>

          {/* DoomScore (Clickable to set Target DoomScore — clean symmetrical layout, zero overflow!) */}
          <TouchableOpacity
            style={styles.statCard}
            activeOpacity={0.85}
            onPress={() => {
              Haptics.selectionAsync();
              if (sub.isLimited) {
                router.push("/subscription" as any);
                return;
              }
              setShowDoomTargetModal(true);
            }}
          >
            <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between" }}>
              <Text style={styles.statLabel}>DOOMSCORE</Text>
              <MaterialIcons name="tune" size={13} color="rgba(255,255,255,0.65)" />
            </View>

            <CounterNumber
              target={doomScore}
              delay={180}
              animKey={refreshAnimKey}
              style={styles.statNumber}
            />

            <AnimatedProgressBar
              percent={doomScore / 100}
              delay={300}
              animKey={refreshAnimKey}
              height={5}
              radius={3}
              trackColor="rgba(255,255,255,0.2)"
              fillColor={progressColor}
            />
            <View style={{ borderTopWidth: 1, borderTopColor: "rgba(255,255,255,0.12)", paddingTop: 7, marginTop: 7, gap: 4 }}>
              <View style={{ flexDirection: "row", justifyContent: "space-between", alignItems: "center" }}>
                <Text style={{ fontSize: 9, fontFamily: "Inter_600SemiBold", color: "rgba(255,255,255,0.5)", letterSpacing: 0.8 }}>
                  TARGET
                </Text>
                <Text
                  numberOfLines={1}
                  style={{
                    fontSize: 9,
                    fontFamily: "Inter_700Bold",
                    color: doomScore <= (targetDoomScore ?? 60) ? "#4ade80" : "#f87171",
                  }}
                >
                  ≤ {targetDoomScore ?? 60} pts
                </Text>
              </View>
              <View style={{ flexDirection: "row", justifyContent: "space-between", alignItems: "center" }}>
                <Text style={{ fontSize: 9, fontFamily: "Inter_600SemiBold", color: "rgba(255,255,255,0.5)", letterSpacing: 0.8 }}>
                  WEEKLY AVG
                </Text>
                <Text style={{ fontSize: 9, fontFamily: "Inter_700Bold", color: "#fff" }}>
                  {avgDoomScore} pts
                </Text>
              </View>
            </View>
          </TouchableOpacity>
        </Animated.View>
        )}

        {/* ── Most Used Apps ── */}
        {refreshing || loadingStats ? (
          <CardSkeleton rows={4} />
        ) : (
        <Animated.View
          key={`apps-card-${refreshAnimKey}`}
          entering={isWeb ? undefined : FadeInDown.delay(130).springify()}
          style={styles.appsCard}
        >
          <View style={styles.appsHeader}>
            <Text style={styles.appsHeaderLabel}>MOST USED APPS</Text>
            <TouchableOpacity onPress={handleOpenLogUsage} hitSlop={10} style={styles.appsHeaderAddBtn}>
              <MaterialIcons name="add" size={16} color="#333" />
            </TouchableOpacity>
          </View>
          {loadingStats ? (
            <HadafInlineLoader message="Syncing screen time..." compact light />
          ) : (!nativePermGranted && Platform.OS !== "web") ? (
            <TouchableOpacity
              onPress={handleRequestPermission}
              activeOpacity={0.8}
              style={{ alignItems: "center", paddingVertical: 14, gap: 8 }}
            >
              <MaterialIcons name="security" size={24} color={colors.primary} />
              <Text style={{ fontSize: 13, fontFamily: "Inter_600SemiBold", color: "#222", textAlign: "center" }}>
                Enable Permission to View Most Used Apps
              </Text>
              <Text style={{ fontSize: 11, fontFamily: "Inter_400Regular", color: "#888", textAlign: "center", paddingHorizontal: 20, lineHeight: 16 }}>
                Hadaf reads local app statistics to block distracting apps and compute your daily DoomScore.
              </Text>
            </TouchableOpacity>
          ) : (
            <>
              {topApps.length === 0 && (
                <Text style={{ fontSize: 13, fontFamily: "Inter_400Regular", color: "#999", paddingVertical: 8 }}>
                  No usage logged yet.
                </Text>
              )}
              {topApps.map((app, i) => (
                <AppRow
                  key={`${app.appName}-${refreshAnimKey}`}
                  app={app}
                  index={i}
                  last={i === topApps.length - 1}
                  maxMinutes={maxAppMinutes}
                  animKey={refreshAnimKey}
                />
              ))}
            </>
          )}
        </Animated.View>
        )}

        {/* ── Three oval accent cards (Daily Goals in Light Blue, Mood, Streaks) ── */}
        <Animated.View
          key={`oval-row-${refreshAnimKey}`}
          entering={isWeb ? undefined : FadeInDown.delay(180).springify()}
          style={styles.ovalRow}
        >
          <OvalCard
            bg="#DBEAFE"
            iconColor="#0284C7"
            icon="checklist"
            label1="DAILY"
            label2="GOALS"
            badgeText="VIEW"
            badgeBg="#0284C7"
            onPress={() => {
              Haptics.selectionAsync();
              if (sub.isLimited) {
                router.push("/subscription" as any);
                return;
              }
              setShowGoals(true);
            }}
          />
          <OvalCard
            bg={isMoodLoggedToday ? "#e8f5e9" : "#fff3e0"}
            iconColor={isMoodLoggedToday ? "#2e7d32" : "#d84315"}
            icon="self-improvement"
            label1="MOOD"
            label2={isMoodLoggedToday ? loggedMoodLabel : "CHECK"}
            badgeText={isMoodLoggedToday ? "LOGGED" : "CHECK IN"}
            badgeBg={isMoodLoggedToday ? "#2e7d32" : "#d84315"}
            disabled={isMoodLoggedToday}
            onPress={() => {
              if (isMoodLoggedToday) return;
              Haptics.selectionAsync();
              if (sub.isLimited) {
                router.push("/subscription" as any);
                return;
              }
              setShowMoodModal(true);
            }}
          />
          <OvalCard
            bg="#fff3e0"
            iconColor="#d84315"
            icon="local-fire-department"
            label1="STREAKS"
            label2={streak > 0 ? `${streak} ${streak === 1 ? "DAY" : "DAYS"}` : "0 DAYS"}
            badgeText={`${streak}d`}
            badgeBg="#d84315"
            onPress={() => {
              Haptics.selectionAsync();
              router.push((sub.isLimited ? "/subscription" : "/achievements") as any);
            }}
          />
        </Animated.View>

        <MoodCheckModal
          visible={showMoodModal}
          onClose={() => setShowMoodModal(false)}
          initialMood={todayMoodData?.log}
          onSave={handleSaveMood}
          isSaving={isSavingMood}
        />

      </ScrollView>
    </View>
  );
}

// ─── Styles ───────────────────────────────────────────────────────────────────

const styles = StyleSheet.create({
  modalBackdropOverlay: {
    flex: 1,
    backgroundColor: "rgba(0, 0, 0, 0.4)",
    justifyContent: "flex-end",
  },
  moodModalCloseBtn: {
    width: 32,
    height: 32,
    borderRadius: 16,
    backgroundColor: "#f4f4f5",
    alignItems: "center",
    justifyContent: "center",
  },
  moodModalCard: {
    backgroundColor: "#fff",
    borderTopLeftRadius: 28,
    borderTopRightRadius: 28,
    paddingHorizontal: 24,
    paddingTop: 12,
    paddingBottom: Platform.OS === "ios" ? 40 : 28,
    gap: 20,
    width: "100%",
  },
  sheetDragBar: {
    width: 40,
    height: 5,
    borderRadius: 2.5,
    backgroundColor: "#e4e4e7",
    alignSelf: "center",
    marginBottom: 4,
  },
  moodModalHeader: {
    flexDirection: "row",
    justifyContent: "space-between",
    alignItems: "center",
  },
  moodModalTitle: {
    fontSize: 18,
    fontFamily: "Inter_700Bold",
    color: "#000",
    letterSpacing: -0.5,
  },
  moodModalSub: {
    fontSize: 13,
    fontFamily: "Inter_400Regular",
    color: "#71717a",
    marginTop: 2,
  },
  moodOptionsRow: {
    flexDirection: "row",
    gap: 8,
    marginVertical: 4,
  },
  moodOptionItem: {
    flex: 1,
    alignItems: "center",
    justifyContent: "center",
    paddingVertical: 14,
    borderRadius: 20,
    borderWidth: 1.5,
    borderColor: "#eee",
    backgroundColor: "#fafafa",
    gap: 6,
  },
  moodOptionSelected: {
    borderColor: "#000",
    backgroundColor: "#f4f4f5",
    transform: [{ scale: 1.04 }],
  },
  moodOptionEmoji: {
    fontSize: 32,
  },
  moodOptionLabel: {
    fontSize: 11,
    fontFamily: "Inter_600SemiBold",
    color: "#71717a",
  },
  moodOptionLabelSelected: {
    color: "#000",
    fontFamily: "Inter_700Bold",
  },
  moodNoteInput: {
    backgroundColor: "#f4f4f5",
    borderRadius: 16,
    padding: 16,
    fontSize: 14,
    fontFamily: "Inter_400Regular",
    color: "#000",
    minHeight: 80,
    textAlignVertical: "top",
    borderWidth: 1,
    borderColor: "#e4e4e7",
  },
  moodSaveBtn: {
    backgroundColor: "#000",
    borderRadius: 16,
    paddingVertical: 16,
    alignItems: "center",
    justifyContent: "center",
  },
  moodSaveBtnText: {
    color: "#fff",
    fontSize: 13,
    fontFamily: "Inter_700Bold",
    letterSpacing: 1.5,
  },
  root:   { flex: 1 },
  scroll: { flex: 1 },
  content: { paddingHorizontal: 20, gap: 16 },

  // Header
  headerRow:   { flexDirection: "row", alignItems: "flex-start", justifyContent: "space-between" },
  headerLeft:  { flex: 1, gap: 4 },
  greeting:    { fontSize: 26, fontFamily: "Inter_700Bold", color: "#111", letterSpacing: -0.3 },
  greetingSmall: { fontSize: 16, fontFamily: "Inter_600SemiBold", color: "#555", letterSpacing: -0.2 },
  focusStatus: { fontSize: 11, fontFamily: "Inter_600SemiBold", color: "#888", letterSpacing: 1.5 },
  avatar:      { width: 50, height: 50, borderRadius: 25, backgroundColor: "#333", alignItems: "center", justifyContent: "center" },

  // Stat cards (side by side)
  statRow: { flexDirection: "row", gap: 12 },
  statCard: {
    flex: 1,
    backgroundColor: "#000",
    borderRadius: 22,
    padding: 18,
    paddingBottom: 20,
    gap: 10,
    overflow: "hidden",
    shadowColor: "#000",
    shadowOffset: { width: 0, height: 10 },
    shadowOpacity: 0.28,
    shadowRadius: 20,
    elevation: 9,
  },
  statLabel:  { fontSize: 10, fontFamily: "Inter_600SemiBold", color: "rgba(255,255,255,0.55)", letterSpacing: 1.4 },
  statNumber: { fontSize: 34, fontFamily: "Inter_700Bold",    color: "#fff", letterSpacing: -1 },

  doomTargetMiniBadge: {
    paddingHorizontal: 7,
    paddingVertical: 3,
    borderRadius: 8,
  },
  doomTargetMiniText: {
    fontSize: 8.5,
    fontFamily: "Inter_700Bold",
    letterSpacing: 0.5,
  },

  // Target DoomScore Modal
  doomModalCard: {
    width: SCREEN_W * 0.9,
    backgroundColor: "#ffffff",
    borderRadius: 26,
    padding: 24,
    gap: 14,
    shadowColor: "#000",
    shadowOffset: { width: 0, height: 14 },
    shadowOpacity: 0.25,
    shadowRadius: 30,
    elevation: 18,
  },
  doomInfoBox: {
    backgroundColor: "#f4f4f5",
    borderRadius: 16,
    padding: 14,
    borderWidth: 1,
    borderColor: "#e4e4e7",
  },
  doomInfoText: {
    fontSize: 12.5,
    fontFamily: "Inter_500Medium",
    color: "#3f3f46",
    lineHeight: 18,
  },
  doomStepperRow: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 20,
    paddingVertical: 6,
  },
  doomStepperBtn: {
    width: 44,
    height: 44,
    borderRadius: 22,
    backgroundColor: "#f3f4f6",
    alignItems: "center",
    justifyContent: "center",
    borderWidth: 1,
    borderColor: "#e5e7eb",
  },
  doomTargetBigNum: {
    fontSize: 42,
    fontFamily: "Inter_700Bold",
    color: "#000",
    letterSpacing: -1.5,
  },
  doomTargetUnit: {
    fontSize: 9,
    fontFamily: "Inter_700Bold",
    color: "#71717a",
    letterSpacing: 1.2,
  },
  doomPresetsRow: {
    flexDirection: "row",
    justifyContent: "center",
    gap: 8,
  },
  doomPresetChip: {
    paddingHorizontal: 12,
    paddingVertical: 7,
    borderRadius: 999,
    backgroundColor: "#f4f4f5",
    borderWidth: 1,
    borderColor: "#e4e4e7",
  },
  doomPresetChipActive: {
    backgroundColor: "#000",
    borderColor: "#000",
  },
  doomPresetChipText: {
    fontSize: 12,
    fontFamily: "Inter_700Bold",
    color: "#3f3f46",
  },
  doomCurrentCompare: {
    fontSize: 12,
    fontFamily: "Inter_500Medium",
    color: "#52525b",
    textAlign: "center",
  },

  // Screen Time card bottom row
  statCardBottom: { flexDirection: "row", alignItems: "flex-end", justifyContent: "space-between" },
  statBadge:      { flexDirection: "row", alignItems: "center", backgroundColor: "rgba(255,255,255,0.14)", paddingHorizontal: 8, paddingVertical: 4, borderRadius: 20 },
  statBadgeText:  { fontSize: 11, fontFamily: "Inter_600SemiBold", color: "#fff" },
  sparkBars:      { flexDirection: "row", alignItems: "flex-end", gap: 4 },
  sparkBar:       { width: 5, borderRadius: 3 },

  // DoomScore card
  doomRow:    { flexDirection: "row", justifyContent: "space-between", alignItems: "center" },
  doomBetter: { fontSize: 10, fontFamily: "Inter_600SemiBold", color: "rgba(255,255,255,0.6)", letterSpacing: 1 },
  doomPts:    { fontSize: 10, fontFamily: "Inter_700Bold",    color: "#fff", letterSpacing: 0.5 },
  progressTrack: { overflow: "hidden" },

  // Most Used Apps card
  appsCard: {
    backgroundColor: "#fff",
    borderRadius: 22,
    padding: 18,
    shadowColor: "#000",
    shadowOffset: { width: 0, height: 8 },
    shadowOpacity: 0.13,
    shadowRadius: 18,
    elevation: 6,
    borderWidth: 1,
    borderColor: "rgba(0,0,0,0.05)",
    gap: 0,
  },
  appsHeader:      { flexDirection: "row", alignItems: "center", justifyContent: "space-between", marginBottom: 12 },
  appsHeaderLabel: { fontSize: 10, fontFamily: "Inter_700Bold", color: "#888", letterSpacing: 1.4 },
  appsHeaderDots:  { fontSize: 18, color: "#aaa", letterSpacing: 2, lineHeight: 20 },
  appsHeaderAddBtn:{ width: 26, height: 26, borderRadius: 13, backgroundColor: "#f0f0f0", alignItems: "center", justifyContent: "center" },

  appRow:      { flexDirection: "row", alignItems: "center", gap: 12, paddingVertical: 10 },
  appIconWrap: { width: 42, height: 42, borderRadius: 12, backgroundColor: "#2a2a2a", alignItems: "center", justifyContent: "center" },
  appInfo:     { flex: 1, gap: 2 },
  appName:     { fontSize: 14, fontFamily: "Inter_700Bold", color: "#111" },
  appCategory: { fontSize: 10, fontFamily: "Inter_500Medium", color: "#888", letterSpacing: 0.8 },
  appRight:    { alignItems: "flex-end", gap: 5 },
  appTime:     { fontSize: 14, fontFamily: "Inter_700Bold", color: "#111" },
  appBarTrack: { width: 64, height: 4, borderRadius: 2, backgroundColor: "#ececec", overflow: "hidden" },
  appBarFill:  { height: "100%", borderRadius: 2, backgroundColor: "#222" },
  appDivider:  { height: 1, backgroundColor: "#f0f0f0" },

  // Oval accent cards
  ovalRow: { flexDirection: "row", gap: 10 },
  ovalCard: {
    flex: 1,
    borderRadius: 60,
    paddingVertical: 28,
    paddingHorizontal: 12,
    alignItems: "center",
    gap: 8,
    shadowColor: "#000",
    shadowOffset: { width: 0, height: 6 },
    shadowOpacity: 0.11,
    shadowRadius: 14,
    elevation: 5,
    borderWidth: 1,
    borderColor: "rgba(0,0,0,0.04)",
  },
  ovalLabel:     { fontSize: 11, fontFamily: "Inter_700Bold", letterSpacing: 1.2, textAlign: "center", textTransform: "uppercase" },
  ovalEmpty:     { fontSize: 11, fontFamily: "Inter_600SemiBold", letterSpacing: 0.8 },
  ovalBadge:     { paddingHorizontal: 12, paddingVertical: 5, borderRadius: 20 },
  ovalBadgeText: { fontSize: 11, fontFamily: "Inter_700Bold", color: "#fff", letterSpacing: 0.5 },

  // Goals Status Modal
  goalsSheet: {
    width: SCREEN_W * 0.9,
    backgroundColor: "#fff",
    borderRadius: 24,
    padding: 24,
    shadowColor: "#000",
    shadowOffset: { width: 0, height: 12 },
    shadowOpacity: 0.2,
    shadowRadius: 32,
    elevation: 16,
  },
  goalsSheetHeader:  { flexDirection: "row", alignItems: "center", justifyContent: "space-between", marginBottom: 4 },
  goalsSheetTitle:   { fontSize: 18, fontFamily: "Inter_700Bold", color: "#000", letterSpacing: 1 },
  goalsSheetSub:     { fontSize: 13, fontFamily: "Inter_400Regular", color: "#888", marginBottom: 18 },
  goalsList:         { gap: 0 },
  goalsListRow:      { flexDirection: "row", alignItems: "center", gap: 12, paddingVertical: 14 },
  goalsListDivider:  { borderBottomWidth: 1, borderBottomColor: "#f0f0f0" },
  goalsListDot:      { width: 22, height: 22, borderRadius: 11, alignItems: "center", justifyContent: "center" },
  goalsListName:     { flex: 1, fontSize: 14, fontFamily: "Inter_500Medium" },
  goalsListStatus:   { fontSize: 12, fontFamily: "Inter_600SemiBold" },

  // Select apps modal
  selectModalOuter: { flex: 1, justifyContent: "flex-end" },
  selectModalSheet: {
    backgroundColor: "#fff",
    borderTopLeftRadius: 28,
    borderTopRightRadius: 28,
    paddingHorizontal: 20,
    paddingTop: 12,
    paddingBottom: 32,
    maxHeight: "88%",
    shadowColor: "#000",
    shadowOffset: { width: 0, height: -6 },
    shadowOpacity: 0.12,
    shadowRadius: 24,
    elevation: 20,
  },
  selectModalHandle: { width: 40, height: 4, borderRadius: 2, backgroundColor: "#ddd", alignSelf: "center", marginBottom: 18 },
  selectModalHeader: { flexDirection: "row", alignItems: "center", justifyContent: "space-between", marginBottom: 4 },
  selectModalTitle:  { fontSize: 18, fontFamily: "Inter_700Bold", color: "#000", letterSpacing: 0.5 },
  selectModalSub:    { fontSize: 13, fontFamily: "Inter_400Regular", color: "#888", marginBottom: 18 },
  timeRow:      { flexDirection: "row", alignItems: "center", justifyContent: "space-between", marginBottom: 16 },
  timeRowLabel: { fontSize: 11, fontFamily: "Inter_700Bold", color: "#555", letterSpacing: 1 },
  timeBtns:     { flexDirection: "row", gap: 6 },
  timeBtn:      { paddingHorizontal: 14, paddingVertical: 8, borderRadius: 20, backgroundColor: "#f0f0f0" },
  timeBtnActive:{ backgroundColor: "#111" },
  timeBtnText:  { fontSize: 13, fontFamily: "Inter_600SemiBold", color: "#555" },
  timeBtnTextActive: { color: "#fff" },
  selectAppsList: { maxHeight: 340, marginBottom: 8 },
  selectAppRow:  { flexDirection: "row", alignItems: "center", gap: 14, paddingVertical: 13 },
  selectAppIcon: { width: 42, height: 42, borderRadius: 12, backgroundColor: "#f0f0f0", alignItems: "center", justifyContent: "center" },
  selectAppName: { fontSize: 15, fontFamily: "Inter_600SemiBold", color: "#111", marginBottom: 2 },
  selectAppCat:  { fontSize: 10, fontFamily: "Inter_500Medium", color: "#888", letterSpacing: 0.8 },
  selectCheckbox:{ width: 24, height: 24, borderRadius: 12, borderWidth: 1.5, borderColor: "#ddd", alignItems: "center", justifyContent: "center" },

  logSubmitBtn: {
    marginTop: 18,
    backgroundColor: "#000",
    borderRadius: 999,
    height: 52,
    alignItems: "center",
    justifyContent: "center",
  },
  logSubmitBtnText: { fontSize: 13, fontFamily: "Inter_700Bold", color: "#fff", letterSpacing: 1.5 },

  // Usage opt-in modal
  optInCard: {
    width: SCREEN_W * 0.86,
    backgroundColor: "#fff",
    borderRadius: 24,
    padding: 26,
    alignItems: "center",
    shadowColor: "#000",
    shadowOffset: { width: 0, height: 12 },
    shadowOpacity: 0.2,
    shadowRadius: 32,
    elevation: 16,
  },
  optInIcon: { width: 56, height: 56, borderRadius: 28, backgroundColor: "#f0f0f0", alignItems: "center", justifyContent: "center", marginBottom: 14 },
  optInTitle: { fontSize: 18, fontFamily: "Inter_700Bold", color: "#000", textAlign: "center", marginBottom: 8 },
  optInSub: { fontSize: 13, fontFamily: "Inter_400Regular", color: "#888", textAlign: "center", lineHeight: 19 },
  optInCancel: { fontSize: 13, fontFamily: "Inter_600SemiBold", color: "#999" },

  // Calendar modal
  calOuter: { flex: 1, alignItems: "center", justifyContent: "center" },
  calSheet: {
    width: CAL_W, borderRadius: 24, padding: 20,
    shadowColor: "#000", shadowOffset: { width: 0, height: 12 },
    shadowOpacity: 0.2, shadowRadius: 32, elevation: 16,
  },
  calNavRow:   { flexDirection: "row", alignItems: "center", marginBottom: 12, gap: 6 },
  yearSelector:{ flexDirection: "column", alignItems: "center", gap: 1, marginRight: 4 },
  calYearTxt:  { fontSize: 13, fontFamily: "Inter_600SemiBold" },
  monthNav:    { flex: 1, flexDirection: "row", alignItems: "center", justifyContent: "center", gap: 8 },
  calMonthTxt: { fontSize: 17, fontFamily: "Inter_700Bold", minWidth: 110, textAlign: "center" },
  calLegend:   { flexDirection: "row", gap: 16, marginBottom: 10 },
  calLegendItem:{ flexDirection: "row", alignItems: "center", gap: 5 },
  calLegendTxt: { fontSize: 11 },
  calDot:      { width: 8, height: 8, borderRadius: 4 },
  calDayHdrs:  { flexDirection: "row", marginBottom: 6 },
  calDayHdr:   { textAlign: "center", fontSize: 11, fontFamily: "Inter_600SemiBold" },
  calGrid:     { flexDirection: "row", flexWrap: "wrap" },
  calCell:     { alignItems: "center", paddingVertical: 6, gap: 3 },
  calDayNum:   { fontSize: 13, fontFamily: "Inter_400Regular" },
});
