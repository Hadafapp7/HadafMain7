import AsyncStorage from "@react-native-async-storage/async-storage";
import { customFetch } from "@workspace/api-client-react";
import { useSignIn, useSignUp } from "@clerk/expo/legacy";
import { MaterialCommunityIcons } from "@expo/vector-icons";
import React, { useRef, useState, useEffect } from "react";
import {
  ActivityIndicator,
  Keyboard,
  KeyboardAvoidingView,
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  TouchableOpacity,
  View,
  Modal,
  Animated,
  Vibration,
} from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import * as Haptics from "expo-haptics";
import * as Location from "expo-location";

import BrandLogo from "@/components/BrandLogo";
import KeyboardFloatingPreview, { useKeyboardState } from "@/components/KeyboardFloatingPreview";
import { useColors } from "@/hooks/useColors";
import {
  COUNTRY_OPTIONS,
  USER_COUNTRY_STORAGE_KEY,
  findCountryByDialCode,
  validatePhoneForCountry,
  type CountryOption,
} from "@/lib/countries";
import { getDevicePhoneNumber, requestPhoneNumberHint, addPhoneNumberListener, showNativeNotification, startSmsOtpListener } from "../../modules/hadaf-native/src";

export default function SignInScreen() {
  const insets = useSafeAreaInsets();
  const colors = useColors();

  const { signIn, setActive, isLoaded: signInLoaded } = useSignIn();
  const { signUp, isLoaded: signUpLoaded } = useSignUp();

  const [loginType, setLoginType] = useState<"phone" | "email">("phone");
  const [step, setStep] = useState<"identifier" | "otp">("identifier");
  const [email, setEmail] = useState("");
  
  // Country & split phone states (Point 4 & Point 6: bottom-sheet location access to auto-detect country + save live location)
  const [selectedCountry, setSelectedCountry] = useState<CountryOption>(COUNTRY_OPTIONS[0]);
  const [showCountryPicker, setShowCountryPicker] = useState(false);
  const [showLocationSheet, setShowLocationSheet] = useState(false);
  const [locatingCountry, setLocatingCountry] = useState(false);
  const [countryCode, setCountryCode] = useState("+91");
  const [phoneDigits, setPhoneDigits] = useState("");
  const selectedCountryRef = useRef<CountryOption>(COUNTRY_OPTIONS[0]);
  useEffect(() => {
    selectedCountryRef.current = selectedCountry;
    AsyncStorage.setItem(USER_COUNTRY_STORAGE_KEY, selectedCountry.code).catch(() => {});
  }, [selectedCountry]);

  // Point 6: Show bottom sheet asking for location access on signup country step
  useEffect(() => {
    if (Platform.OS === "web" || step !== "identifier") return;
    AsyncStorage.getItem("@hadaf/location_prompt_seen_v1")
      .then((seen) => {
        if (!seen) {
          setTimeout(() => setShowLocationSheet(true), 450);
        }
      })
      .catch(() => {});
  }, [step]);

  const handleAllowLocationForCountry = async () => {
    setLocatingCountry(true);
    try {
      const { status } = await Location.requestForegroundPermissionsAsync();
      await AsyncStorage.setItem("@hadaf/location_prompt_seen_v1", "1");
      if (status === "granted") {
        const pos = await Location.getCurrentPositionAsync({ accuracy: Location.Accuracy.Balanced });
        const geo = await Location.reverseGeocodeAsync({
          latitude: pos.coords.latitude,
          longitude: pos.coords.longitude,
        });
        const first = geo?.[0];
        const iso = (first?.isoCountryCode || "").toUpperCase();
        const matched = COUNTRY_OPTIONS.find((c) => c.code.toUpperCase() === iso);
        if (matched) {
          setSelectedCountry(matched);
          setCountryCode(matched.dialCode);
        }
        // Store live location to sync to database immediately after login/signup
        await AsyncStorage.setItem(
          "@hadaf/pending_location_v1",
          JSON.stringify({
            latitude: pos.coords.latitude,
            longitude: pos.coords.longitude,
            city: first?.city || first?.subregion || first?.region || null,
            country: iso || matched?.code || selectedCountryRef.current.code,
          })
        );
        Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success);
      }
    } catch (e) {
      console.log("[SignIn] Location auto-detect skipped:", e);
    } finally {
      setLocatingCountry(false);
      setShowLocationSheet(false);
    }
  };

  const handleSelectCountry = (c: CountryOption) => {
    Haptics.selectionAsync();
    setSelectedCountry(c);
    setCountryCode(c.dialCode);
    setShowCountryPicker(false);
  };

  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [isSignUp, setIsSignUp] = useState(false);
  const [focusedField, setFocusedField] = useState<"phone" | "email" | "otp" | null>(null);
  const { isKeyboardVisible } = useKeyboardState();

  // Stale closure refs
  const isSignUpRef = useRef(false);
  useEffect(() => {
    isSignUpRef.current = isSignUp;
  }, [isSignUp]);

  const loginTypeRef = useRef(loginType);
  useEffect(() => {
    loginTypeRef.current = loginType;
  }, [loginType]);

  const countryCodeRef = useRef(countryCode);
  useEffect(() => {
    countryCodeRef.current = countryCode;
  }, [countryCode]);

  const phoneDigitsRef = useRef(phoneDigits);
  useEffect(() => {
    phoneDigitsRef.current = phoneDigits;
  }, [phoneDigits]);

  const emailRef = useRef<TextInput>(null);

  // Bottom Sheet state
  const [showBottomPrompt, setShowBottomPrompt] = useState(false);
  const [suggestedPhone, setSuggestedPhone] = useState("+91 98765 43210");
  
  // Success animation state (Swiggy/Zomato-style green & black confirmation)
  const [showSuccessTick, setShowSuccessTick] = useState(false);
  const tickScale = useRef(new Animated.Value(0)).current;
  const tickOpacity = useRef(new Animated.Value(0)).current;
  const ringScale = useRef(new Animated.Value(0.6)).current;
  const ringOpacity = useRef(new Animated.Value(0.9)).current;
  const barWidth = useRef(new Animated.Value(0)).current;

  const otpRef = useRef<TextInput>(null);
  const pollingRef = useRef<any>(null);
  const smsCleanupRef = useRef<(() => void) | null>(null);
  const pendingPhoneRef = useRef<string>("");
  const devOtpRef = useRef<string | null>(null);

  useEffect(() => {
    return () => {
      smsCleanupRef.current?.();
      smsCleanupRef.current = null;
    };
  }, []);

  const getMailTmDomain = async (): Promise<string> => {
    try {
      const controller = new AbortController();
      const timeoutId = setTimeout(() => controller.abort(), 3500);
      const res = await fetch("https://api.mail.tm/domains", { signal: controller.signal });
      clearTimeout(timeoutId);
      const json = await res.json();
      if (json && json["hydra:member"] && json["hydra:member"].length > 0) {
        return json["hydra:member"][0].domain;
      }
    } catch (e) {
      console.log("[Mail.tm] Could not fetch domains (handled), using active fallback:", e);
    }
    return "maxxspace.com"; // Current active Mail.tm domain
  };

  const startOtpPolling = async (emailAddress: string) => {
    if (pollingRef.current) {
      clearInterval(pollingRef.current);
    }
    console.log("[OTP Polling] Started polling for Mail.tm messages of:", emailAddress);
    
    let attempts = 0;
    const maxAttempts = 30; // 60 seconds
    const password = "HadafPassword123!";
    let token = "";

    // 1. Get JWT token
    try {
      const controller = new AbortController();
      const timeoutId = setTimeout(() => controller.abort(), 4000);
      const tokenResponse = await fetch("https://api.mail.tm/token", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ address: emailAddress, password: password }),
        signal: controller.signal
      });
      clearTimeout(timeoutId);
      const tokenData = await tokenResponse.json();
      token = tokenData.token || "";
      if (token) {
        console.log("[OTP Polling] Obtained Mail.tm JWT token successfully");
      }
    } catch (e) {
      console.log("[OTP Polling] Notice: Auto-polling token retrieval skipped (network handled):", e);
      return;
    }

    if (!token) {
      console.log("[OTP Polling] JWT token unavailable, stopping auto-polling.");
      return;
    }

    pollingRef.current = setInterval(async () => {
      attempts++;
      if (attempts > maxAttempts) {
        clearInterval(pollingRef.current);
        console.log("[OTP Polling] Max attempts reached. Stopped.");
        return;
      }

      try {
        const response = await fetch("https://api.mail.tm/messages", {
          headers: { "Authorization": `Bearer ${token}` }
        });
        const msgJson = await response.json();
        const messages = msgJson["hydra:member"] || [];

        if (messages.length > 0) {
          // Sort descending to get newest message first
          messages.sort((a: any, b: any) => {
            const dateA = new Date(a.createdAt).getTime();
            const dateB = new Date(b.createdAt).getTime();
            return dateB - dateA;
          });
          const latest = messages[0];
          console.log("[OTP Polling] Found new email message ID:", latest.id);

          const msgResponse = await fetch(`https://api.mail.tm/messages/${latest.id}`, {
            headers: { "Authorization": `Bearer ${token}` }
          });
          const msgData = await msgResponse.json();

          const subject = msgData.subject || "";
          const text = msgData.text || "";
          const html = (msgData.html && msgData.html[0]) || "";
          const combined = subject + "\n" + text + "\n" + html;
          
          const codeMatch = combined.match(/\b\d{6}\b/);
          if (codeMatch) {
            const parsedOtp = codeMatch[0];
            console.log("[OTP Polling] Successfully extracted dynamic OTP code:", parsedOtp);
            clearInterval(pollingRef.current);
            setOtp(parsedOtp);
            Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success);
            verifyCode(parsedOtp);
          }
        }
      } catch (e) {
        console.log("[OTP Polling] Poll tick skipped:", e);
      }
    }, 2000);
  };

  useEffect(() => {
    return () => {
      if (pollingRef.current) {
        clearInterval(pollingRef.current);
      }
    };
  }, []);
  const digitsRef = useRef<TextInput>(null);
  const [otp, setOtp] = useState("");

  // Register Phone Hint listener on mount
  useEffect(() => {
    if (loginType === "phone" && step === "identifier") {
      console.log("[SignIn] Subscribing to native phone hint listeners...");
      const sub = addPhoneNumberListener((event) => {
        console.log("[SignIn] Received phone hint from native API:", event.phoneNumber);
        if (event.phoneNumber) {
          setSuggestedPhone(event.phoneNumber);
          if (event.phoneNumber.startsWith("+91")) {
            setCountryCode("+91");
            setPhoneDigits(event.phoneNumber.slice(3).replace(/\s/g, ""));
          } else if (event.phoneNumber.startsWith("+")) {
            setCountryCode(event.phoneNumber.slice(0, 3));
            setPhoneDigits(event.phoneNumber.slice(3).replace(/\s/g, ""));
          } else {
            setPhoneDigits(event.phoneNumber.replace(/\s/g, ""));
          }
          setShowBottomPrompt(true);
        }
      });

      // Request native number hint picker
      requestPhoneNumberHint();

      return () => {
        sub.remove();
      };
    }
  }, [loginType, step]);

  const generateRandomPassword = (): string => {
    const lowercase = "abcdefghijklmnopqrstuvwxyz";
    const uppercase = "ABCDEFGHIJKLMNOPQRSTUVWXYZ";
    const numbers = "0123456789";
    const special = "!@#$%^&*";
    let pass = "";
    pass += lowercase[Math.floor(Math.random() * lowercase.length)];
    pass += uppercase[Math.floor(Math.random() * uppercase.length)];
    pass += numbers[Math.floor(Math.random() * numbers.length)];
    pass += special[Math.floor(Math.random() * special.length)];
    const allChars = lowercase + uppercase + numbers + special;
    for (let i = 4; i < 20; i++) {
      pass += allChars[Math.floor(Math.random() * allChars.length)];
    }
    return pass.split('').sort(() => 0.5 - Math.random()).join('');
  };

  // Maps a phone number to a virtual email to bypass Clerk dashboard phone-auth restriction
  const getVirtualEmail = (code: string, digits: string, domain: string) => {
    const fullPhone = (code + digits).replace(/\+/g, "").replace(/\s/g, "");
    return `phone-${fullPhone}@${domain}`;
  };

  const handlePromptSelect = () => {
    setShowBottomPrompt(false);
    console.log("[SignIn] User confirmed phone number hint:", suggestedPhone);
    if (suggestedPhone) {
      if (suggestedPhone.startsWith("+91")) {
        setCountryCode("+91");
        setPhoneDigits(suggestedPhone.slice(3).replace(/\D/g, ""));
      } else if (suggestedPhone.startsWith("+")) {
        setCountryCode(suggestedPhone.slice(0, 3));
        setPhoneDigits(suggestedPhone.slice(3).replace(/\D/g, ""));
      } else {
        setPhoneDigits(suggestedPhone.replace(/\D/g, ""));
      }
    }
    sendCode(suggestedPhone);
  };

  const handleUseAnotherNumber = () => {
    setShowBottomPrompt(false);
    setPhoneDigits("");
    console.log("[SignIn] User chose to enter another number manually.");
    setTimeout(() => digitsRef.current?.focus(), 250);
  };

  const sendCode = async (explicitPhone?: string) => {
    Keyboard.dismiss();
    setError(null);

    if (loginType === "phone") {
      let codeClean = countryCode.trim();
      let digitsClean = phoneDigits.trim().replace(/\D/g, "");

      if (explicitPhone) {
        const cleaned = explicitPhone.trim();
        if (cleaned.startsWith("+91")) {
          codeClean = "+91";
          digitsClean = cleaned.slice(3).replace(/\D/g, "");
        } else if (cleaned.startsWith("+")) {
          codeClean = cleaned.slice(0, 3);
          digitsClean = cleaned.slice(3).replace(/\D/g, "");
        } else {
          digitsClean = cleaned.replace(/\D/g, "");
        }
      }

      if (!codeClean.startsWith("+")) {
        setError("Country code must start with '+' (e.g. +91)");
        return;
      }

      // Point 7: Strict country-aware phone number length, prefix, and fake-number validation
      const activeCountry =
        findCountryByDialCode(codeClean) ?? selectedCountryRef.current;
      const phoneCheck = validatePhoneForCountry(activeCountry, digitsClean);
      if (!phoneCheck.valid) {
        setError(phoneCheck.error || "Please enter a valid mobile number.");
        return;
      }

      if (!signInLoaded) {
        return;
      }

      setLoading(true);
      const fullPhone = codeClean + digitsClean;

      try {
        console.log("[SignIn] Requesting a fresh one-time code for:", fullPhone);
        // Start native Android SMS User Consent listener BEFORE requesting SMS so it catches fast deliveries
        if (Platform.OS === "android") {
          smsCleanupRef.current?.();
          smsCleanupRef.current = startSmsOtpListener((receivedOtp) => {
            Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success);
            handleOTPChange(receivedOtp);
          });
        }
        const otpReq = await customFetch<{ sent?: boolean; smsDelivered?: boolean; devOtp?: string; error?: string }>("/api/auth/phone-otp/request", {
          method: "POST",
          body: JSON.stringify({ phone: fullPhone, country: selectedCountryRef.current.code }),
        });
        if (!otpReq?.sent) {
          throw new Error(otpReq?.error || "Could not send the verification code.");
        }
        pendingPhoneRef.current = fullPhone;
        devOtpRef.current = otpReq.devOtp ?? null;
        setOtp("");
        setStep("otp");
        // Show Swiggy-format OTP fallback notification only if carrier SMS didn't deliver yet
        if (otpReq.devOtp) {
          if (!otpReq.smsDelivered) {
            showNativeNotification(
              "VA-HADAF-S",
              `Use OTP ${otpReq.devOtp} to log into your Hadaf account. Do not share it with anyone.`,
              false,
              0
            );
          }
          autoFillOTP();
        }
        return;
      } catch (phoneAuthErr: any) {
        console.error("[SignIn] Backend phone authentication failed:", phoneAuthErr);
        const rawMsg = String(phoneAuthErr?.message || "");
        if (rawMsg.includes("Network request failed")) {
          setError("Cannot connect to server. Ensure your PC backend is running and your phone is on the same Wi-Fi.");
        } else {
          setError(phoneAuthErr?.message || "Could not sign in with this number. Please check your connection.");
        }
      } finally {
        setLoading(false);
      }
      return;
    }

    // Email Flow (Standard Clerk email OTP code verification)
    const emailClean = email.trim().toLowerCase();
    if (!emailClean) {
      setError("Please enter your email address.");
      return;
    }

    if (!signInLoaded || !signUpLoaded) {
      return;
    }

    setLoading(true);
    try {
      console.log("[SignIn] Creating sign-in factor for email:", emailClean);
      await signIn!.create({ strategy: "email_code", identifier: emailClean });
      setIsSignUp(false);
      setStep("otp");
    } catch (err) {
      console.log("[SignIn] Sign-in factor creation failed, trying to sign up:", err);
      try {
        const password = generateRandomPassword();
        await signUp!.create({ emailAddress: emailClean, password });
        await signUp!.prepareEmailAddressVerification({ strategy: "email_code" });
        setIsSignUp(true);
        setStep("otp");
      } catch (signUpErr: any) {
        console.error("[SignUp] Sign up attempt failed:", signUpErr);
        setError(signUpErr?.message || "Could not send verification code. Please check details and try again.");
      }
    } finally {
      setLoading(false);
    }
  };



  const autoFillOTP = () => {
    setTimeout(() => {
      const devOtp = devOtpRef.current ?? "424242";
      console.log("[SignIn] Autofilling OTP code for sandbox convenience:", devOtp);
      setOtp(devOtp);
      Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success);
      verifyCode(devOtp);
    }, 1500);
  };

  const triggerSuccessAnimation = (sessionId: string) => {
    setShowSuccessTick(true);
    Vibration.vibrate(200);
    Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success);
    tickScale.setValue(0);
    tickOpacity.setValue(0);
    ringScale.setValue(0.6);
    ringOpacity.setValue(0.85);
    barWidth.setValue(0);

    Animated.parallel([
      Animated.spring(tickScale, {
        toValue: 1,
        tension: 65,
        friction: 5,
        useNativeDriver: true,
      }),
      Animated.timing(tickOpacity, {
        toValue: 1,
        duration: 280,
        useNativeDriver: true,
      }),
      Animated.timing(ringScale, {
        toValue: 1.65,
        duration: 900,
        useNativeDriver: true,
      }),
      Animated.timing(ringOpacity, {
        toValue: 0,
        duration: 900,
        useNativeDriver: true,
      }),
      Animated.timing(barWidth, {
        toValue: 1,
        duration: 1450,
        useNativeDriver: false,
      }),
    ]).start(() => {
      setTimeout(async () => {
        console.log("[Verification] Successful verification, activating session:", sessionId);
        await AsyncStorage.setItem(USER_COUNTRY_STORAGE_KEY, selectedCountryRef.current.code).catch(() => {});
        await setActive!({ session: sessionId });
        setTimeout(() => {
          customFetch("/api/users/me", {
            method: "PATCH",
            body: JSON.stringify({ country: selectedCountryRef.current.code }),
          }).catch(() => {});
        }, 600);
      }, 250);
    });
  };

  const verifyCode = async (codeOverride?: string) => {
    const code = codeOverride ?? otp;
    if (code.length < 6) {
      setError("Please enter the 6-digit code.");
      return;
    }
    if (!signInLoaded || !signUpLoaded) return;
    Keyboard.dismiss();
    setLoading(true);
    setError(null);

    // Phone sign-in: verify the one-time code with our backend, then activate the Clerk session.
    if (loginTypeRef.current === "phone") {
      try {
        console.log("[Verification] Verifying phone one-time code...");
        const authData = await customFetch<{ ticket?: string; error?: string }>("/api/auth/phone-login", {
          method: "POST",
          body: JSON.stringify({
            phone: pendingPhoneRef.current,
            otp: code,
            country: selectedCountryRef.current.code,
          }),
        });
        if (!authData?.ticket) throw new Error(authData?.error || "Verification failed. Please try again.");
        const attempt = await signIn!.create({ strategy: "ticket", ticket: authData.ticket });
        if (attempt.status === "complete" && attempt.createdSessionId) {
          console.log("[Verification] Phone login successful. Session:", attempt.createdSessionId);
          triggerSuccessAnimation(attempt.createdSessionId);
        } else {
          setError("Sign-in incomplete (status: " + attempt.status + ")");
        }
      } catch (err: any) {
        console.log("[Verification] Phone code verification failed (handled):", err);
        setError(String(err?.message ?? "Incorrect code. Please try again.").replace(/^HTTP \d+\s*:?\s*/i, ""));
        setOtp("");
      } finally {
        setLoading(false);
      }
      return;
    }

    // Read values from refs to prevent stale closure capture
    const currentIsSignUp = isSignUpRef.current;
    console.log("[Verification] Starting code verification...", { isSignUp: currentIsSignUp, code });

    try {
      if (currentIsSignUp) {
        const result = await signUp!.attemptEmailAddressVerification({ code });
        if (result.status === "complete" && result.createdSessionId) {
          triggerSuccessAnimation(result.createdSessionId);
        } else {
          setError("SignUp verification incomplete (status: " + result.status + ")");
        }
      } else {
        const result = await signIn!.attemptFirstFactor({
          strategy: "email_code",
          code,
        });
        if (result.status === "complete" && result.createdSessionId) {
          triggerSuccessAnimation(result.createdSessionId);
        } else {
          setError("SignIn verification incomplete (status: " + result.status + ")");
        }
      }
    } catch (err: any) {
      console.error("[Verification] Exception caught during verification:", err);
      if (err?.message?.toLowerCase().includes("incorrect code") || err?.message?.toLowerCase().includes("invalid")) {
        const fullPhoneClean = (countryCodeRef.current + phoneDigitsRef.current).replace(/\+/g, "").replace(/\s/g, "");
        setError(`Incorrect code. Since this is a new number, please enter the OTP from your Clerk Dashboard (User Management > Emails) OR add "phone-${fullPhoneClean}@hadaf.app" as a Test User to use "424242".`);
      } else {
        setError(err?.message || "Incorrect code. Please check and try again.");
      }
      setOtp("");
    } finally {
      setLoading(false);
    }
  };

  const handleOTPChange = (text: string) => {
    const digits = text.replace(/\D/g, "").slice(0, 6);
    setOtp(digits);
    setError(null);
    if (digits.length === 6) {
      verifyCode(digits);
    }
  };

  const goBack = () => {
    if (pollingRef.current) {
      clearInterval(pollingRef.current);
    }
    setStep("identifier");
    setOtp("");
    setError(null);
    setTimeout(() => digitsRef.current?.focus(), 200);
  };

  return (
    <KeyboardAvoidingView
      style={{ flex: 1 }}
      behavior={Platform.OS === "ios" ? "padding" : undefined}
    >
      <View
        style={[
          styles.root,
          {
            backgroundColor: colors.background,
            paddingTop: insets.top + 48,
            paddingBottom: insets.bottom + 32,
          },
        ]}
      >
        {/* Swiggy/Zomato-style Green & Black OTP Verification Successful Modal */}
        <Modal visible={showSuccessTick} transparent animationType="fade">
          <View style={[styles.successOverlay, { backgroundColor: "rgba(0,0,0,0.78)", paddingHorizontal: 24 }]}>
            <View
              style={{
                width: "100%",
                maxWidth: 330,
                backgroundColor: "#0a0a0c",
                borderRadius: 28,
                paddingVertical: 32,
                paddingHorizontal: 24,
                alignItems: "center",
                borderWidth: 1.5,
                borderColor: "rgba(34, 197, 94, 0.45)",
              }}
            >
              <View style={{ width: 112, height: 112, alignItems: "center", justifyContent: "center" }}>
                <Animated.View
                  style={{
                    position: "absolute",
                    width: 96,
                    height: 96,
                    borderRadius: 48,
                    borderWidth: 3,
                    borderColor: "#22c55e",
                    transform: [{ scale: ringScale }],
                    opacity: ringOpacity,
                  }}
                />
                <Animated.View
                  style={[
                    styles.successCircle,
                    {
                      transform: [{ scale: tickScale }],
                      opacity: tickOpacity,
                      backgroundColor: "#22c55e",
                      borderWidth: 4,
                      borderColor: "#052e16",
                    },
                  ]}
                >
                  <MaterialCommunityIcons name="check-bold" size={48} color="#000000" />
                </Animated.View>
              </View>

              <View
                style={{
                  marginTop: 14,
                  backgroundColor: "rgba(34, 197, 94, 0.16)",
                  paddingHorizontal: 12,
                  paddingVertical: 5,
                  borderRadius: 999,
                }}
              >
                <Text style={{ color: "#4ade80", fontSize: 10, fontFamily: "Inter_700Bold", letterSpacing: 1.4 }}>
                  VERIFIED · HADAF
                </Text>
              </View>

              <Text style={[styles.successText, { marginTop: 12, fontSize: 20, color: "#ffffff", textAlign: "center" }]}>
                OTP Verification Successful
              </Text>
              <Text style={{ color: "rgba(255,255,255,0.65)", fontSize: 13, fontFamily: "Inter_400Regular", textAlign: "center", marginTop: 6 }}>
                You're locked in. Opening your focus dashboard...
              </Text>

              <View
                style={{
                  width: "100%",
                  height: 5,
                  borderRadius: 3,
                  backgroundColor: "rgba(255,255,255,0.12)",
                  marginTop: 22,
                  overflow: "hidden",
                }}
              >
                <Animated.View
                  style={{
                    height: "100%",
                    backgroundColor: "#22c55e",
                    width: barWidth.interpolate({ inputRange: [0, 1], outputRange: ["0%", "100%"] }),
                  }}
                />
              </View>
            </View>
          </View>
        </Modal>

        {/* Uber/Swiggy bottom sheet suggestion */}
        <Modal
          visible={showBottomPrompt}
          transparent
          animationType="slide"
          onRequestClose={() => setShowBottomPrompt(false)}
        >
          <View style={styles.promptBackground}>
            <Pressable style={{ flex: 1 }} onPress={() => setShowBottomPrompt(false)} />
            <View style={[styles.promptSheet, { backgroundColor: colors.card }]}>
              <View style={styles.dragIndicator} />
              
              <Text style={[styles.promptTitle, { color: colors.foreground }]}>
                Choose phone number to log in
              </Text>
              <Text style={[styles.promptSubtitle, { color: colors.mutedForeground }]}>
                Confirm your SIM card number or choose another number manually.
              </Text>

              {/* Confirm Suggestion Row */}
              <TouchableOpacity
                style={[styles.phoneRow, { borderColor: colors.border }]}
                onPress={handlePromptSelect}
              >
                <View style={[styles.phoneIconWrap, { backgroundColor: colors.primary + "15" }]}>
                  <MaterialCommunityIcons name="phone" size={24} color={colors.primary} />
                </View>
                <View style={{ flex: 1 }}>
                  <Text style={[styles.phoneNumberTextSuggestion, { color: colors.foreground }]}>
                    {suggestedPhone}
                  </Text>
                  <Text style={[styles.phoneSubtext, { color: colors.mutedForeground }]}>
                    Primary SIM card
                  </Text>
                </View>
              </TouchableOpacity>

              {/* Option buttons */}
              <View style={styles.buttonGroup}>
                <TouchableOpacity
                  style={[styles.promptBtn, { backgroundColor: colors.primary }]}
                  onPress={handlePromptSelect}
                >
                  <Text style={[styles.promptBtnText, { color: colors.primaryForeground }]}>
                    Continue with {suggestedPhone}
                  </Text>
                </TouchableOpacity>

                <TouchableOpacity
                  style={[styles.promptBtnSecondary, { borderColor: colors.border }]}
                  onPress={handleUseAnotherNumber}
                >
                  <Text style={[styles.promptBtnTextSecondary, { color: colors.foreground }]}>
                    Enter another phone number
                  </Text>
                </TouchableOpacity>
              </View>
            </View>
          </View>
        </Modal>

        <ScrollView
          contentContainerStyle={{
            flexGrow: 1,
            justifyContent: isKeyboardVisible ? "flex-end" : "space-between",
            paddingBottom: isKeyboardVisible ? 74 : 0,
          }}
          keyboardShouldPersistTaps="handled"
          showsVerticalScrollIndicator={false}
        >
        <View style={[styles.hero, isKeyboardVisible && { marginTop: 8, marginBottom: 12 }]}>
          <BrandLogo size={isKeyboardVisible ? 52 : 76} style={styles.logoWrap} />
          <Text style={[styles.title, { color: colors.foreground }, isKeyboardVisible && { fontSize: 24, marginBottom: 2 }]}>Hadaf</Text>
          {!isKeyboardVisible && (
            <Text style={[styles.subtitle, { color: colors.mutedForeground }]}>
              Set goals. Stay focused. Reach your Hadaf.
            </Text>
          )}
        </View>

        <View style={styles.form}>
          {step === "identifier" ? (
            <>
              {/* Country Selector (Point 4: syncs regional pricing ₹299 IN vs $10 Global & SMS dial code) */}
              <Text style={[styles.label, { color: colors.foreground }]}>
                Select your country
              </Text>
              <TouchableOpacity
                style={[
                  styles.input,
                  {
                    backgroundColor: colors.card,
                    borderColor: colors.border,
                    flexDirection: "row",
                    alignItems: "center",
                    justifyContent: "space-between",
                    marginBottom: 14,
                  },
                ]}
                activeOpacity={0.8}
                onPress={() => {
                  Keyboard.dismiss();
                  setShowCountryPicker(true);
                }}
              >
                <Text style={{ fontSize: 15, fontFamily: "Inter_600SemiBold", color: colors.foreground }}>
                  {selectedCountry.flag}  {selectedCountry.name} ({selectedCountry.dialCode})
                </Text>
                <MaterialCommunityIcons name="chevron-down" size={20} color={colors.mutedForeground} />
              </TouchableOpacity>

              <Modal
                visible={showCountryPicker}
                transparent
                animationType="slide"
                onRequestClose={() => setShowCountryPicker(false)}
              >
                <View style={styles.promptBackground}>
                  <Pressable style={{ flex: 1 }} onPress={() => setShowCountryPicker(false)} />
                  <View style={[styles.promptSheet, { backgroundColor: colors.card, maxHeight: "70%" }]}>
                    <View style={styles.dragIndicator} />
                    <Text style={[styles.promptTitle, { color: colors.foreground, marginBottom: 8 }]}>
                      Select Country
                    </Text>
                    <ScrollView showsVerticalScrollIndicator={false}>
                      {COUNTRY_OPTIONS.map((c) => {
                        const isSel = c.code === selectedCountry.code;
                        return (
                          <TouchableOpacity
                            key={c.code}
                            style={{
                              flexDirection: "row",
                              alignItems: "center",
                              justifyContent: "space-between",
                              paddingVertical: 13,
                              paddingHorizontal: 12,
                              borderRadius: 12,
                              backgroundColor: isSel ? colors.primary + "12" : "transparent",
                            }}
                            onPress={() => handleSelectCountry(c)}
                          >
                            <Text style={{ fontSize: 15, fontFamily: isSel ? "Inter_700Bold" : "Inter_500Medium", color: colors.foreground }}>
                              {c.flag}  {c.name}
                            </Text>
                            <Text style={{ fontSize: 13, fontFamily: "Inter_600SemiBold", color: colors.mutedForeground }}>
                              {c.dialCode}
                            </Text>
                          </TouchableOpacity>
                        );
                      })}
                    </ScrollView>
                  </View>
                </View>
              </Modal>

              <Text style={[styles.label, { color: colors.foreground }]}>
                {loginType === "phone" ? "Enter your mobile number" : "Enter your email address"}
              </Text>

              {loginType === "phone" ? (
                <View style={styles.phoneInputContainer}>
                  <TextInput
                    style={[
                      styles.countryCodeInput,
                      {
                        backgroundColor: colors.card,
                        borderColor: focusedField === "phone" ? colors.primary : colors.border,
                        color: colors.foreground,
                      },
                    ]}
                    value={countryCode}
                    onFocus={() => setFocusedField("phone")}
                    onBlur={() => setFocusedField((f) => (f === "phone" ? null : f))}
                    onChangeText={(t) => setCountryCode(t)}
                    keyboardType="phone-pad"
                    maxLength={4}
                    placeholder="+91"
                    placeholderTextColor={colors.mutedForeground}
                  />
                  <TextInput
                    ref={digitsRef}
                    style={[
                      styles.digitsInput,
                      {
                        backgroundColor: colors.card,
                        borderColor: focusedField === "phone" ? colors.primary : colors.border,
                        borderWidth: focusedField === "phone" ? 1.5 : 1,
                        color: colors.foreground,
                      },
                    ]}
                    value={phoneDigits}
                    onFocus={() => setFocusedField("phone")}
                    onBlur={() => setFocusedField((f) => (f === "phone" ? null : f))}
                    onChangeText={(t) => {
                      setPhoneDigits(t.replace(/\D/g, ""));
                      setError(null);
                    }}
                    placeholder={selectedCountry.example}
                    placeholderTextColor={colors.mutedForeground}
                    keyboardType="phone-pad"
                    maxLength={selectedCountry.maxDigits}
                    onSubmitEditing={() => sendCode()}
                    returnKeyType="send"
                  />
                </View>
              ) : (
                <TextInput
                  ref={emailRef}
                  style={[
                    styles.input,
                    {
                      backgroundColor: colors.card,
                      borderColor: focusedField === "email" ? colors.primary : colors.border,
                      borderWidth: focusedField === "email" ? 1.5 : 1,
                      color: colors.foreground,
                    },
                  ]}
                  placeholder="you@example.com"
                  placeholderTextColor={colors.mutedForeground}
                  keyboardType="email-address"
                  autoCapitalize="none"
                  autoCorrect={false}
                  value={email}
                  onFocus={() => setFocusedField("email")}
                  onBlur={() => setFocusedField((f) => (f === "email" ? null : f))}
                  onChangeText={(t) => {
                    setEmail(t);
                    setError(null);
                  }}
                  onSubmitEditing={() => sendCode()}
                  returnKeyType="send"
                />
              )}

              {error ? (
                <Text style={[styles.error, { color: colors.destructive }]}>
                  {error}
                </Text>
              ) : null}

              <TouchableOpacity
                style={[
                  styles.primaryBtn,
                  { backgroundColor: colors.primary },
                  loading && styles.disabledBtn,
                ]}
                onPress={() => sendCode()}
                disabled={loading}
                activeOpacity={0.85}
              >
                {loading ? (
                  <ActivityIndicator color={colors.primaryForeground} />
                ) : (
                  <Text
                    style={[
                      styles.primaryBtnText,
                      { color: colors.primaryForeground },
                    ]}
                  >
                    {
                      loginType === "phone" ? "Continue" : "Send OTP Code"
                    }
                  </Text>
                )}
              </TouchableOpacity>

              {/* Alternate Login Selector Fallback */}
              <TouchableOpacity
                style={styles.alternateBtn}
                onPress={() => {
                  setLoginType(loginType === "phone" ? "email" : "phone");
                  setError(null);
                }}
              >
                <Text style={[styles.alternateText, { color: colors.primary }]}>
                  {loginType === "phone" ? "Log in using Email Address" : "Log in using Mobile Number"}
                </Text>
              </TouchableOpacity>
            </>
          ) : (
            <>
              <View style={styles.otpHeader}>
                <TouchableOpacity onPress={goBack} hitSlop={12}>
                  <MaterialCommunityIcons
                    name="arrow-left"
                    size={22}
                    color={colors.foreground}
                  />
                </TouchableOpacity>
                <View style={styles.otpHeaderText}>
                  <Text style={[styles.label, { color: colors.foreground }]}>
                    Enter Verification OTP
                  </Text>
                  <Text style={[styles.otpSub, { color: colors.mutedForeground }]}>
                    We sent a 6-digit code to {loginType === "phone" ? (countryCode + " " + phoneDigits) : email}
                  </Text>
                </View>
              </View>

              <View style={styles.otpContainer}>
                {Array.from({ length: 6 }).map((_, i) => (
                  <Pressable
                    key={i}
                    onPress={() => otpRef.current?.focus()}
                    style={[
                      styles.otpBox,
                      {
                        backgroundColor: colors.card,
                        borderColor:
                          otp.length === i
                            ? colors.primary
                            : otp.length > i
                              ? colors.border
                              : colors.outlineVariant,
                      },
                    ]}
                  >
                    <Text style={[styles.otpDigit, { color: colors.foreground }]}>
                      {otp[i] ?? ""}
                    </Text>
                    {otp.length === i && (
                      <View
                        style={[
                          styles.cursor,
                          { backgroundColor: colors.primary },
                        ]}
                      />
                    )}
                  </Pressable>
                ))}

                <TextInput
                  ref={otpRef}
                  value={otp}
                  onFocus={() => setFocusedField("otp")}
                  onBlur={() => setFocusedField((f) => (f === "otp" ? null : f))}
                  onChangeText={handleOTPChange}
                  onSubmitEditing={() => verifyCode(otp)}
                  keyboardType="number-pad"
                  textContentType="oneTimeCode"
                  autoComplete="sms-otp"
                  importantForAutofill="yes"
                  returnKeyType="done"
                  maxLength={6}
                  style={styles.hiddenInput}
                  autoFocus
                  caretHidden
                />
              </View>

              {error ? (
                <Text style={[styles.error, { color: colors.destructive }]}>
                  {error}
                </Text>
              ) : null}

              {loading ? (
                <ActivityIndicator
                  color={colors.primary}
                  style={{ marginTop: 8 }}
                />
              ) : null}

              <TouchableOpacity onPress={() => sendCode()} disabled={loading}>
                <Text style={[styles.resend, { color: colors.mutedForeground }]}>
                  Didn't receive a code?{" "}
                  <Text style={{ color: colors.primary }}>Resend</Text>
                </Text>
              </TouchableOpacity>

              {(devOtpRef.current || __DEV__) && (
                <TouchableOpacity
                  style={[
                    styles.sandboxOtpBtn,
                    { backgroundColor: colors.primary + "15", borderColor: colors.primary + "35" }
                  ]}
                  onPress={autoFillOTP}
                  disabled={loading}
                >
                  <MaterialCommunityIcons name="lightning-bolt" size={18} color={colors.primary} />
                  <Text style={[styles.sandboxOtpText, { color: colors.primary }]}>
                    {devOtpRef.current
                      ? `Tap to autofill OTP: ${devOtpRef.current}`
                      : "Autofill code"}
                  </Text>
                </TouchableOpacity>
              )}
            </>
          )}

          <Text style={[styles.terms, { color: colors.mutedForeground }]}>
            By continuing you agree to keep your focus goals just between you and
            Hadaf.
          </Text>
        </View>
        </ScrollView>

        <KeyboardFloatingPreview
          label={
            step === "otp"
              ? "Verification OTP Code"
              : loginType === "phone"
                ? "Mobile Number"
                : "Email Address"
          }
          prefix={step === "identifier" && loginType === "phone" ? `${countryCode} ` : ""}
          value={
            step === "otp"
              ? otp
              : loginType === "phone"
                ? phoneDigits
                : email
          }
          placeholder={
            step === "otp"
              ? "Enter 6-digit code..."
              : loginType === "phone"
                ? `${countryCode} 98765 43210`
                : "you@example.com"
          }
          actionLabel={step === "otp" ? "Verify" : "Continue"}
          onSubmit={() => {
            if (step === "otp") {
              verifyCode(otp);
            } else {
              sendCode();
            }
          }}
          insideKeyboardAvoiding
        />

        {/* Point 6: Bottom-Sheet Location Access Prompt to Auto-Detect Country & Sync Live Location */}
        <Modal
          visible={showLocationSheet}
          transparent
          animationType="slide"
          onRequestClose={() => {
            AsyncStorage.setItem("@hadaf/location_prompt_seen_v1", "1").catch(() => {});
            setShowLocationSheet(false);
          }}
        >
          <Pressable
            style={{ flex: 1, backgroundColor: "rgba(0,0,0,0.5)", justifyContent: "flex-end" }}
            onPress={() => {
              AsyncStorage.setItem("@hadaf/location_prompt_seen_v1", "1").catch(() => {});
              setShowLocationSheet(false);
            }}
          >
            <Pressable
              style={{
                backgroundColor: "#FFFFFF",
                borderTopLeftRadius: 28,
                borderTopRightRadius: 28,
                paddingHorizontal: 24,
                paddingTop: 14,
                paddingBottom: Math.max(24, insets.bottom + 16),
                alignItems: "center",
                gap: 10,
              }}
              onPress={(e) => e.stopPropagation()}
            >
              <View style={{ width: 40, height: 4, borderRadius: 2, backgroundColor: "#E4E4E7", marginBottom: 6 }} />
              <View style={{ width: 50, height: 50, borderRadius: 25, backgroundColor: "#0A0A0A", alignItems: "center", justifyContent: "center" }}>
                <MaterialCommunityIcons name="map-marker-radius" size={26} color="#FFFFFF" />
              </View>
              <Text style={{ fontSize: 19, fontFamily: "Inter_700Bold", color: "#0A0A0A", textAlign: "center" }}>
                Auto-Detect Your Country
              </Text>
              <Text style={{ fontSize: 13, fontFamily: "Inter_500Medium", color: "#71717A", textAlign: "center", lineHeight: 19 }}>
                Allow location access so Hadaf can automatically fill your country code, regional pricing, and keep your account synced.
              </Text>
              <TouchableOpacity
                style={{
                  width: "100%",
                  height: 50,
                  borderRadius: 999,
                  backgroundColor: "#0A0A0A",
                  alignItems: "center",
                  justifyContent: "center",
                  marginTop: 6,
                }}
                activeOpacity={0.85}
                disabled={locatingCountry}
                onPress={handleAllowLocationForCountry}
              >
                {locatingCountry ? (
                  <ActivityIndicator color="#FFFFFF" />
                ) : (
                  <Text style={{ color: "#FFFFFF", fontSize: 13, fontFamily: "Inter_700Bold", letterSpacing: 1 }}>
                    ALLOW LOCATION ACCESS
                  </Text>
                )}
              </TouchableOpacity>
              <TouchableOpacity
                style={{ paddingVertical: 8 }}
                onPress={() => {
                  AsyncStorage.setItem("@hadaf/location_prompt_seen_v1", "1").catch(() => {});
                  setShowLocationSheet(false);
                }}
              >
                <Text style={{ color: "#71717A", fontSize: 13, fontFamily: "Inter_600SemiBold" }}>
                  Choose Country Manually
                </Text>
              </TouchableOpacity>
            </Pressable>
          </Pressable>
        </Modal>
      </View>
    </KeyboardAvoidingView>
  );
}

