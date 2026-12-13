import { MaterialIcons } from "@expo/vector-icons";
import { BlurView } from "expo-blur";
import * as Haptics from "expo-haptics";
import { router } from "expo-router";
import React from "react";
import { StyleSheet, Text, TouchableOpacity, View } from "react-native";

interface Props {
  title?: string;
  subtitle?: string;
  /** Keep the top header/back button tappable on stack screens. */
  topOffset?: number;
  /** Keep the bottom tab bar tappable. */
  bottomOffset?: number;
}

/** Full-screen frosted pure B&W lock shown over Pro-only screens once the free trial ends. */
export default function LockedOverlay({
  title = "Pro feature locked",
  subtitle = "Your free trial has ended. Only Home and Focus Session remain unlocked — upgrade to Hadaf Pro for full access.",
  topOffset = 0,
  bottomOffset = 0,
}: Props) {
  return (
    <View style={[styles.wrap, { top: topOffset, bottom: bottomOffset }]}>
      <BlurView
        intensity={55}
        tint="light"
        experimentalBlurMethod="dimezisBlurView"
        style={StyleSheet.absoluteFill}
      />
      <View style={styles.scrim} />

      <View style={styles.card}>
        <View style={styles.topModule}>
          <View style={styles.squareTile}>
            <MaterialIcons name="lock" size={22} color="#0B0D14" />
          </View>
          <View style={{ flex: 1 }}>
            <Text style={styles.title}>{title}</Text>
            <Text style={styles.subtitle}>{subtitle}</Text>
          </View>
          <View style={styles.proPill}>
            <Text style={styles.proPillText}>PRO</Text>
          </View>
        </View>

        <TouchableOpacity
          style={styles.btn}
          activeOpacity={0.86}
          onPress={() => {
            Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Medium);
            router.push("/subscription" as any);
          }}
        >
          <MaterialIcons name="bolt" size={19} color="#FFFFFF" />
          <Text style={styles.btnText}>Unlock Hadaf Pro</Text>
        </TouchableOpacity>
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  wrap: {
    position: "absolute",
    left: 0,
    right: 0,
    alignItems: "center",
    justifyContent: "center",
    zIndex: 50,
    paddingHorizontal: 20,
  },
  scrim: {
    ...StyleSheet.absoluteFillObject,
    backgroundColor: "rgba(255, 255, 255, 0.45)",
  },
  card: {
    width: "100%",
    maxWidth: 360,
    backgroundColor: "#FFFFFF",
    borderRadius: 28,
    padding: 16,
    gap: 12,
    shadowColor: "#000000",
    shadowOffset: { width: 0, height: 12 },
    shadowOpacity: 0.14,
    shadowRadius: 24,
    elevation: 12,
  },
  topModule: {
    backgroundColor: "#F6F6F7",
    borderRadius: 20,
    padding: 14,
    flexDirection: "row",
    alignItems: "flex-start",
    gap: 12,
  },
  squareTile: {
    width: 44,
    height: 44,
    borderRadius: 14,
    backgroundColor: "#FFFFFF",
    alignItems: "center",
    justifyContent: "center",
  },
  title: {
    fontSize: 16,
    fontFamily: "Inter_700Bold",
    color: "#0B0D14",
    letterSpacing: -0.2,
  },
  subtitle: {
    fontSize: 12.5,
    fontFamily: "Inter_400Regular",
    color: "#71717A",
    lineHeight: 18,
    marginTop: 3,
  },
  proPill: {
    backgroundColor: "#FFFFFF",
    borderWidth: 1.2,
    borderColor: "#18181B",
    borderRadius: 10,
    paddingHorizontal: 9,
    paddingVertical: 4,
  },
  proPillText: {
    fontSize: 11,
    fontFamily: "Inter_700Bold",
    color: "#0B0D14",
    letterSpacing: 0.6,
  },
  btn: {
    height: 54,
    borderRadius: 18,
    backgroundColor: "#0B0D14",
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 8,
  },
  btnText: {
    color: "#FFFFFF",
    fontSize: 15,
    fontFamily: "Inter_600SemiBold",
  },
});
