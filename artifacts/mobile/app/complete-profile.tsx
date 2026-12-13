import AsyncStorage from "@react-native-async-storage/async-storage";
import { useAuth } from "@clerk/expo";
import { router } from "expo-router";
import { MaterialIcons } from "@expo/vector-icons";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import {
  customFetch,
  getListGoalsQueryKey,
  type Goal,
} from "@workspace/api-client-react";
import * as Haptics from "expo-haptics";
import React, { useCallback, useEffect, useRef, useState } from "react";
import {
  ActivityIndicator,
  Keyboard,
  KeyboardAvoidingView,
  Modal,
  Platform,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  TouchableOpacity,
  Vibration,
  View,
} from "react-native";
import Animated, {
  FadeInLeft,
  FadeInRight,
  FadeOutLeft,
  FadeOutRight,
  useAnimatedStyle,
  useSharedValue,
  withSequence,
  withSpring,
  withTiming,
} from "react-native-reanimated";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import KeyboardFloatingPreview, { useKeyboardState } from "@/components/KeyboardFloatingPreview";
import { notifyGoalAdded, syncGoalAutomation } from "@/lib/goalAutomation";
import {
  pickTop3FromTop5MostUsed,
  SIGNUP_GOAL_NEEDS_TOP3_KEY,
  signupWizardState,
  validateSignUpGoalStep4,
  validateSignUpStep1,
  validateSignUpStep2,
} from "@/lib/signupWizardState";
import { getDeviceUsageStats, hasUsagePermission } from "../modules/hadaf-native/src";

const isWeb = Platform.OS === "web";
const LOCAL_GOALS_CACHE_KEY = "@hadaf/local_goals_backup_v1";

const HOURS_12 = ["1","2","3","4","5","6","7","8","9","10","11","12"];
const MINUTES  = ["00","05","10","15","20","25","30","35","40","45","50","55"];
const PERIODS  = ["AM","PM"];
const DUR_HRS  = ["0","1","2","3","4"];
const DUR_MINS = ["05","10","15","20","25","30","35","40","45","50","55"];
const ITEM_H   = 44;

const GENDER_OPTIONS: { label: string; icon: React.ComponentProps<typeof MaterialIcons>["name"] }[] = [
  { label: "Male", icon: "male" },
  { label: "Female", icon: "female" },
  { label: "Prefer not to say", icon: "person-outline" },
];

const cleanError = (e: any): string =>
  String(e?.message ?? "Something went wrong. Please try again.").replace(/^HTTP \d+\s*:?\s*/i, "");

// ── Smooth Drum Wheel Column (mirrors Goals time scroller) ─────────────────────
function DrumColumn({
  items,
  selected,
  onSelect,
  width = 56,
}: {
  items: string[];
  selected: string;
  onSelect: (v: string) => void;
  width?: number;
}) {
  const scrollRef = useRef<ScrollView>(null);
  const lastIdxRef = useRef<number>(-1);

  useEffect(() => {
    const idx = items.indexOf(selected);
    if (idx >= 0) {
      lastIdxRef.current = idx;
      setTimeout(() => scrollRef.current?.scrollTo({ y: idx * ITEM_H, animated: false }), 60);
    }
  }, []);

  const handleScrollChange = useCallback(
    (e: any) => {
      const offsetY = e.nativeEvent.contentOffset.y;
      const idx = Math.round(offsetY / ITEM_H);
      const clamped = Math.max(0, Math.min(items.length - 1, idx));
      if (clamped !== lastIdxRef.current) {
        lastIdxRef.current = clamped;
        Haptics.selectionAsync();
        onSelect(items[clamped]);
      }
    },
    [items, onSelect]
  );

  return (
    <View style={{ width, height: ITEM_H * 3, overflow: "hidden" }}>
      <View
        pointerEvents="none"
        style={{
          position: "absolute",
          top: ITEM_H,
          left: 4,
          right: 4,
          height: ITEM_H,
          backgroundColor: "rgba(0,0,0,0.06)",
          borderTopWidth: 1.5,
          borderBottomWidth: 1.5,
          borderColor: "rgba(0,0,0,0.18)",
          borderRadius: 10,
        }}
      />
      <ScrollView
        ref={scrollRef}
        nestedScrollEnabled
        snapToInterval={ITEM_H}
        snapToAlignment="start"
        decelerationRate="fast"
        showsVerticalScrollIndicator={false}
        contentContainerStyle={{ paddingVertical: ITEM_H }}
        onScroll={handleScrollChange}
        onMomentumScrollEnd={handleScrollChange}
        onScrollEndDrag={handleScrollChange}
        scrollEventThrottle={16}
      >
        {items.map((item, i) => {
          const isSel = item === selected;
          return (
            <TouchableOpacity
              key={i}
              style={{ height: ITEM_H, alignItems: "center", justifyContent: "center" }}
              onPress={() => {
                lastIdxRef.current = i;
                scrollRef.current?.scrollTo({ y: i * ITEM_H, animated: true });
                Haptics.selectionAsync();
                onSelect(item);
              }}
              activeOpacity={0.7}
            >
              <Text
                style={{
                  fontSize: isSel ? 19 : 14,
                  fontFamily: isSel ? "Inter_700Bold" : "Inter_500Medium",
                  color: isSel ? "#0B0D14" : "#9CA3AF",
                }}
              >
                {item}
              </Text>
            </TouchableOpacity>
          );
        })}
      </ScrollView>
    </View>
  );
}

function GoalTimeScroller({
  value,
  onChange,
}: {
  value: string;
  onChange: (v: string) => void;
}) {
  const parsed = value.match(/^(\d+):(\d+)\s*(AM|PM)$/i);
  const [hour, setHour] = useState(parsed ? parsed[1] : "9");
  const [minute, setMinute] = useState(parsed ? parsed[2].padStart(2, "0") : "00");
  const [period, setPeriod] = useState(parsed ? parsed[3].toUpperCase() : "AM");

  useEffect(() => {
    onChange(`${hour}:${minute} ${period}`);
  }, [hour, minute, period]);

  return (
    <View style={styles.drumContainer}>
      <DrumColumn items={HOURS_12} selected={hour} onSelect={setHour} width={54} />
      <Text style={styles.drumColon}>:</Text>
      <DrumColumn items={MINUTES} selected={minute} onSelect={setMinute} width={54} />
      <View style={{ width: 6 }} />
      <DrumColumn items={PERIODS} selected={period} onSelect={setPeriod} width={54} />
    </View>
  );
}

