import React, { useEffect, useRef, useState } from "react";
import {
  Animated,
  PanResponder,
  Pressable,
  ScrollView,
  View,
  useWindowDimensions,
} from "react-native";
import { Text } from "./Text";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { useDesign, Icon } from "./components";
import { native } from "./private-network";
import { announceNotice, screenReaderOn } from "./announce.js";
import { useLeaving, useMotion } from "./motion";
import { motion, space } from "./design-tokens.js";
import {
  noticeMetrics,
  noticePill,
  noticeReleaseDismisses,
  safeDetails,
  errorNotice,
} from "../../desktop/src/notice-contract.js";
const shown = new Set();
const shownKey = (item) => (item.created == null ? null : `${item.id}:${item.created}`);
function markShown(key) {
  if (!key) return;
  shown.add(key);
  if (shown.size > 64) shown.delete(shown.values().next().value);
}
const iconNames = {
  "circle-check": "check-circle",
  "circle-alert": "alert",
  "triangle-alert": "conflict",
};
export function Notice({ item, onDismiss, onAction, onHold, onRelease, disabled, leaving = false, onLeft }) {
  const { s, c } = useDesign();
  const { duration, easing, enterEasing } = useMotion();
  const [expanded, setExpanded] = useState(false),
    [copied, setCopied] = useState("");
  const seen = useRef(shown.has(shownKey(item))).current;
  const progress = useRef(new Animated.Value(seen && !leaving ? 1 : 0)).current;
  const drag = useRef(new Animated.Value(0)).current;
  const lift = useRef(
    Animated.add(
      progress.interpolate({ inputRange: [0, 1], outputRange: [noticeMetrics.distance, 0] }),
      drag,
    ),
  ).current;
  useEffect(() => {
    Animated.timing(progress, {
      toValue: leaving ? 0 : 1,
      duration: duration(leaving ? motion.exit : motion.enter),
      easing: leaving ? easing : enterEasing,
      useNativeDriver: true,
    }).start(({ finished }) => finished && leaving && onLeft?.());
  }, [leaving]);
  const announced = useRef(seen);
  useEffect(() => {
    if (leaving) return;
    markShown(shownKey(item));
    if (announced.current) announced.current = false;
    else announceNotice(item);
  }, [item.created, item.title, item.body]);
  useEffect(() => () => leaving && shown.delete(shownKey(item)), [leaving]);
  const swap = useRef(new Animated.Value(1)).current;
  const shownAt = useRef(item.created);
  useEffect(() => {
    if (shownAt.current === item.created) return;
    shownAt.current = item.created;
    swap.setValue(0);
    Animated.timing(swap, { toValue: 1, duration: duration(motion.fast), easing, useNativeDriver: true }).start();
  }, [item.created]);
  const dismiss = useRef(onDismiss);
  dismiss.current = onDismiss;
  const settle = useRef(null);
  settle.current = () =>
    Animated.timing(drag, { toValue: 0, duration: duration(motion.fast), easing, useNativeDriver: true }).start();
  const swipe = useRef(
    PanResponder.create({
      onStartShouldSetPanResponder: () => true,
      onMoveShouldSetPanResponder: (_, g) =>
        g.dy > 12 && Math.abs(g.dy) > Math.abs(g.dx),
      onPanResponderMove: (_, g) => drag.setValue(Math.max(0, g.dy)),
      onPanResponderRelease: (_, g) => {
        if (noticeReleaseDismisses(g)) dismiss.current();
        else settle.current();
      },
      onPanResponderTerminate: () => settle.current(),
    }),
  ).current;
  const info = item.kind === "info";
  const pill = noticePill(item);
  const [reader, setReader] = useState(false);
  useEffect(() => {
    if (!pill) return;
    let live = true;
    screenReaderOn().then((on) => live && setReader(on));
    return () => {
      live = false;
    };
  }, [pill]);
  useEffect(() => {
    if (!reader || !pill || !item.action || leaving || !onHold) return;
    onHold(item.id);
    return () => onRelease?.(item.id);
  }, [reader, pill, item.action, item.created, leaving]);
  return (
    <Animated.View
      style={[
        s.noticeCard,
        pill && s.noticePill,
        { opacity: progress, transform: [{ translateY: lift }] },
      ]}
      pointerEvents={leaving ? "none" : "auto"}
      accessibilityLiveRegion={info ? "polite" : "assertive"}
    >
      <Animated.View style={[s.noticeMain, pill && s.noticePillMain, { opacity: swap }]} {...swipe.panHandlers}>
        <View style={!pill && s.noticeIcon}>
          <Icon
            name={iconNames[item.icon] || item.icon || "check-circle"}
            size={noticeMetrics.icon}
            color={
              info
                ? c.accent
                : item.kind === "warning"
                  ? c.warning
                  : c.danger
            }
          />
        </View>
        <View style={pill ? s.noticePillContent : s.flex}>
          <Text style={[s.noticeTitle, pill && s.noticePillTitle]}>
            {item.title}
          </Text>
          {!!item.body && (
            <Text style={s.noticeText}>
              {item.body}
            </Text>
          )}
          {!!item.action && (
            <View style={[s.noticeActions, pill && s.noticePillActions]} onStartShouldSetResponder={() => true}>
              <Pressable
                accessibilityRole="button"
                disabled={disabled}
                onPress={() => onAction(item)}
                style={({ pressed }) => [s.noticeLinkTarget, pressed && s.pressedFade]}
              >
                <Text style={s.noticeLink}>
                  {item.actionLabel}
                </Text>
              </Pressable>
            </View>
          )}
        </View>
        {(!pill || reader) && (
          <Pressable
            accessibilityRole="button"
            accessibilityLabel="Dismiss notification"
            onPress={onDismiss}
            style={({ pressed }) => [s.noticeClose, pressed && s.pressedRound]}
          >
            <Icon name="close" size={noticeMetrics.icon} color={c.mute} />
          </Pressable>
        )}
      </Animated.View>
      {!!item.details && (
        <View style={s.noticeDetails}>
          <View style={s.noticeDetailsHead}>
            <Pressable
              accessibilityRole="button"
              accessibilityState={{ expanded }}
              onPress={() => setExpanded(!expanded)}
              style={({ pressed }) => [s.noticeDetailsToggle, pressed && s.pressedFade]}
            >
              <Icon name={expanded ? "chevron-down" : "chevron"} size={14} />
              <Text style={s.noticeDetailsLabel}>Details</Text>
            </Pressable>
            <Pressable
              accessibilityRole="button"
              style={({ pressed }) => [s.noticeLinkTarget, pressed && s.pressedFade]}
              onPress={async () => {
                try {
                  if (!native.copyText) throw new Error();
                  await native.copyText(safeDetails(item.details));
                  setCopied("Copied");
                } catch {
                  setCopied("Copy unavailable");
                }
              }}
            >
              <Text style={s.noticeLink}>{copied || "Copy"}</Text>
            </Pressable>
          </View>
          {expanded && (
            <ScrollView style={s.noticeTraceScroll}>
              <Text selectable style={s.noticeTrace}>
                {safeDetails(item.details)}
              </Text>
            </ScrollView>
          )}
        </View>
      )}
    </Animated.View>
  );
}
const noticeKey = (item) => item.id;
export function NoticeStack({ items, onDismiss, onAction, onHold, onRelease, disabled, lift = 0 }) {
  const { s } = useDesign(),
    insets = useSafeAreaInsets(),
    { height } = useWindowDimensions();
  const [rows, left] = useLeaving(items, noticeKey);
  if (!rows.length) return null;
  return (
    <View
      pointerEvents="box-none"
      style={[
        s.noticeDock,
        {
          bottom: insets.bottom + lift + space[4],
          maxHeight:
            height - insets.top - insets.bottom - lift - 2 * space[4],
        },
      ]}
    >
      <ScrollView
        style={s.noticeStackScroll}
        contentContainerStyle={s.noticeStack}
        keyboardShouldPersistTaps="handled"
      >
        {rows.map(({ item, key, leaving }) => (
          <Notice
            key={key}
            item={item}
            disabled={disabled}
            leaving={leaving}
            onLeft={() => left(key)}
            onDismiss={() => !leaving && onDismiss(item.id)}
            onAction={onAction}
            onHold={onHold}
            onRelease={onRelease}
          />
        ))}
      </ScrollView>
    </View>
  );
}

