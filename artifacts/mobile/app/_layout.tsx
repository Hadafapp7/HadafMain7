import AsyncStorage from "@react-native-async-storage/async-storage";
import { router, usePathname } from "expo-router";
import {
  Inter_400Regular,
  Inter_500Medium,
  Inter_600SemiBold,
  Inter_700Bold,
  useFonts,
} from "@expo-google-fonts/inter";
import { ClerkProvider, ClerkLoaded, ClerkLoading, useAuth } from "@clerk/expo";
import { tokenCache } from "@clerk/expo/token-cache";
import { QueryClient, QueryClientProvider, useQuery, useQueryClient } from "@tanstack/react-query";
import { Stack } from "expo-router";
import * as SplashScreen from "expo-splash-screen";
import Constants from "expo-constants";
import React, { useEffect } from "react";
import { ActivityIndicator, AppState, Platform, View } from "react-native";
import { GestureHandlerRootView } from "react-native-gesture-handler";
import { KeyboardProvider } from "react-native-keyboard-controller";
import { SafeAreaProvider } from "react-native-safe-area-context";

import { ErrorBoundary } from "@/components/ErrorBoundary";
import AppLoadingScreen from "@/components/AppLoadingScreen";
import { customFetch, setAuthTokenGetter, setBaseUrl } from "@workspace/api-client-react";
import { SubscriptionProvider } from "@/hooks/useSubscription";
import { AppDialogProvider } from "@/components/AppDialog";
import { OnboardingProvider, useOnboarding } from "@/lib/onboarding";
import { getNativePenaltyStatus, isNativeGoalSessionActive, isNativeSessionActive } from "../modules/hadaf-native/src";
import { signupWizardState } from "@/lib/signupWizardState";

SplashScreen.preventAutoHideAsync();

const queryClient = new QueryClient({
  defaultOptions: {
    queries: {
      staleTime: 60_000,
      gcTime: 10 * 60_000,
      refetchOnWindowFocus: false,
      refetchOnReconnect: true,
      retry: 1,
    },
  },
});

let baseUrl: string = "https://api.hadaf.co.in";
const domain = process.env.EXPO_PUBLIC_DOMAIN;
if (domain) {
  baseUrl = domain.startsWith("http://") || domain.startsWith("https://")
    ? domain
    : `https://${domain}`;
} else if (__DEV__) {
  const hostUri = Constants.expoConfig?.hostUri;
  if (hostUri) {
    const ip = hostUri.split(":")[0];
    baseUrl = `http://${ip}:5000`;
    console.log(`[BaseURL] Auto-detected packager IP. Setting API base URL: ${baseUrl}`);
  } else {
    baseUrl = "http://localhost:5000";
  }
}

// Apply base URL immediately
setBaseUrl(baseUrl);

// Sync user-saved custom URL from storage
AsyncStorage.getItem("@hadaf_server_url").then((custom) => {
  if (custom) {
    baseUrl = custom;
    setBaseUrl(custom);
    console.log(`[BaseURL] Using custom server URL: ${custom}`);
  }
});

const publishableKey = process.env.EXPO_PUBLIC_CLERK_PUBLISHABLE_KEY!;
const proxyUrl = process.env.EXPO_PUBLIC_CLERK_PROXY_URL || undefined;

