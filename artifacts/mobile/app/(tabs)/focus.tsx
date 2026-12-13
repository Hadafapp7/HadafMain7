
let Notifications: any = null;
try {
  Notifications = require("expo-notifications");
} catch (e) {
  console.warn("expo-notifications is not linked in this binary build");
}

import AsyncStorage from "@react-native-async-storage/async-storage";
import { useQueryClient } from "@tanstack/react-query";
import { MaterialIcons } from "@expo/vector-icons";
import { BlurView } from "expo-blur";
import { useDialog } from "@/components/AppDialog";
import * as Haptics from "expo-haptics";
import React, { useCallback, useEffect, useRef, useState } from "react";
import {
  /* Alert -> in-app dialog (components/AppDialog) */
  AppState,
  BackHandler,
  Dimensions,
  KeyboardAvoidingView,
  Vibration,
  Modal,
  Platform,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  TouchableOpacity,
  View,
} from "react-native";
import { router, useFocusEffect } from "expo-router";

import { useSubscription } from "@/hooks/useSubscription";
import Animated, {
  FadeIn,
  FadeInDown,
  FadeOut,
  useAnimatedProps,
  useAnimatedStyle,
  useSharedValue,
  withSequence,
  withSpring,
  withTiming,
} from "react-native-reanimated";
import Svg, { Circle } from "react-native-svg";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import AnimatedBackground from "@/components/AnimatedBackground";
import { focusSessionState } from "@/lib/focusSessionState";
import { checkFocusGoalConflict, type SchedulableGoal } from "@/lib/sessionConflict";
import { isSocialOrGameApp } from "@/lib/usageStats";
import ForfeitModal from "@/components/ForfeitModal";
import KeyboardFloatingPreview from "@/components/KeyboardFloatingPreview";
import PermissionBottomSheet, {
  readCurrentPermissions,
  type PermissionKey,
} from "@/components/PermissionBottomSheet";
import { useColors } from "@/hooks/useColors";
import {
  type FocusSession,
  getListFocusSessionsQueryKey,
  useListBlockedApps,
  useAddBlockedApp,
  useRemoveBlockedApp,
  useStartFocusSession,
  useEndFocusSession,
  useListFocusSessions,
  useListGoals,
  useGetAppUsageSummary,
} from "@workspace/api-client-react";
import {
  KNOWN_APPS,
  getDeviceUsageStats,
  getInstalledDeviceApps,
  getPermissionStatus,
  hasUsagePermission,
  openAccessibilitySettings,
  openOverlaySettings,
  startNativeSession,
  stopNativeSession,
  isNativeAppBlockerSupported,
  showNativeNotification,
  dismissNativeNotification,
  playNativeCompletionAlarm,
  stopNativeCompletionAlarm,
  requestNotificationPermission,
  hasNotificationListenerPermission,
  openNotificationListenerSettings,
  recordForfeitAndStartPenalty,
  consumePendingCompletedSession,
} from "../../modules/hadaf-native/src";

const isWeb    = Platform.OS === "web";
const SCREEN_W = Dimensions.get("window").width;

// ── Session states ─────────────────────────────────────────────────────────────
type SessionState = "idle" | "running" | "paused" | "done";

// ── Duration options ───────────────────────────────────────────────────────────
const DURATION_OPTIONS = [
  { minutes: 15, label: "Sprint" },
  { minutes: 30, label: "Focus"  },
  { minutes: 45, label: "Deep"   },
  { minutes: 60, label: "Flow"   },
];

// ── Apps pool ──────────────────────────────────────────────────────────────────
type AppEntry = {
  name: string;
  icon: React.ComponentProps<typeof MaterialIcons>["name"];
  category: string;
  packageName?: string;
  dailyMinutes?: number;
};

const ALL_APPS: AppEntry[] = [
  { name: "Instagram", icon: "photo-camera",       category: "Social"        },
  { name: "YouTube",   icon: "play-circle-filled",  category: "Video"         },
  { name: "Snapchat",  icon: "camera-alt",          category: "Social"        },
  { name: "WhatsApp",  icon: "chat",                category: "Social"        },
  { name: "Twitter",   icon: "alternate-email",     category: "Social"        },
  { name: "Reddit",    icon: "forum",               category: "Social"        },
  { name: "Facebook",  icon: "people",              category: "Social"        },
  { name: "Netflix",   icon: "tv",                  category: "Video"         },
  { name: "Discord",   icon: "headset",             category: "Chat"          },
  { name: "Twitch",    icon: "videogame-asset",     category: "Gaming"        },
];

function iconForApp(name: string, category?: string | null): React.ComponentProps<typeof MaterialIcons>["name"] {
  const found = ALL_APPS.find((a) => a.name.toLowerCase() === name.toLowerCase());
  if (found) return found.icon;
  const c = (category || "").toLowerCase();
  if (c.includes("game")) return "sports-esports";
  if (c.includes("social")) return "group";
  if (c.includes("browser")) return "public";
  if (c.includes("video") || c.includes("entertainment")) return "play-circle-filled";
  return "apps";
}

function isNoiseOrPlaceholderApp(name?: string | null, pkg?: string | null): boolean {
  const n = (name || "").trim().toLowerCase();
  const p = (pkg || "").trim().toLowerCase();
  if (!n) return true;
  if (
    n === "messaging app" ||
    n === "social app" ||
    n === "browser" ||
    n === "messages" ||
    n === "messaging" ||
    n === "phone" ||
    n === "call" ||
    n === "contacts" ||
    n === "settings" ||
    n === "hadaf" ||
    n === "system ui"
  ) {
    return true;
  }
  return (
    p.includes("launcher") ||
    p.includes("systemui") ||
    p.includes("dialer") ||
    p.includes("incallui") ||
    p.includes("contacts") ||
    p.includes("settings") ||
    p.includes("mms") ||
    p.includes("messaging") ||
    p.includes("hadaf")
  );
}

// Fast in-memory cache shared across Focus tab visits so Most Used Apps appear in 0ms
let memoryFocusMostUsedApps: AppEntry[] = [];

// ── Ring constants ─────────────────────────────────────────────────────────────
const RING_SIZE     = 240;
const STROKE_WIDTH  = 14;
const RADIUS        = (RING_SIZE - STROKE_WIDTH) / 2;
const CENTER        = RING_SIZE / 2;
const CIRCUMFERENCE = 2 * Math.PI * RADIUS;
const ARC_DEGREES   = 300;
const GAP_DEGREES   = 360 - ARC_DEGREES;
const ARC_LENGTH    = (ARC_DEGREES / 360) * CIRCUMFERENCE;
const GAP_LENGTH    = (GAP_DEGREES  / 360) * CIRCUMFERENCE;
const RING_ROTATION = -90 + GAP_DEGREES / 2;

const AnimatedCircle = Animated.createAnimatedComponent(Circle);

// ── Format time ────────────────────────────────────────────────────────────────
function formatTime(secs: number) {
  const m = Math.floor(secs / 60);
  const s = secs % 60;
  return `${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")}`;
}

// ── Timer ring ─────────────────────────────────────────────────────────────────
function TimerRing({
  totalSecs,
  remainingSecs,
  sessionState,
  duration,
}: {
  totalSecs: number;
  remainingSecs: number;
  sessionState: SessionState;
  duration: number;
}) {
  const colors  = useColors();
  const fillPct = useSharedValue(0);

  useEffect(() => {
    const pct = totalSecs > 0 ? 1 - remainingSecs / totalSecs : 0;
    fillPct.value = withTiming(pct, { duration: 800 });
  }, [remainingSecs, totalSecs]);

  const animatedProps = useAnimatedProps(() => {
    const filled = fillPct.value * ARC_LENGTH;
    return { strokeDasharray: `${filled} ${CIRCUMFERENCE - filled}` };
  });

  const displayTime = sessionState === "idle"
    ? `${String(duration).padStart(2, "0")}:00`
    : formatTime(remainingSecs);

  return (
    <View style={styles.ringWrapper}>
      <View style={styles.ringContainer}>
        <Svg width={RING_SIZE} height={RING_SIZE} style={{ transform: [{ rotate: `${RING_ROTATION}deg` }] }}>
          <Circle
            cx={CENTER} cy={CENTER} r={RADIUS}
            fill="none"
            stroke={colors.surfaceContainerHighest}
            strokeWidth={STROKE_WIDTH}
            strokeDasharray={`${ARC_LENGTH} ${GAP_LENGTH}`}
            strokeLinecap="round"
          />
          <AnimatedCircle
            cx={CENTER} cy={CENTER} r={RADIUS}
            fill="none"
            stroke={sessionState === "paused" ? colors.outline : colors.primary}
            strokeWidth={STROKE_WIDTH}
            strokeLinecap="round"
            animatedProps={animatedProps}
          />
        </Svg>
        <View style={styles.ringCenter} pointerEvents="none">
          <Text style={[styles.ringTime, { color: colors.onSurface }]}>{displayTime}</Text>
          <Text style={[styles.ringSubLabel, { color: colors.outline }]}>
            {sessionState === "idle"   ? "MINUTES"  :
             sessionState === "paused" ? "PAUSED"   :
             sessionState === "done"   ? "COMPLETE" : "REMAINING"}
          </Text>
        </View>
      </View>
    </View>
  );
}

// ── Custom Duration Popup Scroller (Hours & Mins + Weekly Most-Used Suggestions) ─
const FOCUS_SCROLL_HRS  = ["0", "1", "2", "3", "4", "5", "6"];
const FOCUS_SCROLL_MINS = Array.from({ length: 60 }, (_, i) => String(i).padStart(2, "0"));
const FOCUS_WHEEL_H     = 44;

function FocusDrumCol({
  items,
  selected,
  syncToken,
  onSelect,
  width = 64,
}: {
  items: string[];
  selected: string;
  syncToken: number;
  onSelect: (v: string) => void;
  width?: number;
}) {
  const scrollRef = useRef<Animated.ScrollView>(null);
  const lastIdxRef = useRef<number>(-1);

  // Programmatically scroll only when modal opens or a suggestion chip is tapped
  useEffect(() => {
    const idx = items.indexOf(selected);
    if (idx >= 0) {
      lastIdxRef.current = idx;
      const t = setTimeout(() => {
        (scrollRef.current as any)?.scrollTo({ y: idx * FOCUS_WHEEL_H, animated: false });
      }, 60);
      return () => clearTimeout(t);
    }
  }, [syncToken]);

  const handleScrollChange = useCallback(
    (e: any) => {
      const offsetY = e.nativeEvent.contentOffset.y;
      const idx = Math.round(offsetY / FOCUS_WHEEL_H);
      const clamped = Math.max(0, Math.min(items.length - 1, idx));
      if (clamped !== lastIdxRef.current) {
        lastIdxRef.current = clamped;
        Haptics.selectionAsync();
        onSelect(items[clamped]);
      }
    },
    [items, onSelect]
  );

  return (
    <View style={{ width, height: FOCUS_WHEEL_H * 3, overflow: "hidden" }}>
      <View
        pointerEvents="none"
        style={{
          position: "absolute",
          top: FOCUS_WHEEL_H,
          left: 4,
          right: 4,
          height: FOCUS_WHEEL_H,
          backgroundColor: "rgba(0,0,0,0.06)",
          borderTopWidth: 1.5,
          borderBottomWidth: 1.5,
          borderColor: "rgba(0,0,0,0.18)",
          borderRadius: 10,
        }}
      />
      <Animated.ScrollView
        ref={scrollRef as any}
        nestedScrollEnabled={true}
        snapToInterval={FOCUS_WHEEL_H}
        snapToAlignment="start"
        decelerationRate="fast"
        showsVerticalScrollIndicator={false}
        contentContainerStyle={{ paddingVertical: FOCUS_WHEEL_H }}
        onScroll={handleScrollChange}
        onMomentumScrollEnd={handleScrollChange}
        onScrollEndDrag={handleScrollChange}
        scrollEventThrottle={16}
      >
        {items.map((item, i) => {
          const isSel = item === selected;
          return (
            <TouchableOpacity
              key={i}
              style={{ height: FOCUS_WHEEL_H, alignItems: "center", justifyContent: "center" }}
              onPress={() => {
                lastIdxRef.current = i;
                (scrollRef.current as any)?.scrollTo({ y: i * FOCUS_WHEEL_H, animated: true });
                Haptics.selectionAsync();
                onSelect(item);
              }}
              activeOpacity={0.7}
            >
              <Text
                style={{
                  fontSize: isSel ? 22 : 15,
                  fontFamily: isSel ? "Inter_700Bold" : "Inter_500Medium",
                  color: isSel ? "#000" : "#9ca3af",
                }}
              >
                {item}
              </Text>
            </TouchableOpacity>
          );
        })}
      </Animated.ScrollView>
    </View>
  );
}