function GoalDurationScroller({
  minutes,
  onChange,
}: {
  minutes: number;
  onChange: (v: number) => void;
}) {
  const hrs0 = String(Math.floor(minutes / 60));
  const rawMin = minutes % 60;
  const clampedMin = Math.max(5, Math.min(55, Math.round(rawMin / 5) * 5));
  const snappedMin = String(clampedMin).padStart(2, "0");
  const [hrs, setHrs] = useState(DUR_HRS.includes(hrs0) ? hrs0 : "0");
  const [mins, setMins] = useState(DUR_MINS.includes(snappedMin) ? snappedMin : "30");

  useEffect(() => {
    const total = Math.max(5, parseInt(hrs, 10) * 60 + parseInt(mins, 10));
    onChange(total);
  }, [hrs, mins]);

  return (
    <View style={styles.drumContainer}>
      <DrumColumn items={DUR_HRS} selected={hrs} onSelect={setHrs} width={52} />
      <Text style={styles.drumUnit}>hr</Text>
      <View style={{ width: 10 }} />
      <DrumColumn items={DUR_MINS} selected={mins} onSelect={setMins} width={52} />
      <Text style={styles.drumUnit}>min</Text>
    </View>
  );
}

function fmtDurationBadge(mins: number): string {
  const h = Math.floor(mins / 60);
  const m = mins % 60;
  if (h === 0) return `${m} min`;
  if (m === 0) return `${h} hr`;
  return `${h} hr ${m} min`;
}

// ── Daily Goal Added Tick Overlay ──────────────────────────────────────────────
function DailyGoalAddedOverlay({ visible, title }: { visible: boolean; title: string }) {
  const tickScale = useSharedValue(0.4);
  const ringScale = useSharedValue(0.7);
  const ringOpacity = useSharedValue(0.8);

  useEffect(() => {
    if (visible) {
      tickScale.value = 0.4;
      ringScale.value = 0.7;
      ringOpacity.value = 0.85;
      tickScale.value = withSpring(1, { damping: 10, stiffness: 180 });
      ringScale.value = withTiming(1.65, { duration: 750 });
      ringOpacity.value = withTiming(0, { duration: 750 });
    }
  }, [visible]);

  const tickStyle = useAnimatedStyle(() => ({
    transform: [{ scale: tickScale.value }],
  }));
  const ringStyle = useAnimatedStyle(() => ({
    transform: [{ scale: ringScale.value }],
    opacity: ringOpacity.value,
  }));

  return (
    <Modal visible={visible} transparent animationType="fade" statusBarTranslucent>
      <View style={styles.tickBackdrop}>
        <View style={styles.tickCard}>
          <View style={styles.tickIconArea}>
            <Animated.View style={[styles.tickPulseRing, ringStyle]} />
            <Animated.View style={[styles.tickCircle, tickStyle]}>
              <MaterialIcons name="check" size={44} color="#FFFFFF" />
            </Animated.View>
          </View>
          <View style={styles.tickBadge}>
            <Text style={styles.tickBadgeText}>DAILY GOAL ADDED</Text>
          </View>
          <Text style={styles.tickTitle} numberOfLines={2}>
            {title}
          </Text>
          <Text style={styles.tickSub}>Opening your Hadaf dashboard...</Text>
        </View>
      </View>
    </Modal>
  );
}

type StepNumber = 1 | 2 | 3 | 4 | 5;

/**
 * Multi-Step Pure Black & White Sign-Up Wizard:
 *  Step 1: First Name, Last Name, Email (staggered side fade-in + shake/red-border validation)
 *  Step 2: Age (<= 100), Gender (saves profile to Supabase DB)
 *  Step 3: Quick-Start One Daily Goal? (Skip -> Home | OK -> Step 4)
 *  Step 4: Daily Goal Title & Description (shake/red-border validation)
 *  Step 5: Daily Goal Start Time & Duration Scrollers (saves to DB -> "Daily Goal Added" tick -> Home)
 */
