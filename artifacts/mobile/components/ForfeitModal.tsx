import { MaterialIcons } from "@expo/vector-icons";
import { BlurView } from "expo-blur";
import * as Haptics from "expo-haptics";
import React, { useEffect, useState } from "react";
import {
  ActivityIndicator,
  KeyboardAvoidingView,
  Modal,
  Platform,
  Pressable,
  StyleSheet,
  Text,
  TextInput,
  TouchableOpacity,
  View,
} from "react-native";
import Animated, {
  useAnimatedStyle,
  useSharedValue,
  withSpring,
  withTiming,
} from "react-native-reanimated";

import { customFetch } from "@workspace/api-client-react";
import KeyboardFloatingPreview from "@/components/KeyboardFloatingPreview";
import { notifyRealityCheck } from "@/lib/goalAutomation";
import { getNativePenaltyStatus } from "../modules/hadaf-native/src";

interface ForfeitModalProps {
  visible: boolean;
  type: "focus" | "goal";
  context?: {
    plannedMinutes?: number;
    elapsedMinutes?: number;
    title?: string;
  };
  onClose: () => void;
  onForfeited: (reason: string, roast: string) => Promise<void> | void;
}

const DEFAULT_FOCUS_REASONS = [
  "Tired / Lost motivation",
  "Checking social media",
  "Bored / Mind wandering",
  "Medical emergency",
  "Urgent work call",
];

const DEFAULT_GOAL_REASONS = [
  "Too lazy to do it today",
  "Lost interest in this goal",
  "Ran out of time",
  "Family emergency",
  "Unavoidable work conflict",
];

