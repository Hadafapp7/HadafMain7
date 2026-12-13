import { MaterialIcons } from "@expo/vector-icons";
import * as Haptics from "expo-haptics";
import * as Location from "expo-location";
import { router } from "expo-router";
import React, { useCallback, useEffect, useState } from "react";
import {
  AppState,
  Linking,
  Platform,
  ScrollView,
  StyleSheet,
  Switch,
  Text,
  TouchableOpacity,
  View,
} from "react-native";
import Animated, { FadeInDown } from "react-native-reanimated";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { useGetUserSettings, useUpdateUserSettings } from "@workspace/api-client-react";
import {
  getPermissionStatus,
  hasNotificationListenerPermission,
  hasUsagePermission,
  openAccessibilitySettings,
  openNotificationListenerSettings,
  openOverlaySettings,
  requestUsagePermission,
} from "../modules/hadaf-native/src";

const isWeb = Platform.OS === "web";

function ToggleRow({
  icon,
  label,
  sub,
  value,
  onToggle,
}: {
  icon: React.ComponentProps<typeof MaterialIcons>["name"];
  label: string;
  sub?: string;
  value: boolean;
  onToggle: () => void;
}) {
  return (
    <TouchableOpacity style={styles.toggleCard} activeOpacity={0.85} onPress={onToggle}>
      <View style={styles.toggleLeft}>
        <MaterialIcons name={icon} size={22} color="#000" />
        <View style={{ flex: 1 }}>
          <Text style={styles.toggleLabel}>{label}</Text>
          {sub && <Text style={styles.toggleSub}>{sub}</Text>}
        </View>
      </View>
      <Switch
        value={value}
        onValueChange={onToggle}
        trackColor={{ false: "#e0e0e0", true: "#000" }}
        thumbColor="#fff"
        ios_backgroundColor="#e0e0e0"
      />
    </TouchableOpacity>
  );
}

function PermissionStatusRow({
  icon,
  label,
  sub,
  granted,
  onPress,
}: {
  icon: React.ComponentProps<typeof MaterialIcons>["name"];
  label: string;
  sub: string;
  granted: boolean;
  onPress: () => void;
}) {
  return (
    <TouchableOpacity style={styles.toggleCard} activeOpacity={0.85} onPress={onPress}>
      <View style={styles.toggleLeft}>
        <View style={[styles.permIconWrap, granted && styles.permIconWrapGranted]}>
          <MaterialIcons name={icon} size={20} color={granted ? "#16a34a" : "#111"} />
        </View>
        <View style={{ flex: 1 }}>
          <Text style={styles.toggleLabel}>{label}</Text>
          <Text style={styles.toggleSub}>{sub}</Text>
        </View>
      </View>
      <View style={[styles.statusPill, granted ? styles.statusPillOn : styles.statusPillOff]}>
        <MaterialIcons
          name={granted ? "check-circle" : "chevron-right"}
          size={14}
          color={granted ? "#16a34a" : "#dc2626"}
        />
        <Text style={[styles.statusPillText, { color: granted ? "#16a34a" : "#dc2626" }]}>
          {granted ? "ENABLED" : "ENABLE"}
        </Text>
      </View>
    </TouchableOpacity>
  );
}

