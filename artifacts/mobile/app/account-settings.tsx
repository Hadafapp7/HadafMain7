import { useQuery } from "@tanstack/react-query";
import { router } from "expo-router";
import { MaterialIcons } from "@expo/vector-icons";
import React, { useState, useEffect, useRef } from "react";
import {
  ActivityIndicator,
  Keyboard,
  KeyboardAvoidingView,
  Platform,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  TouchableOpacity,
  View,
  Modal,
  Pressable,
  Animated,
} from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import * as Haptics from "expo-haptics";

import { customFetch } from "@workspace/api-client-react";
import { HadafInlineLoader } from "@/components/AppLoadingScreen";
import KeyboardFloatingPreview from "@/components/KeyboardFloatingPreview";
import UserAvatar from "@/components/UserAvatar";
import { useSubscription } from "@/hooks/useSubscription";

const isWeb = Platform.OS === "web";

function FormField({
  label,
  value,
  onChangeText,
  keyboardType = "default",
  editable = true,
  onPress,
  onFocus,
  onBlur,
  focused = false,
}: {
  label: string;
  value: string;
  onChangeText?: (v: string) => void;
  keyboardType?: "default" | "email-address" | "phone-pad" | "numeric";
  editable?: boolean;
  onPress?: () => void;
  onFocus?: () => void;
  onBlur?: () => void;
  focused?: boolean;
}) {
  if (onPress) {
    return (
      <View style={styles.fieldWrap}>
        <Text style={styles.fieldLabel}>{label}</Text>
        <TouchableOpacity style={styles.fieldInput} onPress={onPress} activeOpacity={0.75}>
          <Text style={styles.fieldText}>{value || "Select"}</Text>
        </TouchableOpacity>
      </View>
    );
  }
  return (
    <View style={styles.fieldWrap}>
      <Text style={[styles.fieldLabel, focused && { color: "#000" }]}>{label}</Text>
      <TextInput
        style={[
          styles.fieldInput,
          focused && { borderColor: "#000", borderWidth: 1.5 },
          !editable && { opacity: 0.65, backgroundColor: "#f3f3f3" },
        ]}
        value={value}
        onFocus={onFocus}
        onBlur={onBlur}
        onChangeText={onChangeText}
        keyboardType={keyboardType}
        editable={editable}
        returnKeyType="done"
        placeholderTextColor="#aaa"
      />
    </View>
  );
}

const maskPhoneNumber = (phoneStr: string) => {
  if (!phoneStr) return "";
  const clean = phoneStr.replace(/[\s-]/g, "");
  if (clean.startsWith("+91") && clean.length === 13) {
    return `+91-${clean.substring(3, 4)}XXXXXXXX${clean.substring(11)}`;
  }
  if (clean.length > 6) {
    const firstPart = clean.substring(0, 3);
    const lastPart = clean.substring(clean.length - 2);
    const maskedLength = clean.length - 5;
    const mask = "X".repeat(maskedLength);
    return `${firstPart}-${mask}${lastPart}`;
  }
  return clean;
};