function RootLayoutNav() {
  const { isLoaded, isSignedIn, getToken } = useAuth();
  const appQueryClient = useQueryClient();
  const { done: onboardingDone } = useOnboarding();
  const pathname = usePathname();
  const [cachedProfileOk, setCachedProfileOk] = React.useState<boolean | null>(null);
  const [wizardActive, setWizardActive] = React.useState<boolean>(() =>
    signupWizardState.isActive()
  );

  useEffect(() => {
    return signupWizardState.subscribe(setWizardActive);
  }, []);

  useEffect(() => {
    AsyncStorage.getItem("@hadaf/profile_complete_v1")
      .then((v) => setCachedProfileOk(v === "true"))
      .catch(() => setCachedProfileOk(false));
  }, []);

  // A profile is complete once we know the user's name and email (phone sign-ups start without an email).
  const { data: me, isLoading: meLoading, isError: meError } = useQuery({
    queryKey: ["userMe"],
    enabled: Boolean(isSignedIn),
    retry: false,
    queryFn: () => customFetch<any>("/api/users/me"),
  });

  const serverProfileComplete = Boolean(me?.email && String(me?.name ?? "").trim());
  useEffect(() => {
    if (!meLoading && !meError && me) {
      if (serverProfileComplete) {
        setCachedProfileOk(true);
        AsyncStorage.setItem("@hadaf/profile_complete_v1", "true").catch(() => {});
      } else {
        setCachedProfileOk(false);
        AsyncStorage.removeItem("@hadaf/profile_complete_v1").catch(() => {});
      }
    }
  }, [me, meLoading, meError, serverProfileComplete]);

  // Trust authoritative server profile once loaded; keep user in /complete-profile while the multi-step signup wizard is active!
  const rawProfileComplete = Boolean(
    !meLoading && !meError && me
      ? serverProfileComplete
      : (cachedProfileOk || meError || serverProfileComplete)
  );
  const profileComplete = wizardActive ? false : rawProfileComplete;
  const stillBlockingOnMe = Boolean(isSignedIn && meLoading && cachedProfileOk !== true);

  useEffect(() => {
    if (isLoaded && !isSignedIn) {
      appQueryClient.removeQueries({ queryKey: ["userMe"] });
      setCachedProfileOk(false);
      AsyncStorage.removeItem("@hadaf/profile_complete_v1").catch(() => {});
    }
  }, [isLoaded, isSignedIn, appQueryClient]);

  useEffect(() => {
    setAuthTokenGetter(() => getToken());
  }, [getToken]);

  useEffect(() => {
    if (!isLoaded || onboardingDone === null || stillBlockingOnMe) return;
    if (!isSignedIn || !profileComplete || Platform.OS === "web") return;

    const checkActiveLockOrFocus = async () => {
      AsyncStorage.setItem("@hadaf/last_active_at_v1", String(Date.now())).catch(() => {});

      // 1. Active Penalty Timer takes top priority -> route straight to /penalty
      const pen = getNativePenaltyStatus();
      if (pen.active && pen.remainingMs > 0) {
        if (pathname !== "/penalty") {
          router.replace("/penalty" as any);
        }
        return;
      }

      // 2. Active Goal Session (strictly separate from Focus Session -> route straight to /(tabs)/goals!)
      if (isNativeGoalSessionActive()) {
        if (pathname !== "/goals" && pathname !== "/(tabs)/goals") {
          router.replace("/(tabs)/goals" as any);
        }
        return;
      }

      // 3. Active or recently finished Focus Session (survives removing Hadaf from recents & offline!)
      let hasFocusSession = isNativeSessionActive();
      if (!hasFocusSession) {
        try {
          const raw = await AsyncStorage.getItem("@hadaf/active_focus_session_v1");
          if (raw) {
            const parsed = JSON.parse(raw);
            if (parsed && typeof parsed.endTimeMs === "number") {
              hasFocusSession = true;
            }
          }
        } catch {}
      }

      if (hasFocusSession && pathname !== "/focus" && pathname !== "/(tabs)/focus") {
        router.replace("/(tabs)/focus" as any);
      }
    };

    // Slight defer so Expo Router's navigator is 100% mounted before replacing route (prevents cold-start freeze/glitch!)
    const t = setTimeout(() => {
      void checkActiveLockOrFocus();
    }, 120);
    const sub = AppState.addEventListener("change", (next) => {
      if (next === "active") void checkActiveLockOrFocus();
    });
    return () => {
      clearTimeout(t);
      sub.remove();
    };
  }, [isLoaded, onboardingDone, stillBlockingOnMe, isSignedIn, profileComplete, pathname]);

  useEffect(() => {
    if (isSignedIn) {
      AsyncStorage.getItem("shouldRedirectToNotifications").then((val) => {
        if (val === "true") {
          AsyncStorage.removeItem("shouldRedirectToNotifications");
          setTimeout(() => {
            router.push("/notifications-settings" as any);
          }, 350);
        }
      });
    }
  }, [isSignedIn]);

  // Deterministic auth & profile route guard — prevents blank white screen after login or profile save
  useEffect(() => {
    if (!isLoaded || onboardingDone === null || stillBlockingOnMe) return;

    const isAuthPath =
      pathname === "/sign-in" ||
      pathname === "/(auth)/sign-in" ||
      pathname === "/sso-callback" ||
      pathname === "/(auth)/sso-callback";

    if (!isSignedIn) {
      if (!onboardingDone) {
        if (pathname !== "/onboarding") {
          router.replace("/onboarding" as any);
        }
      } else if (!isAuthPath) {
        router.replace("/(auth)/sign-in" as any);
      }
      return;
    }

    if (!profileComplete) {
      if (pathname !== "/complete-profile") {
        router.replace("/complete-profile" as any);
      }
      return;
    }

    // Signed in + profile complete: immediately leave auth/onboarding/complete-profile/root screens
    if (
      pathname === "/" ||
      pathname === "/index" ||
      pathname === "/onboarding" ||
      pathname === "/complete-profile" ||
      isAuthPath
    ) {
      const pen = getNativePenaltyStatus();
      if (pen.active && pen.remainingMs > 0) {
        router.replace("/penalty" as any);
      } else if (isNativeGoalSessionActive()) {
        router.replace("/(tabs)/goals" as any);
      } else if (isNativeSessionActive()) {
        router.replace("/(tabs)/focus" as any);
      } else {
        router.replace("/(tabs)" as any);
      }
    }
  }, [isLoaded, onboardingDone, stillBlockingOnMe, isSignedIn, profileComplete, pathname]);

  const showOverlayLoader = !isLoaded || onboardingDone === null || stillBlockingOnMe;

  return (
    <View style={{ flex: 1, backgroundColor: "#09090B" }}>
      <Stack screenOptions={{ headerShown: false, contentStyle: { backgroundColor: "#09090B" } }}>
        <Stack.Screen name="index" options={{ headerShown: false }} />
        <Stack.Protected guard={Boolean(isSignedIn) && profileComplete}>
          <Stack.Screen name="(tabs)" options={{ headerShown: false }} />
          <Stack.Screen name="penalty" options={{ headerShown: false, gestureEnabled: false }} />
        </Stack.Protected>
        <Stack.Protected guard={Boolean(isSignedIn) && !profileComplete}>
          <Stack.Screen name="complete-profile" options={{ headerShown: false }} />
        </Stack.Protected>
        {/* First launch: show the intro before sign-in / sign-up. */}
        <Stack.Protected guard={!isSignedIn && !onboardingDone}>
          <Stack.Screen name="onboarding" options={{ headerShown: false, animation: "fade" }} />
        </Stack.Protected>
        <Stack.Protected guard={!isSignedIn && Boolean(onboardingDone)}>
          <Stack.Screen name="(auth)" options={{ headerShown: false }} />
        </Stack.Protected>
      </Stack>

      {showOverlayLoader ? (
        <View style={{ position: "absolute", top: 0, left: 0, right: 0, bottom: 0, zIndex: 9999 }}>
          <AppLoadingScreen />
        </View>
      ) : null}
    </View>
  );
}

