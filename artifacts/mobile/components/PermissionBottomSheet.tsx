import { MaterialIcons } from "@expo/vector-icons";
import * as Haptics from "expo-haptics";
import React, { useCallback, useEffect, useState } from "react";
import {
  ActivityIndicator,
  AppState,
  Modal,
  Platform,
  StyleSheet,
  Text,
  TouchableOpacity,
  View,
} from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { HadafInlineLoader } from "@/components/AppLoadingScreen";
import {
  getPermissionStatus,
  hasNotificationListenerPermission,
  openAccessibilitySettings,
  openNotificationListenerSettings,
  openOverlaySettings,
} from "../modules/hadaf-native/src";

export type PermissionKey = "accessibility" | "overlay" | "notificationListener";

interface PermissionMeta {
  key: PermissionKey;
  title: string;
  description: string;
  icon: React.ComponentProps<typeof MaterialIcons>["name"];
  openFallback: () => void;
}

const META: Record<PermissionKey, PermissionMeta> = {
  accessibility: {
    key: "accessibility",
    title: "Accessibility Service",
    description: "Live DoomScore mini-player & instant app blocking",
    icon: "accessibility-new",
    openFallback: openAccessibilitySettings,
  },
  overlay: {
    key: "overlay",
    title: "Display Over Apps",
    description: "Floating Hadaf bar over social media apps",
    icon: "layers",
    openFallback: openOverlaySettings,
  },
  notificationListener: {
    key: "notificationListener",
    title: "Notification Blocker",
    description: "Silences alerts from blocked apps during sessions",
    icon: "notifications-off",
    openFallback: openNotificationListenerSettings,
  },
};

export function readCurrentPermissions(): Record<PermissionKey, boolean> {
  if (Platform.OS !== "android") {
    return { accessibility: true, overlay: true, notificationListener: true };
  }
  const p = getPermissionStatus();
  return {
    accessibility: Boolean(p.hasAccessibilityPermission),
    overlay: Boolean(p.hasOverlayPermission),
    notificationListener: Boolean(hasNotificationListenerPermission()),
  };
}