export default function CompleteProfileScreen() {
  const insets = useSafeAreaInsets();
  const { signOut } = useAuth();
  const queryClient = useQueryClient();
  const { isKeyboardVisible } = useKeyboardState();

  const { data: me } = useQuery({
    queryKey: ["userMe"],
    queryFn: () => customFetch<any>("/api/users/me"),
  });

  // Keep RootLayoutNav from kicking us out of /complete-profile while we progress through Steps 3–5!
  useEffect(() => {
    signupWizardState.setActive(true);
    return () => {
      signupWizardState.setActive(false);
    };
  }, []);

  const [step, setStep] = useState<StepNumber>(1);
  const [navDir, setNavDir] = useState<"forward" | "back">("forward");

  // Step 1 fields
  const [firstName, setFirstName] = useState("");
  const [lastName, setLastName] = useState("");
  const [email, setEmail] = useState("");
  const [step1Err, setStep1Err] = useState({ firstName: false, lastName: false, email: false });

  // Step 2 fields
  const [age, setAge] = useState("");
  const [gender, setGender] = useState("");
  const [step2Err, setStep2Err] = useState({ age: false, gender: false });

  // Step 4 & 5 Daily Goal fields
  const [goalTitle, setGoalTitle] = useState("");
  const [goalDescription, setGoalDescription] = useState("");
  const [step4Err, setStep4Err] = useState({ title: false, description: false });
  const [goalStartTime, setGoalStartTime] = useState("9:00 AM");
  const [goalDurationMinutes, setGoalDurationMinutes] = useState(30);

  const [focusedField, setFocusedField] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [showGoalAddedTick, setShowGoalAddedTick] = useState(false);

  const hydrated = useRef(false);
  const lastNameRef = useRef<TextInput>(null);
  const emailRef = useRef<TextInput>(null);
  const descRef = useRef<TextInput>(null);

  // Shake shared values for empty-field vibration feedback
  const shakeFirst = useSharedValue(0);
  const shakeLast = useSharedValue(0);
  const shakeEmail = useSharedValue(0);
  const shakeAge = useSharedValue(0);
  const shakeGender = useSharedValue(0);
  const shakeGoalTitle = useSharedValue(0);
  const shakeGoalDesc = useSharedValue(0);

  const triggerShake = (sv: { value: number }) => {
    sv.value = withSequence(
      withTiming(-10, { duration: 55 }),
      withTiming(10, { duration: 55 }),
      withTiming(-8, { duration: 55 }),
      withTiming(8, { duration: 55 }),
      withTiming(0, { duration: 55 })
    );
  };

  const firstShakeStyle = useAnimatedStyle(() => ({ transform: [{ translateX: shakeFirst.value }] }));
  const lastShakeStyle = useAnimatedStyle(() => ({ transform: [{ translateX: shakeLast.value }] }));
  const emailShakeStyle = useAnimatedStyle(() => ({ transform: [{ translateX: shakeEmail.value }] }));
  const ageShakeStyle = useAnimatedStyle(() => ({ transform: [{ translateX: shakeAge.value }] }));
  const genderShakeStyle = useAnimatedStyle(() => ({ transform: [{ translateX: shakeGender.value }] }));
  const goalTitleShakeStyle = useAnimatedStyle(() => ({ transform: [{ translateX: shakeGoalTitle.value }] }));
  const goalDescShakeStyle = useAnimatedStyle(() => ({ transform: [{ translateX: shakeGoalDesc.value }] }));

  useEffect(() => {
    if (me && !hydrated.current) {
      hydrated.current = true;
      const parts = String(me.name || "").trim().split(/\s+/).filter(Boolean);
      if (parts.length > 0) setFirstName(parts[0]);
      if (parts.length > 1) setLastName(parts.slice(1).join(" "));
      if (me.email) setEmail(me.email);
      if (me.age) setAge(String(me.age));
      if (me.gender) setGender(String(me.gender));
    }
  }, [me]);

  const emailLocked = Boolean(me?.email);

  const goStep = (next: StepNumber) => {
    setErrorMsg(null);
    setFocusedField(null);
    Keyboard.dismiss();
    setNavDir(next > step ? "forward" : "back");
    setStep(next);
  };

  const handleBack = () => {
    Haptics.selectionAsync();
    if (step > 1) {
      goStep((step - 1) as StepNumber);
    }
  };

  const handleStep1Continue = () => {
    Keyboard.dismiss();
    const res = validateSignUpStep1({ firstName, lastName, email, emailLocked });
    setStep1Err(res.errors);
    if (!res.valid) {
      setErrorMsg(res.message);
      Haptics.notificationAsync(Haptics.NotificationFeedbackType.Error);
      Vibration.vibrate(140);
      if (res.errors.firstName) triggerShake(shakeFirst);
      if (res.errors.lastName) triggerShake(shakeLast);
      if (res.errors.email) triggerShake(shakeEmail);
      return;
    }
    Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light);
    goStep(2);
  };

  const handleStep2Continue = async () => {
    Keyboard.dismiss();
    const res = validateSignUpStep2({ age, gender });
    setStep2Err(res.errors);
    if (!res.valid) {
      setErrorMsg(res.message);
      Haptics.notificationAsync(Haptics.NotificationFeedbackType.Error);
      Vibration.vibrate(140);
      if (res.errors.age) triggerShake(shakeAge);
      if (res.errors.gender) triggerShake(shakeGender);
      return;
    }

    setSaving(true);
    setErrorMsg(null);
    try {
      const fullName = `${firstName.trim()} ${lastName.trim()}`.trim();
      const emailClean = email.trim().toLowerCase();
      await customFetch("/api/users/me", {
        method: "PATCH",
        body: JSON.stringify({
          name: fullName,
          ...(emailLocked ? {} : { email: emailClean }),
          age: String(res.parsedAge),
          gender: gender.trim(),
        }),
      });
      Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success);
      goStep(3);
    } catch (e: any) {
      console.log("[SignUpWizard] Step 2 profile save failed:", e);
      Haptics.notificationAsync(Haptics.NotificationFeedbackType.Error);
      Vibration.vibrate(140);
      setErrorMsg(cleanError(e));
    } finally {
      setSaving(false);
    }
  };

  const finishWizardToHome = async () => {
    await AsyncStorage.setItem("@hadaf/profile_complete_v1", "true").catch(() => {});
    signupWizardState.setActive(false);
    await Promise.allSettled([
      queryClient.invalidateQueries({ queryKey: ["userMe"] }),
      queryClient.invalidateQueries({ queryKey: getListGoalsQueryKey() }),
    ]);
    router.replace("/(tabs)" as any);
  };

  const handleSkipGoal = async () => {
    Haptics.selectionAsync();
    setSaving(true);
    try {
      await finishWizardToHome();
    } finally {
      setSaving(false);
    }
  };

  const handleStep4Continue = () => {
    Keyboard.dismiss();
    const res = validateSignUpGoalStep4({ title: goalTitle, description: goalDescription });
    setStep4Err(res.errors);
    if (!res.valid) {
      setErrorMsg(res.message);
      Haptics.notificationAsync(Haptics.NotificationFeedbackType.Error);
      Vibration.vibrate(140);
      if (res.errors.title) triggerShake(shakeGoalTitle);
      if (res.errors.description) triggerShake(shakeGoalDesc);
      return;
    }
    Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light);
    goStep(5);
  };

  const handleSaveSignupGoal = async () => {
    Keyboard.dismiss();
    setSaving(true);
    setErrorMsg(null);

    try {
      // If Usage Access is already granted, immediately pick top 3 apps from top 5 most used apps!
      let autoBlockedApps: string[] = [];
      if (Platform.OS !== "web" && hasUsagePermission()) {
        try {
          const stats = await getDeviceUsageStats(7);
          autoBlockedApps = pickTop3FromTop5MostUsed(stats);
        } catch {}
      }

      const payload = {
        title: goalTitle.trim(),
        intent: goalDescription.trim(),
        type: "daily" as const,
        priority: "high" as const,
        startTime: goalStartTime,
        durationMinutes: Math.max(5, goalDurationMinutes),
        blockApps: true,
        blockedApps: autoBlockedApps,
      };

      let savedGoal: Goal | null = null;
      try {
        savedGoal = await customFetch<Goal>("/api/goals", {
          method: "POST",
          body: JSON.stringify(payload),
        });
      } catch (err: any) {
        console.warn("[SignUpWizard] Goal API save failed, preserving locally:", err?.message);
      }

      const nowIso = new Date().toISOString();
      const finalGoal: Goal = savedGoal?.id
        ? {
            ...savedGoal,
            blockApps: true,
            blockedApps: autoBlockedApps,
          }
        : {
            id: `local-${Date.now()}`,
            userId: "me",
            title: payload.title,
            intent: payload.intent,
            type: "daily",
            priority: "high",
            startTime: payload.startTime,
            durationMinutes: payload.durationMinutes,
            scheduledDate: null,
            status: "pending",
            blockApps: true,
            blockedApps: autoBlockedApps,
            createdAt: nowIso,
            updatedAt: nowIso,
          };

      // Persist to local goals backup + React Query cache so it appears immediately on Goals tab
      const existingRaw = await AsyncStorage.getItem(LOCAL_GOALS_CACHE_KEY).catch(() => null);
      const existingList: Goal[] = existingRaw ? JSON.parse(existingRaw) : [];
      const nextGoals = [
        finalGoal,
        ...(Array.isArray(existingList) ? existingList.filter((g) => g.id !== finalGoal.id) : []),
      ];
      await AsyncStorage.setItem(LOCAL_GOALS_CACHE_KEY, JSON.stringify(nextGoals)).catch(() => {});
      queryClient.setQueryData(getListGoalsQueryKey(), nextGoals);

      // Mark this first signup goal so Home immediately attaches top 3 from top 5 most used apps once screen-time permission is granted!
      if (autoBlockedApps.length === 0) {
        await AsyncStorage.setItem(SIGNUP_GOAL_NEEDS_TOP3_KEY, finalGoal.id).catch(() => {});
      } else {
        await AsyncStorage.removeItem(SIGNUP_GOAL_NEEDS_TOP3_KEY).catch(() => {});
      }

      void notifyGoalAdded(finalGoal, true);
      void syncGoalAutomation(nextGoals);

      Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success);
      setShowGoalAddedTick(true);

      setTimeout(async () => {
        setShowGoalAddedTick(false);
        await finishWizardToHome();
      }, 1750);
    } catch (e: any) {
      Haptics.notificationAsync(Haptics.NotificationFeedbackType.Error);
      setErrorMsg(cleanError(e));
    } finally {
      setSaving(false);
    }
  };

  const pageEntering = isWeb
    ? undefined
    : navDir === "forward"
      ? FadeInRight.duration(260)
      : FadeInLeft.duration(260);
  const pageExiting = isWeb
    ? undefined
    : navDir === "forward"
      ? FadeOutLeft.duration(180)
      : FadeOutRight.duration(180);

  const totalProgressSteps = step <= 3 ? 3 : 5;
  const activeBarPct = (step / totalProgressSteps) * 100;

  return (
    <KeyboardAvoidingView
      style={styles.root}
      behavior={Platform.OS === "ios" ? "padding" : "height"}
    >
      {/* Top Navigation + Progress Bar */}
      <View style={[styles.topHeader, { paddingTop: (isWeb ? 16 : insets.top) + 10 }]}>
        <View style={styles.topRow}>
          {step > 1 ? (
            <TouchableOpacity
              onPress={handleBack}
              hitSlop={12}
              style={styles.backBtn}
              activeOpacity={0.75}
            >
              <MaterialIcons name="arrow-back" size={20} color="#0B0D14" />
            </TouchableOpacity>
          ) : (
            <View style={styles.backBtnPlaceholder} />
          )}

          <View style={styles.stepPill}>
            <Text style={styles.stepPillText}>Step {step} of {totalProgressSteps}</Text>
          </View>

          {step === 3 ? (
            <TouchableOpacity onPress={handleSkipGoal} hitSlop={12} disabled={saving}>
              <Text style={styles.skipHeaderText}>Skip</Text>
            </TouchableOpacity>
          ) : (
            <View style={styles.backBtnPlaceholder} />
          )}
        </View>

        <View style={styles.progressTrack}>
          <View style={[styles.progressFill, { width: `${activeBarPct}%` }]} />
        </View>
      </View>

      <ScrollView
        contentContainerStyle={[
          styles.content,
          { paddingBottom: Math.max(36, insets.bottom + (isKeyboardVisible ? 96 : 32)) },
        ]}
        keyboardShouldPersistTaps="handled"
        showsVerticalScrollIndicator={false}
      >
        {/* ────────── STEP 1: FIRST NAME, LAST NAME, EMAIL ────────── */}
        {step === 1 && (
          <Animated.View key="step-1" entering={pageEntering} exiting={pageExiting} style={styles.stepWrap}>
            <View style={styles.stepHeading}>
              <Text style={styles.title}>Create your profile</Text>
              <Text style={styles.subtitle}>
                Tell us your name and email so we can personalize your Hadaf experience.
              </Text>
            </View>

            <View style={styles.formCard}>
              {/* First Name */}
              <Animated.View entering={isWeb ? undefined : FadeInRight.delay(60).duration(300)}>
                <Animated.View style={firstShakeStyle}>
                  <Text style={[styles.label, step1Err.firstName && styles.labelError]}>
                    FIRST NAME
                  </Text>
                  <TextInput
                    style={[
                      styles.input,
                      focusedField === "firstName" && styles.inputFocused,
                      step1Err.firstName && styles.inputError,
                    ]}
                    value={firstName}
                    onFocus={() => setFocusedField("firstName")}
                    onBlur={() => setFocusedField((f) => (f === "firstName" ? null : f))}
                    onChangeText={(v) => {
                      setFirstName(v);
                      if (step1Err.firstName) setStep1Err((e) => ({ ...e, firstName: false }));
                      setErrorMsg(null);
                    }}
                    placeholder="Enter first name"
                    placeholderTextColor="#9CA3AF"
                    autoCapitalize="words"
                    returnKeyType="next"
                    onSubmitEditing={() => lastNameRef.current?.focus()}
                  />
                </Animated.View>
              </Animated.View>

              {/* Last Name */}
              <Animated.View entering={isWeb ? undefined : FadeInRight.delay(140).duration(300)}>
                <Animated.View style={lastShakeStyle}>
                  <Text style={[styles.label, step1Err.lastName && styles.labelError]}>
                    LAST NAME
                  </Text>
                  <TextInput
                    ref={lastNameRef}
                    style={[
                      styles.input,
                      focusedField === "lastName" && styles.inputFocused,
                      step1Err.lastName && styles.inputError,
                    ]}
                    value={lastName}
                    onFocus={() => setFocusedField("lastName")}
                    onBlur={() => setFocusedField((f) => (f === "lastName" ? null : f))}
                    onChangeText={(v) => {
                      setLastName(v);
                      if (step1Err.lastName) setStep1Err((e) => ({ ...e, lastName: false }));
                      setErrorMsg(null);
                    }}
                    placeholder="Enter last name"
                    placeholderTextColor="#9CA3AF"
                    autoCapitalize="words"
                    returnKeyType={emailLocked ? "done" : "next"}
                    onSubmitEditing={() => {
                      if (!emailLocked) emailRef.current?.focus();
                      else handleStep1Continue();
                    }}
                  />
                </Animated.View>
              </Animated.View>

              {/* Email */}
              <Animated.View entering={isWeb ? undefined : FadeInRight.delay(220).duration(300)}>
                <Animated.View style={emailShakeStyle}>
                  <Text style={[styles.label, step1Err.email && styles.labelError]}>
                    EMAIL ADDRESS
                  </Text>
                  <TextInput
                    ref={emailRef}
                    style={[
                      styles.input,
                      emailLocked && styles.inputLocked,
                      focusedField === "email" && styles.inputFocused,
                      step1Err.email && styles.inputError,
                    ]}
                    value={email}
                    editable={!emailLocked}
                    onFocus={() => setFocusedField("email")}
                    onBlur={() => setFocusedField((f) => (f === "email" ? null : f))}
                    onChangeText={(v) => {
                      setEmail(v.toLowerCase());
                      if (step1Err.email) setStep1Err((e) => ({ ...e, email: false }));
                      setErrorMsg(null);
                    }}
                    placeholder="name@example.com"
                    placeholderTextColor="#9CA3AF"
                    keyboardType="email-address"
                    autoCapitalize="none"
                    autoCorrect={false}
                    returnKeyType="done"
                    onSubmitEditing={handleStep1Continue}
                  />
                </Animated.View>
              </Animated.View>

              {errorMsg ? <Text style={styles.errorText}>{errorMsg}</Text> : null}

              <TouchableOpacity
                style={styles.primaryBtn}
                activeOpacity={0.86}
                onPress={handleStep1Continue}
              >
                <Text style={styles.primaryBtnText}>Save &amp; Continue</Text>
                <MaterialIcons name="arrow-forward" size={18} color="#FFFFFF" />
              </TouchableOpacity>
            </View>

            <TouchableOpacity
              onPress={() => signOut()}
              hitSlop={10}
              style={{ alignSelf: "center", marginTop: 4 }}
            >
              <Text style={styles.signOutText}>Use a different account</Text>
            </TouchableOpacity>
          </Animated.View>
        )}

        {/* ────────── STEP 2: AGE (<= 100) & GENDER ────────── */}
        {step === 2 && (
          <Animated.View key="step-2" entering={pageEntering} exiting={pageExiting} style={styles.stepWrap}>
            <View style={styles.stepHeading}>
              <Text style={styles.title}>A little about you</Text>
              <Text style={styles.subtitle}>
                Help us tailor your focus benchmarks and profile details.
              </Text>
            </View>

            <View style={styles.formCard}>
              {/* Age */}
              <Animated.View entering={isWeb ? undefined : FadeInRight.delay(60).duration(300)}>
                <Animated.View style={ageShakeStyle}>
                  <View style={styles.labelRow}>
                    <Text style={[styles.label, step2Err.age && styles.labelError]}>AGE</Text>
                    <Text style={styles.labelHint}>Max 100</Text>
                  </View>
                  <TextInput
                    style={[
                      styles.input,
                      focusedField === "age" && styles.inputFocused,
                      step2Err.age && styles.inputError,
                    ]}
                    value={age}
                    onFocus={() => setFocusedField("age")}
                    onBlur={() => setFocusedField((f) => (f === "age" ? null : f))}
                    onChangeText={(v) => {
                      const digits = v.replace(/\D/g, "").slice(0, 3);
                      setAge(digits);
                      if (step2Err.age) setStep2Err((e) => ({ ...e, age: false }));
                      setErrorMsg(null);
                    }}
                    placeholder="Enter your age (1–100)"
                    placeholderTextColor="#9CA3AF"
                    keyboardType="number-pad"
                    maxLength={3}
                    returnKeyType="done"
                  />
                </Animated.View>
              </Animated.View>

              {/* Gender */}
              <Animated.View entering={isWeb ? undefined : FadeInRight.delay(140).duration(300)}>
                <Animated.View style={genderShakeStyle}>
                  <Text style={[styles.label, step2Err.gender && styles.labelError]}>
                    GENDER
                  </Text>
                  <View
                    style={[
                      styles.genderList,
                      step2Err.gender && styles.genderListError,
                    ]}
                  >
                    {GENDER_OPTIONS.map((opt) => {
                      const active = gender === opt.label;
                      return (
                        <TouchableOpacity
                          key={opt.label}
                          style={[styles.genderOption, active && styles.genderOptionActive]}
                          activeOpacity={0.82}
                          onPress={() => {
                            Haptics.selectionAsync();
                            setGender(opt.label);
                            if (step2Err.gender) setStep2Err((e) => ({ ...e, gender: false }));
                            setErrorMsg(null);
                          }}
                        >
                          <View style={[styles.genderIconTile, active && styles.genderIconTileActive]}>
                            <MaterialIcons
                              name={opt.icon}
                              size={19}
                              color={active ? "#FFFFFF" : "#0B0D14"}
                            />
                          </View>
                          <Text style={[styles.genderText, active && styles.genderTextActive]}>
                            {opt.label}
                          </Text>
                          <View style={[styles.radioOuter, active && styles.radioOuterActive]}>
                            {active ? <View style={styles.radioDot} /> : null}
                          </View>
                        </TouchableOpacity>
                      );
                    })}
                  </View>
                </Animated.View>
              </Animated.View>

              {errorMsg ? <Text style={styles.errorText}>{errorMsg}</Text> : null}

              <TouchableOpacity
                style={[styles.primaryBtn, saving && { opacity: 0.6 }]}
                activeOpacity={0.86}
                disabled={saving}
                onPress={handleStep2Continue}
              >
                {saving ? (
                  <ActivityIndicator color="#FFFFFF" />
                ) : (
                  <>
                    <Text style={styles.primaryBtnText}>Save &amp; Continue</Text>
                    <MaterialIcons name="arrow-forward" size={18} color="#FFFFFF" />
                  </>
                )}
              </TouchableOpacity>
            </View>
          </Animated.View>
        )}

        {/* ────────── STEP 3: QUICK-START DAILY GOAL PROMPT ────────── */}
        {step === 3 && (
          <Animated.View key="step-3" entering={pageEntering} exiting={pageExiting} style={styles.stepWrap}>
            <View style={styles.stepHeading}>
              <Text style={styles.title}>Quick-start a daily goal?</Text>
              <Text style={styles.subtitle}>
                Start strong by scheduling one daily goal right now. Hadaf will automatically lock your top distracting apps while it runs.
              </Text>
            </View>

            <View style={styles.formCard}>
              <View style={styles.quickStartFeatureCard}>
                <View style={styles.quickStartTile}>
                  <MaterialIcons name="flag" size={24} color="#0B0D14" />
                </View>
                <View style={{ flex: 1 }}>
                  <Text style={styles.quickStartTitle}>One daily goal</Text>
                  <Text style={styles.quickStartSub}>
                    Auto-blocks your top 3 most used apps once Screen Time permission is enabled
                  </Text>
                </View>
              </View>

              <View style={styles.splitBtnRow}>
                <TouchableOpacity
                  style={styles.primaryBtnFlex}
                  activeOpacity={0.86}
                  disabled={saving}
                  onPress={() => {
                    Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Medium);
                    goStep(4);
                  }}
                >
                  <MaterialIcons name="check-circle" size={19} color="#FFFFFF" />
                  <Text style={styles.primaryBtnText}>OK, let&apos;s add one</Text>
                </TouchableOpacity>

                <TouchableOpacity
                  style={styles.skipBtn}
                  activeOpacity={0.8}
                  disabled={saving}
                  onPress={handleSkipGoal}
                >
                  {saving ? (
                    <ActivityIndicator color="#0B0D14" size="small" />
                  ) : (
                    <Text style={styles.skipBtnText}>Skip</Text>
                  )}
                </TouchableOpacity>
              </View>
            </View>
          </Animated.View>
        )}

        {/* ────────── STEP 4: DAILY GOAL TITLE & DESCRIPTION ────────── */}
        {step === 4 && (
          <Animated.View key="step-4" entering={pageEntering} exiting={pageExiting} style={styles.stepWrap}>
            <View style={styles.stepHeading}>
              <Text style={styles.title}>Name your daily goal</Text>
              <Text style={styles.subtitle}>
                Keep it clear and specific so you know exactly what to lock in on every day.
              </Text>
            </View>

            <View style={styles.formCard}>
              <Animated.View entering={isWeb ? undefined : FadeInRight.delay(60).duration(300)}>
                <Animated.View style={goalTitleShakeStyle}>
                  <Text style={[styles.label, step4Err.title && styles.labelError]}>
                    GOAL TITLE
                  </Text>
                  <TextInput
                    style={[
                      styles.input,
                      focusedField === "goalTitle" && styles.inputFocused,
                      step4Err.title && styles.inputError,
                    ]}
                    value={goalTitle}
                    onFocus={() => setFocusedField("goalTitle")}
                    onBlur={() => setFocusedField((f) => (f === "goalTitle" ? null : f))}
                    onChangeText={(v) => {
                      setGoalTitle(v);
                      if (step4Err.title) setStep4Err((e) => ({ ...e, title: false }));
                      setErrorMsg(null);
                    }}
                    placeholder="e.g. Deep Study Session"
                    placeholderTextColor="#9CA3AF"
                    returnKeyType="next"
                    onSubmitEditing={() => descRef.current?.focus()}
                  />
                </Animated.View>
              </Animated.View>

              <Animated.View entering={isWeb ? undefined : FadeInRight.delay(140).duration(300)}>
                <Animated.View style={goalDescShakeStyle}>
                  <Text style={[styles.label, step4Err.description && styles.labelError]}>
                    DESCRIPTION
                  </Text>
                  <TextInput
                    ref={descRef}
                    style={[
                      styles.input,
                      styles.textArea,
                      focusedField === "goalDescription" && styles.inputFocused,
                      step4Err.description && styles.inputError,
                    ]}
                    value={goalDescription}
                    onFocus={() => setFocusedField("goalDescription")}
                    onBlur={() => setFocusedField((f) => (f === "goalDescription" ? null : f))}
                    onChangeText={(v) => {
                      setGoalDescription(v);
                      if (step4Err.description) setStep4Err((e) => ({ ...e, description: false }));
                      setErrorMsg(null);
                    }}
                    placeholder="What will you accomplish during this goal?"
                    placeholderTextColor="#9CA3AF"
                    multiline
                    numberOfLines={3}
                    textAlignVertical="top"
                  />
                </Animated.View>
              </Animated.View>

              {errorMsg ? <Text style={styles.errorText}>{errorMsg}</Text> : null}

              <TouchableOpacity
                style={styles.primaryBtn}
                activeOpacity={0.86}
                onPress={handleStep4Continue}
              >
                <Text style={styles.primaryBtnText}>Save &amp; Continue</Text>
                <MaterialIcons name="arrow-forward" size={18} color="#FFFFFF" />
              </TouchableOpacity>
            </View>
          </Animated.View>
        )}

        {/* ────────── STEP 5: START TIME & DURATION SCROLLERS ────────── */}
        {step === 5 && (
          <Animated.View key="step-5" entering={pageEntering} exiting={pageExiting} style={styles.stepWrap}>
            <View style={styles.stepHeading}>
              <Text style={styles.title}>Schedule your goal</Text>
              <Text style={styles.subtitle}>
                Pick your daily start time and how long you want distracting apps locked.
              </Text>
            </View>

            <View style={styles.formCard}>
              {/* Start Time Scroller */}
              <View style={styles.wheelSection}>
                <View style={styles.wheelHeaderRow}>
                  <Text style={styles.label}>START TIME</Text>
                  <View style={styles.valueBadge}>
                    <Text style={styles.valueBadgeText}>{goalStartTime}</Text>
                  </View>
                </View>
                <GoalTimeScroller value={goalStartTime} onChange={setGoalStartTime} />
              </View>

              {/* Duration Scroller */}
              <View style={styles.wheelSection}>
                <View style={styles.wheelHeaderRow}>
                  <Text style={styles.label}>DURATION</Text>
                  <View style={styles.valueBadge}>
                    <Text style={styles.valueBadgeText}>{fmtDurationBadge(goalDurationMinutes)}</Text>
                  </View>
                </View>
                <GoalDurationScroller
                  minutes={goalDurationMinutes}
                  onChange={setGoalDurationMinutes}
                />
              </View>

              {errorMsg ? <Text style={styles.errorText}>{errorMsg}</Text> : null}

              <TouchableOpacity
                style={[styles.primaryBtn, saving && { opacity: 0.6 }]}
                activeOpacity={0.86}
                disabled={saving}
                onPress={handleSaveSignupGoal}
              >
                {saving ? (
                  <ActivityIndicator color="#FFFFFF" />
                ) : (
                  <>
                    <MaterialIcons name="check" size={19} color="#FFFFFF" />
                    <Text style={styles.primaryBtnText}>Save &amp; Continue</Text>
                  </>
                )}
              </TouchableOpacity>
            </View>
          </Animated.View>
        )}
      </ScrollView>

      <KeyboardFloatingPreview
        label={
          focusedField === "firstName"
            ? "First Name"
            : focusedField === "lastName"
              ? "Last Name"
              : focusedField === "email"
                ? "Email Address"
                : focusedField === "age"
                  ? "Age"
                  : focusedField === "goalTitle"
                    ? "Goal Title"
                    : focusedField === "goalDescription"
                      ? "Description"
                      : null
        }
        value={
          focusedField === "firstName"
            ? firstName
            : focusedField === "lastName"
              ? lastName
              : focusedField === "email"
                ? email
                : focusedField === "age"
                  ? age
                  : focusedField === "goalTitle"
                    ? goalTitle
                    : goalDescription
        }
        placeholder="Type here..."
        actionLabel="Next"
        onSubmit={() => {
          if (focusedField === "firstName") lastNameRef.current?.focus();
          else if (focusedField === "lastName" && !emailLocked) emailRef.current?.focus();
          else if (focusedField === "email") handleStep1Continue();
          else if (focusedField === "goalTitle") descRef.current?.focus();
          else Keyboard.dismiss();
        }}
        insideKeyboardAvoiding
      />

      <DailyGoalAddedOverlay visible={showGoalAddedTick} title={goalTitle.trim() || "Daily Goal"} />
    </KeyboardAvoidingView>
  );
}

