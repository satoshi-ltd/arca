import React from "react";
import {
  AccessibilityInfo,
  Appearance,
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  View,
} from "react-native";
import * as SplashScreen from "expo-splash-screen";
import Svg, { Path } from "react-native-svg";
import { geometry as g, radius as r, space as sp } from "./design-tokens.js";
import { palettes } from "./palette.js";
import { native } from "./private-network.js";
import { safeDetails } from "../../desktop/src/notice-contract.js";
import { icons } from "./icons.js";
import { crashScheme } from "./crash-theme.js";

const sheet = (c) =>
  StyleSheet.create({
    root: {
      flex: 1,
      justifyContent: "center",
      padding: sp[6],
      gap: sp[4],
      backgroundColor: c.paper,
    },
    title: { color: c.ink, fontSize: g.touchHeadingFont, lineHeight: g.touchHeadingLine, fontWeight: "600" },
    text: { color: c.soft, fontSize: g.touchBodyFont, lineHeight: g.touchBodyLine },
    details: { maxHeight: 160 },
    trace: { color: c.mute, fontSize: g.touchCaptionFont, lineHeight: g.touchCaptionLine },
    actions: { flexDirection: "row", gap: sp[3] },
    pressed: { opacity: 0.85 },
    toggle: { flexDirection: "row", alignItems: "center", alignSelf: "flex-start", gap: sp[2], paddingVertical: sp[2] },
    button: {
      flexDirection: "row",
      alignItems: "center",
      gap: sp[2],
      paddingHorizontal: sp[4],
      paddingVertical: sp[3],
      borderRadius: r.control,
      borderWidth: 1,
      borderColor: c.line,
      backgroundColor: c.surface,
    },
    primary: { backgroundColor: c.fill, borderColor: c.fill },
    label: { color: c.ink, fontSize: g.touchControlFont, fontWeight: "600" },
    primaryLabel: { color: c.onAccent },
  });
const themes = { light: sheet(palettes.light), dark: sheet(palettes.dark) };
const Glyph = ({ name, color }) => (
  <Svg width={g.buttonIcon} height={g.buttonIcon} viewBox="0 0 24 24" fill="none" stroke={color} strokeWidth={g.iconStroke} strokeLinecap="round" strokeLinejoin="round">
    {icons[name].map(([, props], index) => (
      <Path key={index} {...props} />
    ))}
  </Svg>
);

export class ErrorBoundary extends React.Component {
  state = { error: null, generation: 0, open: false, copied: "" };
  static getDerivedStateFromError(error) {
    return { error };
  }
  componentDidCatch() {
    SplashScreen.hideAsync().catch(() => {});
  }
  componentWillUnmount() {
    clearTimeout(this.copiedTimer);
  }
  reload = () =>
    this.setState(({ generation }) => ({
      error: null,
      generation: generation + 1,
      open: false,
      copied: "",
    }));
  copy = (details) =>
    native.copyText(details).then(
      () => this.flash("Copied"),
      () => this.flash("Copy unavailable"),
    );
  flash = (copied) => {
    clearTimeout(this.copiedTimer);
    this.setState({ copied });
    if (Platform.OS === "ios") AccessibilityInfo.announceForAccessibility(copied);
    this.copiedTimer = setTimeout(() => this.setState({ copied: "" }), 2000);
  };
  render() {
    const { error, generation, open, copied } = this.state;
    if (!error)
      return (
        <React.Fragment key={generation}>{this.props.children}</React.Fragment>
      );
    const scheme = crashScheme(Appearance.getColorScheme());
    const s = themes[scheme];
    const c = palettes[scheme];
    const details = safeDetails(
      `${error?.message || error}\n${error?.stack || ""}`,
    );
    return (
      <View style={s.root}>
        <Text accessibilityRole="header" style={s.title}>
          The app stopped unexpectedly
        </Text>
        <Text style={s.text}>
          Your files on this device are kept. Reload to continue syncing.
        </Text>
        <Pressable
          accessibilityRole="button"
          accessibilityState={{ expanded: open }}
          style={({ pressed }) => [s.toggle, pressed && s.pressed]}
          onPress={() => this.setState({ open: !open })}
        >
          <Glyph name={open ? "chevron-down" : "chevron"} color={c.soft} />
          <Text style={s.label}>Details</Text>
        </Pressable>
        {open && (
          <ScrollView style={s.details}>
            <Text selectable style={s.trace}>
              {details}
            </Text>
          </ScrollView>
        )}
        <View style={s.actions}>
          <Pressable
            accessibilityRole="button"
            style={({ pressed }) => [s.button, s.primary, pressed && s.pressed]}
            onPress={this.reload}
          >
            <Text style={[s.label, s.primaryLabel]}>Reload</Text>
          </Pressable>
          {typeof native.copyText === "function" && (
            <Pressable
              accessibilityRole="button"
              style={({ pressed }) => [s.button, pressed && s.pressed]}
              onPress={() => this.copy(details)}
            >
              {copied === "Copied" && <Glyph name="check" color={c.ink} />}
              <Text accessibilityLiveRegion="polite" style={s.label}>
                {copied || "Copy details"}
              </Text>
            </Pressable>
          )}
        </View>
      </View>
    );
  }
}
