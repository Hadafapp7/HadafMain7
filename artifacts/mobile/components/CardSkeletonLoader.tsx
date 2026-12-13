import { LinearGradient } from "expo-linear-gradient";
import React, { useEffect, useRef } from "react";
import { Animated, Easing, StyleSheet, View, type ViewStyle } from "react-native";

/**
 * Shimmering skeleton box inspired by CSS linear-gradient shimmer (1.4s smooth sweep).
 */
export function SkeletonBox({
  width = "100%",
  height = 14,
  borderRadius = 8,
  dark = false,
  style,
}: {
  width?: number | `${number}%`;
  height?: number;
  borderRadius?: number;
  dark?: boolean;
  style?: ViewStyle;
}) {
  const translate = useRef(new Animated.Value(0)).current;

  useEffect(() => {
    const loop = Animated.loop(
      Animated.timing(translate, {
        toValue: 1,
        duration: 1400,
        easing: Easing.inOut(Easing.ease),
        useNativeDriver: true,
      })
    );
    loop.start();
    return () => loop.stop();
  }, [translate]);

  const shimmerX = translate.interpolate({
    inputRange: [0, 1],
    outputRange: [-180, 260],
  });

  const baseBg = dark ? "#1C1C21" : "#ECEFF1";
  const gradColors: [string, string, string] = dark
    ? ["rgba(28,28,33,0)", "rgba(255,255,255,0.10)", "rgba(28,28,33,0)"]
    : ["rgba(236,239,241,0)", "rgba(255,255,255,0.85)", "rgba(236,239,241,0)"];

  return (
    <View
      style={[
        {
          width,
          height,
          borderRadius,
          backgroundColor: baseBg,
          overflow: "hidden",
        },
        style,
      ]}
    >
      <Animated.View
        pointerEvents="none"
        style={[
          StyleSheet.absoluteFillObject,
          { transform: [{ translateX: shimmerX }] },
        ]}
      >
        <LinearGradient
          colors={gradColors}
          start={{ x: 0, y: 0.5 }}
          end={{ x: 1, y: 0.5 }}
          style={{ width: 160, height: "100%" }}
        />
      </Animated.View>
    </View>
  );
}

/**
 * Light card skeleton matching Hadaf's rounded cards (Most Used Apps, Analytics charts, Goal cards).
 */
export function CardSkeleton({
  rows = 3,
  showMedia = false,
  style,
}: {
  rows?: number;
  showMedia?: boolean;
  style?: ViewStyle;
}) {
  return (
    <View style={[styles.lightCard, style]}>
      {showMedia ? <SkeletonBox height={120} borderRadius={12} style={{ marginBottom: 12 }} /> : null}
      <SkeletonBox width="52%" height={16} borderRadius={6} style={{ marginBottom: 12 }} />
      {Array.from({ length: rows }).map((_, i) => (
        <View key={i} style={styles.rowItem}>
          <SkeletonBox width={34} height={34} borderRadius={10} />
          <View style={{ flex: 1, gap: 6 }}>
            <SkeletonBox width={i % 2 === 0 ? "72%" : "58%"} height={12} borderRadius={6} />
            <SkeletonBox width={i % 2 === 0 ? "42%" : "34%"} height={9} borderRadius={5} />
          </View>
          <SkeletonBox width={44} height={14} borderRadius={6} />
        </View>
      ))}
    </View>
  );
}

/**
 * Dual dark stat card skeletons matching Home's Screen Time + DoomScore cards.
 */
export function StatCardRowSkeleton() {
  return (
    <View style={styles.statRow}>
      {[0, 1].map((idx) => (
        <View key={idx} style={styles.darkStatCard}>
          <SkeletonBox width="58%" height={10} borderRadius={5} dark />
          <SkeletonBox width="68%" height={28} borderRadius={8} dark style={{ marginVertical: 4 }} />
          <SkeletonBox width="100%" height={6} borderRadius={3} dark />
          <View style={{ gap: 6, marginTop: 6 }}>
            <SkeletonBox width="85%" height={9} borderRadius={4} dark />
            <SkeletonBox width="70%" height={9} borderRadius={4} dark />
          </View>
        </View>
      ))}
    </View>
  );
}

const styles = StyleSheet.create({
  lightCard: {
    backgroundColor: "#ffffff",
    borderRadius: 22,
    padding: 18,
    borderWidth: 1,
    borderColor: "#e5e7eb",
    gap: 10,
  },
  rowItem: {
    flexDirection: "row",
    alignItems: "center",
    gap: 12,
    paddingVertical: 4,
  },
  statRow: {
    flexDirection: "row",
    gap: 12,
  },
  darkStatCard: {
    flex: 1,
    backgroundColor: "#0A0A0C",
    borderRadius: 22,
    padding: 18,
    gap: 8,
    borderWidth: 1,
    borderColor: "rgba(255,255,255,0.06)",
  },
});
