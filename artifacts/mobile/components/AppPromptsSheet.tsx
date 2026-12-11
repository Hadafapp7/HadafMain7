import AsyncStorage from "@react-native-async-storage/async-storage";
import { MaterialIcons } from "@expo/vector-icons";
import { customFetch } from "@workspace/api-client-react";
import Constants from "expo-constants";
import * as Haptics from "expo-haptics";
import React, { useEffect, useState } from "react";
import {
  Linking,
  Modal,
  Platform,
  Pressable,
  StyleSheet,
  Text,
  TouchableOpacity,
  View,
} from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

const RATE_PROMPT_KEY = "@hadaf/last_rate_prompt_ms_v1";
const FIRST_INSTALL_KEY = "@hadaf/first_seen_ms_v1";
const DISMISSED_UPDATE_KEY = "@hadaf/dismissed_update_ver_v1";
const TWO_WEEKS_MS = 14 * 24 * 60 * 60 * 1000;
const PLAY_STORE_URL = "https://play.google.com/store/apps/details?id=in.co.hadaf.app";

function compareSemver(a: string, b: string): number {
  const pa = a.split(".").map((n) => parseInt(n, 10) || 0);
  const pb = b.split(".").map((n) => parseInt(n, 10) || 0);
  for (let i = 0; i < 3; i++) {
    if ((pa[i] ?? 0) > (pb[i] ?? 0)) return 1;
    if ((pa[i] ?? 0) < (pb[i] ?? 0)) return -1;
  }
  return 0;
}

/**
 * Point 7:
 *  - Update App bottom sheet whenever a newer version is published on /api/app-version
 *  - Rate App bottom sheet appearing once every 2 weeks (14 days)
 */
export default function AppPromptsSheet() {
  const insets = useSafeAreaInsets();
  const [updateInfo, setUpdateInfo] = useState<{
    latestVersion: string;
    storeUrl: string;
    releaseNotes: string;
  } | null>(null);
  const [showRate, setShowRate] = useState(false);
  const [stars, setStars] = useState(5);

  useEffect(() => {
    if (Platform.OS === "web") return;
    let cancelled = false;

    const checkPrompts = async () => {
      // 1. Check for App Update first
      try {
        const currentVersion = Constants.expoConfig?.version || "1.0.4";
        const res = await customFetch<{
          latestVersion?: string;
          storeUrl?: string;
          iosStoreUrl?: string;
          releaseNotes?: string;
        }>("/api/app-version");
        if (!cancelled && res?.latestVersion && compareSemver(res.latestVersion, currentVersion) > 0) {
          const dismissedVer = await AsyncStorage.getItem(DISMISSED_UPDATE_KEY);
          if (dismissedVer !== res.latestVersion) {
            const url =
              Platform.OS === "ios" && res.iosStoreUrl
                ? res.iosStoreUrl
                : res.storeUrl || PLAY_STORE_URL;
            setUpdateInfo({
              latestVersion: res.latestVersion,
              storeUrl: url,
              releaseNotes:
                res.releaseNotes ||
                "A newer version of Hadaf is ready with improvements and fixes.",
            });
            return; // Show update sheet first, don't stack both sheets at once
          }
        }
      } catch {}

      // 2. Bi-weekly Rate App bottom sheet (once every 14 days)
      try {
        const now = Date.now();
        const firstRaw = await AsyncStorage.getItem(FIRST_INSTALL_KEY);
        if (!firstRaw) {
          await AsyncStorage.setItem(FIRST_INSTALL_KEY, String(now));
          return;
        }
        const lastRateRaw = await AsyncStorage.getItem(RATE_PROMPT_KEY);
        const anchor = lastRateRaw ? parseInt(lastRateRaw, 10) : parseInt(firstRaw, 10);
        if (!isNaN(anchor) && now - anchor >= TWO_WEEKS_MS && !cancelled) {
          setShowRate(true);
        }
      } catch {}
    };

    const timer = setTimeout(() => void checkPrompts(), 3200);
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, []);

  const dismissUpdate = () => {
    if (updateInfo) {
      AsyncStorage.setItem(DISMISSED_UPDATE_KEY, updateInfo.latestVersion).catch(() => {});
    }
    setUpdateInfo(null);
  };

  const handleUpdateNow = () => {
    Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Medium);
    const url = updateInfo?.storeUrl || PLAY_STORE_URL;
    Linking.openURL(url).catch(() => {});
    setUpdateInfo(null);
  };

  const dismissRate = () => {
    AsyncStorage.setItem(RATE_PROMPT_KEY, String(Date.now())).catch(() => {});
    setShowRate(false);
  };

  const handleRateNow = () => {
    Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success);
    AsyncStorage.setItem(RATE_PROMPT_KEY, String(Date.now())).catch(() => {});
    Linking.openURL(PLAY_STORE_URL).catch(() => {});
    setShowRate(false);
  };

  return (
    <>
      {/* App Update Bottom Sheet */}
      <Modal
        visible={Boolean(updateInfo)}
        transparent
        animationType="slide"
        onRequestClose={dismissUpdate}
      >
        <Pressable style={styles.backdrop} onPress={dismissUpdate}>
          <Pressable
            style={[styles.sheet, { paddingBottom: Math.max(24, insets.bottom + 16) }]}
            onPress={(e) => e.stopPropagation()}
          >
            <View style={styles.handle} />
            <View style={styles.iconCircle}>
              <MaterialIcons name="system-update" size={26} color="#FFFFFF" />
            </View>
            <Text style={styles.title}>New Update Available</Text>
            <Text style={styles.subtitle}>
              Hadaf v{updateInfo?.latestVersion} is live. {updateInfo?.releaseNotes}
            </Text>
            <TouchableOpacity style={styles.primaryBtn} activeOpacity={0.85} onPress={handleUpdateNow}>
              <Text style={styles.primaryBtnText}>UPDATE NOW</Text>
            </TouchableOpacity>
            <TouchableOpacity style={styles.secondaryBtn} activeOpacity={0.75} onPress={dismissUpdate}>
              <Text style={styles.secondaryBtnText}>Later</Text>
            </TouchableOpacity>
          </Pressable>
        </Pressable>
      </Modal>

      {/* Bi-Weekly Rate App Bottom Sheet */}
      <Modal
        visible={showRate}
        transparent
        animationType="slide"
        onRequestClose={dismissRate}
      >
        <Pressable style={styles.backdrop} onPress={dismissRate}>
          <Pressable
            style={[styles.sheet, { paddingBottom: Math.max(24, insets.bottom + 16) }]}
            onPress={(e) => e.stopPropagation()}
          >
            <View style={styles.handle} />
            <View style={styles.iconCircle}>
              <MaterialIcons name="star" size={26} color="#FFFFFF" />
            </View>
            <Text style={styles.title}>Enjoying Hadaf?</Text>
            <Text style={styles.subtitle}>
              Your review helps us keep building the sharpest anti-doomscroll focus tool. Tap a star to rate us!
            </Text>
            <View style={styles.starsRow}>
              {[1, 2, 3, 4, 5].map((n) => (
                <TouchableOpacity
                  key={n}
                  onPress={() => {
                    Haptics.selectionAsync();
                    setStars(n);
                  }}
                  hitSlop={6}
                >
                  <MaterialIcons
                    name={n <= stars ? "star" : "star-border"}
                    size={34}
                    color={n <= stars ? "#0A0A0A" : "#D4D4D8"}
                  />
                </TouchableOpacity>
              ))}
            </View>
            <TouchableOpacity style={styles.primaryBtn} activeOpacity={0.85} onPress={handleRateNow}>
              <Text style={styles.primaryBtnText}>RATE ON STORE</Text>
            </TouchableOpacity>
            <TouchableOpacity style={styles.secondaryBtn} activeOpacity={0.75} onPress={dismissRate}>
              <Text style={styles.secondaryBtnText}>Remind me in 2 weeks</Text>
            </TouchableOpacity>
          </Pressable>
        </Pressable>
      </Modal>
    </>
  );
}

