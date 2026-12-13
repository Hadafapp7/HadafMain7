import AsyncStorage from "@react-native-async-storage/async-storage";
import React, { useEffect, useState } from "react";
import { Redirect } from "expo-router";
import { useAuth } from "@clerk/expo";
import { useQuery } from "@tanstack/react-query";
import { customFetch } from "@workspace/api-client-react";
import { useOnboarding } from "@/lib/onboarding";
import AppLoadingScreen from "@/components/AppLoadingScreen";
import { getNativePenaltyStatus, isNativeGoalSessionActive, isNativeSessionActive } from "../modules/hadaf-native/src";

export default function Index() {
  const { isLoaded, isSignedIn } = useAuth();
  const { done: onboardingDone } = useOnboarding();
  const [cachedProfileOk, setCachedProfileOk] = useState<boolean | null>(null);
  const [hasPersistedFocus, setHasPersistedFocus] = useState<boolean | null>(null);

  useEffect(() => {
    Promise.all([
      AsyncStorage.getItem("@hadaf/profile_complete_v1"),
      AsyncStorage.getItem("@hadaf/active_focus_session_v1"),
    ])
      .then(([prof, focusRaw]) => {
        setCachedProfileOk(prof === "true");
        let focusOk = false;
        if (focusRaw) {
          try {
            const p = JSON.parse(focusRaw);
            focusOk = Boolean(p && typeof p.endTimeMs === "number");
          } catch {}
        }
        setHasPersistedFocus(focusOk);
      })
      .catch(() => {
        setCachedProfileOk(false);
        setHasPersistedFocus(false);
      });
  }, []);

  const { data: me, isLoading: meLoading, isError: meError } = useQuery({
    queryKey: ["userMe"],
    enabled: Boolean(isSignedIn),
    retry: false,
    queryFn: () => customFetch<any>("/api/users/me"),
  });

  const serverProfileComplete = Boolean(me?.email && String(me?.name ?? "").trim());
  const profileComplete = Boolean(
    !meLoading && !meError && me
      ? serverProfileComplete
      : (cachedProfileOk || meError || serverProfileComplete)
  );
  const stillLoading =
    !isLoaded ||
    onboardingDone === null ||
    cachedProfileOk === null ||
    hasPersistedFocus === null ||
    (isSignedIn && meLoading && !cachedProfileOk);

  if (stillLoading) {
    return <AppLoadingScreen />;
  }

  if (!isSignedIn) {
    if (!onboardingDone) {
      return <Redirect href="/onboarding" />;
    }
    return <Redirect href="/(auth)/sign-in" />;
  }

  if (!profileComplete) {
    return <Redirect href="/complete-profile" />;
  }

  // Route straight to Penalty, Goal Session, or Focus Timer on cold start — zero confusion!
  const pen = getNativePenaltyStatus();
  if (pen.active && pen.remainingMs > 0) {
    return <Redirect href={"/penalty" as any} />;
  }
  if (isNativeGoalSessionActive()) {
    return <Redirect href={"/(tabs)/goals" as any} />;
  }
  if (isNativeSessionActive() || hasPersistedFocus) {
    return <Redirect href={"/(tabs)/focus" as any} />;
  }

  return <Redirect href="/(tabs)" />;
}
