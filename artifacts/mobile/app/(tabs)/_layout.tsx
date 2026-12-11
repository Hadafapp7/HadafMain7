import AsyncStorage from "@react-native-async-storage/async-storage";
import { customFetch, useListGoals } from "@workspace/api-client-react";
import * as Location from "expo-location";
import { Tabs } from "expo-router";
import React, { useEffect } from "react";
import { Platform, View } from "react-native";

import AnimatedTabBar from "@/components/AnimatedTabBar";
import AppPromptsSheet from "@/components/AppPromptsSheet";
import OfflineCenterBanner from "@/components/OfflineCenterBanner";
import { useGoalAutomation } from "@/lib/goalAutomation";
import { useGuiltNotifications } from "@/lib/guiltNotifications";

export default function TabLayout() {
  useGuiltNotifications();
  const { data: goals } = useListGoals();
  useGoalAutomation(Array.isArray(goals) ? goals : undefined);

  // Point 6: Sync live location to DB if user granted location access during signup
  useEffect(() => {
    if (Platform.OS === "web") return;
    const syncLiveLocation = async () => {
      try {
        const pendingRaw = await AsyncStorage.getItem("@hadaf/pending_location_v1");
        if (pendingRaw) {
          const loc = JSON.parse(pendingRaw);
          await customFetch("/api/users/location", {
            method: "POST",
            body: JSON.stringify(loc),
          });
          await AsyncStorage.removeItem("@hadaf/pending_location_v1");
          return;
        }
        const perm = await Location.getForegroundPermissionsAsync();
        if (perm.status === "granted") {
          const pos = await Location.getCurrentPositionAsync({ accuracy: Location.Accuracy.Balanced });
          const geo = await Location.reverseGeocodeAsync({
            latitude: pos.coords.latitude,
            longitude: pos.coords.longitude,
          });
          const g = geo?.[0];
          await customFetch("/api/users/location", {
            method: "POST",
            body: JSON.stringify({
              latitude: pos.coords.latitude,
              longitude: pos.coords.longitude,
              city: g?.city || g?.subregion || g?.region || null,
              country: g?.isoCountryCode || null,
            }),
          });
        }
      } catch {}
    };
    void syncLiveLocation();
  }, []);

  return (
    <View style={{ flex: 1 }}>
      <Tabs
        screenOptions={{
          headerShown: false,
          lazy: false,
          freezeOnBlur: true,
        }}
        tabBar={(props) => <AnimatedTabBar {...props} />}
      >
        <Tabs.Screen name="index"     />
        <Tabs.Screen name="analytics" />
        <Tabs.Screen name="focus"     />
        <Tabs.Screen name="goals"     />
        <Tabs.Screen name="profile"   />
      </Tabs>
      <OfflineCenterBanner />
      <AppPromptsSheet />
    </View>
  );
}
