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

import AppLoadingScreen from "@/components/AppLoadingScreen";
import BrandLogo from "@/components/BrandLogo";
import KeyboardFloatingPreview, { useKeyboardState } from "@/components/KeyboardFloatingPreview";
import VerificationSuccessOverlay from "@/components/VerificationSuccessOverlay";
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
  
  // Success animation state (OTP verification overlay -> Hadaf infinite loader -> Sign-up / Dashboard)
  const [showSuccessTick, setShowSuccessTick] = useState(false);
  const [showHadafLoader, setShowHadafLoader] = useState(false);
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

    // 1. Play pure B&W OTP Verification ID & Face Scan overlay (~2.6s)
    // 2. Transition seamlessly to Hadaf Infinite Loop Loader while activating session & redirecting to Sign-Up / Dashboard
    setTimeout(async () => {
      setShowSuccessTick(false);
      setShowHadafLoader(true);
      console.log("[Verification] Successful verification, activating session:", sessionId);
      await AsyncStorage.setItem(USER_COUNTRY_STORAGE_KEY, selectedCountryRef.current.code).catch(() => {});
      await setActive!({ session: sessionId });
      setTimeout(() => {
        customFetch("/api/users/me", {
          method: "PATCH",
          body: JSON.stringify({ country: selectedCountryRef.current.code }),
        }).catch(() => {});
      }, 600);
    }, 2600);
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
        {/* Pure Black & White ID Card & Face Scan Overlay on Frosted White Blur */}
        <VerificationSuccessOverlay
          visible={showSuccessTick}
          badge={isSignUp ? "SIGN UP VERIFIED · HADAF" : "OTP VERIFIED · HADAF"}
          title={isSignUp ? "Account Verified" : "OTP Verification Successful"}
          subtitle="Preparing your Hadaf experience..."
          speed={2.1}
        />

        {/* Seamless Hadaf Infinite Loop Loader right after OTP verification while routing */}
        <Modal visible={showHadafLoader} transparent={false} animationType="fade" statusBarTranslucent>
          <AppLoadingScreen message="SETTING UP HADAF" />
        </Modal>

        {/* SIM Phone Number Hint Bottom Sheet (Pure B&W Reference Style) */}
        <Modal
          visible={showBottomPrompt}
          transparent
          animationType="slide"
          statusBarTranslucent
          onRequestClose={() => setShowBottomPrompt(false)}
        >
          <View style={styles.promptBackground}>
            <Pressable style={{ flex: 1 }} onPress={() => setShowBottomPrompt(false)} />
            <View style={[styles.promptSheet, { paddingBottom: Math.max(22, insets.bottom + 14) }]}>
              <View style={styles.dragIndicator} />

              {/* Module 1: Header Summary */}
              <View style={styles.bwModuleCard}>
                <View style={styles.bwModuleRow}>
                  <View style={styles.bwSquareTile}>
                    <MaterialCommunityIcons name="sim" size={22} color="#0B0D14" />
                  </View>
                  <View style={{ flex: 1 }}>
                    <Text style={styles.bwTitle}>Sign in with SIM</Text>
                    <Text style={styles.bwSubtitle}>Detected on this device</Text>
                  </View>
                  <View style={styles.bwOutlinePill}>
                    <Text style={styles.bwOutlinePillText}>SIM 1</Text>
                  </View>
                </View>
              </View>

              {/* Module 2: Detected Phone Number */}
              <TouchableOpacity
                style={styles.bwModuleCard}
                activeOpacity={0.82}
                onPress={handlePromptSelect}
              >
                <View style={styles.bwModuleRow}>
                  <View style={styles.bwSquareTile}>
                    <MaterialCommunityIcons name="phone" size={20} color="#0B0D14" />
                  </View>
                  <View style={{ flex: 1 }}>
                    <Text style={styles.bwTitle}>{suggestedPhone}</Text>
                    <Text style={styles.bwSubtitle}>Primary mobile number</Text>
                  </View>
                  <MaterialCommunityIcons name="chevron-right" size={20} color="#71717A" />
                </View>
              </TouchableOpacity>

              {/* Split Bottom Action Row */}
              <View style={styles.bwActionRow}>
                <TouchableOpacity
                  style={styles.bwPrimaryBtn}
                  activeOpacity={0.86}
                  onPress={handlePromptSelect}
                >
                  <MaterialCommunityIcons name="check-circle-outline" size={19} color="#FFFFFF" />
                  <Text style={styles.bwPrimaryBtnText}>Continue with number</Text>
                </TouchableOpacity>

                <TouchableOpacity
                  style={styles.bwSecondarySquareBtn}
                  activeOpacity={0.8}
                  onPress={handleUseAnotherNumber}
                >
                  <MaterialCommunityIcons name="dialpad" size={20} color="#0B0D14" />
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
                statusBarTranslucent
                onRequestClose={() => setShowCountryPicker(false)}
              >
                <View style={styles.promptBackground}>
                  <Pressable style={{ flex: 1 }} onPress={() => setShowCountryPicker(false)} />
                  <View style={[styles.promptSheet, { maxHeight: "74%", paddingBottom: Math.max(22, insets.bottom + 14) }]}>
                    <View style={styles.dragIndicator} />
                    <View style={styles.bwModuleCard}>
                      <View style={styles.bwModuleRow}>
                        <View style={styles.bwSquareTile}>
                          <MaterialCommunityIcons name="earth" size={21} color="#0B0D14" />
                        </View>
                        <View style={{ flex: 1 }}>
                          <Text style={styles.bwTitle}>Select country</Text>
                          <Text style={styles.bwSubtitle}>Dial code &amp; regional pricing</Text>
                        </View>
                        <View style={styles.bwOutlinePill}>
                          <Text style={styles.bwOutlinePillText}>{selectedCountry.dialCode}</Text>
                        </View>
                      </View>
                    </View>
                    <View style={[styles.bwModuleCard, { flexShrink: 1, paddingVertical: 8 }]}>
                      <ScrollView showsVerticalScrollIndicator={false}>
                        {COUNTRY_OPTIONS.map((c, idx) => {
                          const isSel = c.code === selectedCountry.code;
                          return (
                            <TouchableOpacity
                              key={c.code}
                              style={{
                                flexDirection: "row",
                                alignItems: "center",
                                justifyContent: "space-between",
                                paddingVertical: 12,
                                paddingHorizontal: 10,
                                borderRadius: 12,
                                backgroundColor: isSel ? "#FFFFFF" : "transparent",
                                borderBottomWidth: idx < COUNTRY_OPTIONS.length - 1 && !isSel ? 1 : 0,
                                borderBottomColor: "#E9E9EC",
                              }}
                              onPress={() => handleSelectCountry(c)}
                            >
                              <Text style={{ fontSize: 14.5, fontFamily: isSel ? "Inter_700Bold" : "Inter_500Medium", color: "#0B0D14" }}>
                                {c.flag}  {c.name}
                              </Text>
                              <View style={isSel ? styles.bwOutlinePill : undefined}>
                                <Text style={{ fontSize: 12.5, fontFamily: "Inter_600SemiBold", color: isSel ? "#0B0D14" : "#71717A" }}>
                                  {c.dialCode}
                                </Text>
                              </View>
                            </TouchableOpacity>
                          );
                        })}
                      </ScrollView>
                    </View>
                    <View style={styles.bwActionRow}>
                      <TouchableOpacity
                        style={styles.bwPrimaryBtn}
                        activeOpacity={0.86}
                        onPress={() => setShowCountryPicker(false)}
                      >
                        <Text style={styles.bwPrimaryBtnText}>Done</Text>
                      </TouchableOpacity>
                    </View>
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

        {/* Location Access Bottom Sheet (Pure B&W Reference Style) */}
        <Modal
          visible={showLocationSheet}
          transparent
          animationType="slide"
          statusBarTranslucent
          onRequestClose={() => {
            AsyncStorage.setItem("@hadaf/location_prompt_seen_v1", "1").catch(() => {});
            setShowLocationSheet(false);
          }}
        >
          <Pressable
            style={styles.promptBackground}
            onPress={() => {
              AsyncStorage.setItem("@hadaf/location_prompt_seen_v1", "1").catch(() => {});
              setShowLocationSheet(false);
            }}
          >
            <Pressable
              style={[styles.promptSheet, { paddingBottom: Math.max(22, insets.bottom + 14) }]}
              onPress={(e) => e.stopPropagation()}
            >
              <View style={styles.dragIndicator} />

              {/* Module 1: Header Summary */}
              <View style={styles.bwModuleCard}>
                <View style={styles.bwModuleRow}>
                  <View style={styles.bwSquareTile}>
                    <MaterialCommunityIcons name="map-marker-radius" size={22} color="#0B0D14" />
                  </View>
                  <View style={{ flex: 1 }}>
                    <Text style={styles.bwTitle}>Auto-detect country</Text>
                    <Text style={styles.bwSubtitle}>Fills dial code &amp; regional pricing</Text>
                  </View>
                  <View style={styles.bwOutlinePill}>
                    <Text style={styles.bwOutlinePillText}>GPS</Text>
                  </View>
                </View>
              </View>

              {/* Module 2: Context Card */}
              <View style={styles.bwModuleCard}>
                <View style={styles.bwModuleRow}>
                  <View style={styles.bwSquareTile}>
                    <MaterialCommunityIcons name="shield-check-outline" size={20} color="#0B0D14" />
                  </View>
                  <View style={{ flex: 1 }}>
                    <Text style={styles.bwRowTitle}>Location sync</Text>
                    <Text style={styles.bwSubtitle}>
                      Used only for country detection and account sync.
                    </Text>
                  </View>
                </View>
              </View>

              {/* Split Bottom CTA Row */}
              <View style={styles.bwActionRow}>
                <TouchableOpacity
                  style={styles.bwPrimaryBtn}
                  activeOpacity={0.86}
                  disabled={locatingCountry}
                  onPress={handleAllowLocationForCountry}
                >
                  {locatingCountry ? (
                    <ActivityIndicator color="#FFFFFF" />
                  ) : (
                    <>
                      <MaterialCommunityIcons name="crosshairs-gps" size={19} color="#FFFFFF" />
                      <Text style={styles.bwPrimaryBtnText}>Allow location</Text>
                    </>
                  )}
                </TouchableOpacity>

                <TouchableOpacity
                  style={styles.bwSecondarySquareBtn}
                  activeOpacity={0.8}
                  onPress={() => {
                    AsyncStorage.setItem("@hadaf/location_prompt_seen_v1", "1").catch(() => {});
                    setShowLocationSheet(false);
                  }}
                >
                  <MaterialCommunityIcons name="close" size={20} color="#0B0D14" />
                </TouchableOpacity>
              </View>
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
  // Bottom prompt modal (Pure B&W Reference Design System)
  promptBackground: {
    flex: 1,
    backgroundColor: "rgba(0, 0, 0, 0.42)",
    justifyContent: "flex-end",
  },
  promptSheet: {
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
  dragIndicator: {
    width: 38,
    height: 4,
    borderRadius: 2,
    backgroundColor: "#E4E4E7",
    alignSelf: "center",
    marginBottom: 4,
  },
  bwModuleCard: {
    backgroundColor: "#F6F6F7",
    borderRadius: 20,
    padding: 14,
  },
  bwModuleRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 12,
  },
  bwSquareTile: {
    width: 44,
    height: 44,
    borderRadius: 14,
    backgroundColor: "#FFFFFF",
    alignItems: "center",
    justifyContent: "center",
  },
  bwTitle: {
    fontSize: 16,
    fontFamily: "Inter_700Bold",
    color: "#0B0D14",
    letterSpacing: -0.2,
  },
  bwRowTitle: {
    fontSize: 14.5,
    fontFamily: "Inter_600SemiBold",
    color: "#0B0D14",
  },
  bwSubtitle: {
    fontSize: 12.5,
    fontFamily: "Inter_400Regular",
    color: "#71717A",
    marginTop: 2,
    lineHeight: 17,
  },
  bwOutlinePill: {
    backgroundColor: "#FFFFFF",
    borderWidth: 1.2,
    borderColor: "#18181B",
    borderRadius: 10,
    paddingHorizontal: 10,
    paddingVertical: 5,
  },
  bwOutlinePillText: {
    fontSize: 12,
    fontFamily: "Inter_600SemiBold",
    color: "#0B0D14",
  },
  bwActionRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 10,
    marginTop: 2,
  },
  bwPrimaryBtn: {
    flex: 1,
    height: 54,
    borderRadius: 18,
    backgroundColor: "#0B0D14",
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 8,
  },
  bwPrimaryBtnText: {
    fontSize: 15,
    fontFamily: "Inter_600SemiBold",
    color: "#FFFFFF",
  },
  bwSecondarySquareBtn: {
    width: 54,
    height: 54,
    borderRadius: 18,
    backgroundColor: "#F4F4F5",
    alignItems: "center",
    justifyContent: "center",
  },
});