const styles = StyleSheet.create({
  root: {
    flex: 1,
    backgroundColor: "#FFFFFF",
  },
  topHeader: {
    paddingHorizontal: 20,
    paddingBottom: 12,
    gap: 12,
    backgroundColor: "#FFFFFF",
  },
  topRow: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
  },
  backBtn: {
    width: 40,
    height: 40,
    borderRadius: 14,
    backgroundColor: "#F4F4F5",
    alignItems: "center",
    justifyContent: "center",
  },
  backBtnPlaceholder: {
    width: 40,
    height: 40,
  },
  stepPill: {
    backgroundColor: "#FFFFFF",
    borderWidth: 1.2,
    borderColor: "#18181B",
    borderRadius: 10,
    paddingHorizontal: 12,
    paddingVertical: 5,
  },
  stepPillText: {
    fontSize: 12,
    fontFamily: "Inter_600SemiBold",
    color: "#0B0D14",
  },
  skipHeaderText: {
    fontSize: 14,
    fontFamily: "Inter_600SemiBold",
    color: "#71717A",
    paddingHorizontal: 4,
  },
  progressTrack: {
    height: 5,
    borderRadius: 3,
    backgroundColor: "#F4F4F5",
    overflow: "hidden",
  },
  progressFill: {
    height: "100%",
    borderRadius: 3,
    backgroundColor: "#0B0D14",
  },
  content: {
    paddingHorizontal: 20,
    paddingTop: 12,
  },
  stepWrap: {
    gap: 20,
  },
  stepHeading: {
    gap: 6,
    paddingHorizontal: 2,
  },
  title: {
    fontSize: 27,
    fontFamily: "Inter_700Bold",
    color: "#0B0D14",
    letterSpacing: -0.6,
  },
  subtitle: {
    fontSize: 14,
    fontFamily: "Inter_400Regular",
    color: "#71717A",
    lineHeight: 20,
  },
  formCard: {
    backgroundColor: "#F6F6F7",
    borderRadius: 24,
    padding: 18,
    gap: 16,
  },
  labelRow: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
  },
  label: {
    fontSize: 11,
    fontFamily: "Inter_700Bold",
    color: "#52525B",
    letterSpacing: 1.4,
    marginBottom: 8,
  },
  labelHint: {
    fontSize: 11,
    fontFamily: "Inter_600SemiBold",
    color: "#71717A",
    marginBottom: 8,
  },
  labelError: {
    color: "#EF4444",
  },
  input: {
    backgroundColor: "#FFFFFF",
    borderWidth: 1.4,
    borderColor: "#E4E4E7",
    borderRadius: 16,
    paddingHorizontal: 16,
    height: 54,
    fontSize: 15,
    fontFamily: "Inter_500Medium",
    color: "#0B0D14",
  },
  textArea: {
    height: 98,
    paddingTop: 14,
    paddingBottom: 14,
  },
  inputFocused: {
    borderColor: "#0B0D14",
    borderWidth: 1.8,
  },
  inputLocked: {
    backgroundColor: "#F4F4F5",
    color: "#71717A",
  },
  inputError: {
    borderColor: "#EF4444",
    borderWidth: 1.8,
    backgroundColor: "#FEF2F2",
  },
  errorText: {
    color: "#DC2626",
    fontSize: 13,
    fontFamily: "Inter_500Medium",
  },
  genderList: {
    gap: 10,
    borderRadius: 16,
  },
  genderListError: {
    borderWidth: 1.6,
    borderColor: "#EF4444",
    padding: 6,
    backgroundColor: "#FEF2F2",
  },
  genderOption: {
    flexDirection: "row",
    alignItems: "center",
    gap: 12,
    backgroundColor: "#FFFFFF",
    borderRadius: 16,
    padding: 13,
    borderWidth: 1.4,
    borderColor: "#E4E4E7",
  },
  genderOptionActive: {
    borderColor: "#0B0D14",
    borderWidth: 1.8,
  },
  genderIconTile: {
    width: 38,
    height: 38,
    borderRadius: 12,
    backgroundColor: "#F4F4F5",
    alignItems: "center",
    justifyContent: "center",
  },
  genderIconTileActive: {
    backgroundColor: "#0B0D14",
  },
  genderText: {
    flex: 1,
    fontSize: 15,
    fontFamily: "Inter_600SemiBold",
    color: "#0B0D14",
  },
  genderTextActive: {
    fontFamily: "Inter_700Bold",
  },
  radioOuter: {
    width: 22,
    height: 22,
    borderRadius: 11,
    borderWidth: 1.8,
    borderColor: "#D4D4D8",
    alignItems: "center",
    justifyContent: "center",
  },
  radioOuterActive: {
    borderColor: "#0B0D14",
  },
  radioDot: {
    width: 11,
    height: 11,
    borderRadius: 6,
    backgroundColor: "#0B0D14",
  },
  quickStartFeatureCard: {
    flexDirection: "row",
    alignItems: "center",
    gap: 14,
    backgroundColor: "#FFFFFF",
    borderRadius: 18,
    padding: 16,
  },
  quickStartTile: {
    width: 48,
    height: 48,
    borderRadius: 14,
    backgroundColor: "#F4F4F5",
    alignItems: "center",
    justifyContent: "center",
  },
  quickStartTitle: {
    fontSize: 16,
    fontFamily: "Inter_700Bold",
    color: "#0B0D14",
  },
  quickStartSub: {
    fontSize: 13,
    fontFamily: "Inter_400Regular",
    color: "#71717A",
    marginTop: 3,
    lineHeight: 18,
  },
  splitBtnRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 10,
    marginTop: 4,
  },
  primaryBtn: {
    height: 54,
    borderRadius: 18,
    backgroundColor: "#0B0D14",
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 8,
    marginTop: 4,
  },
  primaryBtnFlex: {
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
  skipBtn: {
    height: 54,
    paddingHorizontal: 22,
    borderRadius: 18,
    backgroundColor: "#FFFFFF",
    borderWidth: 1.2,
    borderColor: "#18181B",
    alignItems: "center",
    justifyContent: "center",
  },
  skipBtnText: {
    color: "#0B0D14",
    fontSize: 15,
    fontFamily: "Inter_600SemiBold",
  },
  signOutText: {
    color: "#71717A",
    fontSize: 13,
    fontFamily: "Inter_500Medium",
  },
  wheelSection: {
    gap: 8,
  },
  wheelHeaderRow: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
  },
  valueBadge: {
    backgroundColor: "#0B0D14",
    paddingHorizontal: 12,
    paddingVertical: 5,
    borderRadius: 999,
  },
  valueBadgeText: {
    color: "#FFFFFF",
    fontSize: 12,
    fontFamily: "Inter_700Bold",
  },
  drumContainer: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    borderRadius: 18,
    paddingHorizontal: 12,
    paddingVertical: 4,
    backgroundColor: "#FFFFFF",
    borderWidth: 1.2,
    borderColor: "#E4E4E7",
  },
  drumColon: {
    fontSize: 22,
    fontFamily: "Inter_700Bold",
    color: "#0B0D14",
    marginHorizontal: 4,
  },
  drumUnit: {
    fontSize: 13,
    fontFamily: "Inter_600SemiBold",
    color: "#71717A",
    marginLeft: 2,
  },
  tickBackdrop: {
    flex: 1,
    backgroundColor: "rgba(255,255,255,0.92)",
    alignItems: "center",
    justifyContent: "center",
    paddingHorizontal: 28,
  },
  tickCard: {
    width: "100%",
    maxWidth: 320,
    backgroundColor: "#FFFFFF",
    borderRadius: 28,
    paddingVertical: 32,
    paddingHorizontal: 24,
    alignItems: "center",
    borderWidth: 1.2,
    borderColor: "#E4E4E7",
    shadowColor: "#000000",
    shadowOffset: { width: 0, height: 12 },
    shadowOpacity: 0.12,
    shadowRadius: 24,
    elevation: 12,
  },
  tickIconArea: {
    width: 100,
    height: 100,
    alignItems: "center",
    justifyContent: "center",
  },
  tickPulseRing: {
    position: "absolute",
    width: 84,
    height: 84,
    borderRadius: 42,
    borderWidth: 3,
    borderColor: "#0B0D14",
  },
  tickCircle: {
    width: 78,
    height: 78,
    borderRadius: 39,
    backgroundColor: "#0B0D14",
    alignItems: "center",
    justifyContent: "center",
  },
  tickBadge: {
    marginTop: 14,
    backgroundColor: "#0B0D14",
    paddingHorizontal: 14,
    paddingVertical: 5,
    borderRadius: 999,
  },
  tickBadgeText: {
    color: "#FFFFFF",
    fontSize: 10,
    fontFamily: "Inter_700Bold",
    letterSpacing: 1.6,
  },
  tickTitle: {
    marginTop: 12,
    fontSize: 20,
    fontFamily: "Inter_700Bold",
    color: "#0B0D14",
    textAlign: "center",
  },
  tickSub: {
    marginTop: 6,
    fontSize: 13,
    fontFamily: "Inter_400Regular",
    color: "#71717A",
    textAlign: "center",
  },
});
