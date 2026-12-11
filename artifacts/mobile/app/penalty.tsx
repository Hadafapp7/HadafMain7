import { MaterialIcons } from "@expo/vector-icons";
import { router } from "expo-router";
import React, { useEffect, useState } from "react";
import { AppState, BackHandler, StyleSheet, Text, View } from "react-native";
import Animated, {
  useAnimatedProps,
  useSharedValue,
  withTiming,
} from "react-native-reanimated";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import Svg, { Circle } from "react-native-svg";

import { getNativePenaltyStatus, type NativePenaltyStatus } from "../modules/hadaf-native/src";

const RING_SIZE = 264;
const STROKE_W = 14;
const RADIUS = (RING_SIZE - STROKE_W) / 2;
const CENTER = RING_SIZE / 2;
const CIRCUMFERENCE = 2 * Math.PI * RADIUS;
const ARC_DEGREES = 300;
const GAP_DEGREES = 360 - ARC_DEGREES;
const ARC_LENGTH = (ARC_DEGREES / 360) * CIRCUMFERENCE;
const GAP_LENGTH = (GAP_DEGREES / 360) * CIRCUMFERENCE;
const RING_ROTATION = -90 + GAP_DEGREES / 2;

const AnimatedCircle = Animated.createAnimatedComponent(Circle);

function formatClock(totalSeconds: number): string {
  const s = Math.max(0, Math.floor(totalSeconds));
  const hrs = Math.floor(s / 3600);
  const mins = Math.floor((s % 3600) / 60);
  const secs = s % 60;
  if (hrs > 0) {
    return `${String(hrs).padStart(2, "0")}:${String(mins).padStart(2, "0")}:${String(secs).padStart(2, "0")}`;
  }
  return `${String(mins).padStart(2, "0")}:${String(secs).padStart(2, "0")}`;
}

/**
 * Full-screen Black & White PENALTY Timer screen.
 * Intentionally has NO End button, NO Pause button, and blocks hardware back navigation
 * until the native penalty timer reaches 00:00.
 */
export default function PenaltyScreen() {
  const insets = useSafeAreaInsets();
  const [status, setStatus] = useState<NativePenaltyStatus>(() => getNativePenaltyStatus());
  const [remainingSecs, setRemainingSecs] = useState<number>(() =>
    Math.max(0, Math.ceil(getNativePenaltyStatus().remainingMs / 1000))
  );

  const fillPct = useSharedValue(0);

  // Block Android hardware back button while penalty is active
  useEffect(() => {
    const sub = BackHandler.addEventListener("hardwareBackPress", () => {
      const live = getNativePenaltyStatus();
      return live.active && live.remainingMs > 0;
    });
    return () => sub.remove();
  }, []);

  // Poll native SharedPreferences end timestamp every second (survives offline, reboot, recents kill)
  useEffect(() => {
    const sync = () => {
      const live = getNativePenaltyStatus();
      setStatus(live);
      if (!live.active || live.remainingMs <= 0) {
        setRemainingSecs(0);
        router.replace("/(tabs)" as any);
        return;
      }
      const rem = Math.max(0, Math.ceil(live.remainingMs / 1000));
      setRemainingSecs(rem);
      const total = Math.max(60, live.durationMinutes * 60);
      const pct = Math.max(0, Math.min(1, 1 - rem / total));
      fillPct.value = withTiming(pct, { duration: 750 });
    };

    sync();
    const timer = setInterval(sync, 1000);
    const appSub = AppState.addEventListener("change", (next) => {
      if (next === "active") sync();
    });
    return () => {
      clearInterval(timer);
      appSub.remove();
    };
  }, [fillPct]);

  const animatedProps = useAnimatedProps(() => {
    const filled = fillPct.value * ARC_LENGTH;
    return { strokeDasharray: `${filled} ${CIRCUMFERENCE - filled}` };
  });

  const endClock =
    status.endMs > 0
      ? new Date(status.endMs).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })
      : "--:--";

  return (
    <View style={[styles.root, { paddingTop: insets.top + 28, paddingBottom: insets.bottom + 32 }]}>
      {/* Top Badge */}
      <View style={styles.badge}>
        <MaterialIcons
          name={status.title === "COOL DOWN" ? "ac-unit" : "lock"}
          size={14}
          color="#000000"
        />
        <Text style={styles.badgeText}>
          {status.title === "COOL DOWN" ? "COOL DOWN ACTIVE" : "LOCKDOWN ACTIVE"}
        </Text>
      </View>

      {/* Title ("COOL DOWN" for DoomScore/Screen Time exceed, "PENALTY" for Focus/Goal forfeit) */}
      <Text style={styles.title}>{status.title || "PENALTY"}</Text>
      <Text style={styles.subtitle}>
        {status.reason || "Distracting apps are locked until this timer finishes."}
      </Text>

      {/* Black & White Circular Countdown Ring */}
      <View style={styles.ringWrap}>
        <Svg
          width={RING_SIZE}
          height={RING_SIZE}
          style={{ transform: [{ rotate: `${RING_ROTATION}deg` }] }}
        >
          <Circle
            cx={CENTER}
            cy={CENTER}
            r={RADIUS}
            fill="none"
            stroke="#222226"
            strokeWidth={STROKE_W}
            strokeDasharray={`${ARC_LENGTH} ${GAP_LENGTH}`}
            strokeLinecap="round"
          />
          <AnimatedCircle
            cx={CENTER}
            cy={CENTER}
            r={RADIUS}
            fill="none"
            stroke="#FFFFFF"
            strokeWidth={STROKE_W}
            strokeLinecap="round"
            animatedProps={animatedProps}
          />
        </Svg>
        <View style={styles.ringCenter} pointerEvents="none">
          <Text style={styles.clockText} numberOfLines={1} adjustsFontSizeToFit>
            {formatClock(remainingSecs)}
          </Text>
          <Text style={styles.clockSub}>REMAINING</Text>
        </View>
      </View>

      {/* Info Card (NO Pause, NO End button) */}
      <View style={styles.infoCard}>
        <View style={styles.infoRow}>
          <Text style={styles.infoLabel}>UNLOCKS AT</Text>
          <Text style={styles.infoVal}>{endClock}</Text>
        </View>
        <View style={styles.divider} />
        <View style={styles.infoRow}>
          <Text style={styles.infoLabel}>DURATION</Text>
          <Text style={styles.infoVal}>
            {status.durationMinutes >= 60
              ? `${Math.floor(status.durationMinutes / 60)}h ${status.durationMinutes % 60 > 0 ? `${status.durationMinutes % 60}m` : ""}`.trim()
              : `${status.durationMinutes} min`}
          </Text>
        </View>
        <View style={styles.divider} />
        <View style={styles.infoRow}>
          <Text style={styles.infoLabel}>STATUS</Text>
          <Text style={styles.infoVal}>NO PAUSE · NO SKIP</Text>
        </View>
      </View>

      <Text style={styles.footerNote}>
        This penalty runs even offline or if Hadaf is closed. Put your phone down and reclaim your focus.
      </Text>
    </View>
  );
}