export default function AccountSettingsScreen() {
  const insets = useSafeAreaInsets();
  const topPad = isWeb ? 0 : insets.top;
  const sub = useSubscription();

  const { data: userProfile, isLoading, refetch } = useQuery({
    queryKey: ["userMe"],
    queryFn: () => customFetch<any>("/api/users/me"),
  });

  const [name, setName] = useState("");
  const [email, setEmail] = useState("");
  const [phone, setPhone] = useState("");
  const [gender, setGender] = useState("");
  const [age, setAge] = useState("");
  const [focusedField, setFocusedField] = useState<"name" | "email" | "age" | null>(null);
  const [isSaving, setIsSaving] = useState(false);

  // Custom picker modal
  const [showGenderModal, setShowGenderModal] = useState(false);

  // Custom Toast state
  const [toast, setToast] = useState<{ message: string; type: "success" | "error" | "warning" } | null>(null);

  const showToast = (message: string, type: "success" | "error" | "warning") => {
    setToast({ message, type });
    Haptics.notificationAsync(
      type === "success"
        ? Haptics.NotificationFeedbackType.Success
        : type === "error"
          ? Haptics.NotificationFeedbackType.Error
          : Haptics.NotificationFeedbackType.Warning
    );
    setTimeout(() => {
      setToast(null);
    }, 3000);
  };

  useEffect(() => {
    if (userProfile) {
      setName(userProfile.name || "");
      setEmail(userProfile.email || "");
      setPhone(userProfile.phone || "");
      setGender(userProfile.gender || "");
      setAge(userProfile.age || "");
    }
  }, [userProfile]);

  const handleSave = async () => {
    setIsSaving(true);
    Keyboard.dismiss();

    // Loading delay to let the user see the verification check animation
    await new Promise((resolve) => setTimeout(resolve, 800));

    // 1. Email format check
    const emailClean = email.trim();
    if (emailClean) {
      const emailRegex = /^[a-z0-9._%+-]+@[a-z0-9.-]+\.[a-z]{2,}$/;
      if (!emailRegex.test(emailClean)) {
        setIsSaving(false);
        showToast("Email must contain lowercase letters only.", "error");
        return;
      }
    }

    // 2. Phone format check
    const phoneClean = phone.trim();
    if (phoneClean) {
      if (!phoneClean.startsWith("+")) {
        setIsSaving(false);
        showToast("Phone number must start with '+' and country code.", "error");
        return;
      }
      
      const digitsOnly = phoneClean.replace(/\D/g, "");
      
      // India specific check (exactly 10 digits after +91)
      if (phoneClean.startsWith("+91")) {
        if (digitsOnly.length !== 12) {
          setIsSaving(false);
          showToast("Indian phone number must have exactly 10 digits.", "error");
          return;
        }
      } else {
        // Global length check (7 to 14 digits after country code)
        if (digitsOnly.length < 9 || digitsOnly.length > 15) {
          setIsSaving(false);
          showToast("Invalid phone number length.", "error");
          return;
        }
      }
    }

    try {
      await customFetch("/api/users/me", {
        method: "PATCH",
        body: JSON.stringify({
          name: name.trim() || null,
          email: emailClean || null,
          phone: phoneClean || null,
          gender: gender || null,
          age: age.trim() || null,
        }),
      });
      showToast("Profile details updated successfully!", "success");
      refetch();
    } catch (err: any) {
      console.log("[Account] Save profile error:", err);
      const errMsg = err?.data?.error || err?.message || "Could not save profile details. Try again.";
      showToast(errMsg, "error");
    } finally {
      setIsSaving(false);
    }
  };

  return (
    <View style={styles.root}>
      {/* Floating Custom Toast Banner */}
      {toast && (
        <View
          style={[
            styles.toastContainer,
            {
              backgroundColor:
                toast.type === "success"
                  ? "#22c55e"
                  : toast.type === "error"
                    ? "#ef4444"
                    : "#f59e0b",
            },
          ]}
        >
          <MaterialIcons
            name={
              toast.type === "success"
                ? "check-circle"
                : toast.type === "error"
                  ? "error"
                  : "warning"
            }
            size={20}
            color="#fff"
          />
          <Text style={styles.toastText}>{toast.message}</Text>
        </View>
      )}

      {/* Top App Bar */}
      <View style={[styles.topBar, { paddingTop: topPad + 12 }]}>
        <TouchableOpacity onPress={() => router.back()} hitSlop={12} style={styles.backBtn}>
          <MaterialIcons name="arrow-back" size={22} color="#000" />
        </TouchableOpacity>
        <Text style={styles.topBarTitle}>ACCOUNT</Text>
      </View>

      <KeyboardAvoidingView style={{ flex: 1 }} behavior={Platform.OS === "ios" ? "padding" : "height"}>
        <ScrollView
          style={styles.scroll}
          contentContainerStyle={[styles.content, { paddingTop: topPad + 72, paddingBottom: 48 }]}
          showsVerticalScrollIndicator={false}
          keyboardShouldPersistTaps="handled"
        >
          {/* Avatar */}
          <View style={styles.avatarSection}>
            <UserAvatar gender={gender} isPro={sub.isPro} size={84} />
            <Text style={styles.avatarHintText}>
              {gender ? `${gender} Profile Logo` : "Neutral Profile Logo"}
            </Text>
          </View>

          {isLoading ? (
            <HadafInlineLoader message="Loading account details..." light />
          ) : (
            <>
              {/* Form */}
              <View style={styles.form}>
                <FormField
                  label="NAME"
                  value={name}
                  onChangeText={setName}
                  focused={focusedField === "name"}
                  onFocus={() => setFocusedField("name")}
                  onBlur={() => setFocusedField((f) => (f === "name" ? null : f))}
                />
                <FormField
                  label="EMAIL"
                  value={email}
                  onChangeText={setEmail}
                  keyboardType="email-address"
                  focused={focusedField === "email"}
                  onFocus={() => setFocusedField("email")}
                  onBlur={() => setFocusedField((f) => (f === "email" ? null : f))}
                />
                <FormField label="PHONE NUMBER" value={maskPhoneNumber(phone)} editable={false} />
                <FormField label="GENDER" value={gender} onPress={() => setShowGenderModal(true)} />
                <FormField
                  label="AGE"
                  value={age}
                  onChangeText={setAge}
                  keyboardType="numeric"
                  focused={focusedField === "age"}
                  onFocus={() => setFocusedField("age")}
                  onBlur={() => setFocusedField((f) => (f === "age" ? null : f))}
                />
              </View>

              {/* Save */}
              <View>
                <TouchableOpacity
                  style={[styles.saveBtn, isSaving && { opacity: 0.7 }]}
                  onPress={handleSave}
                  disabled={isSaving}
                  activeOpacity={0.85}
                >
                  {isSaving ? (
                    <ActivityIndicator color="#fff" size="small" />
                  ) : (
                    <Text style={styles.saveBtnText}>SAVE CHANGES</Text>
                  )}
                </TouchableOpacity>
              </View>
            </>
          )}
        </ScrollView>

        <KeyboardFloatingPreview
          label={
            focusedField === "name"
              ? "Full Name"
              : focusedField === "email"
                ? "Email Address"
                : focusedField === "age"
                  ? "Age"
                  : null
          }
          value={
            focusedField === "name"
              ? name
              : focusedField === "email"
                ? email
                : age
          }
          placeholder="Type here..."
          actionLabel="Done"
          insideKeyboardAvoiding
        />
      </KeyboardAvoidingView>

      {/* Gender Picker Bottom Sheet Modal (Pure B&W Reference Style) */}
      <Modal
        visible={showGenderModal}
        transparent
        animationType="slide"
        statusBarTranslucent
        onRequestClose={() => setShowGenderModal(false)}
      >
        <View style={styles.modalBg}>
          <Pressable style={{ flex: 1 }} onPress={() => setShowGenderModal(false)} />
          <View style={[styles.sheetContent, { paddingBottom: Math.max(22, insets.bottom + 14) }]}>
            <View style={styles.sheetDragBar} />

            <View style={styles.sheetModuleCard}>
              <View style={styles.sheetModuleRow}>
                <View style={styles.sheetSquareTile}>
                  <MaterialIcons name="person-outline" size={21} color="#0B0D14" />
                </View>
                <View style={{ flex: 1 }}>
                  <Text style={styles.sheetTitle}>Select gender</Text>
                  <Text style={styles.sheetSub}>Used for your profile details</Text>
                </View>
                {gender ? (
                  <View style={styles.sheetOutlinePill}>
                    <Text style={styles.sheetOutlinePillText}>{gender}</Text>
                  </View>
                ) : null}
              </View>
            </View>

            <View style={styles.sheetModuleCard}>
              {["Male", "Female", "Prefer not to say"].map((g, idx, arr) => {
                const isSel = gender === g;
                return (
                  <TouchableOpacity
                    key={g}
                    style={[
                      styles.sheetOption,
                      isSel && { backgroundColor: "#FFFFFF" },
                      idx < arr.length - 1 && !isSel && { borderBottomWidth: 1, borderBottomColor: "#E9E9EC" },
                    ]}
                    onPress={() => {
                      setGender(g);
                      setShowGenderModal(false);
                      Haptics.selectionAsync();
                    }}
                  >
                    <Text style={[styles.sheetOptionText, isSel && { fontFamily: "Inter_700Bold" }]}>
                      {g}
                    </Text>
                    {isSel ? (
                      <View style={styles.sheetCheckBadge}>
                        <MaterialIcons name="check" size={14} color="#FFFFFF" />
                      </View>
                    ) : null}
                  </TouchableOpacity>
                );
              })}
            </View>

            <View style={styles.sheetActionRow}>
              <TouchableOpacity
                style={styles.sheetPrimaryBtn}
                activeOpacity={0.86}
                onPress={() => setShowGenderModal(false)}
              >
                <Text style={styles.sheetPrimaryBtnText}>Done</Text>
              </TouchableOpacity>
              <TouchableOpacity
                style={styles.sheetSecondarySquareBtn}
                activeOpacity={0.8}
                onPress={() => setShowGenderModal(false)}
              >
                <MaterialIcons name="close" size={20} color="#0B0D14" />
              </TouchableOpacity>
            </View>
          </View>
        </View>
      </Modal>
    </View>
  );
}