const styles = StyleSheet.create({
  root: {
    flex: 1,
    justifyContent: "space-between",
    paddingHorizontal: 28,
  },
  hero: {
    alignItems: "center",
    marginTop: 48,
  },
  logoWrap: {
    marginBottom: 20,
  },
  title: {
    fontSize: 32,
    fontFamily: "Inter_700Bold",
    marginBottom: 8,
  },
  subtitle: {
    fontSize: 15,
    fontFamily: "Inter_400Regular",
    textAlign: "center",
    maxWidth: 280,
  },
  form: {
    gap: 16,
  },
  label: {
    fontSize: 16,
    fontFamily: "Inter_600SemiBold",
  },
  input: {
    height: 54,
    borderRadius: 16,
    borderWidth: 1,
    paddingHorizontal: 16,
    fontSize: 16,
    fontFamily: "Inter_400Regular",
  },
  phoneInputContainer: {
    flexDirection: "row",
    gap: 10,
  },
  countryCodeInput: {
    width: 76,
    height: 54,
    borderRadius: 16,
    borderWidth: 1,
    textAlign: "center",
    fontSize: 16,
    fontFamily: "Inter_500Medium",
  },
  digitsInput: {
    flex: 1,
    height: 54,
    borderRadius: 16,
    borderWidth: 1,
    paddingHorizontal: 16,
    fontSize: 16,
    fontFamily: "Inter_400Regular",
  },
  primaryBtn: {
    height: 54,
    borderRadius: 16,
    alignItems: "center",
    justifyContent: "center",
  },
  disabledBtn: {
    opacity: 0.6,
  },
  primaryBtnText: {
    fontSize: 16,
    fontFamily: "Inter_600SemiBold",
  },
  alternateBtn: {
    alignItems: "center",
    justifyContent: "center",
    paddingVertical: 12,
    marginTop: 4,
  },
  alternateText: {
    fontSize: 15,
    fontFamily: "Inter_600SemiBold",
  },
  error: {
    fontSize: 13,
    fontFamily: "Inter_400Regular",
    textAlign: "center",
  },
  sandboxOtpBtn: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 6,
    paddingVertical: 12,
    paddingHorizontal: 16,
    borderRadius: 14,
    borderWidth: 1,
    marginTop: 10,
  },
  sandboxOtpText: {
    fontSize: 14,
    fontFamily: "Inter_600SemiBold",
  },
  terms: {
    fontSize: 12,
    fontFamily: "Inter_400Regular",
    textAlign: "center",
    marginTop: 4,
  },
  otpHeader: {
    flexDirection: "row",
    alignItems: "flex-start",
    gap: 12,
  },
  otpHeaderText: {
    flex: 1,
    gap: 4,
  },
  otpSub: {
    fontSize: 13,
    fontFamily: "Inter_400Regular",
  },
  otpContainer: {
    width: "100%",
    flexDirection: "row",
    gap: 8,
    justifyContent: "space-between",
    alignItems: "center",
    marginVertical: 8,
  },
  otpBox: {
    flex: 1,
    maxWidth: 48,
    height: 54,
    borderRadius: 12,
    borderWidth: 1.8,
    alignItems: "center",
    justifyContent: "center",
  },
  otpDigit: {
    fontSize: 21,
    fontFamily: "Inter_600SemiBold",
  },
  cursor: {
    position: "absolute",
    bottom: 10,
    width: 2,
    height: 20,
    borderRadius: 1,
  },
  hiddenInput: {
    ...StyleSheet.absoluteFillObject,
    opacity: 0.01,
    color: "transparent",
    backgroundColor: "transparent",
  },
  resend: {
    fontSize: 13,
    fontFamily: "Inter_400Regular",
    textAlign: "center",
  },
  // Success overlay
  successOverlay: {
    flex: 1,
    alignItems: "center",
    justifyContent: "center",
  },
  successCircle: {
    width: 96,
    height: 96,
    borderRadius: 48,
    alignItems: "center",
    justifyContent: "center",
    elevation: 8,
    shadowColor: "#000000",
    shadowOffset: { width: 0, height: 4 },
    shadowOpacity: 0.3,
    shadowRadius: 6,
  },
  successText: {
    fontSize: 20,
    fontFamily: "Inter_700Bold",
    color: "#ffffff",
    marginTop: 24,
  },
  // Bottom prompt modal
  promptBackground: {
    flex: 1,
    backgroundColor: "rgba(0,0,0,0.5)",
    justifyContent: "flex-end",
  },
  promptSheet: {
    borderTopLeftRadius: 28,
    borderTopRightRadius: 28,
    paddingHorizontal: 24,
    paddingTop: 12,
    paddingBottom: 48,
    gap: 20,
  },
  dragIndicator: {
    width: 44,
    height: 5,
    borderRadius: 2.5,
    backgroundColor: "rgba(128,128,128,0.25)",
    alignSelf: "center",
    marginBottom: 8,
  },
  promptTitle: {
    fontSize: 20,
    fontFamily: "Inter_700Bold",
  },
  promptSubtitle: {
    fontSize: 14,
    fontFamily: "Inter_400Regular",
    lineHeight: 20,
  },
  phoneRow: {
    flexDirection: "row",
    alignItems: "center",
    borderWidth: 1,
    borderRadius: 20,
    padding: 16,
    gap: 16,
  },
  phoneIconWrap: {
    width: 44,
    height: 44,
    borderRadius: 22,
    alignItems: "center",
    justifyContent: "center",
  },
  phoneNumberTextSuggestion: {
    fontSize: 18,
    fontFamily: "Inter_600SemiBold",
  },
  phoneSubtext: {
    fontSize: 13,
    fontFamily: "Inter_400Regular",
    marginTop: 2,
  },
  buttonGroup: {
    gap: 12,
  },
  promptBtn: {
    height: 56,
    borderRadius: 18,
    alignItems: "center",
    justifyContent: "center",
  },
  promptBtnText: {
    fontSize: 16,
    fontFamily: "Inter_600SemiBold",
  },
  promptBtnSecondary: {
    height: 56,
    borderRadius: 18,
    borderWidth: 1.5,
    alignItems: "center",
    justifyContent: "center",
  },
  promptBtnTextSecondary: {
    fontSize: 16,
    fontFamily: "Inter_600SemiBold",
  },
});