export default function PermissionBottomSheet({
  visible,
  title,
  subtitle,
  items,
  blocking = false,
  onAllGranted,
  onClose,
}: {
  visible: boolean;
  title: string;
  subtitle: string;
  items: PermissionKey[];
  blocking?: boolean;
  onAllGranted?: () => void;
  onClose: () => void;
}) {
  const insets = useSafeAreaInsets();
  const [grantedMap, setGrantedMap] = useState<Record<PermissionKey, boolean>>(() =>
    readCurrentPermissions()
  );
  const [checkingKey, setCheckingKey] = useState<PermissionKey | null>(null);
  const [fallbackNote, setFallbackNote] = useState<string | null>(null);

  const refresh = useCallback(() => {
    const next = readCurrentPermissions();
    setGrantedMap(next);
    if (checkingKey && next[checkingKey]) {
      setCheckingKey(null);
      setFallbackNote(null);
      Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success);
    }
    return next;
  }, [checkingKey]);

  useEffect(() => {
    if (!visible) {
      setCheckingKey(null);
      setFallbackNote(null);
      return;
    }
    refresh();
    const sub = AppState.addEventListener("change", (state) => {
      if (state === "active") {
        const next = readCurrentPermissions();
        setGrantedMap(next);
        setCheckingKey(null);
        if (items.every((k) => next[k])) {
          setFallbackNote(null);
          Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success);
        }
      }
    });
    return () => sub.remove();
  }, [visible, items, refresh]);

  const grantedCount = items.filter((k) => grantedMap[k]).length;
  const allGranted = grantedCount === items.length;
  const progressPct = items.length > 0 ? (grantedCount / items.length) * 100 : 100;

  const handlePressOk = (key: PermissionKey) => {
    Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Medium);
    setFallbackNote(null);
    setCheckingKey(key);

    setTimeout(() => {
      const latest = readCurrentPermissions();
      setGrantedMap(latest);
      if (latest[key]) {
        setCheckingKey(null);
        Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success);
        return;
      }
      setFallbackNote(`Enable "${META[key].title}" for Hadaf in Settings, then return.`);
      try {
        META[key].openFallback();
      } catch {}
      setTimeout(() => {
        setCheckingKey(null);
      }, 450);
    }, 650);
  };

  if (!visible || Platform.OS !== "android") return null;

  return (
    <Modal visible={visible} transparent animationType="slide" statusBarTranslucent onRequestClose={onClose}>
      <View style={styles.backdrop}>
        <TouchableOpacity style={StyleSheet.absoluteFill} activeOpacity={1} onPress={onClose} />
        <View style={[styles.sheet, { paddingBottom: Math.max(22, insets.bottom + 14) }]}>
          <View style={styles.handle} />

          {/* Module 1: Header Summary Card (reference top card style) */}
          <View style={styles.moduleCard}>
            <View style={styles.moduleTopRow}>
              <View style={styles.squareTile}>
                <MaterialIcons name="verified-user" size={22} color="#0B0D14" />
              </View>
              <View style={{ flex: 1 }}>
                <Text style={styles.sheetTitle} numberOfLines={1}>{title}</Text>
                <Text style={styles.sheetSubtitle} numberOfLines={2}>{subtitle}</Text>
              </View>
              <View style={styles.outlinePill}>
                <Text style={styles.outlinePillText}>
                  {grantedCount} / {items.length}
                </Text>
              </View>
            </View>

            {/* Monochrome progress track */}
            <View style={styles.progressTrack}>
              <View style={[styles.progressFill, { width: `${Math.max(8, progressPct)}%` }]} />
            </View>
          </View>

          {/* Optional live Hadaf loader banner while checking */}
          {checkingKey ? (
            <View style={styles.loaderCard}>
              <HadafInlineLoader message={`Enabling ${META[checkingKey].title}...`} compact light />
            </View>
          ) : null}

          {/* Module 2: Grouped Permission Rows Card */}
          <View style={styles.moduleCard}>
            {items.map((key, idx) => {
              const meta = META[key];
              const isGranted = grantedMap[key];
              const isBusy = checkingKey === key;

              return (
                <View
                  key={key}
                  style={[
                    styles.permRow,
                    idx < items.length - 1 && styles.permRowDivider,
                  ]}
                >
                  <View style={styles.smallSquareTile}>
                    <MaterialIcons
                      name={isGranted ? "check" : meta.icon}
                      size={19}
                      color={isGranted ? "#16A34A" : "#0B0D14"}
                    />
                  </View>

                  <View style={{ flex: 1, gap: 2 }}>
                    <Text style={styles.rowTitle}>{meta.title}</Text>
                    <Text style={styles.rowDesc}>{meta.description}</Text>
                  </View>

                  <TouchableOpacity
                    activeOpacity={0.82}
                    disabled={isGranted || Boolean(checkingKey)}
                    onPress={() => handlePressOk(key)}
                    style={[
                      styles.okPill,
                      isGranted && styles.okPillGranted,
                      isBusy && { opacity: 0.7 },
                    ]}
                  >
                    {isBusy ? (
                      <ActivityIndicator size="small" color="#0B0D14" />
                    ) : isGranted ? (
                      <View style={styles.tickRow}>
                        <MaterialIcons name="check" size={14} color="#FFFFFF" />
                        <Text style={styles.okPillTextGranted}>OK</Text>
                      </View>
                    ) : (
                      <Text style={styles.okPillText}>OK</Text>
                    )}
                  </TouchableOpacity>
                </View>
              );
            })}
          </View>

          {fallbackNote ? (
            <Text style={styles.helperNote}>{fallbackNote}</Text>
          ) : blocking && !allGranted ? (
            <Text style={styles.helperNote}>
              Enable the required permissions above to continue.
            </Text>
          ) : null}

          {/* Signature Bottom Action Row: Primary Obsidian CTA + Right Square Button */}
          <View style={styles.actionRow}>
            <TouchableOpacity
              activeOpacity={0.88}
              onPress={() => {
                if (allGranted) {
                  Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success);
                  onClose();
                  onAllGranted?.();
                } else {
                  const nextPending = items.find((k) => !grantedMap[k]);
                  if (nextPending) handlePressOk(nextPending);
                }
              }}
              style={[styles.primaryBtn, allGranted && styles.primaryBtnGranted]}
            >
              <MaterialIcons
                name={allGranted ? "check-circle" : "shield"}
                size={19}
                color="#FFFFFF"
              />
              <Text style={styles.primaryBtnText}>
                {allGranted
                  ? "Continue"
                  : items.length === 1
                    ? "Enable permission"
                    : "Enable permissions"}
              </Text>
            </TouchableOpacity>

            <TouchableOpacity
              activeOpacity={0.8}
              onPress={onClose}
              style={styles.secondarySquareBtn}
              accessibilityLabel="Close"
            >
              <MaterialIcons name="close" size={20} color="#0B0D14" />
            </TouchableOpacity>
          </View>
        </View>
      </View>
    </Modal>
  );
}