export default function ForfeitModal({
  visible,
  type,
  context,
  onClose,
  onForfeited,
}: ForfeitModalProps) {
  const [selectedChip, setSelectedChip] = useState<string>("");
  const [customText, setCustomText] = useState<string>("");
  const [reasonFocused, setReasonFocused] = useState(false);
  const [reasonError, setReasonError] = useState(false);
  const [loading, setLoading] = useState(false);
  const [roastResult, setRoastResult] = useState<{
    isLame: boolean;
    roast: string;
    title: string;
  } | null>(null);

  const scale = useSharedValue(0.9);
  const opacity = useSharedValue(0);

  useEffect(() => {
    if (visible) {
      scale.value = withSpring(1, { damping: 18, stiffness: 140 });
      opacity.value = withTiming(1, { duration: 200 });
      setSelectedChip("");
      setCustomText("");
      setReasonFocused(false);
      setReasonError(false);
      setRoastResult(null);
      setLoading(false);
    } else {
      scale.value = 0.9;
      opacity.value = 0;
    }
  }, [visible]);

  const sheetStyle = useAnimatedStyle(() => ({
    transform: [{ scale: scale.value }],
    opacity: opacity.value,
  }));

  const reasonList = type === "focus" ? DEFAULT_FOCUS_REASONS : DEFAULT_GOAL_REASONS;
  const hasReason = Boolean(customText.trim() || selectedChip);
  const activeReason = customText.trim() || selectedChip || "No reason provided";

  const handleEvaluateAndForfeit = async () => {
    if (!hasReason) {
      Haptics.notificationAsync(Haptics.NotificationFeedbackType.Warning);
      setReasonError(true);
      return;
    }
    setReasonError(false);
    Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Heavy);
    setLoading(true);

    try {
      const res = await customFetch<{
        isLame: boolean;
        roast: string;
        title: string;
      }>("/api/coach/evaluate-forfeit", {
        method: "POST",
        body: JSON.stringify({
          type,
          reason: activeReason,
          context,
        }),
      });

      const finalResult = res?.roast
        ? res
        : {
            isLame: true,
            roast: "You gave up on your commitment. Distraction just defeated you again.",
            title: "Session Forfeited",
          };
      setRoastResult(finalResult);
      await notifyRealityCheck(finalResult.title, finalResult.roast);
    } catch (e: any) {
      const fallback = {
        isLame: true,
        roast: `You couldn't finish your ${type === "focus" ? "focus session" : "goal"} ("${activeReason}"). Excuses won't build your life.`,
        title: "Commitment Abandoned",
      };
      setRoastResult(fallback);
      await notifyRealityCheck(fallback.title, fallback.roast);
    } finally {
      setLoading(false);
    }
  };

  const handleAcknowledgeRoast = async () => {
    Haptics.selectionAsync();
    const finalRoast = roastResult?.roast || "";
    await onForfeited(activeReason, finalRoast);
    onClose();
  };

  if (!visible) return null;

  return (
    <Modal visible={visible} transparent animationType="none" onRequestClose={onClose}>
      <KeyboardAvoidingView
        style={styles.overlay}
        behavior={Platform.OS === "ios" ? "padding" : undefined}
      >
        <BlurView intensity={24} tint="dark" style={StyleSheet.absoluteFill} />
        <Pressable style={StyleSheet.absoluteFill} onPress={roastResult ? undefined : onClose} />

        <Animated.View style={[styles.card, sheetStyle]}>
          {!roastResult ? (
            /* STEP 1: Reason Selection */
            <>
              <View style={styles.topIconWrap}>
                <MaterialIcons name="warning" size={26} color="#ef4444" />
              </View>

              <Text style={styles.title}>
                Are You Sure You Want to Quit?
              </Text>
              <Text style={styles.subtitle}>
                You can't run from your commitment — social media apps will be locked anyway with a{" "}
                <Text style={{ fontFamily: "Inter_700Bold", color: "#dc2626" }}>
                  {30 + (getNativePenaltyStatus().forfeitStrikes || 0) * 5}-minute PENALTY timer
                </Text>{" "}
                (and +5 min added every time you quit).
              </Text>

              {/* Quick Reason Chips */}
              <View style={styles.chipsWrap}>
                {reasonList.map((r) => {
                  const sel = selectedChip === r && !customText;
                  return (
                    <TouchableOpacity
                      key={r}
                      style={[styles.chip, sel && styles.chipSelected]}
                      onPress={() => {
                        Haptics.selectionAsync();
                        setSelectedChip(r);
                        setCustomText("");
                        setReasonError(false);
                      }}
                      activeOpacity={0.8}
                    >
                      <Text style={[styles.chipText, sel && styles.chipTextSelected]}>
                        {r}
                      </Text>
                    </TouchableOpacity>
                  );
                })}
              </View>

              {/* Custom Input with dynamic floating label */}
              <View style={{ width: "100%", gap: 4 }}>
                {(reasonFocused || customText.length > 0) && (
                  <Text style={styles.inputLabel}>
                    REASON FOR FORFEITING {context?.title ? `(${context.title.toUpperCase()})` : ""}
                  </Text>
                )}
                <TextInput
                  style={[
                    styles.textInput,
                    reasonFocused && { borderColor: "#0a0a0a", borderWidth: 1.5 },
                    reasonError && !hasReason && { borderColor: "#ef4444", borderWidth: 1.5 },
                  ]}
                  placeholder="Or type your specific reason..."
                  placeholderTextColor="#999"
                  value={customText}
                  onFocus={() => setReasonFocused(true)}
                  onBlur={() => setReasonFocused(false)}
                  onChangeText={(t) => {
                    setCustomText(t);
                    if (t) {
                      setSelectedChip("");
                      setReasonError(false);
                    }
                  }}
                  returnKeyType="done"
                  onSubmitEditing={handleEvaluateAndForfeit}
                  maxLength={120}
                />
                {reasonError && !hasReason && (
                  <Text style={styles.errorHint}>
                    Please select or enter a reason before forfeiting.
                  </Text>
                )}
              </View>

              {/* Action Buttons */}
              <View style={styles.btnRow}>
                <TouchableOpacity
                  style={styles.cancelBtn}
                  onPress={() => {
                    Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light);
                    onClose();
                  }}
                  disabled={loading}
                  activeOpacity={0.8}
                >
                  <Text style={styles.cancelBtnText}>Stay Locked In</Text>
                </TouchableOpacity>

                <TouchableOpacity
                  style={[styles.forfeitBtn, loading && { opacity: 0.7 }]}
                  onPress={handleEvaluateAndForfeit}
                  disabled={loading}
                  activeOpacity={0.85}
                >
                  {loading ? (
                    <ActivityIndicator size="small" color="#ef4444" />
                  ) : (
                    <Text style={styles.forfeitBtnText}>Forfeit</Text>
                  )}
                </TouchableOpacity>
              </View>
            </>
          ) : (
            /* STEP 2: Strict AI Reality Check Roast */
            <>
              <View
                style={[
                  styles.topIconWrap,
                  { backgroundColor: roastResult.isLame ? "#fdeceb" : "#e8f7ee" },
                ]}
              >
                <MaterialIcons
                  name={roastResult.isLame ? "bolt" : "check"}
                  size={26}
                  color={roastResult.isLame ? "#ef4444" : "#15803d"}
                />
              </View>

              <Text style={styles.title}>{roastResult.title}</Text>
              <View
                style={[
                  styles.roastBox,
                  { backgroundColor: roastResult.isLame ? "rgba(239, 68, 68, 0.08)" : "rgba(21, 128, 61, 0.08)" },
                ]}
              >
                <Text style={styles.roastText}>{roastResult.roast}</Text>
              </View>

              <TouchableOpacity
                style={styles.roastAcknowledgeBtn}
                onPress={handleAcknowledgeRoast}
                activeOpacity={0.85}
              >
                <Text style={styles.roastAcknowledgeText}>Accept Reality & Forfeit</Text>
              </TouchableOpacity>
            </>
          )}
        </Animated.View>

        <KeyboardFloatingPreview
          label={reasonFocused ? "Reason for Forfeiting" : null}
          value={customText}
          placeholder="Type why you are abandoning this commitment..."
          insideKeyboardAvoiding
        />
      </KeyboardAvoidingView>
    </Modal>
  );
}