function CustomDurationScrollerModal({
  visible,
  initialMinutes,
  suggestions,
  hasWeeklyHistory,
  onConfirm,
  onClose,
}: {
  visible: boolean;
  initialMinutes: number;
  suggestions: { minutes: number; count: number }[];
  hasWeeklyHistory: boolean;
  onConfirm: (totalMinutes: number) => void;
  onClose: () => void;
}) {
  const [hrs, setHrs] = useState("0");
  const [mins, setMins] = useState("25");
  const [syncToken, setSyncToken] = useState(0);

  useEffect(() => {
    if (visible) {
      const h = Math.min(6, Math.floor(initialMinutes / 60));
      const m = Math.max(h === 0 ? 1 : 0, initialMinutes % 60);
      setHrs(String(h));
      setMins(String(m).padStart(2, "0"));
      setSyncToken((t) => t + 1);
    }
  }, [visible, initialMinutes]);

  const totalMins = Math.max(1, parseInt(hrs, 10) * 60 + parseInt(mins, 10));

  const formatChipLabel = (m: number) => {
    const h = Math.floor(m / 60);
    const rem = m % 60;
    if (h > 0 && rem > 0) return `${h}h ${rem}m`;
    if (h > 0) return `${h}h`;
    return `${m}m`;
  };

  if (!visible) return null;

  return (
    <Modal visible={visible} transparent animationType="fade" onRequestClose={onClose}>
      <TouchableOpacity
        style={{
          flex: 1,
          backgroundColor: "rgba(0,0,0,0.55)",
          justifyContent: "center",
          alignItems: "center",
          paddingHorizontal: 20,
        }}
        activeOpacity={1}
        onPress={onClose}
      >
        <View
          style={{
            width: "100%",
            backgroundColor: "#ffffff",
            borderRadius: 28,
            padding: 24,
            gap: 16,
          }}
          onStartShouldSetResponder={() => true}
          onTouchEnd={(e) => e.stopPropagation()}
        >
          <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between" }}>
            <View>
              <Text style={{ fontSize: 18, fontFamily: "Inter_700Bold", color: "#000" }}>
                Custom Duration
              </Text>
              <Text style={{ fontSize: 12, fontFamily: "Inter_500Medium", color: "#71717a", marginTop: 2 }}>
                Scroll to pick hours & minutes
              </Text>
            </View>
            <TouchableOpacity onPress={onClose} hitSlop={12}>
              <MaterialIcons name="close" size={22} color="#71717a" />
            </TouchableOpacity>
          </View>

          {/* Hours & Minutes Scrollable Wheel */}
          <View
            style={{
              flexDirection: "row",
              alignItems: "center",
              justifyContent: "center",
              backgroundColor: "#f4f4f5",
              borderRadius: 20,
              paddingVertical: 10,
              paddingHorizontal: 16,
              gap: 8,
            }}
          >
            <FocusDrumCol items={FOCUS_SCROLL_HRS} selected={hrs} syncToken={syncToken} onSelect={setHrs} width={60} />
            <Text style={{ fontSize: 14, fontFamily: "Inter_700Bold", color: "#52525b" }}>hr</Text>
            <View style={{ width: 10 }} />
            <FocusDrumCol items={FOCUS_SCROLL_MINS} selected={mins} syncToken={syncToken} onSelect={setMins} width={64} />
            <Text style={{ fontSize: 14, fontFamily: "Inter_700Bold", color: "#52525b" }}>min</Text>
          </View>

          {/* Smart Suggestions below the time scroller */}
          {suggestions.length > 0 && (
            <View style={{ gap: 8 }}>
              <Text style={{ fontSize: 10, fontFamily: "Inter_700Bold", color: "#71717a", letterSpacing: 1.4 }}>
                {hasWeeklyHistory ? "YOUR MOST USED THIS WEEK" : "SUGGESTED FOR YOU"}
              </Text>
              <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 8 }}>
                {suggestions.map((s) => {
                  const isActive = totalMins === s.minutes;
                  return (
                    <TouchableOpacity
                      key={s.minutes}
                      style={{
                        flexDirection: "row",
                        alignItems: "center",
                        gap: 5,
                        paddingHorizontal: 13,
                        paddingVertical: 8,
                        borderRadius: 999,
                        backgroundColor: isActive ? "#000000" : "#f4f4f5",
                        borderWidth: 1,
                        borderColor: isActive ? "#000000" : "#e4e4e7",
                      }}
                      activeOpacity={0.8}
                      onPress={() => {
                        Haptics.selectionAsync();
                        const h = Math.min(6, Math.floor(s.minutes / 60));
                        const m = s.minutes % 60;
                        setHrs(String(h));
                        setMins(String(m).padStart(2, "0"));
                        setSyncToken((t) => t + 1);
                      }}
                    >
                      <Text
                        style={{
                          fontSize: 12,
                          fontFamily: "Inter_700Bold",
                          color: isActive ? "#ffffff" : "#111827",
                        }}
                      >
                        {formatChipLabel(s.minutes)}
                      </Text>
                      {s.count > 0 && (
                        <Text
                          style={{
                            fontSize: 10,
                            fontFamily: "Inter_600SemiBold",
                            color: isActive ? "rgba(255,255,255,0.75)" : "#71717a",
                          }}
                        >
                          · {s.count}×
                        </Text>
                      )}
                    </TouchableOpacity>
                  );
                })}
              </View>
            </View>
          )}

          <TouchableOpacity
            style={{
              backgroundColor: "#000000",
              borderRadius: 999,
              height: 50,
              alignItems: "center",
              justifyContent: "center",
              marginTop: 4,
            }}
            activeOpacity={0.85}
            onPress={() => {
              Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success);
              onConfirm(totalMins);
            }}
          >
            <Text style={{ color: "#ffffff", fontSize: 13, fontFamily: "Inter_700Bold", letterSpacing: 1 }}>
              SET {formatChipLabel(totalMins).toUpperCase()} DURATION
            </Text>
          </TouchableOpacity>
        </View>
      </TouchableOpacity>
    </Modal>
  );
}

