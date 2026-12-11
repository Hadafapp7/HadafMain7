import React, { useEffect, useRef } from "react";
import {
  Animated,
  Easing,
  StyleSheet,
  Text,
  View,
} from "react-native";
import Svg, { Path } from "react-native-svg";

interface AppLoadingScreenProps {
  message?: string;
}

const ELASTIC_SPIN = Easing.bezier(0.175, 0.885, 0.32, 1.275);

/**
 * Hadaf Trademark H-Infinity Monogram (two slanted pillars woven through ∞)
 */
function HadafMonogram({
  size = 44,
  color = "#FFFFFF",
  maskColor = "#09090B",
  accentColor = "#22C55E",
}: {
  size?: number;
  color?: string;
  maskColor?: string;
  accentColor?: string;
}) {
  return (
    <Svg width={size} height={size} viewBox="0 0 100 100" fill="none">
      {/* Left & Right slanted H pillars */}
      <Path d="M36 14 L22 86" stroke={color} strokeWidth={7.2} strokeLinecap="square" />
      <Path d="M78 14 L64 86" stroke={color} strokeWidth={7.2} strokeLinecap="square" />
      {/* Woven crossover cutout */}
      <Path
        d="M27 36 C11 36, 11 64, 27 64 C41 64, 59 36, 73 36 C89 36, 89 64, 73 64 C59 64, 41 36, 27 36 Z"
        stroke={maskColor}
        strokeWidth={11.5}
        strokeLinecap="round"
        strokeLinejoin="round"
        fill="none"
      />
      {/* Signature Hadaf Infinity Loop */}
      <Path
        d="M27 36 C11 36, 11 64, 27 64 C41 64, 59 36, 73 36 C89 36, 89 64, 73 64 C59 64, 41 36, 27 36 Z"
        stroke={color}
        strokeWidth={6.4}
        strokeLinecap="round"
        strokeLinejoin="round"
        fill="none"
      />
      {/* Precision focus accent highlight on center crossover */}
      <Path
        d="M41 56 C48 48, 52 44, 59 44"
        stroke={accentColor}
        strokeWidth={6.4}
        strokeLinecap="round"
        fill="none"
      />
    </Svg>
  );
}

/**
 * 5-arc staggered elastic kinetic orbital spinner inspired by nested semi-circle waves,
 * custom-engineered around the Hadaf H∞ trademark.
 */
