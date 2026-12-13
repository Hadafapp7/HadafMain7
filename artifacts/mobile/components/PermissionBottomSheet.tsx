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
    description: "Powers the live DoomScore mini-player & instant app blocking.",
    icon: "accessibility-new",
    openFallback: openAccessibilitySettings,
  },
  overlay: {
    key: "overlay",
    title: "Display Over Other Apps",
    description: "Lets the floating Hadaf mini-player appear over social apps.",
    icon: "layers",
    openFallback: openOverlaySettings,
  },
  notificationListener: {
    key: "notificationListener",
    title: "Notification Blocker",
    description: "Silences distracting notifications from blocked apps during sessions.",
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
    setCheckingKey(null);
    return next;
  }, []);

  useEffect(() => {
    if (!visible) return;
    setFallbackNote(null);
    refresh();
    const sub = AppState.addEventListener("change", (state) => {
      if (state === "active") {
        const next = refresh();
        if (items.every((k) => next[k])) {
          Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success);
        }
      }
    });
    return () => sub.remove();
  }, [visible, refresh, items]);

  const allGranted = items.every((k) => grantedMap[k]);

  const handlePressOk = (key: PermissionKey) => {
    if (grantedMap[key] || checkingKey) return;
    Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Medium);
    setCheckingKey(key);
    setFallbackNote(null);

    // Show our Hadaf loader briefly while verifying permission state;
    // if Android requires manual toggle in System Settings, open the exact settings screen as fallback.
    setTimeout(() => {
      const live = readCurrentPermissions();
      setGrantedMap(live);
      if (live[key]) {
        setCheckingKey(null);
        Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success);
        return;
      }
      setFallbackNote(
        `Android requires enabling "${META[key].title}" manually in Settings. Returning here will auto-verify.`
      );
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
    <Modal visible={visible} transparent animationType="slide" onRequestClose={onClose}>
      <View style={styles.backdrop}>
        <TouchableOpacity style={StyleSheet.absoluteFill} activeOpacity={1} onPress={onClose} />
        <View style={[styles.sheet, { paddingBottom: Math.max(24, insets.bottom + 16) }]}>
          <View style={styles.handle} />

          <View style={styles.headerRow}>
            <View style={{ flex: 1 }}>
              <Text style={styles.title}>{title}</Text>
              <Text style={styles.subtitle}>{subtitle}</Text>
            </View>
            <TouchableOpacity onPress={onClose} hitSlop={12} style={styles.closeBtn}>
              <MaterialIcons name="close" size={20} color="#666" />
            </TouchableOpacity>
          </View>

          {checkingKey ? (
            <View style={styles.loaderBanner}>
              <HadafInlineLoader message={`Enabling ${META[checkingKey].title}...`} compact light />
            </View>
          ) : null}

          <View style={styles.list}>
            {items.map((key) => {
              const meta = META[key];
              const isGranted = grantedMap[key];
              const isBusy = checkingKey === key;

              return (
                <View key={key} style={[styles.row, isGranted && styles.rowGranted]}>
                  <View style={[styles.iconBox, isGranted && styles.iconBoxGranted]}>
                    <MaterialIcons
                      name={isGranted ? "check" : meta.icon}
                      size={20}
                      color={isGranted ? "#16a34a" : "#111"}
                    />
                  </View>
                  <View style={{ flex: 1, gap: 2 }}>
                    <Text style={styles.rowTitle}>{meta.title}</Text>
                    <Text style={styles.rowDesc}>{meta.description}</Text>
                  </View>
                  <TouchableOpacity
                    activeOpacity={0.85}
                    disabled={isGranted || Boolean(checkingKey)}
                    onPress={() => handlePressOk(key)}
                    style={[
                      styles.okBtn,
                      isGranted && styles.okBtnGranted,
                      isBusy && { opacity: 0.7 },
                    ]}
                  >
                    {isBusy ? (
                      <ActivityIndicator size="small" color="#fff" />
                    ) : isGranted ? (
                      <View style={styles.okTickRow}>
                        <MaterialIcons name="check" size={16} color="#fff" />
                        <Text style={styles.okBtnText}>OK</Text>
                      </View>
                    ) : (
                      <Text style={styles.okBtnText}>OK</Text>
                    )}
                  </TouchableOpacity>
                </View>
              );
            })}
          </View>

          {fallbackNote ? <Text style={styles.fallbackNote}>{fallbackNote}</Text> : null}

          {blocking && !allGranted ? (
            <Text style={styles.gateNote}>
              Enable the required permission(s) above to unlock this feature.
            </Text>
          ) : null}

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
            {allGranted ? (
              <View style={styles.okTickRow}>
                <MaterialIcons name="check-circle" size={18} color="#fff" />
                <Text style={styles.primaryBtnText}>ALL ENABLED · CONTINUE</Text>
              </View>
            ) : (
              <Text style={styles.primaryBtnText}>
                {items.length === 1 ? "OK, ENABLE NOW" : "ENABLE REQUIRED PERMISSIONS"}
              </Text>
            )}
          </TouchableOpacity>

          {!allGranted && !blocking ? (
            <TouchableOpacity onPress={onClose} style={styles.laterBtn}>
              <Text style={styles.laterText}>Not now</Text>
            </TouchableOpacity>
          ) : null}
        </View>
      </View>
    </Modal>
  );
}