// ── App picker modal (Pure B&W Reference Bottom Sheet) ─────────────────────────
function AppPickerModal({
  visible, blockedApps, availableApps, onToggle, onClose,
}: {
  visible: boolean; blockedApps: string[]; availableApps: AppEntry[];
  onToggle: (name: string) => void; onClose: () => void;
}) {
  const insets = useSafeAreaInsets();
  const blockedCount = availableApps.filter((a) => blockedApps.includes(a.name)).length;
  return (
    <Modal visible={visible} animationType="slide" transparent statusBarTranslucent onRequestClose={onClose}>
      <TouchableOpacity style={[styles.modalOverlay, { backgroundColor: "rgba(0,0,0,0.42)" }]} activeOpacity={1} onPress={onClose} />
      <View
        style={{
          backgroundColor: "#FFFFFF",
          borderTopLeftRadius: 32,
          borderTopRightRadius: 32,
          paddingHorizontal: 18,
          paddingTop: 12,
          paddingBottom: Math.max(22, insets.bottom + 14),
          maxHeight: "76%",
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
        <View style={{ backgroundColor: "#F6F6F7", borderRadius: 20, padding: 14 }}>
          <View style={{ flexDirection: "row", alignItems: "center", gap: 12 }}>
            <View style={{ width: 44, height: 44, borderRadius: 14, backgroundColor: "#FFFFFF", alignItems: "center", justifyContent: "center" }}>
              <MaterialIcons name="block" size={21} color="#0B0D14" />
            </View>
            <View style={{ flex: 1 }}>
              <Text style={{ fontSize: 16, fontFamily: "Inter_700Bold", color: "#0B0D14", letterSpacing: -0.2 }}>
                App blocker
              </Text>
              <Text style={{ fontSize: 12.5, fontFamily: "Inter_400Regular", color: "#71717A", marginTop: 2 }}>
                Most used apps ranked by screen time
              </Text>
            </View>
            <View style={{ backgroundColor: "#FFFFFF", borderWidth: 1.2, borderColor: "#18181B", borderRadius: 10, paddingHorizontal: 10, paddingVertical: 5 }}>
              <Text style={{ fontSize: 12, fontFamily: "Inter_600SemiBold", color: "#0B0D14" }}>
                {blockedCount} / {availableApps.length}
              </Text>
            </View>
          </View>
        </View>

        {/* Grouped Apps List Module Card */}
        <View style={{ backgroundColor: "#F6F6F7", borderRadius: 20, paddingHorizontal: 12, paddingVertical: 6, flexShrink: 1 }}>
          <ScrollView scrollEventThrottle={16} decelerationRate="normal" showsVerticalScrollIndicator={false}>
            {availableApps.map((app, i) => {
              const isBlocked = blockedApps.includes(app.name);
              return (
                <TouchableOpacity
                  key={app.name}
                  style={{
                    flexDirection: "row",
                    alignItems: "center",
                    gap: 12,
                    paddingVertical: 11,
                    paddingHorizontal: 6,
                    borderBottomWidth: i < availableApps.length - 1 ? 1 : 0,
                    borderBottomColor: "#E9E9EC",
                  }}
                  onPress={() => { Haptics.selectionAsync(); onToggle(app.name); }}
                  activeOpacity={0.75}
                >
                  <View style={{ width: 40, height: 40, borderRadius: 12, backgroundColor: isBlocked ? "#0B0D14" : "#FFFFFF", alignItems: "center", justifyContent: "center" }}>
                    <MaterialIcons name={app.icon} size={18} color={isBlocked ? "#FFFFFF" : "#0B0D14"} />
                  </View>
                  <View style={{ flex: 1 }}>
                    <Text style={{ fontSize: 14.5, fontFamily: "Inter_600SemiBold", color: "#0B0D14" }}>{app.name}</Text>
                    <Text style={{ fontSize: 12, fontFamily: "Inter_400Regular", color: "#71717A", marginTop: 1 }}>
                      {app.category}
                      {app.dailyMinutes && app.dailyMinutes > 0 ? ` · ${fmtMinutes(app.dailyMinutes)} today` : ""}
                    </Text>
                  </View>
                  <View
                    style={{
                      width: 28,
                      height: 28,
                      borderRadius: 10,
                      backgroundColor: isBlocked ? "#0B0D14" : "#FFFFFF",
                      borderWidth: 1.2,
                      borderColor: isBlocked ? "#0B0D14" : "#D4D4D8",
                      alignItems: "center",
                      justifyContent: "center",
                    }}
                  >
                    <MaterialIcons name={isBlocked ? "check" : "add"} size={15} color={isBlocked ? "#FFFFFF" : "#0B0D14"} />
                  </View>
                </TouchableOpacity>
              );
            })}
          </ScrollView>
        </View>

        {/* Bottom Split CTA Row */}
        <View style={{ flexDirection: "row", alignItems: "center", gap: 10, marginTop: 2 }}>
          <TouchableOpacity
            style={{ flex: 1, height: 54, borderRadius: 18, backgroundColor: "#0B0D14", flexDirection: "row", alignItems: "center", justifyContent: "center", gap: 8 }}
            activeOpacity={0.86}
            onPress={onClose}
          >
            <MaterialIcons name="check-circle" size={19} color="#FFFFFF" />
            <Text style={{ fontSize: 15, fontFamily: "Inter_600SemiBold", color: "#FFFFFF" }}>
              Save selection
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
    </Modal>
  );
}

// ── Blocked interstitial overlay ───────────────────────────────────────────────
function BlockedInterstitial({ appName, onDismiss }: { appName: string; onDismiss: () => void }) {
  const colors = useColors();
  return (
    <Animated.View
      entering={FadeIn.duration(220)}
      exiting={FadeOut.duration(200)}
      style={[styles.blockedInterstitial, { backgroundColor: colors.background }]}
    >
      <View style={[styles.blockedInterstitialIcon, { backgroundColor: colors.surfaceContainerHigh }]}>
        <MaterialIcons name="block" size={40} color="#ef4444" />
      </View>
      <Text style={[styles.blockedInterstitialTitle, { color: colors.onSurface }]}>{appName} is blocked</Text>
      <Text style={[styles.blockedInterstitialSub, { color: colors.outline }]}>
        You added {appName} to your blocked list for this focus session. Stay on track — it'll be available again once your session ends.
      </Text>
      <TouchableOpacity
        style={[styles.blockedInterstitialBtn, { backgroundColor: colors.primary }]}
        onPress={onDismiss}
        activeOpacity={0.85}
      >
        <Text style={styles.blockedInterstitialBtnText}>Back to Focus</Text>
      </TouchableOpacity>
    </Animated.View>
  );
}

// ── Compute sessions + minutes in the last 7 days ─────────────────────────────
function getWeeklyStats(sessions: FocusSession[]): { count: number; minutes: number } {
  if (!Array.isArray(sessions)) return { count: 0, minutes: 0 };
  const now = new Date();
  const cutoff = new Date(now);
  cutoff.setDate(now.getDate() - 6);
  cutoff.setHours(0, 0, 0, 0);
  const completed = sessions.filter(
    (s) => s.status === "completed" && new Date(s.startedAt) >= cutoff,
  );
  return {
    count:   completed.length,
    minutes: completed.reduce((sum, s) => sum + s.plannedDurationMinutes, 0),
  };
}

function fmtMinutes(m: number): string {
  const h = Math.floor(m / 60);
  const rem = m % 60;
  if (h === 0) return `${rem}m`;
  if (rem === 0) return `${h}h`;
  return `${h}h ${rem}m`;
}

// ── Session complete overlay ───────────────────────────────────────────────────
function SessionCompleteOverlay({ duration, intention, weeklyMinutes, onDismiss }: {
  duration: number; intention: string; weeklyMinutes: number; onDismiss: () => void;
}) {
  const colors = useColors();
  return (
    <Animated.View
      entering={FadeIn.duration(400)}
      exiting={FadeOut.duration(300)}
      style={[styles.completeOverlay, { backgroundColor: colors.background }]}
    >
      <Text style={styles.completeEmoji}>🎉</Text>
      <Text style={[styles.completeTitle, { color: colors.onSurface }]}>Session Complete!</Text>
      <View style={styles.completeStatusBadge}>
        <MaterialIcons name="check-circle" size={14} color="#16a34a" />
        <Text style={styles.completeStatusText}>Completed</Text>
      </View>
      <Text style={[styles.completeSub, { color: colors.outline }]}>
        You focused for {duration} minutes{intention ? ` on "${intention}"` : ""}.
      </Text>
      <View style={styles.completeStats}>
        <View style={[styles.completeStat, { backgroundColor: colors.card }]}>
          <Text style={[styles.completeStatVal, { color: colors.onSurface }]}>{duration}m</Text>
          <Text style={[styles.completeStatLabel, { color: colors.outline }]}>Duration</Text>
        </View>
        <View style={[styles.completeStat, { backgroundColor: colors.card }]}>
          <Text style={[styles.completeStatVal, { color: colors.onSurface }]}>+1</Text>
          <Text style={[styles.completeStatLabel, { color: colors.outline }]}>Session</Text>
        </View>
        <View style={[styles.completeStat, { backgroundColor: colors.card }]}>
          <Text style={[styles.completeStatVal, { color: "#16a34a" }]}>
            🔥 {weeklyMinutes > 0 ? fmtMinutes(weeklyMinutes) : "0m"}
          </Text>
          <Text style={[styles.completeStatLabel, { color: colors.outline }]}>This Week</Text>
        </View>
      </View>
      <TouchableOpacity
        style={[styles.completeDoneBtn, { backgroundColor: colors.primary }]}
        onPress={onDismiss}
        activeOpacity={0.85}
      >
        <Text style={styles.completeDoneBtnText}>Done</Text>
      </TouchableOpacity>
    </Animated.View>
  );
}

// ── Duration card ─────────────────────────────────────────────────────────────
function DurationCard({ option, isActive, cardWidth, onPress }: {
  option: (typeof DURATION_OPTIONS)[0]; isActive: boolean; cardWidth: number; onPress: () => void;
}) {
  const colors = useColors();
  const scale  = useSharedValue(1);
  const anim   = useAnimatedStyle(() => ({ transform: [{ scale: scale.value }] }));
  return (
    <Animated.View style={[anim, { width: cardWidth }]}>
      <TouchableOpacity
        style={[styles.durationCard, { backgroundColor: isActive ? colors.primary : colors.card }]}
        onPressIn={() => { scale.value = withSpring(0.92, { damping: 12 }); }}
        onPressOut={() => { scale.value = withSpring(1,    { damping: 12 }); }}
        onPress={onPress}
        activeOpacity={1}
      >
        <Text style={[styles.durationMins, { color: isActive ? "#fff" : colors.onSurface }]}>{option.minutes}</Text>
        <Text style={[styles.durationLabel, { color: isActive ? "rgba(255,255,255,0.7)" : colors.outline }]}>{option.label}</Text>
      </TouchableOpacity>
    </Animated.View>
  );
}

// ── Confirm modal ─────────────────────────────────────────────────────────────
function ConfirmModal({
  visible,
  duration,
  onConfirm,
  onClose,
  hasAccessibilityPermission,
  hasOverlayPermission,
  isNativeAppBlockerSupported,
}: {
  visible: boolean;
  duration: number;
  onConfirm: () => void;
  onClose: () => void;
  hasAccessibilityPermission: boolean;
  hasOverlayPermission: boolean;
  isNativeAppBlockerSupported: boolean;
}) {
  const colors  = useColors();
  const scale   = useSharedValue(0.85);
  const opacity = useSharedValue(0);
  const [checked, setChecked] = useState(false);

  const missingAndroidPerms = Platform.OS === "android" && isNativeAppBlockerSupported && (!hasAccessibilityPermission || !hasOverlayPermission);

  useEffect(() => {
    if (visible) {
      scale.value   = withSpring(1, { damping: 16, stiffness: 120 });
      opacity.value = withTiming(1, { duration: 200 });
      setChecked(false);
    } else {
      scale.value   = 0.85;
      opacity.value = 0;
    }
  }, [visible]);

  const sheetStyle = useAnimatedStyle(() => ({
    transform: [{ scale: scale.value }],
    opacity:   opacity.value,
  }));

  const canStart = checked && !missingAndroidPerms;

  return (
    <Modal visible={visible} transparent animationType="none">
      <View style={styles.confirmOuter}>
        <BlurView intensity={20} tint="dark" style={StyleSheet.absoluteFill} />
        <TouchableOpacity style={StyleSheet.absoluteFill} onPress={onClose} activeOpacity={1} />
        <Animated.View
          style={[styles.confirmSheet, { backgroundColor: colors.card }, sheetStyle]}
          onStartShouldSetResponder={() => true}
        >
          <View style={[styles.confirmIconRing, { backgroundColor: colors.surfaceContainerHigh }]}>
            <MaterialIcons name="bolt" size={32} color={colors.onSurface} />
          </View>
          <Text style={[styles.confirmTitle, { color: colors.onSurface }]}>Ready to Focus?</Text>
          <Text style={[styles.confirmSub, { color: colors.outline }]}>
            You're starting a {duration}-minute focused session.{"\n"}Apps will be blocked. Notifications silenced.
          </Text>

          {missingAndroidPerms ? (
            <View style={[styles.checkRow, { backgroundColor: "#fef08a" }]}>
              <MaterialIcons name="warning" size={18} color="#ca8a04" />
              <Text style={[styles.checkLabel, { color: "#854d0e", fontSize: 13, flex: 1, lineHeight: 18 }]}>
                Accessibility and Overlay permissions are required to block apps. Please enable them first on the Focus screen.
              </Text>
            </View>
          ) : (
            <TouchableOpacity
              style={[styles.checkRow, { backgroundColor: colors.surfaceContainerHigh }]}
              onPress={() => { Haptics.selectionAsync(); setChecked((v) => !v); }}
              activeOpacity={0.8}
            >
              <View style={[
                styles.checkbox,
                { borderColor: checked ? colors.primary : colors.outline },
                checked && { backgroundColor: colors.primary },
              ]}>
                {checked && <MaterialIcons name="check" size={13} color="#fff" />}
              </View>
              <Text style={[styles.checkLabel, { color: colors.onSurface }]}>I'm ready to focus</Text>
            </TouchableOpacity>
          )}

          <TouchableOpacity
            style={[
              styles.confirmBtn,
              { backgroundColor: canStart ? colors.primary : colors.surfaceContainerHighest },
            ]}
            onPress={() => { if (canStart) onConfirm(); }}
            disabled={!canStart}
            activeOpacity={0.85}
          >
            <MaterialIcons name="play-arrow" size={22} color={canStart ? "#fff" : colors.outline} />
            <Text style={[styles.confirmBtnText, { color: canStart ? "#fff" : colors.outline }]}>Start Session</Text>
          </TouchableOpacity>
        </Animated.View>
      </View>
    </Modal>
  );
}

// ── Main screen ────────────────────────────────────────────────────────────────

if (Notifications && typeof Notifications.setNotificationHandler === "function") {
Notifications.setNotificationHandler({
  handleNotification: async () => ({
    shouldShowAlert: true,
    shouldShowBanner: true,
    shouldShowList: true,
    shouldPlaySound: true,
    shouldVibrate: true,
  }),
});
}

export default function FocusScreen() {
  const colors    = useColors();
  const insets    = useSafeAreaInsets();
  const topPad    = isWeb ? 67 : insets.top;
  const tabBarH   = isWeb ? 84 : 62 + insets.bottom;

  const queryClient = useQueryClient();
  const { data: rawPersistedBlockedApps } = useListBlockedApps();
  const persistedBlockedApps = Array.isArray(rawPersistedBlockedApps) ? rawPersistedBlockedApps : [];
  const { data: rawAllSessions }     = useListFocusSessions();
  const { data: rawGoals = [] }      = useListGoals();
  const allSessions = Array.isArray(rawAllSessions) ? rawAllSessions : [];
  const { data: rawAppUsage, isLoading: appUsageLoading } = useGetAppUsageSummary();
  const appUsage = Array.isArray(rawAppUsage) ? rawAppUsage : [];
  const addBlockedApp    = useAddBlockedApp();
  const removeBlockedApp = useRemoveBlockedApp();
  const startFocusSession = useStartFocusSession();
  const endFocusSession   = useEndFocusSession();
  const sub = useSubscription();
  const dialog = useDialog();
  // Limited plan (after the 15-day trial): a single 5-minute session per day.
  const durationOptions = sub.isLimited
    ? [{ minutes: sub.maxFocusMinutes ?? 5, label: "Free" }]
    : DURATION_OPTIONS;

  const weeklyStats = getWeeklyStats(allSessions);
  const invalidateSessions = useCallback(
    () => { void queryClient.invalidateQueries({ queryKey: getListFocusSessionsQueryKey() }); },
    [queryClient],
  );

  const [duration,    setDuration]    = useState(30);
  useEffect(() => {
    if (sub.isLimited && sub.maxFocusMinutes && duration !== sub.maxFocusMinutes) {
      setDuration(sub.maxFocusMinutes);
      setShowCustom(false);
    }
  }, [sub.isLimited, sub.maxFocusMinutes, duration]);
  const [intention,   setIntention]   = useState("");
  const [focusedInput, setFocusedInput] = useState<"intention" | "custom" | null>(null);
  const [blockedApps, setBlockedApps] = useState<string[]>([]);
  const [showPicker,  setShowPicker]  = useState(false);
  const [showCustom,  setShowCustom]  = useState(false);
  const [customInput, setCustomInput] = useState("");
  const customRef = useRef<TextInput>(null);
  const hasHydratedBlockedApps = useRef(false);
  const hydratedFromRealDeviceRef = useRef(false);
  const userEditedBlockedAppsRef = useRef(false);

  const [showForfeitModal, setShowForfeitModal] = useState(false);
  const [sessionState, setSessionState] = useState<SessionState>("idle");
  const MAX_PAUSE_SECONDS = 20;
  const [pauseRemaining, setPauseRemaining] = useState<number>(MAX_PAUSE_SECONDS);
  const pauseTimerRef = useRef<any>(null);
  const pauseEndTimestampRef = useRef<number | null>(null);

  // Sync with global focusSessionState so tab bar can hide completely during sessions
  useEffect(() => {
    const active = sessionState === "running" || sessionState === "paused";
    focusSessionState.setActive(active);
    return () => {
      focusSessionState.setActive(false);
    };
  }, [sessionState]);

  // Request notifications permission on mount for Android 13+
  useEffect(() => {
    try {
      requestNotificationPermission();
    } catch (e) {}
    if (Notifications && typeof Notifications.requestPermissionsAsync === "function") {
      Notifications.requestPermissionsAsync().catch(() => {});
    }
  }, []);

  // Intercept hardware back button on Android during active focus session
  useEffect(() => {
    const backAction = () => {
      if (sessionState === "running" || sessionState === "paused") {
        handleStop();
        return true;
      }
      return false;
    };
    const sub = BackHandler.addEventListener("hardwareBackPress", backAction);
    return () => sub.remove();
  }, [sessionState]);

  const clearPauseTimer = useCallback(() => {
    if (pauseTimerRef.current) {
      clearInterval(pauseTimerRef.current);
      pauseTimerRef.current = null;
    }
    pauseEndTimestampRef.current = null;
  }, []);
  const [remaining,    setRemaining]    = useState(duration * 60);
  const [activeSessionId, setActiveSessionId] = useState<string | null>(null);
  const activeSessionIdRef = useRef<string | null>(null);
  const setSessionId = useCallback((id: string | null) => {
    setActiveSessionId(id);
    activeSessionIdRef.current = id;
  }, []);
  const [blockedAttempt, setBlockedAttempt] = useState<string | null>(null);
  const [showFocusReturn, setShowFocusReturn] = useState(false);
  const startNotificationIdRef = useRef<string | null>(null);
  const endNotificationIdRef = useRef<string | null>(null);
  const intervalRef      = useRef<ReturnType<typeof setInterval> | null>(null);
  const appStateRef      = useRef(AppState.currentState);
  const sessionStateRef  = useRef<SessionState>("idle");
  const totalSecs        = duration * 60;

  const [startTime, setStartTime] = useState<number | null>(null);
  const [accumulatedTime, setAccumulatedTime] = useState<number>(0);

  const [perms, setPerms] = useState({
    hasUsagePermission: false,
    hasAccessibilityPermission: false,
    hasOverlayPermission: false,
  });
  const [hasNotifListener, setHasNotifListener] = useState(true);
  const [permSheetVisible, setPermSheetVisible] = useState(false);
  const [permSheetItems, setPermSheetItems] = useState<PermissionKey[]>(["notificationListener"]);
  const [permSheetBlocking, setPermSheetBlocking] = useState(false);
  const [permSheetTitle, setPermSheetTitle] = useState("Block Distracting Notifications");
  const [permSheetSubtitle, setPermSheetSubtitle] = useState(
    "Allow Hadaf to silence notifications from blocked apps while your Focus Session is running."
  );
  const pendingStartAfterPermRef = useRef(false);
  const notifPromptedRef = useRef(false);

  const [deviceUsedApps, setDeviceUsedApps] = useState<AppEntry[]>(memoryFocusMostUsedApps);
  const [deviceAppsLoaded, setDeviceAppsLoaded] = useState(memoryFocusMostUsedApps.length > 0);

  // Instant 2-phase loader:
  //   Phase 1 (<10ms): Hydrate immediately from Home's `hadaf_most_used_apps_v4` ({ day, items } or array) so real Most Used Apps render on frame 1!
  //   Phase 2 (Fast): Refresh from today's native UsageStats (`days=1`), only scanning 7-day history / installed list if < 5 apps found.
  const loadDeviceMostUsedApps = useCallback(async () => {
    const map = new Map<string, AppEntry>();

    const upsertEntry = (entry: AppEntry) => {
      if (isNoiseOrPlaceholderApp(entry.name, entry.packageName)) return;
      const key = entry.name.trim().toLowerCase();
      const existing = map.get(key);
      if (!existing || (entry.dailyMinutes ?? 0) > (existing.dailyMinutes ?? 0)) {
        map.set(key, {
          ...entry,
          packageName: entry.packageName || existing?.packageName,
        });
      }
    };

    const commitCurrentList = (markLoaded: boolean) => {
      const sorted = Array.from(map.values())
        .sort((a, b) => (b.dailyMinutes ?? 0) - (a.dailyMinutes ?? 0))
        .slice(0, 7);
      if (sorted.length > 0) {
        memoryFocusMostUsedApps = sorted;
        setDeviceUsedApps(sorted);
        setDeviceAppsLoaded(true);
      } else if (markLoaded) {
        setDeviceAppsLoaded(true);
      }
    };

    // Phase 1: Instant hydration from Home's Most Used Apps cache (properly parsing { day, items } AND legacy array!)
    try {
      const [rawV4, rawV3] = await Promise.all([
        AsyncStorage.getItem("hadaf_most_used_apps_v4"),
        AsyncStorage.getItem("hadaf_most_used_apps_v3"),
      ]);
      for (const raw of [rawV4, rawV3]) {
        if (!raw) continue;
        try {
          const parsed = JSON.parse(raw);
          const items = Array.isArray(parsed)
            ? parsed
            : Array.isArray(parsed?.items)
              ? parsed.items
              : [];
          for (const item of items) {
            if (!item?.appName) continue;
            upsertEntry({
              name: item.appName,
              icon: iconForApp(item.appName, item.category),
              category: item.category || "App",
              packageName: item.packageName,
              dailyMinutes: Number(item.dailyMinutes ?? item.totalMinutes) || 0,
            });
          }
          if (map.size > 0) break;
        } catch {}
      }
      if (map.size > 0) {
        commitCurrentList(true);
      }
    } catch {}

    // Phase 2: Live native UsageStats (today first = fast!) without blocking on slow 7-day scan
    if (Platform.OS !== "web" && hasUsagePermission()) {
      try {
        const daily = await getDeviceUsageStats(1);
        for (const d of daily) {
          if (!d.appName) continue;
          upsertEntry({
            name: d.appName,
            icon: iconForApp(d.appName, d.category),
            category: d.category || "App",
            packageName: d.packageName,
            dailyMinutes: Number(d.totalMinutes) || 0,
          });
        }
        if (map.size > 0) {
          commitCurrentList(true);
        }
      } catch {}

      // Only fall back to 7-day scan if fewer than 5 apps had usage today (e.g. early morning)
      if (map.size < 5) {
        try {
          const weekly = await getDeviceUsageStats(7);
          for (const w of weekly) {
            if (!w.appName) continue;
            const key = w.appName.trim().toLowerCase();
            if (map.has(key)) continue;
            upsertEntry({
              name: w.appName,
              icon: iconForApp(w.appName, w.category),
              category: w.category || "App",
              packageName: w.packageName,
              dailyMinutes: Math.max(1, Math.round((Number(w.totalMinutes) || 0) / 7)),
            });
          }
          if (map.size > 0) {
            commitCurrentList(true);
          }
        } catch {}
      }
    }

    // Phase 3: Only if still < 5 apps (e.g. Usage Access not granted yet), fill from actually-installed Social/Games/Entertainment apps
    if (Platform.OS !== "web" && map.size < 5) {
      try {
        const installedList = await getInstalledDeviceApps();
        const priorityInstalled = [...installedList]
          .filter((inst) => !isNoiseOrPlaceholderApp(inst.appName, inst.packageName))
          .sort((a, b) => {
            const aPrio = isSocialOrGameApp(a.appName, a.category, a.packageName) ? 1 : 0;
            const bPrio = isSocialOrGameApp(b.appName, b.category, b.packageName) ? 1 : 0;
            return bPrio - aPrio;
          });
        for (const inst of priorityInstalled) {
          if (map.size >= 7) break;
          const key = inst.appName.trim().toLowerCase();
          if (!map.has(key)) {
            upsertEntry({
              name: inst.appName,
              icon: iconForApp(inst.appName, inst.category),
              category: inst.category || "App",
              packageName: inst.packageName,
              dailyMinutes: 0,
            });
          }
        }
      } catch {}
    }

    commitCurrentList(true);
  }, []);

  useEffect(() => {
    void loadDeviceMostUsedApps();
  }, [loadDeviceMostUsedApps]);

  // Strictly top 7 most-used installed apps ranked by screen time (never flashing generic placeholders while native loads!)
  const availableApps = React.useMemo<AppEntry[]>(() => {
    if (deviceUsedApps.length > 0) {
      return deviceUsedApps.slice(0, 7);
    }
    if (Platform.OS !== "web" && !deviceAppsLoaded) {
      return [];
    }
    return ALL_APPS.slice(0, 7);
  }, [deviceUsedApps, deviceAppsLoaded]);

  // Point 12: Weekly most-used duration suggestions (randomized for new users, updated weekly by actual usage frequency)
  const [randomFallbackDurations, setRandomFallbackDurations] = useState<number[]>([15, 25, 45]);
  useEffect(() => {
    const weekNum = Math.floor(Date.now() / (7 * 86_400_000));
    const key = "@hadaf/focus_weekly_random_suggestions_v1";
    AsyncStorage.getItem(key)
      .then((raw) => {
        if (raw) {
          const parsed = JSON.parse(raw);
          if (parsed?.week === weekNum && Array.isArray(parsed.values) && parsed.values.length > 0) {
            setRandomFallbackDurations(parsed.values);
            return;
          }
        }
        const pool = [5, 10, 15, 20, 25, 30, 40, 45, 50, 60];
        const shuffled = [...pool].sort(() => Math.random() - 0.5).slice(0, 3).sort((a, b) => a - b);
        setRandomFallbackDurations(shuffled);
        AsyncStorage.setItem(key, JSON.stringify({ week: weekNum, values: shuffled })).catch(() => {});
      })
      .catch(() => {});
  }, []);

  const { durationSuggestions, hasWeeklyDurationHistory } = React.useMemo(() => {
    const weekAgoMs = Date.now() - 7 * 86_400_000;
    const freq = new Map<number, number>();
    for (const s of allSessions) {
      const ts = new Date(s.startedAt).getTime();
      if (ts >= weekAgoMs && s.plannedDurationMinutes > 0) {
        freq.set(s.plannedDurationMinutes, (freq.get(s.plannedDurationMinutes) ?? 0) + 1);
      }
    }
    if (freq.size > 0) {
      const sorted = Array.from(freq.entries())
        .sort((a, b) => b[1] - a[1] || a[0] - b[0])
        .slice(0, 4)
        .map(([minutes, count]) => ({ minutes, count }));
      return { durationSuggestions: sorted, hasWeeklyDurationHistory: true };
    }
    return {
      durationSuggestions: randomFallbackDurations.map((minutes) => ({ minutes, count: 0 })),
      hasWeeklyDurationHistory: false,
    };
  }, [allSessions, randomFallbackDurations]);

  // Top 3 suggested apps to block: strictly from the user's Most Used Apps list (never flashing generic placeholders while loading!)
  const top3Suggested = React.useMemo<AppEntry[]>(() => {
    if (deviceUsedApps.length > 0) {
      const socialOrGames = deviceUsedApps.filter((a) =>
        isSocialOrGameApp(a.name, a.category, a.packageName)
      );
      const others = deviceUsedApps.filter(
        (a) => !isSocialOrGameApp(a.name, a.category, a.packageName)
      );
      return [...socialOrGames, ...others].slice(0, 3);
    }
    if (Platform.OS !== "web" && !deviceAppsLoaded) {
      return [];
    }
    // Fallback to server appUsage ONLY if not TikTok or generic placeholder
    const fromServer = appUsage
      .filter((a) => a.appName.toLowerCase() !== "tiktok" && !isNoiseOrPlaceholderApp(a.appName))
      .slice(0, 3)
      .map((a) => ({
        name: a.appName,
        icon: iconForApp(a.appName, a.category),
        category: a.category ?? "App",
      }));
    return fromServer.length > 0 ? fromServer : ALL_APPS.slice(0, 3);
  }, [deviceUsedApps, deviceAppsLoaded, appUsage]);

  const checkPerms = useCallback(() => {
    const status = getPermissionStatus();
    setPerms(status);
    setHasNotifListener(hasNotificationListenerPermission());
  }, []);

  // Show Notification Blocker bottom-sheet popup when entering Focus tab if disabled + instantly refresh Most Used Apps
  useFocusEffect(
    useCallback(() => {
      checkPerms();
      void loadDeviceMostUsedApps();
      if (
        Platform.OS === "android" &&
        isNativeAppBlockerSupported &&
        sessionStateRef.current === "idle" &&
        !notifPromptedRef.current
      ) {
        const cur = readCurrentPermissions();
        if (!cur.notificationListener) {
          notifPromptedRef.current = true;
          pendingStartAfterPermRef.current = false;
          setPermSheetItems(["notificationListener"]);
          setPermSheetBlocking(false);
          setPermSheetTitle("Block App Notifications");
          setPermSheetSubtitle(
            "Enable Notification Blocker so distracting apps cannot send alerts during your Focus Sessions."
          );
          setPermSheetVisible(true);
        }
      }
    }, [checkPerms, loadDeviceMostUsedApps])
  );

  // Hydrate persisted active Focus Session (survives removing Hadaf from Recents!)
  useEffect(() => {
    if (Platform.OS === "web") return;
    const hydrateFocusSession = async () => {
      try {
        const raw = await AsyncStorage.getItem("@hadaf/active_focus_session_v1");
        if (!raw) return;
        const saved = JSON.parse(raw) as {
          sessionId?: string | null;
          startTimeMs: number;
          endTimeMs: number;
          durationMinutes: number;
          intention?: string;
          blockedApps?: string[];
        };
        if (!saved || typeof saved.endTimeMs !== "number") return;

        const now = Date.now();
        if (now < saved.endTimeMs) {
          // Session is still live -> resume timer seamlessly on Focus screen
          const remSecs = Math.max(1, Math.ceil((saved.endTimeMs - now) / 1000));
          setDuration(saved.durationMinutes || 30);
          if (saved.intention) setIntention(saved.intention);
          if (Array.isArray(saved.blockedApps) && saved.blockedApps.length > 0) {
            setBlockedApps(saved.blockedApps);
          }
          if (saved.sessionId) setSessionId(saved.sessionId);
          setStartTime(saved.startTimeMs);
          setAccumulatedTime(0);
          setRemaining(remSecs);
          setSessionState("running");
        } else {
          // Session finished while Hadaf was removed from recents -> record completion & show Session Complete!
          consumePendingCompletedSession();
          await AsyncStorage.removeItem("@hadaf/active_focus_session_v1");
          void stopNativeSession();
          try { dismissNativeNotification(); } catch {}
          setDuration(saved.durationMinutes || 30);
          if (saved.intention) setIntention(saved.intention);
          setRemaining(0);
          setSessionState("done");
          if (saved.sessionId) {
            endFocusSession.mutate(
              { id: saved.sessionId, data: { status: "completed" } },
              { onSuccess: invalidateSessions }
            );
          }
        }
      } catch {}
    };
    void hydrateFocusSession();
  }, []);

  const startTimeRef = useRef<number | null>(null);
  const accumulatedTimeRef = useRef<number>(0);
  const durationRef = useRef<number>(30);

  useEffect(() => { startTimeRef.current = startTime; }, [startTime]);
  useEffect(() => { accumulatedTimeRef.current = accumulatedTime; }, [accumulatedTime]);
  useEffect(() => { durationRef.current = duration; }, [duration]);

  // Keep sessionStateRef in sync so the AppState listener never has a stale closure
  useEffect(() => { sessionStateRef.current = sessionState; }, [sessionState]);

  // Auto-populate blocked apps immediately from the user's actual Most Used Apps (never waiting on slow backend network or sticking on placeholders!)
  useEffect(() => {
    if (userEditedBlockedAppsRef.current) return;
    if (!deviceAppsLoaded) return;

    // Allow a one-time upgrade if we previously hydrated from fallback and real device Most Used Apps have now arrived
    const hasRealDeviceApps = deviceUsedApps.length > 0;
    if (hasHydratedBlockedApps.current && (!hasRealDeviceApps || hydratedFromRealDeviceRef.current)) {
      return;
    }

    const installedNames = new Set(deviceUsedApps.map((a) => a.name.toLowerCase()));
    if (hasRealDeviceApps) {
      const validPersisted = persistedBlockedApps
        .map((a) => a.appName)
        .filter((name) => !isNoiseOrPlaceholderApp(name) && installedNames.has(name.toLowerCase()));
      if (validPersisted.length > 0) {
        setBlockedApps(validPersisted);
      } else if (top3Suggested.length > 0) {
        setBlockedApps(top3Suggested.map((a) => a.name));
      }
      hydratedFromRealDeviceRef.current = true;
      hasHydratedBlockedApps.current = true;
    } else if (persistedBlockedApps.length > 0) {
      const cleaned = persistedBlockedApps
        .map((a) => a.appName)
        .filter((n) => n.toLowerCase() !== "tiktok" && !isNoiseOrPlaceholderApp(n));
      setBlockedApps(cleaned.length > 0 ? cleaned : top3Suggested.map((a) => a.name));
      hasHydratedBlockedApps.current = true;
    } else if (top3Suggested.length > 0) {
      setBlockedApps(top3Suggested.map((a) => a.name));
      hasHydratedBlockedApps.current = true;
    }
  }, [deviceAppsLoaded, deviceUsedApps, persistedBlockedApps, top3Suggested]);

  // Monitor permissions and background-to-foreground transitions (for timer sync and overlay)
  useEffect(() => {
    checkPerms();

    const sub = AppState.addEventListener("change", (nextState) => {
      const wasBackground = appStateRef.current.match(/inactive|background/);
      appStateRef.current = nextState;

      if (nextState === "active") {
        checkPerms();

        if (wasBackground && sessionStateRef.current === "running") {
          setShowFocusReturn(true);
          // Recalculate remaining time immediately to avoid UI delay
          if (startTimeRef.current !== null) {
            const totalElapsed = accumulatedTimeRef.current + Math.floor((Date.now() - startTimeRef.current) / 1000);
            const rem = Math.max(0, durationRef.current * 60 - totalElapsed);
            setRemaining(rem);
          }
        }
      }
    });

    return () => sub.remove();
  }, [checkPerms]);

  // Validation errors + shake
  const [errors,      setErrors]      = useState({ intention: false, blockedApps: false });
  const [showConfirm, setShowConfirm] = useState(false);
  const shakeIntentionX = useSharedValue(0);
  const shakeAppsX      = useSharedValue(0);

  const intentionShakeStyle = useAnimatedStyle(() => ({ transform: [{ translateX: shakeIntentionX.value }] }));
  const appsShakeStyle      = useAnimatedStyle(() => ({ transform: [{ translateX: shakeAppsX.value      }] }));

  useEffect(() => {
    if (sessionState === "idle") setRemaining(duration * 60);
  }, [duration, sessionState]);

  const clearTimer = useCallback(() => {
    if (intervalRef.current) { clearInterval(intervalRef.current); intervalRef.current = null; }
  }, []);

  // Timer tick effect using exact Date.now() differences to survive backgrounding/unmounting
  useEffect(() => {
    if (sessionState !== "running" || startTime === null) {
      clearTimer();
      return;
    }

    clearTimer();
    intervalRef.current = setInterval(() => {
      if (startTime === null) return;
      const totalElapsed = accumulatedTime + Math.floor((Date.now() - startTime) / 1000);
      const limit = duration * 60;
      const rem = Math.max(0, limit - totalElapsed);
      setRemaining(rem);

      // Keep native notification fallback synced (Android AccessibilityService drives the single live timer when active)
      if (rem > 0) {
        try {
          showNativeNotification(
            "Focus Session",
            `${duration} m`,
            true,
            rem
          );
        } catch (e) {}
      }

      if (rem <= 0) {
        clearTimer();
        setSessionState("done");
        AsyncStorage.removeItem("@hadaf/active_focus_session_v1").catch(() => {});
        void stopNativeSession();
        console.log("[FocusTimer] Focus session timer completed! Triggering default alarm sound, vibration and notifications.");
        
        try {
          dismissNativeNotification();
        } catch (e) {
          console.warn("[FocusTimer] Native dismiss failed:", e);
        }

        // Play default system alarm sound on session completion
        try {
          playNativeCompletionAlarm(
            "Focus Session Complete ⏰",
            `You stayed focused for ${duration} minutes${intention ? ` on "${intention}"` : ""}!`
          );
        } catch (e) {
          console.warn("[FocusTimer] playNativeCompletionAlarm failed:", e);
        }

        // Schedule immediate local notification using expo-notifications
        if (Notifications) {
          try {
            Notifications.scheduleNotificationAsync({
              content: {
                title: "Focus Session Complete ⏰",
                body: `Your ${duration}-minute focus session is over. Great job staying focused!`,
                sound: "default",
                vibrate: [0, 600, 200, 600, 200, 1000],
                priority: "max",
              },
              trigger: null,
            }).catch(() => {});
          } catch {}
        }

        Vibration.vibrate([0, 600, 200, 600, 200, 600, 200, 1000]);
        Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success);
        const currentId = activeSessionIdRef.current;
        setSessionId(null);
        if (currentId) {
          endFocusSession.mutate(
            { id: currentId, data: { status: "completed" } },
            { onSuccess: invalidateSessions },
          );
        }
      }
    }, 500);

    return () => clearTimer();
  }, [sessionState, startTime, accumulatedTime, duration, clearTimer, endFocusSession, invalidateSessions]);

  const handleStart = () => {
    Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Heavy);
    setShowConfirm(false);

    // Set timer start parameters
    const now = Date.now();
    setStartTime(now);
    setAccumulatedTime(0);
    setRemaining(duration * 60);
    setSessionState("running");

    // Resolve package names / bundle IDs for the native blocker
    
    
    // Request notification permission if not already granted
    if (Notifications) {
      try {
        Notifications.getPermissionsAsync().then(({ status }: any) => {
          if (status !== 'granted') {
            Notifications.requestPermissionsAsync();
          }
        });
      } catch (e) {
        console.warn("Failed to check notification permission status:", e);
      }
    }

    clearPauseTimer();

    const nativeIdentifiers = Array.from(
      new Set(
        blockedApps.flatMap((name) => {
          const fromKnown = Object.entries(KNOWN_APPS)
            .filter(([, v]) => v.name.toLowerCase() === name.toLowerCase())
            .map(([pkg]) => pkg);
          const fromDevice = availableApps
            .filter((a) => a.name.toLowerCase() === name.toLowerCase() && a.packageName)
            .map((a) => a.packageName!);
          return [...fromKnown, ...fromDevice];
        })
      )
    );

    // Persist active session to AsyncStorage so removing Hadaf from recents never loses timer or completion
    const endTimeMs = now + duration * 60_000;
    AsyncStorage.setItem(
      "@hadaf/active_focus_session_v1",
      JSON.stringify({
        sessionId: null,
        startTimeMs: now,
        endTimeMs,
        durationMinutes: duration,
        intention: intention.trim(),
        blockedApps,
      })
    ).catch(() => {});

    // Start native OS-level blocking FIRST with exact endTimeMs so a single synced Focus Session timer drives the notification bar
    void startNativeSession(nativeIdentifiers, duration, endTimeMs);

    // Fallback notification call (deferred automatically on Android when AccessibilityService is driving the live timer)
    try {
      showNativeNotification(
        "Focus Session",
        `${duration} m`,
        true,
        duration * 60
      );
    } catch (e) {
      console.warn("Failed to schedule notifications on start:", e);
    }
    startFocusSession.mutate(
      { data: { intention: intention.trim() || undefined, plannedDurationMinutes: duration, blockedApps } },
      {
        onSuccess: (session) => {
          setSessionId(session.id);
          AsyncStorage.setItem(
            "@hadaf/active_focus_session_v1",
            JSON.stringify({
              sessionId: session.id,
              startTimeMs: now,
              endTimeMs,
              durationMinutes: duration,
              intention: intention.trim(),
              blockedApps,
            })
          ).catch(() => {});
        },
      }
    );
  };

  // Helper: check if the proposed Focus Session duration overlaps any pending Goal Session
  const findGoalScheduleConflict = useCallback(
    async (focusMins: number) => {
      const serverGoals = Array.isArray(rawGoals) ? rawGoals : [];
      let localGoals: SchedulableGoal[] = [];
      let dismissedIds = new Set<string>();
      try {
        const [backupRaw, dismissedRaw] = await Promise.all([
          AsyncStorage.getItem("@hadaf/local_goals_backup_v1"),
          AsyncStorage.getItem("@hadaf/dismissed_goal_cards_v1"),
        ]);
        if (backupRaw) {
          const parsed = JSON.parse(backupRaw);
          if (Array.isArray(parsed)) localGoals = parsed;
        }
        if (dismissedRaw) {
          const parsedD = JSON.parse(dismissedRaw);
          if (Array.isArray(parsedD)) dismissedIds = new Set(parsedD);
        }
      } catch {}

      const mergedMap = new Map<string, SchedulableGoal>();
      for (const g of serverGoals as SchedulableGoal[]) {
        mergedMap.set(g.id, g);
      }
      for (const lg of localGoals) {
        if (!mergedMap.has(lg.id)) {
          mergedMap.set(lg.id, lg);
        }
      }
      const activeGoals = Array.from(mergedMap.values()).filter(
        (g) =>
          g.archived !== true &&
          !dismissedIds.has(g.id) &&
          !dismissedIds.has(`${g.title}|${g.startTime}`)
      );

      return checkFocusGoalConflict(Date.now(), focusMins, activeGoals);
    },
    [rawGoals]
  );

  // Attempt to start: validate intention, apps, AND ensure Focus Session never coincides with a Goal Session!
  const handleAttemptStart = async () => {
    const intentionOk = intention.trim().length > 0;
    const appsOk      = blockedApps.length > 0;
    const newErrors   = { intention: !intentionOk, blockedApps: !appsOk };
    setErrors(newErrors);

    if (!intentionOk) {
      shakeIntentionX.value = withSequence(
        withTiming(-10, { duration: 60 }), withTiming(10, { duration: 60 }),
        withTiming(-8,  { duration: 60 }), withTiming(8,  { duration: 60 }),
        withTiming(0,   { duration: 60 })
      );
      Haptics.notificationAsync(Haptics.NotificationFeedbackType.Error);
    }
    if (!appsOk) {
      shakeAppsX.value = withSequence(
        withTiming(-10, { duration: 60 }), withTiming(10, { duration: 60 }),
        withTiming(-8,  { duration: 60 }), withTiming(8,  { duration: 60 }),
        withTiming(0,   { duration: 60 })
      );
      if (intentionOk) Haptics.notificationAsync(Haptics.NotificationFeedbackType.Error);
    }
    if (!intentionOk || !appsOk) return;

    const conflict = await findGoalScheduleConflict(duration);
    if (conflict) {
      Haptics.notificationAsync(Haptics.NotificationFeedbackType.Error);
      dialog.alert("Goal Session Conflict", conflict.message);
      return;
    }

    // Strict feature gate: require Accessibility, Overlay, and Notification Blocker on Android before starting Focus Session
    if (Platform.OS === "android" && isNativeAppBlockerSupported) {
      const cur = readCurrentPermissions();
      const missing: PermissionKey[] = [];
      if (!cur.accessibility) missing.push("accessibility");
      if (!cur.overlay) missing.push("overlay");
      if (!cur.notificationListener) missing.push("notificationListener");
      if (missing.length > 0) {
        Haptics.notificationAsync(Haptics.NotificationFeedbackType.Warning);
        pendingStartAfterPermRef.current = true;
        setPermSheetItems(missing);
        setPermSheetBlocking(true);
        setPermSheetTitle("Permissions Required to Focus");
        setPermSheetSubtitle(
          "Enable all required permissions below so Hadaf can block apps and silence their notifications during your session."
        );
        setPermSheetVisible(true);
        return;
      }
    }

    setShowConfirm(true);
  };

  const resolveNativeIdentifiers = useCallback(() => {
    return Array.from(
      new Set(
        blockedApps.flatMap((name) => {
          const fromKnown = Object.entries(KNOWN_APPS)
            .filter(([, v]) => v.name.toLowerCase() === name.toLowerCase())
            .map(([pkg]) => pkg);
          const fromDevice = availableApps
            .filter((a) => a.name.toLowerCase() === name.toLowerCase() && a.packageName)
            .map((a) => a.packageName!);
          return [...fromKnown, ...fromDevice];
        })
      )
    );
  }, [blockedApps, availableApps]);

  const handleAutoResume = () => {
    clearPauseTimer();
    const now = Date.now();
    const remSecs = Math.max(1, durationRef.current * 60 - accumulatedTimeRef.current);
    const newEndMs = now + remSecs * 1000;
    setStartTime(now);
    setSessionState("running");

    void startNativeSession(resolveNativeIdentifiers(), Math.max(1, Math.ceil(remSecs / 60)), newEndMs);
    try {
      showNativeNotification(
        "Focus Session",
        `${durationRef.current} m`,
        true,
        remSecs
      );
    } catch (e) {}
  };

  const handlePause = () => {
    try {
      dismissNativeNotification();
    } catch (e) {}

    Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Medium);
    if (startTime !== null) {
      const elapsedSinceLastResume = Math.floor((Date.now() - startTime) / 1000);
      setAccumulatedTime(prev => prev + elapsedSinceLastResume);
    }
    setStartTime(null);
    setSessionState("paused");

    // Start strict 20-second pause timer
    clearPauseTimer();
    setPauseRemaining(MAX_PAUSE_SECONDS);
    const endPauseTime = Date.now() + MAX_PAUSE_SECONDS * 1000;
    pauseEndTimestampRef.current = endPauseTime;

    pauseTimerRef.current = setInterval(() => {
      const left = Math.max(0, Math.ceil((endPauseTime - Date.now()) / 1000));
      setPauseRemaining(left);

      if (left <= 0) {
        clearPauseTimer();
        Haptics.notificationAsync(Haptics.NotificationFeedbackType.Warning);
        Vibration.vibrate([0, 300, 150, 300]);
        handleAutoResume();
      }
    }, 500);
  };

  const handleResume = () => {
    clearPauseTimer();
    Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Medium);
    const now = Date.now();
    const remSecs = Math.max(1, duration * 60 - accumulatedTime);
    const newEndMs = now + remSecs * 1000;
    setStartTime(now);
    setSessionState("running");

    void startNativeSession(resolveNativeIdentifiers(), Math.max(1, Math.ceil(remSecs / 60)), newEndMs);
    try {
      showNativeNotification(
        "Focus Session",
        `${duration} m`,
        true,
        remSecs
      );
    } catch (e) {}
  };

  const handleStop = () => {
    setShowForfeitModal(true);
  };

  const handleForfeitConfirm = async (reason: string, roast: string) => {
    try {
      if (startNotificationIdRef.current) {
        Notifications?.cancelScheduledNotificationAsync(startNotificationIdRef.current);
        startNotificationIdRef.current = null;
      }
      if (endNotificationIdRef.current) {
        Notifications?.cancelScheduledNotificationAsync(endNotificationIdRef.current);
        endNotificationIdRef.current = null;
      }
    } catch (e) {}

    Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Medium);
    clearPauseTimer();
    clearTimer();
    setStartTime(null);
    setAccumulatedTime(0);
    setSessionState("idle");
    setRemaining(duration * 60);
    AsyncStorage.removeItem("@hadaf/active_focus_session_v1").catch(() => {});
    try { dismissNativeNotification(); } catch {}
    void stopNativeSession();
    const currentId = activeSessionIdRef.current;
    setSessionId(null);
    if (currentId) {
      endFocusSession.mutate(
        {
          id: currentId,
          data: {
            status: "stopped",
            forfeitReason: reason,
            forfeitRoast: roast,
          } as any,
        },
        { onSuccess: invalidateSessions },
      );
    }

    // Point 7: Mid-session forfeit triggers 30m (+5m per repeat) Social Media PENALTY timer!
    recordForfeitAndStartPenalty("Focus session abandoned — Social media locked");
    router.replace("/penalty" as any);
  };

  const handleDone   = () => {
    try {
      stopNativeCompletionAlarm();
    } catch {}
    setStartTime(null);
    setAccumulatedTime(0);
    setSessionState("idle");
    setRemaining(duration * 60);
    setIntention("");
  };

  useEffect(() => () => clearTimer(), [clearTimer]);

  // Background notification trigger when user switches away during active focus session
  useEffect(() => {
    const subscription = AppState.addEventListener("change", (nextAppState) => {
      if (nextAppState === "background" && sessionState === "running") {
        try {
          Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Heavy);
          showNativeNotification(
            "Focus Session",
            `${duration} m`,
            true,
            remaining
          );
        } catch (e) {
          console.warn("[Focus] Failed to show background notification:", e);
        }
      }
    });
    return () => subscription.remove();
  }, [sessionState, remaining, intention]);


  const isActive = sessionState === "running" || sessionState === "paused";
  const cardW    = (SCREEN_W - 40 - 9 * 3) / 4;

  const toggleApp = (name: string) => {
    userEditedBlockedAppsRef.current = true;
    const entry = availableApps.find((a) => a.name === name);
    setBlockedApps((prev) => {
      const isBlocked = prev.includes(name);
      const next = isBlocked ? prev.filter((a) => a !== name) : [...prev, name];
      if (next.length > 0 && errors.blockedApps) setErrors((e) => ({ ...e, blockedApps: false }));

      const persisted = persistedBlockedApps?.find((a) => a.appName === name);
      if (isBlocked) {
        if (persisted) removeBlockedApp.mutate({ id: persisted.id });
      } else {
        addBlockedApp.mutate({ data: { appName: name, category: entry?.category } });
      }
      return next;
    });
  };

  const handleIntentionChange = (text: string) => {
    setIntention(text);
    if (text.trim().length > 0 && errors.intention) setErrors((e) => ({ ...e, intention: false }));
  };

  const handleCustomConfirm = () => {
    const val = parseInt(customInput, 10);
    if (!isNaN(val) && val >= 1 && val <= 240) setDuration(val);
    setShowCustom(false);
    setCustomInput("");
  };

  return (
    <View style={[styles.root, { backgroundColor: colors.background }]}>
      <AnimatedBackground />

      {sessionState === "done" && (
        <SessionCompleteOverlay
          duration={duration}
          intention={intention}
          weeklyMinutes={weeklyStats.minutes}
          onDismiss={handleDone}
        />
      )}

      <ConfirmModal
        visible={showConfirm}
        duration={duration}
        onConfirm={handleStart}
        onClose={() => setShowConfirm(false)}
        hasAccessibilityPermission={perms.hasAccessibilityPermission}
        hasOverlayPermission={perms.hasOverlayPermission}
        isNativeAppBlockerSupported={isNativeAppBlockerSupported}
      />

      <KeyboardAvoidingView style={styles.flex1} behavior={Platform.OS === "ios" ? "padding" : undefined}>
        <Animated.ScrollView
          style={styles.scroll}
          contentContainerStyle={[
            styles.content,
            { paddingTop: topPad + 12, paddingBottom: tabBarH + 90 },
          ]}
          keyboardShouldPersistTaps="handled"
          showsVerticalScrollIndicator={false}
        >
          {/* Header */}
          <Animated.View entering={isWeb ? undefined : FadeInDown.delay(0).springify()}>
            <View style={styles.headerRow}>
              <Text style={[styles.headerTitle, { color: colors.onSurface }]}>
                {isActive ? "FOCUS SESSION" : "FOCUS MODE"}
              </Text>
            </View>
          </Animated.View>

          {/* Permissions are managed cleanly via PermissionBottomSheet + Privacy & Security */}

          {/* Timer ring */}
          <Animated.View entering={isWeb ? undefined : FadeInDown.delay(40).springify()}>
            <TimerRing
              totalSecs={totalSecs}
              remainingSecs={remaining}
              sessionState={sessionState}
              duration={duration}
            />
          </Animated.View>

          {/* Weekly stats strip — only in idle state when there is data */}
          {!isActive && weeklyStats.count > 0 && (
            <Animated.View
              entering={isWeb ? undefined : FadeInDown.delay(55).springify()}
              style={[styles.weeklyStrip, { backgroundColor: colors.card }]}
            >
              <MaterialIcons name="local-fire-department" size={16} color={colors.primary} />
              <Text style={[styles.weeklyStripText, { color: colors.onSurface }]}>
                THIS WEEK
              </Text>
              <Text style={[styles.weeklyStripVal, { color: colors.primary }]}>
                {weeklyStats.count} session{weeklyStats.count !== 1 ? "s" : ""}
              </Text>
              <Text style={[styles.weeklyStripDot, { color: colors.outline }]}>·</Text>
              <Text style={[styles.weeklyStripVal, { color: colors.primary }]}>
                {fmtMinutes(weeklyStats.minutes)}
              </Text>
            </Animated.View>
          )}

          {/* Config — hidden while active */}
          {!isActive && (
            <>
              {/* Intention — shake + red border on error */}
              <View>
                <Animated.View style={intentionShakeStyle}>
                  <View style={[
                    styles.intentionCard,
                    { backgroundColor: colors.card },
                    errors.intention && { borderWidth: 1.5, borderColor: "#ef4444" },
                  ]}>
                    <View style={[styles.intentionAccent, { backgroundColor: errors.intention ? "#ef4444" : colors.primary }]} />
                    <View style={styles.intentionInner}>
                      <View style={styles.intentionHeader}>
                        <MaterialIcons
                          name="lightbulb"
                          size={16}
                          color={errors.intention ? "#ef4444" : colors.onSurface}
                        />
                        <Text style={[
                          styles.intentionLabel,
                          { color: errors.intention ? "#ef4444" : colors.onSurface },
                        ]}>
                          {errors.intention ? "INTENTION REQUIRED" : "SET AN INTENTION"}
                        </Text>
                      </View>
                      <TextInput
                        style={[
                          styles.intentionInput,
                          { backgroundColor: colors.surfaceContainerHigh, color: colors.onSurface },
                          errors.intention && { borderWidth: 1, borderColor: "#ef444440" },
                          focusedInput === "intention" && { borderWidth: 1.5, borderColor: colors.primary },
                        ]}
                        placeholder="What are you working on?"
                        placeholderTextColor={errors.intention ? "#ef444480" : colors.outline}
                        value={intention}
                        onFocus={() => setFocusedInput("intention")}
                        onBlur={() => setFocusedInput((f) => (f === "intention" ? null : f))}
                        onChangeText={handleIntentionChange}
                        returnKeyType="done"
                      />
                    </View>
                  </View>
                </Animated.View>
              </View>

              {/* Duration */}
              <View style={styles.section}>
                <Text style={[styles.sectionLabel, { color: colors.outline }]}>DURATION</Text>
                <View style={styles.durationRow}>
                  {durationOptions.map((opt) => (
                    <DurationCard
                      key={opt.minutes}
                      option={opt}
                      isActive={duration === opt.minutes && !showCustom}
                      cardWidth={cardW}
                      onPress={() => {
                        Haptics.selectionAsync();
                        setDuration(opt.minutes);
                        setShowCustom(false);
                        setCustomInput("");
                      }}
                    />
                  ))}
                </View>

                <TouchableOpacity
                  style={[styles.customRow, { backgroundColor: colors.card }]}
                  onPress={() => {
                    Haptics.selectionAsync();
                    if (sub.isLimited) {
                      dialog.alert("Pro feature", "Custom durations are available with Hadaf Pro.", [
                        { text: "Not now", style: "cancel" },
                        { text: "See Pro", onPress: () => router.push("/subscription" as any) },
                      ]);
                      return;
                    }
                    setShowCustom(true);
                  }}
                  activeOpacity={0.8}
                >
                  <Text style={[styles.customRowText, { color: colors.onSurface }]}>
                    {!DURATION_OPTIONS.some((d) => d.minutes === duration)
                      ? `CUSTOM DURATION · ${fmtMinutes(duration).toUpperCase()}`
                      : "SET CUSTOM DURATION"}
                  </Text>
                  <MaterialIcons name="schedule" size={18} color={colors.outline} />
                </TouchableOpacity>

                <CustomDurationScrollerModal
                  visible={showCustom}
                  initialMinutes={duration}
                  suggestions={durationSuggestions}
                  hasWeeklyHistory={hasWeeklyDurationHistory}
                  onConfirm={(mins) => {
                    setDuration(mins);
                    setShowCustom(false);
                  }}
                  onClose={() => setShowCustom(false)}
                />
              </View>

              {/* Restricted access — shake + red border on error */}
              <View>
                <Animated.View style={[styles.section, appsShakeStyle]}>
                  <View style={styles.restrictedHeader}>
                    <Text style={[
                      styles.sectionLabel,
                      { color: errors.blockedApps ? "#ef4444" : colors.outline },
                    ]}>
                      {errors.blockedApps ? "SELECT AT LEAST 1 APP" : "RESTRICTED ACCESS"}
                    </Text>
                    <View style={styles.restrictedRight}>
                      {blockedApps.length > 0 && (
                        <View style={[styles.blockedBadge, { backgroundColor: colors.surfaceContainerHigh }]}>
                          <Text style={[styles.blockedBadgeText, { color: colors.onSurface }]}>
                            {blockedApps.length} APPS BLOCKED
                          </Text>
                        </View>
                      )}
                      <TouchableOpacity
                        style={[styles.addBtnSmall, { backgroundColor: colors.primary }]}
                        onPress={() => { Haptics.selectionAsync(); setShowPicker(true); }}
                        activeOpacity={0.8}
                      >
                        <MaterialIcons name="add" size={16} color="#fff" />
                      </TouchableOpacity>
                    </View>
                  </View>

                  {blockedApps.length === 0 ? (
                    <TouchableOpacity
                      style={[
                        styles.emptyAppsCard,
                        { backgroundColor: colors.card, borderColor: errors.blockedApps ? "#ef4444" : colors.surfaceContainerHigh },
                        errors.blockedApps && { borderWidth: 1.5 },
                      ]}
                      onPress={() => { Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light); setShowPicker(true); }}
                      activeOpacity={0.8}
                    >
                      <View style={[styles.emptyAppsIcon, { backgroundColor: colors.surfaceContainerHigh }]}>
                        <MaterialIcons name="block" size={24} color={errors.blockedApps ? "#ef4444" : colors.outline} />
                      </View>
                      <Text style={[styles.emptyAppsTitle, { color: colors.onSurface }]}>No apps blocked</Text>
                      <Text style={[styles.emptyAppsSub, { color: colors.outline }]}>
                        Block distracting apps during your focus session
                      </Text>
                      <View style={[styles.emptyAppsBtn, { backgroundColor: colors.primary }]}>
                        <MaterialIcons name="add" size={16} color="#fff" />
                        <Text style={styles.emptyAppsBtnText}>Choose Apps</Text>
                      </View>
                    </TouchableOpacity>
                  ) : (
                    <View style={[styles.appsCard, { backgroundColor: colors.card }]}>
                      {blockedApps.map((name) => {
                        const found = availableApps.find((a) => a.name.toLowerCase() === name.toLowerCase());
                        return (
                          found ?? {
                            name,
                            icon: iconForApp(name),
                            category: "Most Used",
                          }
                        );
                      }).map((app, i, arr) => (
                        <View
                          key={app.name}
                          style={[
                            styles.appRow,
                            i < arr.length - 1 && {
                              borderBottomWidth: 1,
                              borderBottomColor: colors.surfaceContainerHigh,
                              paddingBottom: 14,
                              marginBottom: 14,
                            },
                          ]}
                        >
                          <View style={[styles.appIconWrap, { backgroundColor: colors.primary }]}>
                            <MaterialIcons name={app.icon} size={18} color="#fff" />
                          </View>
                          <View style={{ flex: 1 }}>
                            <Text style={[styles.appName,     { color: colors.onSurface }]}>{app.name}</Text>
                            <Text style={[styles.appCategory, { color: colors.outline }]}>{app.category}</Text>
                          </View>
                          <TouchableOpacity
                            onPress={() => { Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Medium); toggleApp(app.name); }}
                            hitSlop={8}
                          >
                            <MaterialIcons name="remove-circle" size={26} color="#ef4444" />
                          </TouchableOpacity>
                        </View>
                      ))}
                    </View>
                  )}

                  {top3Suggested.length > 0 && (
                    <View style={{ marginTop: 14 }}>
                      <Text style={[styles.sectionLabel, { color: colors.outline, marginBottom: 8 }]}>
                        SUGGESTED TO BLOCK
                      </Text>
                      <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 8 }}>
                        {top3Suggested.map(app => {
                          const isBlocked = blockedApps.includes(app.name);
                          return (
                            <TouchableOpacity
                              key={app.name}
                              style={[
                                styles.quickLaunchChip,
                                {
                                  backgroundColor: isBlocked ? colors.primary : colors.surfaceContainerHigh,
                                  borderColor: isBlocked ? colors.primary : "transparent",
                                  borderWidth: 1,
                                  paddingVertical: 8,
                                  paddingHorizontal: 12,
                                  borderRadius: 10,
                                }
                              ]}
                              onPress={() => {
                                Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light);
                                toggleApp(app.name);
                              }}
                              activeOpacity={0.8}
                            >
                              <MaterialIcons
                                name={app.icon as any}
                                size={14}
                                color={isBlocked ? "#fff" : colors.outline}
                              />
                              <Text
                                style={[
                                  styles.quickLaunchChipText,
                                  { color: isBlocked ? "#fff" : colors.onSurface, fontSize: 11, fontFamily: "Inter_600SemiBold" }
                                ]}
                              >
                                {app.name}
                              </Text>
                              <MaterialIcons
                                name={isBlocked ? "check" : "add"}
                                size={14}
                                color={isBlocked ? "#fff" : colors.outline}
                                style={{ marginLeft: 4 }}
                              />
                            </TouchableOpacity>
                          );
                        })}
                      </View>
                    </View>
                  )}
                </Animated.View>
              </View>
            </>
          )}

          {/* During session — intention + blocked reminder */}
          {isActive && intention.length > 0 && (
            <View style={[styles.intentionPill, { backgroundColor: colors.card }]}>
              <MaterialIcons name="lightbulb" size={14} color={colors.outline} />
              <Text style={[styles.intentionPillText, { color: colors.outline }]} numberOfLines={1}>{intention}</Text>
            </View>
          )}
          {isActive && blockedApps.length > 0 && (
            <View style={[styles.blockedReminder, { backgroundColor: colors.card }]}>
              <MaterialIcons name="block" size={16} color={colors.outline} />
              <Text style={[styles.blockedReminderText, { color: colors.outline }]}>
                {blockedApps.length} app{blockedApps.length !== 1 ? "s" : ""} blocked
              </Text>
            </View>
          )}

          {/* In-app app launcher — tapping a blocked app during an active session shows the interstitial */}
          {isActive && blockedApps.length > 0 && (
            <View style={styles.section}>
              <Text style={[styles.sectionLabel, { color: colors.outline }]}>QUICK LAUNCH</Text>
              <View style={[styles.appsCard, { backgroundColor: colors.card }]}>
                <View style={styles.quickLaunchGrid}>
                  {ALL_APPS.filter((a) => blockedApps.includes(a.name)).map((app) => (
                    <TouchableOpacity
                      key={app.name}
                      style={[styles.quickLaunchChip, { backgroundColor: colors.surfaceContainerHigh }]}
                      onPress={() => { Haptics.notificationAsync(Haptics.NotificationFeedbackType.Warning); setBlockedAttempt(app.name); }}
                      activeOpacity={0.75}
                    >
                      <MaterialIcons name={app.icon} size={18} color={colors.outline} />
                      <Text style={[styles.quickLaunchChipText, { color: colors.onSurface }]}>{app.name}</Text>
                    </TouchableOpacity>
                  ))}
                </View>
              </View>
              <Text style={[styles.nativeBuildNote, { color: colors.outline }]}>
                Full system-wide app blocking requires a future native build. Right now, blocking is enforced only for apps launched from within Hadaf.
              </Text>
            </View>
          )}
        </Animated.ScrollView>

        <KeyboardFloatingPreview
          label={
            focusedInput === "intention"
              ? "Focus Intention"
              : focusedInput === "custom"
                ? "Custom Duration (Minutes)"
                : null
          }
          value={focusedInput === "intention" ? intention : customInput}
          placeholder={
            focusedInput === "intention"
              ? "What are you working on?"
              : "e.g. 20"
          }
          actionLabel={focusedInput === "custom" ? "Set" : "Done"}
          onSubmit={focusedInput === "custom" ? handleCustomConfirm : undefined}
          insideKeyboardAvoiding
        />
      </KeyboardAvoidingView>

      {blockedAttempt && (
        <BlockedInterstitial appName={blockedAttempt} onDismiss={() => setBlockedAttempt(null)} />
      )}

      {/* Floating Start button (when idle) */}
      {sessionState === "idle" && (
        <View style={[styles.stickyBottom, { bottom: tabBarH + 16, left: 20, right: 20 }]}>
          <View style={[styles.startBtn, { backgroundColor: colors.primary, height: 58, borderRadius: 29 }]}>
            <TouchableOpacity
              style={styles.startBtnInner}
              onPress={handleAttemptStart}
              activeOpacity={0.85}
            >
              <MaterialIcons name="play-arrow" size={24} color="#fff" />
              <Text style={styles.startBtnText}>Start {duration} Min Session</Text>
            </TouchableOpacity>
          </View>
        </View>
      )}

      {/* ── Zen Black Focus Screen (Active Session) ── */}
      {(sessionState === "running" || sessionState === "paused") && (
        <View
          style={[styles.zenBlackScreen, { paddingTop: insets.top + 24, paddingBottom: insets.bottom + 36 }]}
        >
          {/* Top subtle bar */}
          <View style={styles.zenTopRow}>
            <View style={[styles.zenBadge, sessionState === "paused" && styles.zenBadgePaused]}>
              <View style={[styles.zenDot, { backgroundColor: sessionState === "running" ? "#22c55e" : "#f59e0b" }]} />
              <Text style={[styles.zenBadgeText, sessionState === "paused" && { color: "#f59e0b" }]}>
                {sessionState === "running" ? "FOCUS ACTIVE" : `PAUSED (${pauseRemaining}s MAX)`}
              </Text>
            </View>
            {blockedApps.length > 0 && (
              <View style={styles.zenLockBadge}>
                <MaterialIcons name="lock" size={13} color="#737373" />
                <Text style={styles.zenLockText}>{blockedApps.length} locked</Text>
              </View>
            )}
          </View>

          {/* Center countdown timer and intention */}
          <View style={styles.zenCenter}>
            <Text style={[styles.zenTimerDigits, sessionState === "paused" && { opacity: 0.55 }]}>
              {formatTime(remaining)}
            </Text>
            {sessionState === "paused" ? (
              <View style={styles.zenPauseBanner}>
                <MaterialIcons name="timer" size={16} color="#f59e0b" />
                <Text style={styles.zenPauseBannerText}>
                  Max pause: 20s · Resumes in ${pauseRemaining}s
                </Text>
              </View>
            ) : (
              <Text style={styles.zenIntention}>
                {intention ? intention.toUpperCase() : "DEEP WORK"}
              </Text>
            )}
          </View>

          {/* Bottom subtle controls */}
          <View style={styles.zenBottomActions}>
            <TouchableOpacity
              style={styles.zenEndBtn}
              onPress={handleStop}
              activeOpacity={0.75}
            >
              <MaterialIcons name="stop" size={20} color="#ef4444" />
              <Text style={styles.zenEndBtnText}>End</Text>
            </TouchableOpacity>

            <TouchableOpacity
              style={[
                styles.zenToggleBtn,
                sessionState === "running" ? styles.zenPauseBtn : styles.zenResumeBtn,
              ]}
              onPress={sessionState === "running" ? handlePause : handleResume}
              activeOpacity={0.85}
            >
              <MaterialIcons
                name={sessionState === "running" ? "pause" : "play-arrow"}
                size={24}
                color={sessionState === "running" ? "#000000" : "#ffffff"}
              />
              <Text
                style={[
                  styles.zenToggleText,
                  sessionState === "running" ? { color: "#000000" } : { color: "#ffffff" },
                ]}
              >
                {sessionState === "running" ? "Pause" : "Resume"}
              </Text>
            </TouchableOpacity>
          </View>
        </View>
      )}

      <AppPickerModal
        visible={showPicker}
        blockedApps={blockedApps}
        availableApps={availableApps}
        onToggle={toggleApp}
        onClose={() => setShowPicker(false)}
      />

      <ForfeitModal
        visible={showForfeitModal}
        type="focus"
        context={{
          plannedMinutes: duration,
          elapsedMinutes: Math.max(0, Math.round((duration * 60 - remaining) / 60)),
          title: intention || `${duration} min focus`,
        }}
        onClose={() => setShowForfeitModal(false)}
        onForfeited={handleForfeitConfirm}
      />

      <PermissionBottomSheet
        visible={permSheetVisible}
        title={permSheetTitle}
        subtitle={permSheetSubtitle}
        items={permSheetItems}
        blocking={permSheetBlocking}
        onAllGranted={() => {
          checkPerms();
          if (pendingStartAfterPermRef.current) {
            pendingStartAfterPermRef.current = false;
            setPermSheetVisible(false);
            setShowConfirm(true);
          }
        }}
        onClose={() => {
          pendingStartAfterPermRef.current = false;
          setPermSheetVisible(false);
          checkPerms();
        }}
      />
    </View>
  );
}