const styles = StyleSheet.create({
  backdrop: {
    flex: 1,
    backgroundColor: "rgba(0,0,0,0.5)",
    justifyContent: "flex-end",
  },
  sheet: {
    backgroundColor: "#FFFFFF",
    borderTopLeftRadius: 28,
    borderTopRightRadius: 28,
    paddingHorizontal: 24,
    paddingTop: 12,
    alignItems: "center",
    gap: 10,
  },
  handle: {
    width: 40,
    height: 4,
    borderRadius: 2,
    backgroundColor: "#E4E4E7",
    marginBottom: 8,
  },
  iconCircle: {
    width: 52,
    height: 52,
    borderRadius: 26,
    backgroundColor: "#0A0A0A",
    alignItems: "center",
    justifyContent: "center",
    marginBottom: 4,
  },
  title: {
    fontSize: 20,
    fontFamily: "Inter_700Bold",
    color: "#0A0A0A",
    textAlign: "center",
  },
  subtitle: {
    fontSize: 13,
    fontFamily: "Inter_500Medium",
    color: "#71717A",
    textAlign: "center",
    lineHeight: 19,
    paddingHorizontal: 8,
  },
  starsRow: {
    flexDirection: "row",
    gap: 10,
    marginVertical: 8,
  },
  primaryBtn: {
    width: "100%",
    height: 50,
    borderRadius: 999,
    backgroundColor: "#0A0A0A",
    alignItems: "center",
    justifyContent: "center",
    marginTop: 6,
  },
  primaryBtnText: {
    color: "#FFFFFF",
    fontSize: 13,
    fontFamily: "Inter_700Bold",
    letterSpacing: 1.2,
  },
  secondaryBtn: {
    paddingVertical: 10,
    paddingHorizontal: 16,
  },
  secondaryBtnText: {
    color: "#71717A",
    fontSize: 13,
    fontFamily: "Inter_600SemiBold",
  },
});