const styles = StyleSheet.create({
  backdrop: {
    flex: 1,
    justifyContent: "flex-end",
    backgroundColor: "rgba(0,0,0,0.55)",
  },
  sheet: {
    backgroundColor: "#ffffff",
    borderTopLeftRadius: 28,
    borderTopRightRadius: 28,
    paddingHorizontal: 20,
    paddingTop: 12,
    gap: 14,
    shadowColor: "#000",
    shadowOffset: { width: 0, height: -8 },
    shadowOpacity: 0.18,
    shadowRadius: 20,
    elevation: 14,
  },
  handle: {
    width: 40,
    height: 4,
    borderRadius: 2,
    backgroundColor: "#d4d4d8",
    alignSelf: "center",
    marginBottom: 4,
  },
  headerRow: {
    flexDirection: "row",
    alignItems: "flex-start",
    gap: 12,
  },
  title: {
    fontSize: 18,
    fontFamily: "Inter_700Bold",
    color: "#09090b",
    letterSpacing: -0.3,
  },
  subtitle: {
    fontSize: 12.5,
    fontFamily: "Inter_400Regular",
    color: "#52525b",
    marginTop: 4,
    lineHeight: 18,
  },
  closeBtn: {
    width: 30,
    height: 30,
    borderRadius: 15,
    backgroundColor: "#f4f4f5",
    alignItems: "center",
    justifyContent: "center",
  },
  loaderBanner: {
    backgroundColor: "#fafafa",
    borderRadius: 16,
    borderWidth: 1,
    borderColor: "#e4e4e7",
  },
  list: {
    gap: 10,
  },
  row: {
    flexDirection: "row",
    alignItems: "center",
    gap: 12,
    padding: 13,
    borderRadius: 16,
    backgroundColor: "#f8fafc",
    borderWidth: 1,
    borderColor: "#e4e4e7",
  },
  rowGranted: {
    backgroundColor: "#f0fdf4",
    borderColor: "#bbf7d0",
  },
  iconBox: {
    width: 38,
    height: 38,
    borderRadius: 12,
    backgroundColor: "#e4e4e7",
    alignItems: "center",
    justifyContent: "center",
  },
  iconBoxGranted: {
    backgroundColor: "#dcfce7",
  },
  rowTitle: {
    fontSize: 13.5,
    fontFamily: "Inter_700Bold",
    color: "#09090b",
  },
  rowDesc: {
    fontSize: 11.5,
    fontFamily: "Inter_400Regular",
    color: "#64748b",
    lineHeight: 15,
  },
  okBtn: {
    minWidth: 58,
    height: 36,
    borderRadius: 12,
    backgroundColor: "#09090b",
    alignItems: "center",
    justifyContent: "center",
    paddingHorizontal: 12,
  },
  okBtnGranted: {
    backgroundColor: "#16a34a",
  },
  okTickRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 5,
  },
  okBtnText: {
    fontSize: 12,
    fontFamily: "Inter_700Bold",
    color: "#ffffff",
    letterSpacing: 0.4,
  },
  fallbackNote: {
    fontSize: 11.5,
    fontFamily: "Inter_500Medium",
    color: "#b45309",
    backgroundColor: "#fffbeb",
    paddingHorizontal: 12,
    paddingVertical: 8,
    borderRadius: 10,
    lineHeight: 16,
  },
  gateNote: {
    fontSize: 11.5,
    fontFamily: "Inter_600SemiBold",
    color: "#dc2626",
    textAlign: "center",
  },
  primaryBtn: {
    height: 50,
    borderRadius: 16,
    backgroundColor: "#09090b",
    alignItems: "center",
    justifyContent: "center",
    marginTop: 2,
  },
  primaryBtnGranted: {
    backgroundColor: "#16a34a",
  },
  primaryBtnText: {
    fontSize: 13,
    fontFamily: "Inter_700Bold",
    color: "#ffffff",
    letterSpacing: 0.8,
  },
  laterBtn: {
    alignItems: "center",
    paddingVertical: 6,
  },
  laterText: {
    fontSize: 13,
    fontFamily: "Inter_500Medium",
    color: "#71717a",
  },
});