export default function RootLayout() {
  const [fontsLoaded, fontError] = useFonts({
    Inter_400Regular,
    Inter_500Medium,
    Inter_600SemiBold,
    Inter_700Bold,
  });

  useEffect(() => {
    if (fontsLoaded || fontError) {
      SplashScreen.hideAsync();
    }
  }, [fontsLoaded, fontError]);

  if (!fontsLoaded && !fontError) {
    return (
      <View style={{ flex: 1, backgroundColor: "#0D0D0D", alignItems: "center", justifyContent: "center" }}>
        <ActivityIndicator size="large" color="#ffffff" />
      </View>
    );
  }

  return (
    <GestureHandlerRootView style={{ flex: 1, backgroundColor: "#0D0D0D" }}>
      <SafeAreaProvider>
        <ErrorBoundary>
          <ClerkProvider
            publishableKey={publishableKey}
            tokenCache={tokenCache}
            proxyUrl={proxyUrl}
          >
            <ClerkLoading>
              <AppLoadingScreen />
            </ClerkLoading>
            <ClerkLoaded>
              <QueryClientProvider client={queryClient}>
                <KeyboardProvider>
                  <AppDialogProvider>
                    <SubscriptionProvider>
                      <OnboardingProvider>
                        <RootLayoutNav />
                      </OnboardingProvider>
                    </SubscriptionProvider>
                  </AppDialogProvider>
                </KeyboardProvider>
              </QueryClientProvider>
            </ClerkLoaded>
          </ClerkProvider>
        </ErrorBoundary>
      </SafeAreaProvider>
    </GestureHandlerRootView>
  );
}