const styles = StyleSheet.create({
  root: {
    flex: 1,
    backgroundColor: "#08080A",
    alignItems: "center",
    justifyContent: "space-between",
    paddingHorizontal: 24,
  },
  badge: {
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
    backgroundColor: "#FFFFFF",
    paddingHorizontal: 14,
    paddingVertical: 6,
    borderRadius: 999,
  },
  badgeText: {
    color: "#000000",
    fontSize: 11,
    fontFamily: "Inter_700Bold",
    letterSpacing: 1.4,
  },
  title: {
    color: "#FFFFFF",
    fontSize: 34,
    fontFamily: "Inter_700Bold",
    letterSpacing: 4,
    marginTop: 10,
  },
  subtitle: {
    color: "#A1A1AA",
    fontSize: 13,
    fontFamily: "Inter_500Medium",
    textAlign: "center",
    lineHeight: 19,
    paddingHorizontal: 12,
    marginTop: 4,
  },
  ringWrap: {
    width: RING_SIZE,
    height: RING_SIZE,
    alignItems: "center",
    justifyContent: "center",
    marginVertical: 14,
  },
  ringCenter: {
    position: "absolute",
    alignItems: "center",
    justifyContent: "center",
    paddingHorizontal: 16,
  },
  clockText: {
    color: "#FFFFFF",
    fontSize: 44,
    fontFamily: "Inter_700Bold",
    fontVariant: ["tabular-nums"],
    letterSpacing: 1,
  },
  clockSub: {
    color: "#71717A",
    fontSize: 11,
    fontFamily: "Inter_700Bold",
    letterSpacing: 2.2,
    marginTop: 6,
  },
  infoCard: {
    width: "100%",
    backgroundColor: "#141417",
    borderRadius: 20,
    borderWidth: 1,
    borderColor: "#27272A",
    paddingHorizontal: 20,
    paddingVertical: 14,
    gap: 10,
  },
  infoRow: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
  },
  infoLabel: {
    color: "#71717A",
    fontSize: 11,
    fontFamily: "Inter_700Bold",
    letterSpacing: 1.2,
  },
  infoVal: {
    color: "#FFFFFF",
    fontSize: 13,
    fontFamily: "Inter_700Bold",
  },
  divider: {
    height: 1,
    backgroundColor: "#27272A",
  },
  footerNote: {
    color: "#71717A",
    fontSize: 12,
    fontFamily: "Inter_500Medium",
    textAlign: "center",
    lineHeight: 18,
    paddingHorizontal: 8,
  },
});