function HadafKineticOrbital({
  size = 132,
  light = false,
}: {
  size?: number;
  light?: boolean;
}) {
  const arc0 = useRef(new Animated.Value(0)).current;
  const arc1 = useRef(new Animated.Value(0)).current;
  const arc2 = useRef(new Animated.Value(0)).current;
  const arc3 = useRef(new Animated.Value(0)).current;
  const arc4 = useRef(new Animated.Value(0)).current;
  const pulse = useRef(new Animated.Value(0.96)).current;

  useEffect(() => {
    const anims = [arc0, arc1, arc2, arc3, arc4];
    const loops: Animated.CompositeAnimation[] = [];
    const timers: ReturnType<typeof setTimeout>[] = [];

    anims.forEach((val, idx) => {
      const startLoop = () => {
        const loop = Animated.loop(
          Animated.sequence([
            Animated.delay(240),
            Animated.timing(val, {
              toValue: 1,
              duration: 1760,
              easing: ELASTIC_SPIN,
              useNativeDriver: true,
            }),
            Animated.timing(val, {
              toValue: 0,
              duration: 0,
              useNativeDriver: true,
            }),
          ])
        );
        loops.push(loop);
        loop.start();
      };

      // Stagger each concentric orbital ring by 55ms for the cascading wave effect
      if (idx === 0) {
        startLoop();
      } else {
        timers.push(setTimeout(startLoop, idx * 55));
      }
    });

    const breathe = Animated.loop(
      Animated.sequence([
        Animated.timing(pulse, {
          toValue: 1.05,
          duration: 1000,
          easing: Easing.inOut(Easing.ease),
          useNativeDriver: true,
        }),
        Animated.timing(pulse, {
          toValue: 0.95,
          duration: 1000,
          easing: Easing.inOut(Easing.ease),
          useNativeDriver: true,
        }),
      ])
    );
    breathe.start();

    return () => {
      timers.forEach((t) => clearTimeout(t));
      loops.forEach((l) => l.stop());
      breathe.stop();
    };
  }, [arc0, arc1, arc2, arc3, arc4, pulse]);

  const animValues = [arc0, arc1, arc2, arc3, arc4];
  const ringColors = light
    ? [
        "rgba(9, 9, 11, 0.94)",
        "rgba(39, 39, 42, 0.74)",
        "rgba(82, 82, 91, 0.56)",
        "rgba(113, 113, 122, 0.40)",
        "#16A34A",
      ]
    : [
        "rgba(255, 255, 255, 0.96)",
        "rgba(212, 212, 216, 0.78)",
        "rgba(161, 161, 170, 0.62)",
        "rgba(113, 113, 122, 0.48)",
        "#22C55E",
      ];

  const half = size / 2;
  const strokeBase = size >= 110 ? 2.8 : 2.0;
  const ringStep = size * 0.115;

  return (
    <View style={{ width: size, height: size, alignItems: "center", justifyContent: "center" }}>
      {animValues.map((val, i) => {
        const diameter = Math.max(24, size - 6 - i * ringStep);
        const topOffset = (size - diameter) / 2;
        const spin = val.interpolate({
          inputRange: [0, 1],
          outputRange: ["0deg", "360deg"],
        });

        return (
          <Animated.View
            key={i}
            pointerEvents="none"
            style={{
              position: "absolute",
              width: size,
              height: size,
              transform: [{ rotate: spin }],
            }}
          >
            {/* Upper-half clipping window replicates the semi-circular orbital wave */}
            <View style={{ width: size, height: half, overflow: "hidden" }}>
              <View
                style={{
                  position: "absolute",
                  top: topOffset,
                  left: (size - diameter) / 2,
                  width: diameter,
                  height: diameter,
                  borderRadius: diameter / 2,
                  borderWidth: Math.max(1.5, strokeBase - i * 0.18),
                  borderColor: ringColors[i],
                }}
              />
            </View>
          </Animated.View>
        );
      })}

      <Animated.View style={{ transform: [{ scale: pulse }] }}>
        <HadafMonogram
          size={Math.round(size * 0.34)}
          color={light ? "#09090B" : "#FFFFFF"}
          maskColor={light ? "#F4F4F5" : "#09090B"}
          accentColor={light ? "#16A34A" : "#22C55E"}
        />
      </Animated.View>
    </View>
  );
}

export function HadafInlineLoader({
  message,
  compact = false,
  light = false,
}: {
  message?: string;
  compact?: boolean;
  light?: boolean;
}) {
  return (
    <View style={[styles.inlineContainer, compact && { paddingVertical: 18 }]}>
      <HadafKineticOrbital size={compact ? 72 : 92} light={light} />
      {message ? (
        <Text
          style={[
            styles.inlineMessage,
            light && { color: "rgba(9, 9, 11, 0.58)" },
          ]}
        >
          {message.toUpperCase()}
        </Text>
      ) : null}
    </View>
  );
}

export default function AppLoadingScreen({ message }: AppLoadingScreenProps) {
  return (
    <View style={styles.container}>
      <View style={styles.centerBox}>
        <HadafKineticOrbital size={136} light={false} />
        <Text style={styles.brandTitle}>HADAF</Text>
        <Text style={styles.tagline}>{message || "STAY FOCUSED"}</Text>
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  container: {
    flex: 1,
    backgroundColor: "#09090B",
    alignItems: "center",
    justifyContent: "center",
  },
  centerBox: {
    alignItems: "center",
    justifyContent: "center",
  },
  brandTitle: {
    marginTop: 24,
    fontSize: 19,
    fontWeight: "700",
    letterSpacing: 6.5,
    color: "#FFFFFF",
    paddingLeft: 6.5,
  },
  tagline: {
    marginTop: 7,
    fontSize: 11,
    letterSpacing: 2.6,
    color: "rgba(255, 255, 255, 0.48)",
    fontWeight: "500",
  },
  inlineContainer: {
    alignItems: "center",
    justifyContent: "center",
    paddingVertical: 32,
    gap: 12,
  },
  inlineMessage: {
    fontSize: 10,
    letterSpacing: 2.2,
    color: "rgba(255, 255, 255, 0.55)",
    fontWeight: "700",
    textAlign: "center",
  },
});