export default function PrivacySecurityScreen() {
  const insets = useSafeAreaInsets();
  const topPad = isWeb ? 0 : insets.top;

  const { data: settings } = useGetUserSettings();
  const updateSettings = useUpdateUserSettings();

  const [perms, setPerms] = useState({
    usage: false,
    accessibility: false,
    overlay: false,
    notificationListener: false,
    location: false,
  });

  const refreshPermissions = useCallback(async () => {
    const p = getPermissionStatus();
    let locGranted = false;
    try {
      const loc = await Location.getForegroundPermissionsAsync();
      locGranted = loc.status === "granted";
    } catch {}
    setPerms({
      usage: hasUsagePermission(),
      accessibility: p.hasAccessibilityPermission,
      overlay: p.hasOverlayPermission,
      notificationListener: hasNotificationListenerPermission(),
      location: locGranted,
    });
  }, []);

  useEffect(() => {
    void refreshPermissions();
    const sub = AppState.addEventListener("change", (state) => {
      if (state === "active") void refreshPermissions();
    });
    return () => sub.remove();
  }, [refreshPermissions]);

  const toggle = (key: "analyticsOptIn" | "usageTrackingOptIn") => {
    Haptics.selectionAsync();
    if (!settings) return;
    updateSettings.mutate({ data: { [key]: !settings[key] } });
  };

  const handleLocationPress = async () => {
    Haptics.selectionAsync();
    try {
      const { status } = await Location.requestForegroundPermissionsAsync();
      if (status !== "granted") {
        await Linking.openSettings();
      }
      await refreshPermissions();
    } catch {
      await Linking.openSettings().catch(() => {});
    }
  };

  return (
    <View style={styles.root}>
      <View style={[styles.topBar, { paddingTop: topPad + 12 }]}>
        <TouchableOpacity onPress={() => router.back()} hitSlop={12} style={styles.backBtn}>
          <MaterialIcons name="arrow-back" size={22} color="#000" />
        </TouchableOpacity>
        <Text style={styles.topBarTitle}>PRIVACY &amp; SECURITY</Text>
      </View>

      <ScrollView
        style={styles.scroll}
        contentContainerStyle={[styles.content, { paddingTop: topPad + 72, paddingBottom: 48 }]}
        showsVerticalScrollIndicator={false}
      >
        {!isWeb && (
          <Animated.View entering={FadeInDown.delay(0).springify()} style={styles.section}>
            <Text style={styles.sectionLabel}>DEVICE PERMISSIONS</Text>
            <View style={styles.cardList}>
              <PermissionStatusRow
                icon="accessibility-new"
                label="Accessibility Service"
                sub="Blocks distracting apps & powers live mini-player"
                granted={perms.accessibility}
                onPress={() => {
                  Haptics.selectionAsync();
                  openAccessibilitySettings();
                }}
              />
              <PermissionStatusRow
                icon="layers"
                label="Display Over Other Apps"
                sub="Shows floating DoomScore & Screen Time mini-player"
                granted={perms.overlay}
                onPress={() => {
                  Haptics.selectionAsync();
                  openOverlaySettings();
                }}
              />
              <PermissionStatusRow
                icon="notifications-off"
                label="Notification Blocker"
                sub="Silences blocked app notifications during sessions"
                granted={perms.notificationListener}
                onPress={() => {
                  Haptics.selectionAsync();
                  openNotificationListenerSettings();
                }}
              />
              <PermissionStatusRow
                icon="bar-chart"
                label="Usage Access"
                sub="Reads accurate daily screen time & DoomScore"
                granted={perms.usage}
                onPress={() => {
                  Haptics.selectionAsync();
                  void requestUsagePermission();
                }}
              />
              <PermissionStatusRow
                icon="location-on"
                label="Location Access"
                sub="Auto-detects country & regional pricing"
                granted={perms.location}
                onPress={handleLocationPress}
              />
            </View>
          </Animated.View>
        )}

        <Animated.View entering={isWeb ? undefined : FadeInDown.delay(60).springify()} style={styles.section}>
          <Text style={styles.sectionLabel}>DATA &amp; PRIVACY</Text>
          <View style={styles.cardList}>
            <ToggleRow
              icon="analytics"
              label="Usage Analytics"
              sub="Help us improve by sharing anonymous usage data"
              value={settings?.analyticsOptIn ?? false}
              onToggle={() => toggle("analyticsOptIn")}
            />
            <ToggleRow
              icon="visibility"
              label="Usage Tracking"
              sub="Allow the app to log your app usage entries"
              value={settings?.usageTrackingOptIn ?? false}
              onToggle={() => toggle("usageTrackingOptIn")}
            />
          </View>
        </Animated.View>

        <Animated.View entering={isWeb ? undefined : FadeInDown.delay(110).springify()} style={styles.infoCard}>
          <Text style={styles.infoTitle}>Your data, your control</Text>
          <Text style={styles.infoBody}>
            All goals, focus sessions, and usage entries are encrypted and tied strictly to your account. Manage any device permission above anytime.
          </Text>
        </Animated.View>
      </ScrollView>
    </View>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: "#f9f9f9" },
  scroll: { flex: 1 },
  content: { paddingHorizontal: 20, gap: 24 },

  topBar: {
    position: "absolute", top: 0, left: 0, right: 0, zIndex: 20,
    flexDirection: "row", alignItems: "center", gap: 14,
    paddingHorizontal: 20, paddingBottom: 14,
    backgroundColor: "#f3f3f3",
  },
  backBtn: { width: 32, height: 32, alignItems: "center", justifyContent: "center" },
  topBarTitle: { fontSize: 20, fontFamily: "Inter_700Bold", letterSpacing: -0.5, color: "#000" },

  section: { gap: 12 },
  sectionLabel: { fontSize: 10, fontFamily: "Inter_700Bold", color: "#888", letterSpacing: 2.5 },
  cardList: { gap: 10 },

  toggleCard: {
    flexDirection: "row", alignItems: "center", justifyContent: "space-between",
    backgroundColor: "#fff", borderRadius: 18,
    paddingHorizontal: 18, paddingVertical: 16,
    shadowColor: "#000", shadowOffset: { width: 0, height: 2 }, shadowOpacity: 0.03, shadowRadius: 6, elevation: 1,
  },
  toggleLeft: { flexDirection: "row", alignItems: "center", gap: 14, flex: 1, paddingRight: 10 },
  toggleLabel: { fontSize: 14.5, fontFamily: "Inter_600SemiBold", color: "#000" },
  toggleSub: { fontSize: 11.5, fontFamily: "Inter_400Regular", color: "#888", marginTop: 2 },

  permIconWrap: {
    width: 36,
    height: 36,
    borderRadius: 12,
    backgroundColor: "#f4f4f5",
    alignItems: "center",
    justifyContent: "center",
  },
  permIconWrapGranted: {
    backgroundColor: "#dcfce7",
  },
  statusPill: {
    flexDirection: "row",
    alignItems: "center",
    gap: 4,
    paddingHorizontal: 10,
    paddingVertical: 5,
    borderRadius: 999,
  },
  statusPillOn: {
    backgroundColor: "#dcfce7",
  },
  statusPillOff: {
    backgroundColor: "#fee2e2",
  },
  statusPillText: {
    fontSize: 10,
    fontFamily: "Inter_700Bold",
    letterSpacing: 0.5,
  },

  infoCard: { backgroundColor: "#000", borderRadius: 22, padding: 24, gap: 10 },
  infoTitle: { fontSize: 18, fontFamily: "Inter_700Bold", color: "#fff" },
  infoBody: { fontSize: 14, fontFamily: "Inter_400Regular", color: "rgba(255,255,255,0.65)", lineHeight: 22 },
});
