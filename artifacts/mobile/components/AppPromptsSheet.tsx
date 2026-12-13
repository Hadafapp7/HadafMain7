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
        statusBarTranslucent
        onRequestClose={dismissUpdate}
      >
        <Pressable style={styles.backdrop} onPress={dismissUpdate}>
          <Pressable
            style={[styles.sheet, { paddingBottom: Math.max(22, insets.bottom + 14) }]}
            onPress={(e) => e.stopPropagation()}
          >
            <View style={styles.handle} />

            {/* Top Module Card */}
            <View style={styles.moduleCard}>
              <View style={styles.moduleRow}>
                <View style={styles.squareTile}>
                  <MaterialIcons name="system-update" size={22} color="#0B0D14" />
                </View>
                <View style={{ flex: 1 }}>
                  <Text style={styles.title}>New update ready</Text>
                  <Text style={styles.subtitle} numberOfLines={2}>
                    {updateInfo?.releaseNotes || "Performance & stability improvements"}
                  </Text>
                </View>
                <View style={styles.outlinePill}>
                  <Text style={styles.outlinePillText}>v{updateInfo?.latestVersion}</Text>
                </View>
              </View>
            </View>

            {/* Bottom Split CTA Row */}
            <View style={styles.actionRow}>
              <TouchableOpacity style={styles.primaryBtn} activeOpacity={0.86} onPress={handleUpdateNow}>
                <MaterialIcons name="download" size={19} color="#FFFFFF" />
                <Text style={styles.primaryBtnText}>Update now</Text>
              </TouchableOpacity>
              <TouchableOpacity style={styles.secondarySquareBtn} activeOpacity={0.8} onPress={dismissUpdate}>
                <MaterialIcons name="close" size={20} color="#0B0D14" />
              </TouchableOpacity>
            </View>
          </Pressable>
        </Pressable>
      </Modal>

      {/* Bi-Weekly Rate App Bottom Sheet */}
      <Modal
        visible={showRate}
        transparent
        animationType="slide"
        statusBarTranslucent
        onRequestClose={dismissRate}
      >
        <Pressable style={styles.backdrop} onPress={dismissRate}>
          <Pressable
            style={[styles.sheet, { paddingBottom: Math.max(22, insets.bottom + 14) }]}
            onPress={(e) => e.stopPropagation()}
          >
            <View style={styles.handle} />

            {/* Top Module Card */}
            <View style={styles.moduleCard}>
              <View style={styles.moduleRow}>
                <View style={styles.squareTile}>
                  <MaterialIcons name="star" size={22} color="#0B0D14" />
                </View>
                <View style={{ flex: 1 }}>
                  <Text style={styles.title}>Enjoying Hadaf?</Text>
                  <Text style={styles.subtitle}>
                    Your feedback helps us sharpen focus tools
                  </Text>
                </View>
                <View style={styles.outlinePill}>
                  <Text style={styles.outlinePillText}>{stars}.0 ★</Text>
                </View>
              </View>
            </View>

            {/* Star Selector Module Card */}
            <View style={styles.moduleCard}>
              <View style={styles.starsRow}>
                {[1, 2, 3, 4, 5].map((n) => (
                  <TouchableOpacity
                    key={n}
                    onPress={() => {
                      Haptics.selectionAsync();
                      setStars(n);
                    }}
                    style={[
                      styles.starTile,
                      n <= stars && styles.starTileActive,
                    ]}
                    activeOpacity={0.8}
                  >
                    <MaterialIcons
                      name={n <= stars ? "star" : "star-border"}
                      size={26}
                      color={n <= stars ? "#FFFFFF" : "#A1A1AA"}
                    />
                  </TouchableOpacity>
                ))}
              </View>
            </View>

            {/* Bottom Split CTA Row */}
            <View style={styles.actionRow}>
              <TouchableOpacity style={styles.primaryBtn} activeOpacity={0.86} onPress={handleRateNow}>
                <MaterialIcons name="rate-review" size={19} color="#FFFFFF" />
                <Text style={styles.primaryBtnText}>Rate on Store</Text>
              </TouchableOpacity>
              <TouchableOpacity style={styles.secondarySquareBtn} activeOpacity={0.8} onPress={dismissRate}>
                <MaterialIcons name="close" size={20} color="#0B0D14" />
              </TouchableOpacity>
            </View>
          </Pressable>
        </Pressable>
      </Modal>
    </>
  );
}

const styles = StyleSheet.create({
  backdrop: {
    flex: 1,
    backgroundColor: "rgba(0, 0, 0, 0.42)",
    justifyContent: "flex-end",
  },
  sheet: {
    backgroundColor: "#FFFFFF",
    borderTopLeftRadius: 32,
    borderTopRightRadius: 32,
    paddingHorizontal: 18,
    paddingTop: 12,
    gap: 12,
    shadowColor: "#000000",
    shadowOffset: { width: 0, height: -10 },
    shadowOpacity: 0.14,
    shadowRadius: 24,
    elevation: 18,
  },
  handle: {
    width: 38,
    height: 4,
    borderRadius: 2,
    backgroundColor: "#E4E4E7",
    alignSelf: "center",
    marginBottom: 4,
  },
  moduleCard: {
    backgroundColor: "#F6F6F7",
    borderRadius: 20,
    padding: 14,
  },
  moduleRow: {
    flexDirection: "row",
    alignItems: "center",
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
    marginTop: 2,
    lineHeight: 17,
  },
  outlinePill: {
    backgroundColor: "#FFFFFF",
    borderWidth: 1.2,
    borderColor: "#18181B",
    borderRadius: 10,
    paddingHorizontal: 10,
    paddingVertical: 5,
  },
  outlinePillText: {
    fontSize: 12,
    fontFamily: "Inter_600SemiBold",
    color: "#0B0D14",
  },
  starsRow: {
    flexDirection: "row",
    justifyContent: "space-between",
    gap: 8,
  },
  starTile: {
    flex: 1,
    height: 48,
    borderRadius: 14,
    backgroundColor: "#FFFFFF",
    alignItems: "center",
    justifyContent: "center",
  },
  starTileActive: {
    backgroundColor: "#0B0D14",
  },
  actionRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 10,
    marginTop: 2,
  },
  primaryBtn: {
    flex: 1,
    height: 54,
    borderRadius: 18,
    backgroundColor: "#0B0D14",
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 8,
  },
  primaryBtnText: {
    color: "#FFFFFF",
    fontSize: 15,
    fontFamily: "Inter_600SemiBold",
  },
  secondarySquareBtn: {
    width: 54,
    height: 54,
    borderRadius: 18,
    backgroundColor: "#F4F4F5",
    alignItems: "center",
    justifyContent: "center",
  },
});