const styles = StyleSheet.create({
  root:   { flex: 1, backgroundColor: "#f9f9f9" },
  scroll: { flex: 1 },
  content:{ paddingHorizontal: 24, gap: 24 },

  topBar: {
    position: "absolute", top: 0, left: 0, right: 0, zIndex: 20,
    flexDirection: "row", alignItems: "center", gap: 14,
    paddingHorizontal: 20, paddingBottom: 14,
    backgroundColor: "#f3f3f3",
  },
  backBtn:     { width: 32, height: 32, alignItems: "center", justifyContent: "center" },
  topBarTitle: { fontSize: 20, fontFamily: "Inter_700Bold", letterSpacing: -0.5, color: "#000" },

  avatarSection: { alignItems: "center", gap: 12 },
  avatarWrap:    { position: "relative" },
  avatarCircle: {
    width: 110, height: 110, borderRadius: 55,
    backgroundColor: "#1e1e2a",
    alignItems: "center", justifyContent: "center",
  },
  editBadge: {
    position: "absolute", bottom: 0, right: 0,
    width: 34, height: 34, borderRadius: 17,
    backgroundColor: "#000",
    alignItems: "center", justifyContent: "center",
    borderWidth: 3, borderColor: "#f9f9f9",
  },
  avatarHintText: {
    fontSize: 11,
    fontFamily: "Inter_600SemiBold",
    color: "#71717a",
    marginTop: 10,
    letterSpacing: 0.6,
  },

  form: { gap: 16 },
  fieldWrap: { gap: 6 },
  fieldLabel: {
    fontSize: 10, fontFamily: "Inter_700Bold",
    color: "#888", letterSpacing: 1.5,
  },
  fieldInput: {
    backgroundColor: "#fff",
    borderRadius: 14,
    paddingHorizontal: 16,
    paddingVertical: 14,
    fontSize: 15,
    fontFamily: "Inter_400Regular",
    color: "#000",
    borderWidth: 1, borderColor: "#eee",
  },
  fieldText: {
    fontSize: 15, fontFamily: "Inter_400Regular", color: "#000",
  },

  saveBtn: {
    backgroundColor: "#000",
    borderRadius: 16,
    paddingVertical: 16,
    alignItems: "center",
    justifyContent: "center",
    marginTop: 8,
  },
  saveBtnText: {
    fontSize: 13, fontFamily: "Inter_700Bold",
    color: "#fff", letterSpacing: 1.5,
  },

  // Custom Toast styles
  toastContainer: {
    position: "absolute",
    top: 50,
    left: 20,
    right: 20,
    zIndex: 100,
    flexDirection: "row",
    alignItems: "center",
    paddingHorizontal: 16,
    paddingVertical: 14,
    borderRadius: 14,
    gap: 10,
    shadowColor: "#000",
    shadowOffset: { width: 0, height: 4 },
    shadowOpacity: 0.12,
    shadowRadius: 6,
    elevation: 4,
  },
  toastText: {
    color: "#fff",
    fontSize: 14,
    fontFamily: "Inter_600SemiBold",
    flex: 1,
  },

  // Bottom sheet modal styles (Pure B&W Reference Design System)
  modalBg: {
    flex: 1,
    backgroundColor: "rgba(0, 0, 0, 0.42)",
    justifyContent: "flex-end",
  },
  sheetContent: {
    backgroundColor: "#FFFFFF",
    borderTopLeftRadius: 32,
    borderTopRightRadius: 32,
    paddingHorizontal: 18,
    paddingTop: 12,
    paddingBottom: 28,
    gap: 12,
    shadowColor: "#000000",
    shadowOffset: { width: 0, height: -10 },
    shadowOpacity: 0.14,
    shadowRadius: 24,
    elevation: 18,
  },
  sheetDragBar: {
    width: 38,
    height: 4,
    borderRadius: 2,
    backgroundColor: "#E4E4E7",
    alignSelf: "center",
    marginBottom: 4,
  },
  sheetModuleCard: {
    backgroundColor: "#F6F6F7",
    borderRadius: 20,
    padding: 14,
  },
  sheetModuleRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 12,
  },
  sheetSquareTile: {
    width: 44,
    height: 44,
    borderRadius: 14,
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
  sheetSub: {
    fontSize: 12.5,
    fontFamily: "Inter_400Regular",
    color: "#71717A",
    marginTop: 2,
  },
  sheetOutlinePill: {
    backgroundColor: "#FFFFFF",
    borderWidth: 1.2,
    borderColor: "#18181B",
    borderRadius: 10,
    paddingHorizontal: 10,
    paddingVertical: 5,
  },
  sheetOutlinePillText: {
    fontSize: 12,
    fontFamily: "Inter_600SemiBold",
    color: "#0B0D14",
  },
  sheetOption: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    paddingVertical: 14,
    paddingHorizontal: 12,
    borderRadius: 12,
  },
  sheetOptionText: {
    fontSize: 15,
    fontFamily: "Inter_500Medium",
    color: "#0B0D14",
  },
  sheetCheckBadge: {
    width: 24,
    height: 24,
    borderRadius: 12,
    backgroundColor: "#0B0D14",
    alignItems: "center",
    justifyContent: "center",
  },
  sheetActionRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 10,
    marginTop: 2,
  },
  sheetPrimaryBtn: {
    flex: 1,
    height: 54,
    borderRadius: 18,
    backgroundColor: "#0B0D14",
    alignItems: "center",
    justifyContent: "center",
  },
  sheetPrimaryBtnText: {
    fontSize: 15,
    fontFamily: "Inter_600SemiBold",
    color: "#FFFFFF",
  },
  sheetSecondarySquareBtn: {
    width: 54,
    height: 54,
    borderRadius: 18,
    backgroundColor: "#F4F4F5",
    alignItems: "center",
    justifyContent: "center",
  },
});