const styles = StyleSheet.create({
  overlay: {
    flex: 1,
    alignItems: "center",
    justifyContent: "center",
    paddingHorizontal: 20,
  },
  card: {
    width: "100%",
    maxWidth: 380,
    backgroundColor: "#fff",
    borderRadius: 24,
    padding: 22,
    alignItems: "center",
    gap: 12,
    shadowColor: "#000",
    shadowOffset: { width: 0, height: 16 },
    shadowOpacity: 0.22,
    shadowRadius: 28,
    elevation: 16,
  },
  topIconWrap: {
    width: 52,
    height: 52,
    borderRadius: 26,
    backgroundColor: "#fdeceb",
    alignItems: "center",
    justifyContent: "center",
    marginBottom: 4,
  },
  title: {
    fontSize: 18,
    fontFamily: "Inter_700Bold",
    color: "#0a0a0a",
    textAlign: "center",
  },
  subtitle: {
    fontSize: 12,
    fontFamily: "Inter_400Regular",
    color: "#71717a",
    textAlign: "center",
    lineHeight: 17,
  },
  chipsWrap: {
    flexDirection: "row",
    flexWrap: "wrap",
    gap: 6,
    justifyContent: "center",
    marginVertical: 4,
  },
  chip: {
    paddingHorizontal: 10,
    paddingVertical: 7,
    borderRadius: 12,
    backgroundColor: "#f4f4f5",
    borderWidth: 1,
    borderColor: "#e4e4e7",
  },
  chipSelected: {
    backgroundColor: "#0a0a0a",
    borderColor: "#0a0a0a",
  },
  chipText: {
    fontSize: 11,
    fontFamily: "Inter_500Medium",
    color: "#52525b",
  },
  chipTextSelected: {
    color: "#fff",
    fontFamily: "Inter_700Bold",
  },
  textInput: {
    width: "100%",
    backgroundColor: "#fafafa",
    borderRadius: 12,
    paddingHorizontal: 12,
    paddingVertical: 10,
    fontSize: 13,
    fontFamily: "Inter_400Regular",
    color: "#000",
    borderWidth: 1,
    borderColor: "#e4e4e7",
  },
  inputLabel: {
    fontSize: 9,
    fontFamily: "Inter_700Bold",
    letterSpacing: 1.4,
    color: "#0a0a0a",
    paddingLeft: 4,
  },
  errorHint: {
    fontSize: 11,
    fontFamily: "Inter_500Medium",
    color: "#ef4444",
    paddingLeft: 4,
  },
  btnRow: {
    flexDirection: "row",
    width: "100%",
    gap: 10,
    marginTop: 8,
  },
  cancelBtn: {
    flex: 1,
    paddingVertical: 13,
    borderRadius: 14,
    backgroundColor: "#0a0a0a",
    alignItems: "center",
    justifyContent: "center",
  },
  cancelBtnText: {
    color: "#fff",
    fontSize: 12,
    fontFamily: "Inter_700Bold",
  },
  forfeitBtn: {
    paddingHorizontal: 18,
    paddingVertical: 13,
    borderRadius: 14,
    backgroundColor: "#fee2e2",
    alignItems: "center",
    justifyContent: "center",
  },
  forfeitBtnText: {
    color: "#ef4444",
    fontSize: 12,
    fontFamily: "Inter_700Bold",
  },
  roastBox: {
    width: "100%",
    borderRadius: 14,
    padding: 14,
    marginVertical: 6,
  },
  roastText: {
    fontSize: 13,
    fontFamily: "Inter_600SemiBold",
    color: "#18181b",
    lineHeight: 19,
    textAlign: "center",
  },
  roastAcknowledgeBtn: {
    width: "100%",
    paddingVertical: 14,
    borderRadius: 14,
    backgroundColor: "#0a0a0a",
    alignItems: "center",
    justifyContent: "center",
    marginTop: 4,
  },
  roastAcknowledgeText: {
    color: "#fff",
    fontSize: 13,
    fontFamily: "Inter_700Bold",
  },
});

