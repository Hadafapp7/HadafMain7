import { BlurView } from "expo-blur";
import React from "react";
import { Modal, Platform, StyleSheet, Text, View } from "react-native";

import HadafLottie from "@/components/HadafLottie";

const ID_VERIFY_LOTTIE = require("../assets/animations/hadaf-id-verify.json");

export interface VerificationSuccessOverlayProps {
  visible: boolean;
  badge?: string;
  title?: string;
  subtitle?: string;
  speed?: number;
  onAnimationFinish?: () => void;
}

/**
 * Pure Black & White ID Card & Face Scan verification overlay over a frosted white blur backdrop.
 * Shown after every OTP verification and when Sign Up completes.
 */
export default function VerificationSuccessOverlay({
  visible,
  badge = "VERIFIED · HADAF",
  title = "Verification Successful",
  subtitle = "Opening your Hadaf dashboard...",
  speed = 1.9,
  onAnimationFinish,
}: VerificationSuccessOverlayProps) {
  return (
    <Modal visible={visible} transparent animationType="fade" statusBarTranslucent>
      <View style={styles.backdrop}>
        {/* Frosted white blur over the underlying white Sign-Up / OTP screen */}
        <BlurView
          intensity={Platform.OS === "ios" ? 72 : 85}
          tint="light"
          experimentalBlurMethod={Platform.OS === "android" ? "dimezisBlurView" : undefined}
          style={StyleSheet.absoluteFill}
        />
        <View style={styles.whiteFrostedTint} />

        <View style={styles.centerContent}>
          <HadafLottie
            source={ID_VERIFY_LOTTIE}
            autoPlay
            loop={false}
            speed={speed}
            style={styles.lottie}
            fallbackColor="#000000"
            onAnimationFinish={() => onAnimationFinish?.()}
          />

          <View style={styles.badge}>
            <Text style={styles.badgeText}>{badge}</Text>
          </View>

          <Text style={styles.title}>{title}</Text>
          {subtitle ? <Text style={styles.subtitle}>{subtitle}</Text> : null}
        </View>
      </View>
    </Modal>
  );
}

const styles = StyleSheet.create({
  backdrop: {
    flex: 1,
    alignItems: "center",
    justifyContent: "center",
  },
  whiteFrostedTint: {
    ...StyleSheet.absoluteFillObject,
    backgroundColor: "rgba(255, 255, 255, 0.74)",
  },
  centerContent: {
    width: "100%",
    maxWidth: 320,
    paddingHorizontal: 24,
    alignItems: "center",
    justifyContent: "center",
  },
  lottie: {
    width: 240,
    height: 240,
  },
  badge: {
    marginTop: 4,
    backgroundColor: "#000000",
    paddingHorizontal: 14,
    paddingVertical: 5,
    borderRadius: 999,
  },
  badgeText: {
    color: "#FFFFFF",
    fontSize: 10,
    fontFamily: "Inter_700Bold",
    letterSpacing: 1.6,
  },
  title: {
    marginTop: 14,
    fontSize: 21,
    fontFamily: "Inter_700Bold",
    color: "#000000",
    textAlign: "center",
    letterSpacing: -0.3,
  },
  subtitle: {
    marginTop: 6,
    fontSize: 13,
    fontFamily: "Inter_400Regular",
    color: "#3F3F46",
    textAlign: "center",
    lineHeight: 19,
  },
});