const styles = StyleSheet.create({
  backdrop: {
    flex: 1,
    justifyContent: "flex-end",
    backgroundColor: "rgba(0, 0, 0, 0.42)",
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
    gap: 12,
  },
  moduleTopRow: {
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
    shadowColor: "#000",
    shadowOffset: { width: 0, height: 2 },
    shadowOpacity: 0.05,
    shadowRadius: 6,
    elevation: 1,
  },
  smallSquareTile: {
    width: 40,
    height: 40,
    borderRadius: 12,
    backgroundColor: "#FFFFFF",
    alignItems: "center",
    justifyContent: "center",
  },
  sheetTitle: {
    fontSize: 16,
    fontFamily: "Inter_700Bold",
    color: "#0B0D14",
    letterSpacing: -0.2,
  },
  sheetSubtitle: {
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
  progressTrack: {
    height: 6,
    borderRadius: 3,
    backgroundColor: "#FFFFFF",
    overflow: "hidden",
  },
  progressFill: {
    height: "100%",
    borderRadius: 3,
    backgroundColor: "#0B0D14",
  },
  loaderCard: {
    backgroundColor: "#F6F6F7",
    borderRadius: 20,
    paddingVertical: 4,
  },
  permRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 12,
    paddingVertical: 4,
  },
  permRowDivider: {
    borderBottomWidth: 1,
    borderBottomColor: "#E9E9EC",
    paddingBottom: 12,
  },
  rowTitle: {
    fontSize: 14,
    fontFamily: "Inter_600SemiBold",
    color: "#0B0D14",
  },
  rowDesc: {
    fontSize: 12,
    fontFamily: "Inter_400Regular",
    color: "#71717A",
    lineHeight: 16,
  },
  okPill: {
    minWidth: 56,
    height: 34,
    borderRadius: 10,
    backgroundColor: "#FFFFFF",
    borderWidth: 1.2,
    borderColor: "#18181B",
    alignItems: "center",
    justifyContent: "center",
    paddingHorizontal: 12,
  },
  okPillGranted: {
    backgroundColor: "#16A34A",
    borderColor: "#16A34A",
  },
  tickRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 4,
  },
  okPillText: {
    fontSize: 12.5,
    fontFamily: "Inter_700Bold",
    color: "#0B0D14",
  },
  okPillTextGranted: {
    fontSize: 12.5,
    fontFamily: "Inter_700Bold",
    color: "#FFFFFF",
  },
  helperNote: {
    fontSize: 12,
    fontFamily: "Inter_500Medium",
    color: "#52525B",
    textAlign: "center",
    paddingHorizontal: 8,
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
  primaryBtnGranted: {
    backgroundColor: "#16A34A",
  },
  primaryBtnText: {
    fontSize: 15,
    fontFamily: "Inter_600SemiBold",
    color: "#FFFFFF",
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