let bannerAnnounced = "";
export function StateBanner({ item, onAction, disabled }) {
  const { s, c } = useDesign();
  const key = item ? `${item.title}|${item.body}` : "";
  useEffect(() => {
    if (key === bannerAnnounced) return;
    bannerAnnounced = key;
    if (key) announceNotice(item);
  }, [key]);
  if (!item) return null;
  const error = item.kind === "error";
  return (
    <View style={[s.stateBanner, error && s.stateBannerError]} accessibilityLiveRegion="polite">
      <Icon name={iconNames[item.icon] || item.icon || "wifi-off"} size={noticeMetrics.icon} color={error ? c.danger : c.soft} />
      <View style={s.flex}>
        <Text style={s.noticeTitle}>{item.title}</Text>
        {!!item.body && <Text style={s.noticeText}>{item.body}</Text>}
      </View>
      {!!item.action && (
        <Pressable accessibilityRole="button" disabled={disabled} onPress={() => onAction(item)} style={({ pressed }) => [s.noticeLinkTarget, pressed && s.pressedFade]}>
          <Text style={s.noticeLink}>{item.actionLabel || "Retry"}</Text>
        </Pressable>
      )}
    </View>
  );
}

export function ErrorNotice({ error, retry, hubName, hubOnly = false }) {
  const [dismissed, setDismissed] = useState("");
  const [leaving, setLeaving] = useState("");
  useEffect(() => {
    if (!error) setDismissed("");
    setLeaving("");
  }, [error]);
  if (!error || dismissed === error) return null;
  const item = errorNotice(error, { hubName, hubOnly });
  return (
    <Notice
      item={{
        ...item,
        action: retry && item.action ? "retry" : null,
        actionLabel: "Retry",
      }}
      leaving={leaving === error}
      onLeft={() => setDismissed(error)}
      onDismiss={() => setLeaving(error)}
      onAction={() => retry?.()}
    />
  );
}