// ── Styles ─────────────────────────────────────────────────────────────────────
const styles = StyleSheet.create({
  root:  { flex: 1 },
  flex1: { flex: 1 },
  scroll: { flex: 1 },
  content: { paddingHorizontal: 20, gap: 22 },

  headerRow:   { flexDirection: "row", alignItems: "center", justifyContent: "space-between" },
  headerTitle: { fontSize: 24, fontFamily: "Inter_700Bold", letterSpacing: 1 },

  // Ring
  ringWrapper:   { alignItems: "center" },
  ringContainer: { width: RING_SIZE, height: RING_SIZE, alignItems: "center", justifyContent: "center" },
  ringCenter:    { position: "absolute", alignItems: "center" },
  ringTime:      { fontSize: 48, fontFamily: "Inter_700Bold", letterSpacing: -2 },
  ringSubLabel:  { fontSize: 10, fontFamily: "Inter_600SemiBold", letterSpacing: 2.5, marginTop: 2 },

  // Floating button
  stickyBottom:  { position: "absolute" },
  startBtn:      { shadowColor: "#000", shadowOffset: { width: 0, height: 6 }, shadowOpacity: 0.25, shadowRadius: 16, elevation: 8, overflow: "hidden" },
  startBtnInner: { flex: 1, flexDirection: "row", alignItems: "center", justifyContent: "center", gap: 8 },
  startBtnText:  { color: "#fff", fontSize: 16, fontFamily: "Inter_700Bold" },
  activeActions:        { flexDirection: "row", gap: 12 },
  actionBtnSecondary:   { height: 58, flex: 0.38, borderRadius: 29, flexDirection: "row", alignItems: "center", justifyContent: "center", gap: 6 },
  actionBtnSecondaryText: { fontSize: 15, fontFamily: "Inter_600SemiBold" },
  actionBtnPrimary:     { height: 58, flex: 0.62, borderRadius: 29, flexDirection: "row", alignItems: "center", justifyContent: "center", gap: 8, shadowColor: "#000", shadowOffset: { width: 0, height: 4 }, shadowOpacity: 0.18, shadowRadius: 12, elevation: 4 },
  actionBtnPrimaryText: { color: "#fff", fontSize: 16, fontFamily: "Inter_700Bold" },

  // Intention
  intentionCard:   { borderRadius: 18, flexDirection: "row", overflow: "hidden", borderWidth: 1, borderColor: "#ececec" },
  intentionAccent: { width: 4 },
  intentionInner:  { flex: 1, padding: 16, gap: 10 },
  intentionHeader: { flexDirection: "row", alignItems: "center", gap: 7 },
  intentionLabel:  { fontSize: 11, fontFamily: "Inter_700Bold", letterSpacing: 1.2 },
  intentionInput:  { borderRadius: 10, paddingHorizontal: 12, paddingVertical: 11, fontSize: 14, fontFamily: "Inter_400Regular" },

  // Session pills
  intentionPill:      { flexDirection: "row", alignItems: "center", gap: 8, paddingHorizontal: 14, paddingVertical: 11, borderRadius: 14 },
  intentionPillText:  { flex: 1, fontSize: 13, fontFamily: "Inter_400Regular" },
  blockedReminder:    { flexDirection: "row", alignItems: "center", gap: 8, paddingHorizontal: 14, paddingVertical: 11, borderRadius: 14 },
  blockedReminderText:{ fontSize: 13, fontFamily: "Inter_400Regular" },

  // Section
  section:      { gap: 12 },
  sectionLabel: { fontSize: 10, fontFamily: "Inter_700Bold", letterSpacing: 1.8 },

  // Duration
  durationRow: { flexDirection: "row", gap: 9 },
  durationCard: { paddingVertical: 16, borderRadius: 18, alignItems: "center", gap: 4, shadowColor: "#000", shadowOffset: { width: 0, height: 2 }, shadowOpacity: 0.05, shadowRadius: 8, elevation: 1 },
  durationMins:  { fontSize: 24, fontFamily: "Inter_700Bold" },
  durationLabel: { fontSize: 10, fontFamily: "Inter_500Medium", letterSpacing: 0.2 },

  // Custom duration
  customRow:       { flexDirection: "row", alignItems: "center", justifyContent: "space-between", borderRadius: 16, paddingHorizontal: 18, paddingVertical: 16, shadowColor: "#000", shadowOffset: { width: 0, height: 1 }, shadowOpacity: 0.04, shadowRadius: 4, elevation: 1 },
  customRowText:   { fontSize: 13, fontFamily: "Inter_600SemiBold", letterSpacing: 1 },
  customInputRow:  { flexDirection: "row", alignItems: "center", borderRadius: 14, paddingHorizontal: 14, paddingVertical: 10, gap: 10, shadowColor: "#000", shadowOffset: { width: 0, height: 1 }, shadowOpacity: 0.04, shadowRadius: 4, elevation: 1 },
  customInputField:  { width: 72, borderWidth: 1, borderRadius: 10, paddingHorizontal: 12, paddingVertical: 9, fontSize: 18, fontFamily: "Inter_700Bold", textAlign: "center" },
  customInputUnit:   { fontSize: 14, fontFamily: "Inter_400Regular" },
  customConfirmBtn:  { paddingHorizontal: 18, paddingVertical: 10, borderRadius: 10 },
  customConfirmText: { color: "#fff", fontFamily: "Inter_700Bold", fontSize: 13 },

  // Restricted
  restrictedHeader: { flexDirection: "row", alignItems: "center", justifyContent: "space-between" },
  restrictedRight:  { flexDirection: "row", alignItems: "center", gap: 8 },
  blockedBadge:     { paddingHorizontal: 10, paddingVertical: 5, borderRadius: 10 },
  blockedBadgeText: { fontSize: 10, fontFamily: "Inter_700Bold", letterSpacing: 0.8 },
  addBtnSmall:      { width: 30, height: 30, borderRadius: 15, alignItems: "center", justifyContent: "center" },

  emptyAppsCard:    { borderRadius: 18, padding: 20, alignItems: "center", gap: 8, borderWidth: 1 },
  emptyAppsIcon:    { width: 52, height: 52, borderRadius: 26, alignItems: "center", justifyContent: "center", marginBottom: 4 },
  emptyAppsTitle:   { fontSize: 15, fontFamily: "Inter_600SemiBold" },
  emptyAppsSub:     { fontSize: 12, fontFamily: "Inter_400Regular", textAlign: "center", lineHeight: 18 },
  emptyAppsBtn:     { flexDirection: "row", alignItems: "center", gap: 6, paddingHorizontal: 20, paddingVertical: 10, borderRadius: 20, marginTop: 6 },
  emptyAppsBtnText: { color: "#fff", fontFamily: "Inter_700Bold", fontSize: 13 },

  appsCard:    { borderRadius: 18, padding: 16, shadowColor: "#000", shadowOffset: { width: 0, height: 2 }, shadowOpacity: 0.05, shadowRadius: 8, elevation: 1 },
  appRow:      { flexDirection: "row", alignItems: "center", gap: 12 },
  appIconWrap: { width: 42, height: 42, borderRadius: 21, alignItems: "center", justifyContent: "center" },
  appName:     { fontSize: 14, fontFamily: "Inter_500Medium" },
  appCategory: { fontSize: 11, fontFamily: "Inter_400Regular" },

  // Quick launch (in-app blocked interstitial trigger)
  quickLaunchGrid: { flexDirection: "row", flexWrap: "wrap", gap: 10 },
  quickLaunchChip: { flexDirection: "row", alignItems: "center", gap: 6, paddingHorizontal: 14, paddingVertical: 10, borderRadius: 14 },
  quickLaunchChipText: { fontSize: 12, fontFamily: "Inter_500Medium" },
  nativeBuildNote: { fontSize: 11, fontFamily: "Inter_400Regular", lineHeight: 16, paddingHorizontal: 2 },

  // Focus return overlay (shown when user returns to app during a running session)
  focusReturnOverlay: {
    ...StyleSheet.absoluteFillObject,
    zIndex: 200,
    alignItems: "center",
    justifyContent: "center",
    padding: 32,
  },
  focusReturnIcon:    { width: 80, height: 80, borderRadius: 40, alignItems: "center", justifyContent: "center", marginBottom: 20 },
  focusReturnTitle:   { fontSize: 22, fontFamily: "Inter_700Bold", letterSpacing: -0.3, marginBottom: 6 },
  focusReturnTime:    { fontSize: 48, fontFamily: "Inter_700Bold", letterSpacing: -2, marginBottom: 10 },
  focusReturnSub:     { fontSize: 14, fontFamily: "Inter_400Regular", textAlign: "center", lineHeight: 20, marginBottom: 28 },
  focusReturnBtn:     { paddingHorizontal: 40, paddingVertical: 16, borderRadius: 999 },
  focusReturnBtnText: { fontSize: 15, fontFamily: "Inter_700Bold", color: "#fff", letterSpacing: 0.5 },

  blockedInterstitial: {
    position: "absolute", inset: 0, alignItems: "center", justifyContent: "center",
    paddingHorizontal: 36, zIndex: 200,
  },
  blockedInterstitialIcon: { width: 84, height: 84, borderRadius: 42, alignItems: "center", justifyContent: "center", marginBottom: 20 },
  blockedInterstitialTitle: { fontSize: 24, fontFamily: "Inter_700Bold", textAlign: "center", marginBottom: 10 },
  blockedInterstitialSub: { fontSize: 14, fontFamily: "Inter_400Regular", textAlign: "center", lineHeight: 21, marginBottom: 28 },
  blockedInterstitialBtn: { height: 54, paddingHorizontal: 40, borderRadius: 27, alignItems: "center", justifyContent: "center" },
  blockedInterstitialBtnText: { color: "#fff", fontSize: 15, fontFamily: "Inter_700Bold" },

  // App picker modal
  modalOverlay:      { flex: 1, backgroundColor: "rgba(0,0,0,0.35)" },
  modalSheet:        { borderTopLeftRadius: 28, borderTopRightRadius: 28, padding: 20, maxHeight: "75%" },
  modalHandle:       { width: 36, height: 4, borderRadius: 2, alignSelf: "center", marginBottom: 16 },
  modalHeader:       { flexDirection: "row", alignItems: "center", justifyContent: "space-between", marginBottom: 4 },
  modalTitle:        { fontSize: 18, fontFamily: "Inter_700Bold" },
  modalSub:          { fontSize: 13, fontFamily: "Inter_400Regular" },
  appPickerRow:      { flexDirection: "row", alignItems: "center", gap: 12, paddingVertical: 13 },
  appPickerIcon:     { width: 40, height: 40, borderRadius: 20, alignItems: "center", justifyContent: "center" },
  appPickerName:     { fontSize: 14, fontFamily: "Inter_500Medium" },
  appPickerCategory: { fontSize: 11, fontFamily: "Inter_400Regular" },
  appPickerToggle:   { width: 28, height: 28, borderRadius: 14, alignItems: "center", justifyContent: "center" },

  // Confirm modal
  confirmOuter: { flex: 1, alignItems: "center", justifyContent: "center" },
  confirmSheet: { width: SCREEN_W * 0.88, borderRadius: 28, padding: 28, alignItems: "center", gap: 16, shadowColor: "#000", shadowOffset: { width: 0, height: 12 }, shadowOpacity: 0.20, shadowRadius: 32, elevation: 16 },
  confirmIconRing: { width: 64, height: 64, borderRadius: 32, alignItems: "center", justifyContent: "center", marginBottom: 4 },
  confirmTitle:    { fontSize: 22, fontFamily: "Inter_700Bold", textAlign: "center" },
  confirmSub:      { fontSize: 13, fontFamily: "Inter_400Regular", textAlign: "center", lineHeight: 20 },
  checkRow:        { flexDirection: "row", alignItems: "center", gap: 12, width: "100%", paddingHorizontal: 16, paddingVertical: 14, borderRadius: 16 },
  checkbox:        { width: 22, height: 22, borderRadius: 6, borderWidth: 1.5, alignItems: "center", justifyContent: "center" },
  checkLabel:      { fontSize: 15, fontFamily: "Inter_600SemiBold" },
  confirmBtn:      { flexDirection: "row", alignItems: "center", justifyContent: "center", gap: 8, height: 56, width: "100%", borderRadius: 28 },
  confirmBtnText:  { fontSize: 16, fontFamily: "Inter_700Bold" },

  // Session complete
  completeOverlay:     { position: "absolute", inset: 0, alignItems: "center", justifyContent: "center", paddingHorizontal: 32, zIndex: 100 },
  completeEmoji:       { fontSize: 64, marginBottom: 12 },
  completeTitle:       { fontSize: 28, fontFamily: "Inter_700Bold", marginBottom: 8, textAlign: "center" },
  completeStatusBadge: { flexDirection: "row", alignItems: "center", gap: 5, backgroundColor: "#dcfce7", paddingHorizontal: 12, paddingVertical: 6, borderRadius: 20, marginBottom: 12 },
  completeStatusText:  { fontSize: 12, fontFamily: "Inter_700Bold", color: "#16a34a", letterSpacing: 0.5 },
  completeSub:         { fontSize: 15, fontFamily: "Inter_400Regular", textAlign: "center", lineHeight: 22, marginBottom: 28 },
  completeStats:       { flexDirection: "row", gap: 12, marginBottom: 32 },
  completeStat:        { flex: 1, alignItems: "center", paddingVertical: 16, borderRadius: 16 },
  completeStatVal:     { fontSize: 22, fontFamily: "Inter_700Bold", marginBottom: 4 },
  completeStatLabel:   { fontSize: 11, fontFamily: "Inter_400Regular" },
  completeDoneBtn:     { height: 58, borderRadius: 29, paddingHorizontal: 48, alignItems: "center", justifyContent: "center" },
  completeDoneBtnText: { color: "#fff", fontSize: 16, fontFamily: "Inter_700Bold" },

  weeklyStrip:     { flexDirection: "row", alignItems: "center", gap: 8, paddingHorizontal: 18, paddingVertical: 12, borderRadius: 16, shadowColor: "#000", shadowOffset: { width: 0, height: 1 }, shadowOpacity: 0.04, shadowRadius: 4, elevation: 1 },
  weeklyStripText: { fontSize: 10, fontFamily: "Inter_700Bold", letterSpacing: 1.5, flex: 1 },
  weeklyStripVal:  { fontSize: 13, fontFamily: "Inter_700Bold" },
  weeklyStripDot:  { fontSize: 13 },

  permissionCard: {
    borderRadius: 18,
    padding: 16,
    gap: 10,
    shadowColor: "#000",
    shadowOffset: { width: 0, height: 2 },
    shadowOpacity: 0.05,
    shadowRadius: 8,
    elevation: 1,
    marginTop: 4,
  },
  permissionHeader: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
  },
  permissionTitle: {
    fontSize: 12,
    fontFamily: "Inter_700Bold",
    letterSpacing: 1.2,
  },
  permissionText: {
    fontSize: 13,
    fontFamily: "Inter_400Regular",
    lineHeight: 18,
  },
  permissionActionRow: {
    flexDirection: "row",
    flexWrap: "wrap",
    gap: 10,
    marginTop: 4,
  },
  permissionBtnSmall: {
    paddingHorizontal: 12,
    paddingVertical: 8,
    borderRadius: 8,
    alignItems: "center",
    justifyContent: "center",
  },

  zenBadgePaused: {
    borderColor: "rgba(245, 158, 11, 0.4)",
    backgroundColor: "rgba(245, 158, 11, 0.12)",
  },
  zenPauseBanner: {
    flexDirection: "row",
    alignItems: "center",
    gap: 7,
    marginTop: 14,
    backgroundColor: "rgba(245, 158, 11, 0.15)",
    borderWidth: 1,
    borderColor: "rgba(245, 158, 11, 0.35)",
    paddingHorizontal: 14,
    paddingVertical: 7,
    borderRadius: 20,
  },
  zenPauseBannerText: {
    fontSize: 13,
    fontFamily: "Inter_600SemiBold",
    color: "#f59e0b",
    letterSpacing: 0.5,
  },
  zenBlackScreen: {
    ...StyleSheet.absoluteFillObject,
    backgroundColor: "#000000",
    zIndex: 99999,
    justifyContent: "space-between",
    alignItems: "center",
    paddingHorizontal: 28,
  },
  zenTopRow: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    width: "100%",
  },
  zenBadge: {
    flexDirection: "row",
    alignItems: "center",
    gap: 7,
    backgroundColor: "#171717",
    paddingHorizontal: 12,
    paddingVertical: 6,
    borderRadius: 20,
    borderWidth: 1,
    borderColor: "#262626",
  },
  zenDot: {
    width: 7,
    height: 7,
    borderRadius: 4,
  },
  zenBadgeText: {
    fontSize: 11,
    fontFamily: "Inter_700Bold",
    color: "#a3a3a3",
    letterSpacing: 1.2,
  },
  zenLockBadge: {
    flexDirection: "row",
    alignItems: "center",
    gap: 5,
    backgroundColor: "#171717",
    paddingHorizontal: 10,
    paddingVertical: 6,
    borderRadius: 20,
    borderWidth: 1,
    borderColor: "#262626",
  },
  zenLockText: {
    fontSize: 11,
    fontFamily: "Inter_500Medium",
    color: "#737373",
  },
  zenCenter: {
    alignItems: "center",
    justifyContent: "center",
    width: "100%",
  },
  zenTimerDigits: {
    fontSize: 84,
    fontFamily: "Inter_700Bold",
    color: "#ffffff",
    letterSpacing: -3,
    textAlign: "center",
    includeFontPadding: false,
  },
  zenIntention: {
    fontSize: 14,
    fontFamily: "Inter_600SemiBold",
    color: "#737373",
    letterSpacing: 3,
    marginTop: 12,
    textAlign: "center",
  },
  zenBottomActions: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: 16,
    width: "100%",
    maxWidth: 360,
  },
  zenEndBtn: {
    flex: 0.38,
    height: 56,
    borderRadius: 28,
    backgroundColor: "#171717",
    borderWidth: 1,
    borderColor: "rgba(239, 68, 68, 0.4)",
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 8,
  },
  zenEndBtnText: {
    color: "#ef4444",
    fontSize: 15,
    fontFamily: "Inter_700Bold",
  },
  zenToggleBtn: {
    flex: 0.62,
    height: 56,
    borderRadius: 28,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 8,
  },
  zenPauseBtn: {
    backgroundColor: "#ffffff",
  },
  zenResumeBtn: {
    backgroundColor: "#262626",
    borderWidth: 1,
    borderColor: "#404040",
  },
  zenToggleText: {
    fontSize: 16,
    fontFamily: "Inter_700Bold",
  },
  permissionBtnTextSmall: {
    color: "#fff",
    fontSize: 12,
    fontFamily: "Inter_700Bold",
  },
});
