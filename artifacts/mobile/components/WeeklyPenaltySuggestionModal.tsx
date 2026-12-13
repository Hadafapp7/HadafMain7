import { MaterialIcons } from "@expo/vector-icons";
import { BlurView } from "expo-blur";
import * as Haptics from "expo-haptics";
import React, { useEffect, useState } from "react";
import {
  ActivityIndicator,
  Modal,
  StyleSheet,
  Text,
  TouchableOpacity,
  View,
} from "react-native";

export interface WeeklySuggestedApp {
  appName: string;
  packageName?: string | null;
  weeklyTotalMinutes: number;
  dailyAvgMinutes?: number;
}

function fmtHours(mins: number): string {
  const h = Math.floor(mins / 60);
  const m = mins % 60;
  if (h > 0 && m > 0) return `${h}h ${m}m / wk`;
  if (h > 0) return `${h}h / wk`;
  return `${m}m / wk`;
}

export default function WeeklyPenaltySuggestionModal({
  visible,
  apps,
  saving,
  onConfirm,
  onDismiss,
}: {
  visible: boolean;
  apps: WeeklySuggestedApp[];
  saving?: boolean;
  onConfirm: (selected: WeeklySuggestedApp[]) => void;
  onDismiss: () => void;
}) {
  const [selectedNames, setSelectedNames] = useState<string[]>([]);

  useEffect(() => {
    if (visible) {
      setSelectedNames(apps.map((a) => a.appName));
    }
  }, [visible, apps]);

  if (!visible || apps.length === 0) return null;

  const toggle = (name: string) => {
    Haptics.selectionAsync();
    setSelectedNames((prev) =>
      prev.includes(name) ? prev.filter((x) => x !== name) : [...prev, name]
    );
  };

  const chosenApps = apps.filter((a) => selectedNames.includes(a.appName));

  return (
    <Modal visible={visible} transparent animationType="fade" onRequestClose={onDismiss}>
      <View style={styles.overlay}>
        <BlurView intensity={24} tint="dark" style={StyleSheet.absoluteFill} />
        <View style={styles.card}>
          <View style={styles.iconBadge}>
            <MaterialIcons name="shield" size={24} color="#fff" />
          </View>

          <Text style={styles.title}>Weekly Usage Check-In</Text>
          <Text style={styles.body}>
            We have already added social media apps, games, and browsers in penalty/cooldown. But we saw you are using these apps more — do you want to include them in the list?
          </Text>

          <View style={styles.appList}>
            {apps.map((app) => {
              const checked = selectedNames.includes(app.appName);
              return (
                <TouchableOpacity
                  key={app.appName}
                  activeOpacity={0.85}
                  onPress={() => toggle(app.appName)}
                  style={[styles.appRow, checked && styles.appRowSelected]}
                >
                  <View style={{ flex: 1 }}>
                    <Text style={styles.appName}>{app.appName}</Text>
                    <Text style={styles.appUsage}>{fmtHours(app.weeklyTotalMinutes)}</Text>
                  </View>
                  <View style={[styles.checkbox, checked && styles.checkboxChecked]}>
                    {checked ? <MaterialIcons name="check" size={15} color="#fff" /> : null}
                  </View>
                </TouchableOpacity>
              );
            })}
          </View>

          <TouchableOpacity
            activeOpacity={0.88}
            disabled={saving || chosenApps.length === 0}
            onPress={() => {
              Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success);
              onConfirm(chosenApps);
            }}
            style={[styles.primaryBtn, (saving || chosenApps.length === 0) && { opacity: 0.45 }]}
          >
            {saving ? (
              <ActivityIndicator size="small" color="#fff" />
            ) : (
              <Text style={styles.primaryBtnText}>
                INCLUDE {chosenApps.length} APP{chosenApps.length === 1 ? "" : "S"}
              </Text>
            )}
          </TouchableOpacity>

          <TouchableOpacity onPress={onDismiss} disabled={saving} style={styles.laterBtn}>
            <Text style={styles.laterText}>Not now</Text>
          </TouchableOpacity>
        </View>
      </View>
    </Modal>
  );
}

const styles = StyleSheet.create({
  overlay: {
    flex: 1,
    alignItems: "center",
    justifyContent: "center",
    backgroundColor: "rgba(0,0,0,0.55)",
    paddingHorizontal: 22,
  },
  card: {
    width: "100%",
    maxWidth: 360,
    backgroundColor: "#ffffff",
    borderRadius: 26,
    padding: 22,
    gap: 14,
    shadowColor: "#000",
    shadowOffset: { width: 0, height: 12 },
    shadowOpacity: 0.25,
    shadowRadius: 24,
    elevation: 16,
  },
  iconBadge: {
    width: 46,
    height: 46,
    borderRadius: 15,
    backgroundColor: "#09090b",
    alignItems: "center",
    justifyContent: "center",
    alignSelf: "center",
  },
  title: {
    fontSize: 18,
    fontFamily: "Inter_700Bold",
    color: "#09090b",
    textAlign: "center",
    letterSpacing: -0.3,
  },
  body: {
    fontSize: 13,
    fontFamily: "Inter_400Regular",
    color: "#52525b",
    textAlign: "center",
    lineHeight: 19,
  },
  appList: {
    gap: 8,
    marginTop: 2,
  },
  appRow: {
    flexDirection: "row",
    alignItems: "center",
    paddingHorizontal: 14,
    paddingVertical: 12,
    borderRadius: 14,
    backgroundColor: "#f8fafc",
    borderWidth: 1,
    borderColor: "#e4e4e7",
  },
  appRowSelected: {
    backgroundColor: "#f4f4f5",
    borderColor: "#09090b",
  },
  appName: {
    fontSize: 14,
    fontFamily: "Inter_600SemiBold",
    color: "#09090b",
  },
  appUsage: {
    fontSize: 11.5,
    fontFamily: "Inter_500Medium",
    color: "#dc2626",
    marginTop: 2,
  },
  checkbox: {
    width: 24,
    height: 24,
    borderRadius: 8,
    borderWidth: 1.5,
    borderColor: "#a1a1aa",
    alignItems: "center",
    justifyContent: "center",
  },
  checkboxChecked: {
    backgroundColor: "#09090b",
    borderColor: "#09090b",
  },
  primaryBtn: {
    height: 48,
    borderRadius: 14,
    backgroundColor: "#09090b",
    alignItems: "center",
    justifyContent: "center",
    marginTop: 4,
  },
  primaryBtnText: {
    fontSize: 13,
    fontFamily: "Inter_700Bold",
    color: "#ffffff",
    letterSpacing: 0.8,
  },
  laterBtn: {
    alignItems: "center",
    paddingVertical: 4,
  },
  laterText: {
    fontSize: 13,
    fontFamily: "Inter_500Medium",
    color: "#71717a",
  },
});
