import React from "react";
import { StyleSheet, Text, View } from "react-native";

import HadafLottie from "@/components/HadafLottie";

const HADAF_INFINITE_LOADER = require("../assets/animations/hadaf-infinite-loader.json");

interface AppLoadingScreenProps {
  message?: string;
}

/**
 * Pure Black & White Hadaf Infinite Loop Loader:
 * Cascading B&W infinity ribbons woven through Hadaf's parallel slanted 'H' pillars,
 * framed by a synchronized outer black circular loader.
 */
function HadafInfiniteSpinner({
  size = 144,
  inDarkContainer = false,
}: {
  size?: number;
  inDarkContainer?: boolean;
}) {
  if (inDarkContainer) {
    // Crisp white circular surface so the black H∞ + white woven cutout pops cleanly on dark modals
    const pad = Math.round(size * 0.12);
    const wrapSize = size + pad * 2;
    return (
      <View
        style={{
          width: wrapSize,
          height: wrapSize,
          borderRadius: wrapSize / 2,
          backgroundColor: "#FFFFFF",
          alignItems: "center",
          justifyContent: "center",
        }}
      >
        <HadafLottie
          source={HADAF_INFINITE_LOADER}
          autoPlay
          loop
          speed={1.0}
          style={{ width: size, height: size }}
          fallbackColor="#09090B"
        />
      </View>
    );
  }

  return (
    <HadafLottie
      source={HADAF_INFINITE_LOADER}
      autoPlay
      loop
      speed={1.0}
      style={{ width: size, height: size }}
      fallbackColor="#09090B"
    />
  );
}

export function HadafInlineLoader({
  message,
  compact = false,
  light = true,
}: {
  message?: string;
  compact?: boolean;
  light?: boolean;
}) {
  return (
    <View style={[styles.inlineContainer, compact && { paddingVertical: 14 }]}>
      <HadafInfiniteSpinner
        size={compact ? 74 : 96}
        inDarkContainer={!light}
      />
      {message ? (
        <Text
          style={[
            styles.inlineMessage,
            light
              ? { color: "rgba(9, 9, 11, 0.65)" }
              : { color: "rgba(255, 255, 255, 0.65)" },
          ]}
        >
          {message.toUpperCase()}
        </Text>
      ) : null}
    </View>
  );
}

export default function AppLoadingScreen({ message }: AppLoadingScreenProps) {
  return (
    <View style={styles.container}>
      <View style={styles.centerBox}>
        <HadafInfiniteSpinner size={156} inDarkContainer={false} />
        <Text style={styles.brandTitle}>HADAF</Text>
        <Text style={styles.tagline}>{message || "STAY FOCUSED"}</Text>
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  container: {
    flex: 1,
    backgroundColor: "#FFFFFF",
    alignItems: "center",
    justifyContent: "center",
  },
  centerBox: {
    alignItems: "center",
    justifyContent: "center",
  },
  brandTitle: {
    marginTop: 20,
    fontSize: 19,
    fontWeight: "700",
    letterSpacing: 6.5,
    color: "#09090B",
    paddingLeft: 6.5,
  },
  tagline: {
    marginTop: 7,
    fontSize: 11,
    letterSpacing: 2.6,
    color: "rgba(9, 9, 11, 0.48)",
    fontWeight: "600",
  },
  inlineContainer: {
    alignItems: "center",
    justifyContent: "center",
    paddingVertical: 28,
    gap: 12,
  },
  inlineMessage: {
    fontSize: 10,
    letterSpacing: 2.2,
    fontWeight: "700",
    textAlign: "center",
  },
});
