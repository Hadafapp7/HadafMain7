import React from "react";
import { ActivityIndicator, Platform, type StyleProp, type ViewStyle } from "react-native";

let LottieViewImpl: any = null;
try {
  // Lazy require so web or non-Lottie runtimes never crash
  LottieViewImpl = require("lottie-react-native").default ?? require("lottie-react-native");
} catch {
  LottieViewImpl = null;
}

export interface HadafLottieProps {
  source: any;
  autoPlay?: boolean;
  loop?: boolean;
  speed?: number;
  style?: StyleProp<ViewStyle>;
  onAnimationFinish?: (isCancelled: boolean) => void;
  fallbackColor?: string;
}

export default function HadafLottie({
  source,
  autoPlay = true,
  loop = true,
  speed = 1,
  style,
  onAnimationFinish,
  fallbackColor = "#09090B",
}: HadafLottieProps) {
  if (!LottieViewImpl || Platform.OS === "web") {
    return <ActivityIndicator size="large" color={fallbackColor} style={style as any} />;
  }

  return (
    <LottieViewImpl
      source={source}
      autoPlay={autoPlay}
      loop={loop}
      speed={speed}
      style={style}
      resizeMode="contain"
      onAnimationFinish={onAnimationFinish}
    />
  );
}
