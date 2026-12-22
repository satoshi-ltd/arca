import { brandMark, palettes } from "./palette.js";
import { KeyboardPane, KeyboardScrollView, FieldFocus } from "./KeyboardPane";
import { geometry as g, motion, radius } from "./design-tokens.js";
import { railLabelFontCap } from "./text-size.js";
import { ChangeFade, Pop, RiseOnce, RollText, reduceMotion, useBreathe, useFlight, useMotion } from "./motion";
import {
  brandDraw,
  brandDrawLength,
  brandDrawWidth,
  brandDrawing,
  brandDrawings,
  brandGlyphBox,
  brandSplashBox,
} from "../../../packages/core/brand-mark.js";
import { putFlight } from "./flight.js";
import { announce } from "./announce.js";
import { SELECTION_LIMIT_REASON, selectionNote } from "./photo-selection.js";
import { libraryState } from "./library-states.js";
import { deviceLabel, folderState, historyTone, machineTone } from "./home-data.js";
import { deviceIcon, foldRowFits, machineLabel, platformName, segmentText } from "./device-line.js";
import React, {
  createContext,
  useContext,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import {
  Animated,
  I18nManager,
  Image,
  PanResponder,
  Platform,
  StyleSheet,
  View,
  Pressable,
  TextInput,
  Modal,
  ScrollView,
} from "react-native";
import { Text } from "./Text";
import { SafeAreaView } from "react-native-safe-area-context";
import { draggedDown } from "./sheet-dismiss.js";
import { SCRUB_SETTLE_MS, scrubGrant, scrubHeld, scrubMove, scrubPercent, scrubShown, scrubTarget } from "./scrub.js";
import { touchSlop } from "./touch-target.js";
import Svg, {
  Path,
  Rect,
  Circle,
  Line,
  Polyline,
  Polygon,
  Ellipse,
} from "react-native-svg";
import { icons } from "./icons";
export const Design = createContext(null);
export const useDesign = () => useContext(Design);
const SheetAction = createContext(null);
// One representative row for pending lists, matching desktop scaffold geometry.
export function Scaffold({
  kind = "card",
  available = false,
  grouped = false,
  label = "Loading content",
}) {
  const { s } = useDesign();
  return (
    <View
      accessible
      accessibilityLabel={label}
      accessibilityRole="progressbar"
      style={[s.scaffoldRow, available && s.scaffoldAvailable, grouped && s.scaffoldGrouped]}
    >
      <View style={[s.scaffoldMark, kind === "history" && s.scaffoldDot]} />
      <View style={s.scaffoldCopy}>
        <View style={[s.scaffoldLine, s.scaffoldTitle]} />
        <View style={[s.scaffoldLine, s.scaffoldLong]} />
      </View>
      <View style={[s.scaffoldLine, s.scaffoldShort]} />
    </View>
  );
}
const busyStyles = StyleSheet.create({
  brandSlot: {
    width: g.screenTitleLogo,
    height: g.screenTitleLogo,
    alignItems: "center",
    justifyContent: "center",
  },
  launch: {
    ...StyleSheet.absoluteFill,
    alignItems: "center",
    justifyContent: "center",
  },
  grid: { width: 16, height: 16, gap: 2 },
  small: { transform: [{ scale: 0.875 }], width: 16, height: 16 },
  row: { flexDirection: "row", gap: 2 },
  dot: { width: 4, height: 4, borderRadius: radius.pill },
});
export function Busy({ color, style, size, accessibilityLabel = "Loading" }) {
  const { c } = useDesign();
  const dots = useRef(
    Array.from(
      { length: 9 },
      (_, i) => new Animated.Value(i % 3 === 0 ? 1 : 0.4),
    ),
  ).current;
  useEffect(() => {
    let active = true;
    let loops = [];
    const update = (reduce) => {
      loops.forEach((loop) => loop.stop());
      dots.forEach((dot, i) => dot.setValue(i % 3 === 0 ? 1 : 0.4));
      if (reduce || !active) return;
      loops = dots.map((dot, i) =>
        Animated.loop(
          Animated.sequence([
            Animated.delay((i * 170) % 650),
            Animated.timing(dot, {
              toValue: 1,
              duration: 450,
              useNativeDriver: true,
            }),
            Animated.timing(dot, {
              toValue: 0.35,
              duration: 650,
              useNativeDriver: true,
            }),
          ]),
        ),
      );
      loops.forEach((loop) => loop.start());
    };
    update(reduceMotion.get());
    const unsubscribe = reduceMotion.subscribe(() => update(reduceMotion.get()));
    return () => {
      active = false;
      loops.forEach((loop) => loop.stop());
      unsubscribe();
    };
  }, [dots]);
  return (
    <View
      style={[busyStyles.grid, size === "small" && busyStyles.small, style]}
      accessibilityRole="progressbar"
      accessibilityLabel={accessibilityLabel}
    >
      {[0, 1, 2].map((row) => (
        <View key={row} style={busyStyles.row}>
          {[0, 1, 2].map((column) => (
            <Animated.View
              key={column}
              style={[
                busyStyles.dot,
                {
                  backgroundColor: color || c.ink,
                  opacity: dots[row * 3 + column],
                },
              ]}
            />
          ))}
        </View>
      ))}
    </View>
  );
}
const shapes = {
  path: Path,
  rect: Rect,
  circle: Circle,
  line: Line,
  polyline: Polyline,
  polygon: Polygon,
  ellipse: Ellipse,
};
export function Icon({ name, color, size = 20 }) {
  const { c } = useDesign();
  return (
    <Svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke={color || c.ink}
      strokeWidth={g.iconStroke}
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      {(icons[name] || icons.folders).map(([kind, props], index) => {
        const Shape = shapes[kind];
        return <Shape key={index} {...props} />;
      })}
    </Svg>
  );
}
export const PLACEHOLDER_GLYPH_MIN = 48;
const glyph = brandDrawings.display;
export function BrandArch({ size, band, door, style }) {
  return (
    <Svg width={size} height={size} viewBox={brandGlyphBox} style={style}>
      <Path d={glyph.arch} fill={band} />
      <Path d={glyph.door} fill={door || band} />
    </Svg>
  );
}
// The one "no image yet" look for every gallery surface; desktop mirrors it in .photo-open.
export function MediaPlaceholder({ size, video = false, label }) {
  const { s, c } = useDesign();
  return (
    <View style={s.mediaPlaceholder}>
      {size >= PLACEHOLDER_GLYPH_MIN &&
        (video ? (
          <Icon name="play" size={20} color={c.line} />
        ) : (
          <BrandArch size={20} band={c.line} />
        ))}
      {!!label && (
        <Text numberOfLines={1} style={s.caption}>
          {label}
        </Text>
      )}
    </View>
  );
}
export function Logo({ size = 76, breathe = false }) {
  const drawing = brandDrawing(size);
  const door = useBreathe(breathe);
  return (
    <View style={{ width: size, height: size }}>
      <Svg width={size} height={size} viewBox={drawing.viewBox}>
        <Rect {...drawing.tile} fill={brandMark.tile} />
        <Path d={drawing.arch} fill={brandMark.arch} />
      </Svg>
      <Animated.View style={[StyleSheet.absoluteFill, { opacity: door }]}>
        <Svg width={size} height={size} viewBox={drawing.viewBox}>
          <Path d={drawing.door} fill={brandMark.door} />
        </Svg>
      </Animated.View>
    </View>
  );
}
export function BrandActivity() {
  const { active } = useDesign();
  return (
    <View
      style={busyStyles.brandSlot}
      accessible={!!active}
      accessibilityRole={active ? "progressbar" : undefined}
      accessibilityLabel={active ? "Updating" : undefined}
    >
      <Logo size={g.screenTitleLogo} breathe={!!active} />
    </View>
  );
}
const AnimatedPath = Animated.createAnimatedComponent(Path);
function DrawnArch({ size, progress, door, band, inner }) {
  const offset = progress.interpolate({
    inputRange: [0, 1],
    outputRange: [brandDrawLength, 0],
    extrapolate: "clamp",
  });
  return (
    <View style={{ width: size, height: size }}>
      <Svg width={size} height={size} viewBox={brandGlyphBox}>
        {brandDraw.map((d) => (
          <AnimatedPath
            key={d}
            d={d}
            fill="none"
            stroke={band}
            strokeWidth={brandDrawWidth}
            strokeDasharray={[brandDrawLength, brandDrawLength]}
            strokeDashoffset={offset}
          />
        ))}
      </Svg>
      <Animated.View style={[StyleSheet.absoluteFill, { opacity: door }]}>
        <Svg width={size} height={size} viewBox={brandGlyphBox}>
          <Path d={glyph.door} fill={inner} />
        </Svg>
      </Animated.View>
    </View>
  );
}
export function PullArch({ pull, refreshing }) {
  const { c } = useDesign();
  const dark = c === palettes.dark;
  const full = useRef(new Animated.Value(1)).current;
  const breathing = useBreathe(refreshing);
  const lit = pull.interpolate({
    inputRange: [0, 0.999, 1],
    outputRange: [0, 0, 1],
    extrapolate: "clamp",
  });
  return (
    <DrawnArch
      size={28}
      progress={refreshing ? full : pull}
      door={refreshing ? breathing : lit}
      band={dark ? brandMark.arch : brandMark.tile}
      inner={dark ? brandMark.door : brandMark.tile}
    />
  );
}
export function LaunchHold({ leaving = false, onLeft }) {
  const { c } = useDesign();
  const dark = c === palettes.dark;
  const { exit, easing, reduce } = useMotion();
  const door = useBreathe(!leaving);
  const fade = useRef(new Animated.Value(1)).current;
  useEffect(() => {
    if (!leaving) return;
    Animated.timing(fade, { toValue: 0, duration: exit, easing, useNativeDriver: true }).start(() => onLeft?.());
  }, [leaving]);
  return (
    <Animated.View
      pointerEvents="none"
      accessible={!leaving}
      importantForAccessibility={leaving ? "no-hide-descendants" : "auto"}
      accessibilityRole="progressbar"
      accessibilityLabel="Starting"
      style={[busyStyles.launch, { backgroundColor: c.paper, opacity: fade }]}
    >
      <View style={{ width: 160, height: 160 }}>
        <Svg width={160} height={160} viewBox={brandSplashBox}>
          <Path d={glyph.arch} fill={dark ? brandMark.arch : brandMark.tile} />
        </Svg>
        <Animated.View style={[StyleSheet.absoluteFill, { opacity: reduce ? 1 : door }]}>
          <Svg width={160} height={160} viewBox={brandSplashBox}>
            <Path d={glyph.door} fill={dark ? brandMark.door : brandMark.tile} />
          </Svg>
        </Animated.View>
      </View>
    </Animated.View>
  );
}
export function Eyebrow({ children, style }) {
  const { s } = useDesign();
  return (
    <Text accessibilityRole="header" style={[s.eyebrow, style]}>
      {children}
    </Text>
  );
}
// A section the page's title already names keeps its label for screen readers only.
export function Section({ label, titled = false, children }) {
  const { s } = useDesign();
  return (
    <View style={s.section}>
      {!!label && <Eyebrow style={titled && s.spokenOnly}>{label}</Eyebrow>}
      {children}
    </View>
  );
}
export function FolderGlance({ cells, label }) {
  const { s } = useDesign();
  return (
    <View accessible accessibilityLabel={label} style={[s.group, s.statsGrid]}>
      {cells.map(([name, value]) => (
        <View key={name} style={s.statCellGlance}>
          <Text style={s.caption}>{name}</Text>
          <Text style={s.statValue}>{value}</Text>
        </View>
      ))}
    </View>
  );
}
export function ScreenTitle({
  children,
  detail = false,
  subtitle,
  contentIcon,
}) {
  const { s, wide } = useDesign();
  const flight = useFlight(detail && wide && contentIcon ? "folder" : null);
  return (
    <View style={s.screenTitle}>
      {contentIcon ? (
        <Animated.View ref={flight.frame} style={[s.tile, wide && s.detailTile, flight.style]}>
          <Icon name={contentIcon} size={wide ? 20 : 16} />
        </Animated.View>
      ) : (
        !wide && <BrandActivity />
      )}
      {detail || subtitle != null ? (
        <View style={[s.flex, s.stack]}>
          <Text
            accessibilityRole="header"
            numberOfLines={wide ? undefined : 1}
            style={detail ? s.detailTitle : s.title}
          >
            {children}
          </Text>
          {subtitle != null && <Text style={s.caption}>{subtitle}</Text>}
        </View>
      ) : (
        <Text accessibilityRole="header" style={[s.title, s.flex]}>
          {children}
        </Text>
      )}
    </View>
  );
}
const AnimatedPressable = Animated.createAnimatedComponent(Pressable);
export function PressScale({ style, scale = true, onPressIn, onPressOut, ...props }) {
  const { reduce, easing } = useMotion();
  const value = useRef(new Animated.Value(1)).current;
  const [pressed, setPressed] = useState(false);
  return (
    <AnimatedPressable
      {...props}
      onPressIn={(event) => {
        setPressed(true);
        value.stopAnimation();
        value.setValue(scale && !reduce ? motion.pressScale : 1);
        onPressIn?.(event);
      }}
      onPressOut={(event) => {
        setPressed(false);
        Animated.timing(value, {
          toValue: 1,
          duration: reduce ? 0 : motion.fast,
          easing,
          useNativeDriver: true,
        }).start();
        onPressOut?.(event);
      }}
      style={[typeof style === "function" ? style({ pressed }) : style, { transform: [{ scale: value }] }]}
    />
  );
}
export function Button({
  label,
  onPress,
  primary = false,
  iconOnly = false,
  disabled = false,
  busy = false,
  icon,
  size = "normal",
  danger = false,
  activity = false,
  swap = false,
  ghost = false,
  reason,
  onReason,
}) {
  const { s, c } = useDesign();
  const sheet = useContext(SheetAction);
  const explained = disabled && !!reason;
  const filled = primary || danger;
  const ink = filled ? c.onAccent : c.ink;
  const small = size === "small";
  return (
    <PressScale
      scale={!disabled && !busy && !ghost}
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityHint={explained ? reason : undefined}
      accessibilityState={{
        disabled: disabled || busy,
        busy: busy || activity,
      }}
      disabled={(disabled && !explained) || busy}
      onPress={
        explained
          ? () => onReason?.(reason)
          : () => {
              sheet?.press(null);
              onPress?.();
            }
      }
      hitSlop={small ? 8 : undefined}
      style={({ pressed }) => [
        s.button,
        small && s.smallButton,
        iconOnly && (small ? s.smallIconButton : s.iconButton),
        primary && s.primary,
        danger && s.dangerButton,
        ghost && s.ghostButton,
        pressed && !disabled && !busy && (filled ? s.pressedFade : s.pressed),
        (disabled || busy) && s.disabled,
      ]}
    >
      {busy || activity ? (
        <Busy color={ink} />
      ) : icon ? (
        swap ? (
          <Pop key={icon}>
            <Icon name={icon} size={small ? g.buttonSmallIcon : g.buttonIcon} color={ink} />
          </Pop>
        ) : (
          <Icon name={icon} size={small ? g.buttonSmallIcon : g.buttonIcon} color={ink} />
        )
      ) : null}
      {!iconOnly && (
        <Text style={[s.buttonLabel, filled && s.primaryLabel]}>
          {label}
        </Text>
      )}
    </PressScale>
  );
}
function FieldNote({ hint, error }) {
  const { s } = useDesign();
  if (error) return <InlineMessage tone="error">{error}</InlineMessage>;
  return hint ? <Text style={s.hint}>{hint}</Text> : null;
}
export function Field({ label, icon, hint, error, onFocus, onBlur, ...props }) {
  const input = useRef(null);
  const focus = useContext(FieldFocus);
  const { s, c } = useDesign();
  return (
    <View style={s.section}>
      <Text style={s.heading}>{label}</Text>
      <View style={s.fieldBody}>
        <View style={icon && [s.inputShell, !!error && s.inputInvalid]}>
          {icon && <Icon name={icon} color={c.mute} />}
          <TextInput
            ref={input}
            onFocus={(event) => {
              focus?.focus(input.current);
              onFocus?.(event);
            }}
            onBlur={(event) => {
              focus?.blur(input.current);
              onBlur?.(event);
            }}
            accessibilityLabel={label}
            accessibilityHint={error || hint}
            placeholderTextColor={c.mute}
            style={icon ? [s.input, s.inputEmbedded] : [s.input, !!error && s.inputInvalid]}
            autoCapitalize="none"
            autoCorrect={false}
            {...props}
          />
        </View>
        <FieldNote hint={hint} error={error} />
      </View>
    </View>
  );
}
export function FeatureRow({ icon, title, children }) {
  const { s } = useDesign();
  return (
    <View style={s.featureRow}>
      <View style={[s.tile, s.tileLarge]}>
        <Icon name={icon} />
      </View>
      <View style={[s.flex, s.stack]}>
        <Text style={s.heading}>{title}</Text>
        <Text style={s.text}>{children}</Text>
      </View>
    </View>
  );
}
export function StepIndicator({ step, count = 3 }) {
  const { s } = useDesign();
  return (
    <View
      accessibilityLabel={`Step ${step + 1} of ${count}`}
      style={s.stepIndicator}
    >
      {Array.from({ length: count }, (_, index) => (
        <View
          key={index}
          style={[s.stepDot, index === step && s.stepDotActive]}
        />
      ))}
    </View>
  );
}
export function CodeInput({ label, hint, error, value, onChangeText, editable = true, eyebrow = false, autofill = true, autoFocus = false }) {
  const { s, c } = useDesign();
  const [focused, setFocused] = useState(false);
  const input = useRef(null);
  const focus = useContext(FieldFocus);
  return (
    <View style={s.section}>
      {eyebrow ? (
        <Eyebrow style={s.centerText}>{label}</Eyebrow>
      ) : (
        <Text style={s.heading}>{label}</Text>
      )}
      <View style={s.fieldBody}>
        <Pressable
          onPress={() => input.current?.focus()}
          accessible={false}
          style={s.codeControl}
        >
          <View
            pointerEvents="none"
            accessible={false}
            accessibilityElementsHidden
            importantForAccessibility="no-hide-descendants"
            style={[s.codeCells, eyebrow && s.codeCellsCentered]}
          >
            {Array.from({ length: 6 }, (_, index) => (
              <React.Fragment key={index}>
                {index === 3 && <Text style={s.codeSeparator}>–</Text>}
                <View
                  style={[
                    s.codeCell,
                    !!error && s.inputInvalid,
                    focused &&
                      Math.min(value.length, 5) === index &&
                      s.controlFocused,
                  ]}
                >
                  <Text style={s.codeDigit}>
                    {value[index] ||
                      (focused && value.length === index ? "│" : "")}
                  </Text>
                </View>
              </React.Fragment>
            ))}
          </View>
          <TextInput
            ref={input}
            value={value}
            editable={editable}
            autoFocus={autoFocus}
            accessibilityLabel={label}
            accessibilityHint={error || hint}
            onChangeText={(next) =>
              onChangeText(next.replace(/[^0-9]/g, "").slice(0, 6))
            }
            keyboardType="number-pad"
            textContentType={autofill ? "oneTimeCode" : "none"}
            autoComplete={autofill ? "one-time-code" : "off"}
            autoCorrect={false}
            caretHidden
            selectionColor={c.accent}
            style={s.codeCapture}
            onFocus={() => {
              setFocused(true);
              focus?.focus(input.current);
            }}
            onBlur={() => {
              setFocused(false);
              focus?.blur(input.current);
            }}
          />
        </Pressable>
        <FieldNote hint={hint} error={error} />
      </View>
    </View>
  );
}
export function Card({
  title,
  children,
  actions,
  available = false,
  danger = false,
  grouped = false,
  divider = false,
}) {
  const { s } = useDesign();
  const content = React.Children.toArray(children);
  const tall =
    grouped &&
    (title ? content.length > 0 : content.some((child) => !!child?.props?.description));
  return (
    <View
      style={[
        grouped ? s.settingRow : s.card,
        tall && s.settingRowTall,
        available && s.available,
        danger && s.dangerCard,
        divider && s.separator,
        actions && s.settingWithActions,
      ]}
    >
      {actions ? (
        <>
          <View style={s.settingDescription}>
            {title ? <Text style={s.heading}>{title}</Text> : null}
            {children}
          </View>
          <View style={s.settingActions}>{actions}</View>
        </>
      ) : (
        <>
          {title ? <Text style={s.heading}>{title}</Text> : null}
          {children}
        </>
      )}
    </View>
  );
}
export function InlineMessage({ tone = "neutral", icon, children }) {
  const { s, c } = useDesign();
  const ink = tone === "error" ? c.danger : tone === "warning" ? c.warning : c.soft;
  return (
    <View
      accessibilityRole={tone === "error" ? "alert" : undefined}
      accessibilityLiveRegion={tone === "error" ? "polite" : undefined}
      style={[s.message, tone === "warning" && s.messageWarning, tone === "error" && s.messageError]}
    >
      <View style={s.messageIcon}>
        <Icon name={icon || (tone === "neutral" ? "info" : "alert")} size={16} color={ink} />
      </View>
      <Text style={[s.messageText, { color: ink }]}>{children}</Text>
    </View>
  );
}
export function EmptyState({ icon, title, text, action }) {
  const { s, c } = useDesign();
  return (
    <View style={s.empty}>
      {icon === "arca" ? (
        <BrandArch size={40} band={c.line} door={c.accent} />
      ) : (
        <Icon name={icon} size={24} color={c.mute} />
      )}
      <Text style={[s.heading, s.centerText]}>{title}</Text>
      <Text style={[s.text, s.centerText]}>{text}</Text>
      {action}
    </View>
  );
}
export function LibraryState({ kind, state, hubName, error, text, retry, devices }) {
  const { s } = useDesign();
  const shown = libraryState(kind, state, { hubName, error });
  return (
    <EmptyState
      icon={shown.icon}
      title={shown.title}
      text={text || shown.text}
      action={
        <>
          {!!shown.retry && !!retry && <Button label="Retry" icon="refresh" onPress={retry} />}
          {!!shown.devices && !!devices && <Button label="Open Devices" onPress={devices} />}
          {!!shown.hint && <Text style={[s.caption, s.centerText]}>{shown.hint}</Text>}
        </>
      }
    />
  );
}
export function OfflineNote({ children }) {
  return <InlineMessage icon="wifi-off">{`Offline · ${children}`}</InlineMessage>;
}
export function OfflineEmpty({ icon, title, text, retry, devices }) {
  return (
    <EmptyState
      icon={icon}
      title={title}
      text={text}
      action={
        <>
          {!!retry && <Button label="Retry" icon="refresh" onPress={retry} />}
          {!!devices && <Button label="Open Devices" onPress={devices} />}
        </>
      }
    />
  );
}
export function Tag({ children, variant }) {
  const { s } = useDesign();
  return (
    <View
      style={[
        s.machineTag,
        variant === "hub" && s.hubTag,
        variant === "self" && s.selfTag,
      ]}
    >
      <Text
        style={[
          s.machineTagText,
          variant === "hub" && s.hubTagText,
          variant === "self" && s.selfTagText,
        ]}
      >
        {children}
      </Text>
    </View>
  );
}

export function HistoryGlyph({ row }) {
  const { s, c } = useDesign();
  const tone = historyTone(row);
  return (
    <View style={s.leadSlot}>
      <View style={[s.historyGlyph, tone === "warning" && s.tileWarning, tone === "neutral" && s.tileNeutral]}>
        <Icon
          name={row.deleted ? "trash" : row.path.includes(".conflict-") ? "conflict" : "revision"}
          size={16}
          color={row.deleted ? c.soft : tone === "warning" ? c.warning : c.accent}
        />
      </View>
    </View>
  );
}

export function Badge({ children, iconOnly = false }) {
  const { s, c } = useDesign();
  const error = ["Needs attention", "Removed"].includes(children);
  const warning = ["Incomplete", "Paused"].includes(children);
  const success = children === "Up to date";
  return (
    <ChangeFade token={children}>
    <View
      style={[
        s.badge,
        iconOnly && s.badgeIcon,
        !success && s.badgeNeutral,
        children === "Syncing" && s.badgeBusy,
        warning && s.badgeWarning,
        error && s.badgeError,
      ]}
      accessible={iconOnly || undefined}
      accessibilityLabel={iconOnly ? children : undefined}
    >
      {success && <Icon name="check-circle" size={g.pillIcon} color={c.okFg} />}
      {children === "Current" && (
        <Icon name="check" size={g.pillIcon} color={c.soft} />
      )}
      {children === "Linked" && (
        <Icon name="link" size={g.pillIcon} color={c.soft} />
      )}
      {children === "Syncing" && <Busy size="small" color={c.accent} />}
      {iconOnly &&
        !success &&
        !["Syncing", "Current", "Linked"].includes(children) && (
          <Icon
            name={
              error
                ? "alert"
                : ["Paused", "Disabled"].includes(children)
                  ? "pause"
                  : "clock"
            }
            size={g.pillIcon}
            color={error ? c.danger : warning ? c.warning : c.soft}
          />
        )}
      {!iconOnly && (
        <Text
          style={[
            s.badgeText,
            !success && s.badgeNeutralText,
            warning && s.badgeWarningText,
            error && s.errorText,
          ]}
        >
          {children}
        </Text>
      )}
    </View>
    </ChangeFade>
  );
}

export function Toggle({
  label,
  description,
  value,
  onChange,
  disabled = false,
}) {
  const { s, c } = useDesign();
  const { duration, easing } = useMotion();
  const slide = useRef(new Animated.Value(value ? 1 : 0)).current;
  useEffect(() => {
    Animated.timing(slide, {
      toValue: value ? 1 : 0,
      duration: duration(motion.fast),
      easing,
      useNativeDriver: true,
    }).start();
  }, [value]);
  return (
    <Pressable
      accessibilityRole="switch"
      accessibilityLabel={label}
      accessibilityHint={description}
      accessibilityState={{ checked: value, disabled }}
      disabled={disabled}
      onPress={() => onChange(!value)}
      style={({ pressed }) => [s.row, s.toggleRow, description && s.settingRowTall, pressed && s.pressed]}
    >
      <View style={s.flex}>
        <Text style={s.heading}>{label}</Text>
        {description && <Text style={s.caption}>{description}</Text>}
      </View>
      <View style={[s.switchTarget, disabled && s.disabled]}>
        <View style={s.switchTrack}>
          <Animated.View style={[s.switchFill, { opacity: slide }]} />
          <Animated.View
            style={[
              s.switchThumb,
              { transform: [{ translateX: slide.interpolate({ inputRange: [0, 1], outputRange: [0, I18nManager.isRTL ? -g.switchTravel : g.switchTravel] }) }] },
            ]}
          />
        </View>
      </View>
    </Pressable>
  );
}
export function Scrub({ position, duration, seek, near, onActive, onDragging, accessibility, strip, track, fill, knob, times }) {
  const [width, setWidth] = useState(0);
  const [drag, setDrag] = useState(null);
  const [, settle] = useState(0);
  const live = useRef(null);
  live.current = { width, duration, seek, onActive, onDragging };
  const dragRef = useRef(null);
  const held = useRef(null);
  const timer = useRef(null);
  useEffect(
    () => () => {
      clearTimeout(timer.current);
      if (dragRef.current) live.current.onDragging?.(false);
    },
    [],
  );
  const show = (next) => {
    dragRef.current = next;
    setDrag(next);
    live.current.onDragging?.(!!next);
    if (next) live.current.onActive?.();
  };
  const handlers = useMemo(
    () =>
      PanResponder.create({
        onStartShouldSetPanResponder: () => true,
        onMoveShouldSetPanResponder: () => true,
        onPanResponderTerminationRequest: () => !dragRef.current,
        onPanResponderGrant: (event) => show(scrubGrant(event.nativeEvent.locationX, live.current.width, I18nManager.isRTL)),
        onPanResponderMove: (_, gesture) => dragRef.current && show(scrubMove(dragRef.current, gesture.dx, gesture.dy)),
        onPanResponderRelease: () => {
          const target = scrubTarget(dragRef.current, live.current.duration);
          if (target != null) {
            held.current = { target, at: Date.now() };
            clearTimeout(timer.current);
            timer.current = setTimeout(() => {
              held.current = null;
              settle((n) => n + 1);
            }, SCRUB_SETTLE_MS);
          }
          show(null);
          if (target != null) live.current.seek(target);
        },
        onPanResponderTerminate: () => show(null),
      }).panHandlers,
    [],
  );
  const landing = scrubHeld(held.current, position, Date.now(), near);
  if (landing == null) held.current = null;
  const shown = scrubShown(drag, landing ?? position, duration);
  const percent = scrubPercent(shown, duration);
  return (
    <>
      <View accessible {...accessibility} onLayout={(event) => setWidth(event.nativeEvent.layout.width)} {...handlers} style={strip}>
        <View pointerEvents="none" style={track}>
          <View style={[fill, { width: percent }]} />
        </View>
        <View pointerEvents="none" style={[knob, { left: percent }]} />
      </View>
      {times(shown)}
    </>
  );
}

export function Breadcrumbs({ name, directory, onChange }) {
  const { s, c } = useDesign();
  const strip = useRef(null);
  const toEnd = () => strip.current?.scrollToEnd({ animated: false });
  const parts = directory.split("/").filter(Boolean);
  const crumbs = [
    { label: name, path: "" },
    ...parts.map((label, i) => ({
      label,
      path: parts.slice(0, i + 1).join("/") + "/",
    })),
  ];
  return (
    <ScrollView
      ref={strip}
      horizontal
      showsHorizontalScrollIndicator={false}
      onLayout={toEnd}
      onContentSizeChange={toEnd}
      contentContainerStyle={s.breadcrumb}
    >
      <Icon name="folders" size={12} color={c.mute} />
      {crumbs.map((crumb, i) => (
        <React.Fragment key={crumb.path}>
          {i > 0 && <Icon name="chevron" size={12} color={c.mute} />}
          {i === crumbs.length - 1 ? (
            <Text accessibilityRole="text" style={s.caption}>
              {crumb.label}
            </Text>
          ) : (
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={`Open ${crumb.label}`}
              style={({ pressed }) => [s.breadcrumbButton, pressed && s.pressedFade]}
              onPress={() => onChange(crumb.path)}
            >
              <Text style={[s.caption, s.active]}>{crumb.label}</Text>
            </Pressable>
          )}
        </React.Fragment>
      ))}
    </ScrollView>
  );
}

const AnimatedSafeArea = Animated.createAnimatedComponent(SafeAreaView);
const SheetSlot = createContext(null);
// A list in a sheet asks for its next page this far before its end.
const SHEET_END_REACH = 240;
export function SheetFooter({ children }) {
  const place = useContext(SheetSlot);
  useLayoutEffect(() => {
    place?.(children);
  });
  useLayoutEffect(() => () => place?.(null), [place]);
  return place ? null : children;
}
export function Sheet({
  overlay,
  title,
  subtitle,
  icon,
  lead,
  menu = false,
  onClose,
  children,
  busy = false,
  notice = null,
  centered = false,
  closing = false,
  onExited,
  onBack,
  onEndReached,
}) {
  const { s, c, wide } = useDesign();
  const { duration, easing, enterEasing } = useMotion();
  const progress = useRef(new Animated.Value(0)).current;
  const leaving = useRef(false);
  const dialog = wide || centered;
  const [height, setHeight] = useState(null);
  const [footer, setFooter] = useState(null);
  const [pressed, setPressed] = useState(null);
  const armed = useRef(false);
  const action = useMemo(
    () => ({
      busy,
      pressed,
      press: (label) => {
        if (busy) return;
        armed.current = !!label;
        setPressed(label);
      },
    }),
    [busy, pressed],
  );
  useEffect(() => {
    if (busy && !armed.current) setPressed(null);
    if (!busy) setPressed(null);
    armed.current = false;
  }, [busy]);
  useEffect(() => {
    armed.current = false;
    setPressed(null);
  }, [title]);
  const animate = (to, ms, then) =>
    Animated.timing(progress, {
      toValue: to,
      duration: duration(ms),
      easing: to ? enterEasing : easing,
      useNativeDriver: true,
    }).start(({ finished }) => finished && then?.());
  // A bottom sheet travels its own height, so it starts once measured; dialogs start at once.
  useEffect(() => {
    if (dialog || height != null) animate(1, motion.enter);
  }, [dialog, height != null]);
  // Only the parent's closing prop animates out, so a refused close never leaves an invisible modal.
  useEffect(() => {
    if (closing) {
      leaving.current = true;
      animate(0, motion.exit, onExited);
    } else if (leaving.current) {
      leaving.current = false;
      animate(1, motion.enter);
    }
  }, [closing]);
  const dismiss = () => {
    if (busy || leaving.current) return;
    onClose?.();
  };
  const retreat = () => {
    if (busy || leaving.current) return;
    (onBack || onClose)?.();
  };
  const dismissRef = useRef(retreat);
  dismissRef.current = retreat;
  const grabber = useRef(
    PanResponder.create({
      onStartShouldSetPanResponder: () => true,
      onPanResponderRelease: (_, gesture) => {
        if (draggedDown(gesture)) dismissRef.current();
      },
    }),
  ).current;
  const panel = dialog
    ? {
        opacity: progress,
        transform: [
          {
            scale: progress.interpolate({
              inputRange: [0, 1],
              outputRange: [motion.dialogScale, 1],
            }),
          },
        ],
      }
    : {
        transform: [
          {
            translateY: progress.interpolate({
              inputRange: [0, 1],
              outputRange: [height ?? 1000, 0],
            }),
          },
        ],
      };
  return (
    <Modal
      visible
      animationType="none"
      supportedOrientations={["portrait", "landscape-left", "landscape-right"]}
      transparent
      presentationStyle="overFullScreen"
      onRequestClose={retreat}
    >
      <View style={s.modalRoot} pointerEvents={closing ? "none" : "auto"}>
        <Animated.View
          pointerEvents="none"
          style={[s.modalBackdrop, { opacity: progress }]}
        />
        <KeyboardPane
          style={[s.modalOverlay, centered && s.modalOverlayCentered]}
        >
          <Pressable
            accessible={false}
            importantForAccessibility="no"
            onPress={retreat}
            style={s.modalScrim}
          />
          <AnimatedSafeArea
            style={[s.modalPanel, centered && s.confirmPanel, panel]}
            onLayout={(event) => {
              const measured = event.nativeEvent.layout.height;
              setHeight((known) => known ?? measured);
            }}
          >
            {!dialog && (
              <View {...grabber.panHandlers} style={s.sheetGrabber}>
                <View style={s.sheetHandle} />
              </View>
            )}
            {!!title && (
              <View style={s.sheetHeader}>
                {!!onBack && (
                  <Button label="Back" ghost icon="back" iconOnly disabled={busy} onPress={onBack} />
                )}
                {!!lead && !onBack && lead}
                {!!icon && !lead && !onBack && (
                  <View style={s.tile}>
                    <Icon name={icon} size={16} color={c.accent} />
                  </View>
                )}
                <View style={s.flex}>
                  <Text
                    accessibilityRole="header"
                    numberOfLines={2}
                    style={s.heading}
                  >
                    {title}
                  </Text>
                  {!!subtitle && (
                    <Text numberOfLines={1} style={s.caption}>
                      {subtitle}
                    </Text>
                  )}
                </View>
                {!onBack && (
                  <Button
                    label="Close"
                    ghost
                    icon="close"
                    iconOnly
                    disabled={busy}
                    onPress={dismiss}
                  />
                )}
              </View>
            )}
            <KeyboardScrollView
              style={s.sheetScroll}
              contentContainerStyle={menu ? s.sheetMenu : s.content}
              keyboardShouldPersistTaps="handled"
              onScroll={
                onEndReached &&
                (({ nativeEvent: { contentOffset, layoutMeasurement, contentSize } }) => {
                  if (contentOffset.y + layoutMeasurement.height >= contentSize.height - SHEET_END_REACH)
                    onEndReached();
                })
              }
            >
              {!!notice && <View style={menu ? s.sheetNotice : undefined}>{notice}</View>}
              <SheetAction.Provider value={action}>
                <SheetSlot.Provider value={setFooter}>{children}</SheetSlot.Provider>
              </SheetAction.Provider>
            </KeyboardScrollView>
            {footer != null && (
              <SheetAction.Provider value={action}>
                <View style={s.sheetFooter}>{footer}</View>
              </SheetAction.Provider>
            )}
          </AnimatedSafeArea>
          {overlay}
        </KeyboardPane>
      </View>
    </Modal>
  );
}
export const NAME_MISMATCH = "Doesn’t match yet: type the name exactly as shown.";
// Same anatomy as the desktop confirmation dialog: icon tile, title, description, Cancel and one action.
export function ConfirmDialog({
  title,
  message,
  label,
  icon = "alert",
  destructive = false,
  confirmName,
  confirmLabel,
  closing = false,
  onExited,
  onConfirm,
  onCancel,
}) {
  const { s } = useDesign();
  const [typed, setTyped] = useState("");
  useEffect(() => {
    if (!closing) setTyped("");
  }, [closing, confirmName]);
  return (
    <Sheet centered onClose={onCancel} closing={closing} onExited={onExited}>
      <View style={s.confirmHeader}>
        <View style={s.tile}>
          <Icon name={icon} size={16} />
        </View>
        <View style={[s.flex, s.stack, s.confirmCopy]}>
          <Text accessibilityRole="header" style={s.heading}>
            {title}
          </Text>
          <Text style={s.text}>{message}</Text>
        </View>
      </View>
      {confirmName != null && (
        <Field
          label={confirmLabel}
          value={typed}
          onChangeText={setTyped}
          autoComplete="off"
          hint={typed !== confirmName ? NAME_MISMATCH : undefined}
        />
      )}
      <View style={s.confirmActions}>
        <Button
          label={label}
          primary
          danger={destructive}
          disabled={confirmName != null && typed !== confirmName}
          onPress={onConfirm}
        />
        <Button label="Cancel" onPress={onCancel} />
      </View>
    </Sheet>
  );
}

export function SelectionBar({ count, linked, full, reason, onClear, onDelete, leaving = false, onLeft }) {
  const { s } = useDesign();
  const seen = useRef({ current: false }).current;
  const note = selectionNote({ linked, full, reason });
  useEffect(() => {
    if (note === SELECTION_LIMIT_REASON) announce(note);
  }, [note]);
  return (
    <RiseOnce seen={seen} leaving={leaving} onLeft={onLeft} style={s.selectionBar}>
      <View style={s.row}>
        <Text accessibilityLiveRegion="polite" style={[s.caption, s.flex]}>
          {`${count} selected`}
        </Text>
        <Button label="Clear" onPress={onClear} />
        <Button label="Delete…" disabled={!linked} onPress={onDelete} />
      </View>
      {!!note && <Text style={s.caption}>{note}</Text>}
    </RiseOnce>
  );
}

export function ActionRow({
  label,
  icon,
  onPress,
  disabled,
  danger,
  divider,
  note,
}) {
  const { s, c } = useDesign();
  const sheet = useContext(SheetAction);
  const running = !!sheet?.busy && sheet.pressed === label;
  return (
    <PressScale
      scale={false}
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityHint={note}
      accessibilityState={{ disabled: !!disabled || running, busy: running }}
      disabled={disabled || running}
      onPress={() => {
        sheet?.press(label);
        onPress?.();
      }}
      style={({ pressed }) => [
        s.actionRow,
        divider && s.separator,
        pressed && !disabled && s.pressed,
        disabled && !running && s.disabled,
      ]}
    >
      {running ? (
        <View style={s.actionRowMark}>
          <Busy color={danger ? c.danger : c.soft} accessibilityLabel={label} />
        </View>
      ) : (
        <Icon name={icon} size={g.buttonIcon} color={danger ? c.danger : c.soft} />
      )}
      {note ? (
        <View style={s.flex}>
          <Text style={[s.buttonLabel, danger && s.errorText]}>{label}</Text>
          <Text style={s.caption}>{note}</Text>
        </View>
      ) : (
        <Text style={[s.buttonLabel, s.flex, danger && s.errorText]}>
          {label}
        </Text>
      )}
    </PressScale>
  );
}

export function StatusRow({
  busy = false,
  icon = "image",
  title,
  caption,
  action,
}) {
  const { s, c } = useDesign();
  return (
    <View style={[s.card, s.folderRow]}>
      <View style={s.tile}>
        {busy ? (
          <Busy color={c.accent} />
        ) : (
          <Icon name={icon} size={16} color={c.accent} />
        )}
      </View>
      <View style={[s.flex, s.stack]}>
        <Text style={s.rowTitle}>{title}</Text>
        {!!caption && <Text style={s.caption}>{caption}</Text>}
      </View>
      {action}
    </View>
  );
}

export function DownloadGlyph({ glyph }) {
  const { s, c } = useDesign();
  if (!glyph) return null;
  return (
    <View accessible accessibilityLabel={glyph.label} style={s.videoGlyph}>
      {glyph.icon ? <Icon name={glyph.icon} size={20} color={c.mute} /> : <ProgressRing fraction={glyph.ring} size={16} thickness={2} />}
    </View>
  );
}

export function ProgressRing({ fraction, size = 46, thickness = 2, radius = null }) {
  const { c } = useDesign();
  const { duration, enterEasing } = useMotion();
  const value = useRef(new Animated.Value(fraction)).current;
  useEffect(() => {
    Animated.timing(value, {
      toValue: fraction,
      duration: duration(motion.enter),
      easing: enterEasing,
      useNativeDriver: radius == null,
    }).start();
  }, [fraction]);
  if (radius != null) {
    const side = size - thickness;
    const corner = Math.min(radius - thickness / 2, side / 2);
    const straight = side - 2 * corner;
    const length = 4 * straight + 2 * Math.PI * corner;
    const outline = `M${size / 2} ${thickness / 2}h${straight / 2}a${corner} ${corner} 0 0 1 ${corner} ${corner}v${straight}a${corner} ${corner} 0 0 1 ${-corner} ${corner}h${-straight}a${corner} ${corner} 0 0 1 ${-corner} ${-corner}v${-straight}a${corner} ${corner} 0 0 1 ${corner} ${-corner}z`;
    return (
      <View
        pointerEvents="none"
        accessibilityRole="progressbar"
        accessibilityValue={{ min: 0, max: 100, now: Math.round(fraction * 100) }}
        style={{ position: "absolute", width: size, height: size }}
      >
        <Svg width={size} height={size}>
          <Path d={outline} fill="none" stroke={c.line} strokeWidth={thickness} />
          <AnimatedPath
            d={outline}
            fill="none"
            stroke={c.accent}
            strokeWidth={thickness}
            strokeLinecap="round"
            strokeDasharray={[length, length]}
            strokeDashoffset={value.interpolate({ inputRange: [0, 1], outputRange: [length, 0], extrapolate: "clamp" })}
          />
        </Svg>
      </View>
    );
  }
  const half = size / 2;
  const arc = {
    position: "absolute",
    top: 0,
    width: size,
    height: size,
    borderRadius: half,
    borderWidth: thickness,
    borderColor: "transparent",
    borderTopColor: c.accent,
    borderRightColor: c.accent,
  };
  const right = value.interpolate({
    inputRange: [0, 0.5, 1],
    outputRange: ["-135deg", "45deg", "45deg"],
  });
  const left = value.interpolate({
    inputRange: [0, 0.5, 1],
    outputRange: ["45deg", "45deg", "225deg"],
  });
  return (
    <View
      pointerEvents="none"
      accessibilityRole="progressbar"
      accessibilityValue={{ min: 0, max: 100, now: Math.round(fraction * 100) }}
      style={{ position: "absolute", width: size, height: size }}
    >
      <View
        style={{
          position: "absolute",
          width: size,
          height: size,
          borderRadius: half,
          borderWidth: thickness,
          borderColor: c.line,
        }}
      />
      <View style={{ position: "absolute", left: half, width: half, height: size, overflow: "hidden" }}>
        <Animated.View style={[arc, { left: -half, transform: [{ rotate: right }] }]} />
      </View>
      <View style={{ position: "absolute", left: 0, width: half, height: size, overflow: "hidden" }}>
        <Animated.View style={[arc, { left: 0, transform: [{ rotate: left }] }]} />
      </View>
    </View>
  );
}
export function FolderRow({
  selectable = false,
  selected = false,
  grouped = false,
  divider = false,
  icon = "folders",
  name,
  description,
  status,
  available,
  onPress,
  disabled,
  conflict,
  progress,
  onLongPress,
  favorite,
  onFavorite,
  tag,
}) {
  const { s, c, wide } = useDesign();
  const lead = useRef(null);
  const syncing = status === "Syncing";
  const state = available ? folderState({}) : folderState({ status, conflict });
  const ink = { warning: c.warning, danger: c.danger, neutral: c.soft }[state.tone];
  const tile = (
    <View
      style={[
        s.tile,
        available && s.tileAvailable,
        state.tone === "warning" && s.tileWarning,
        state.tone === "danger" && s.tileDanger,
        state.tone === "neutral" && s.tileNeutral,
      ]}
      accessibilityLabel={syncing ? "Syncing" : undefined}
    >
      {syncing && !(progress > 0) ? (
        <Busy color={c.accent} />
      ) : syncing ? (
        <Icon name={icon} size={16} color={c.accent} />
      ) : (
        <Icon name={state.icon || icon} size={16} color={ink || (available ? c.mute : c.accent)} />
      )}
    </View>
  );
  const contents = (
    <>
      <View ref={lead} style={s.homeLead}>
        {syncing && progress > 0 && <ProgressRing size={g.touchHeight} fraction={Math.min(1, progress)} radius={g.tileRadius + (g.touchHeight - g.touchTile) / 2} />}
        {tile}
      </View>
      <View style={[s.flex, s.stack]}>
        <Text style={s.rowTitle} numberOfLines={1}>{name}</Text>
        {!!(description || state.word) && (
          <RollText style={s.caption} token={`${state.word || ""}|${description || ""}`}>
            {!!state.word && (
              <Text
                style={[
                  s.stateWord,
                  state.tone === "warning" && s.stateWordWarning,
                  state.tone === "danger" && s.stateWordDanger,
                ]}
              >
                {state.word}
              </Text>
            )}
            {!!state.word && !!description && " · "}
            {description}
          </RollText>
        )}
      </View>
      {selectable ? (
        selected ? (
          <View style={s.selectionCheck}>
            <Icon name="check" size={16} color={c.onAccent} />
          </View>
        ) : (
          <Icon name="circle" color={c.line} size={24} />
        )
      ) : (
        <>
          {!!tag && <Tag>{tag}</Tag>}
          <View style={s.rowAction}>
            <Icon name="chevron" color={c.mute} />
          </View>
        </>
      )}
    </>
  );
  return available ? (
    <PressScale
      scale={false}
      accessibilityRole="button"
      accessibilityLabel={`Start syncing ${name}${description ? `, ${description.replace(/ ·[ \u00a0]/g, ", ")}` : ""}`}
      accessibilityState={{ disabled: !!disabled }}
      disabled={disabled}
      onPress={onPress}
      style={({ pressed }) => [
        ...(grouped ? [s.folderRow, s.availableRow, divider && s.separator] : [s.card, s.available, s.folderRow]),
        pressed && !disabled && s.pressed,
      ]}
    >
      {contents}
    </PressScale>
  ) : (
    <PressScale
      scale={false}
      accessibilityRole={selectable ? "checkbox" : "button"}
      accessibilityLabel={`${selectable ? "Select" : "Open"} ${name}${state.word || syncing ? `, ${state.word || status}` : ""}${description ? `, ${description.replace(/ ·[ \u00a0]/g, ", ")}` : ""}${tag ? `, ${tag}` : ""}`}
      accessibilityState={{
        disabled: !!disabled,
        ...(selectable ? { checked: selected } : {}),
      }}
      disabled={disabled}
      onLongPress={onLongPress}
      accessibilityActions={onFavorite ? [{ name: "favorite", label: favorite ? "Remove from Favorites" : "Add to Favorites" }] : undefined}
      onAccessibilityAction={onFavorite ? (event) => event.nativeEvent.actionName === "favorite" && onFavorite() : undefined}
      onPress={() =>
        wide && !selectable && lead.current?.measureInWindow
          ? lead.current.measureInWindow((x, y, width, height) => {
              putFlight("folder", { x, y, width, height });
              onPress?.();
            })
          : onPress?.()
      }
      style={({ pressed }) => [
        !grouped && s.card,
        s.folderRow,
        grouped && s.groupedFolderRow,
        selectable && selected && s.selectedCard,
        divider && s.separator,
        pressed && !disabled && s.pressed,
      ]}
    >
      {contents}
    </PressScale>
  );
}
const TABS = ["Folders", "Devices", "History", "Settings"];
const tabLabel = (tab, wide, device) =>
  !wide && tab === "Settings" && device?.tone ? `${tab}, ${device.word}` : tab;
export function Navigation({ wide, compact, view, onSelect, name, device, onFavorites }) {
  const { s, c } = useDesign();
  const { duration, easing } = useMotion();
  const [boxes, setBoxes] = useState({});
  const slide = useRef(new Animated.Value(0)).current;
  const placed = useRef(false);
  const box = boxes[view];
  useEffect(() => {
    placed.current = false;
    setBoxes({});
  }, [wide]);
  useEffect(() => {
    if (!box) return;
    const target = wide ? box.y : box.x;
    if (!placed.current) {
      placed.current = true;
      slide.setValue(target);
    } else
      Animated.timing(slide, {
        toValue: target,
        duration: duration(motion.fast),
        easing,
        useNativeDriver: true,
      }).start();
  }, [box?.x, box?.y, wide]);
  const Container = wide ? SafeAreaView : View;
  return (
    <Container
      edges={["top", "bottom", "left"]}
      style={wide ? s.navigation : s.tabs}
    >
      {wide && (
        <>
          <View style={[s.brand, compact && s.compactBrand]}>
            <BrandActivity />
            {!compact && <Text style={s.heading}>arca</Text>}
          </View>
          {!!onFavorites && (
            <Pressable
              accessibilityRole="button"
              accessibilityLabel="Show favorites"
              onPress={onFavorites}
              style={({ pressed }) => [s.navItem, compact && s.compactNav, pressed && s.pressed]}
            >
              <Icon name="panel-left-open" color={c.mute} />
              <Text
                numberOfLines={1}
                maxFontSizeMultiplier={compact ? railLabelFontCap : undefined}
                style={compact ? s.compactNavLabel : s.navLabel}
              >
                Favorites
              </Text>
            </Pressable>
          )}
        </>
      )}
      {!!box && (
        <Animated.View
          pointerEvents="none"
          style={[
            s.navIndicator,
            {
              width: box.width,
              height: box.height,
              transform: [wide ? { translateY: slide } : { translateX: slide }],
            },
            wide ? { top: 0, left: box.x } : { top: box.y - 1, left: 0 },
          ]}
        />
      )}
      {TABS.map((tab) => (
        <Pressable
          key={tab}
          onLayout={({ nativeEvent: { layout } }) =>
            setBoxes((boxes) => {
              const known = boxes[tab];
              return known &&
                known.x === layout.x &&
                known.y === layout.y &&
                known.width === layout.width &&
                known.height === layout.height
                ? boxes
                : { ...boxes, [tab]: layout };
            })
          }
          accessibilityRole="tab"
          accessibilityLabel={tabLabel(tab, wide, device)}
          accessibilityState={{ selected: view === tab }}
          onPress={() => onSelect(tab)}
          style={({ pressed }) =>
            wide
              ? [
                  s.navItem,
                  compact && s.compactNav,
                  pressed && s.pressed,
                  view === tab && !box && s.navSelected,
                ]
              : [s.tab, pressed && s.pressed, view === tab && !box && s.navSelected]
          }
        >
          <Icon
            name={tab.toLowerCase()}
            color={view === tab ? c.accent : c.mute}
          />
          <Text
            numberOfLines={1}
            maxFontSizeMultiplier={wide && compact ? railLabelFontCap : undefined}
            style={[
              wide ? (compact ? s.compactNavLabel : s.navLabel) : [s.caption, s.tabLabel],
              view === tab && s.active,
              !wide && view === tab && s.tabSelectedLabel,
            ]}
          >
            {tab}
          </Text>
          {!wide && tab === "Settings" && !!device?.tone && (
            <View
              pointerEvents="none"
              style={[s.tabDot, device.tone === "danger" && s.tabDotDanger]}
            />
          )}
        </Pressable>
      ))}
      {wide && device && (compact ? <DeviceGlyph name={name} device={device} /> : <DeviceStatus name={name} device={device} />)}
    </Container>
  );
}


function StateWord({ device }) {
  const { s } = useDesign();
  return (
    <Text
      style={[
        s.stateWord,
        device.tone === "warning" && s.stateWordWarning,
        device.tone === "danger" && s.stateWordDanger,
      ]}
    >
      {device.word}
    </Text>
  );
}

export function DeviceStatus({ name, device }) {
  const { s } = useDesign();
  return (
    <View accessible accessibilityLabel={deviceLabel(name, device)} style={s.deviceStatus}>
      <View style={s.deviceWho}>
        <Icon name="phone" size={16} />
        <Text numberOfLines={1} style={[s.caption, s.deviceName]}>
          {name}
        </Text>
      </View>
      <Text numberOfLines={1} style={s.caption}>
        <StateWord device={device} />
      </Text>
      {!!device.last && (
        <Text numberOfLines={1} style={s.caption}>
          {device.last}
        </Text>
      )}
    </View>
  );
}

function DeviceGlyph({ name, device }) {
  const { s, c } = useDesign();
  return (
    <View accessible accessibilityLabel={deviceLabel(name, device)} style={s.deviceGlyph}>
      <Icon name="phone" color={c.mute} />
      <View style={[s.favoriteDot, s.deviceGlyphDot, !!device.tone && s.favoriteDotWarning]} />
    </View>
  );
}

export function DeviceRow({ name, device, children }) {
  const { s, wide } = useDesign();
  return (
    <View style={[s.card, s.machineRow]}>
      <View accessible accessibilityLabel={deviceLabel(name, device)} style={s.row}>
        <View style={s.leadSlot}>
          <View style={[s.tile, s.machineTile]}>
            <Icon name="phone" size={wide ? 20 : 16} />
          </View>
        </View>
        <View style={[s.flex, s.stack]}>
          <View style={s.machineIdentity}>
            <Text numberOfLines={1} style={[s.rowTitle, s.machineName]}>
              {name}
            </Text>
          </View>
          <Text numberOfLines={1} style={s.caption}>
            <StateWord device={device} />
            {device.last ? ` · ${device.last}` : ""}
          </Text>
        </View>
      </View>
      {children}
    </View>
  );
}

export function RoleChip({ role = "Replica", hub, backup }) {
  const { s, c } = useDesign();
  const named = !/^replica$/i.test(role);
  if (!named && !backup) return null;
  return (
    <View style={s.roleSet}>
      {named && (
        <View style={[s.machineTag, hub && s.hubTag, backup && s.roleTagJoined]}>
          <Text style={[s.machineTagText, hub && s.hubTagText]}>{role[0].toUpperCase() + role.slice(1).toLowerCase()}</Text>
        </View>
      )}
      {backup && (
        <View accessible accessibilityLabel="Full backup" style={[s.machineTag, named && s.backupTag]}>
          <Icon name="shield-check" size={g.pillIcon} color={c.accent} />
        </View>
      )}
    </View>
  );
}

function DeviceLine({ segments }) {
  const { s, c } = useDesign();
  return (
    <View style={s.deviceLine}>
      <View style={s.deviceSegs}>
        {segments.map((segment) => (
          <View key={segment.parts.join()} style={s.deviceSeg}>
            {segment.parts.map((part) => (
              <React.Fragment key={part}>
                <Text style={[s.caption, s.deviceSep]}>·</Text>
                {segment.warning && (
                  <View style={s.deviceArrow}>
                    <Icon name="circle-arrow-up" size={g.pillIcon} color={c.warning} />
                  </View>
                )}
                <Text style={[s.caption, segment.warning && s.stateWordWarning]}>
                  {segmentText(part)}
                </Text>
              </React.Fragment>
            ))}
          </View>
        ))}
      </View>
    </View>
  );
}

export function MachineRow({
  name,
  platform = "",
  segments = [],
  cells = null,
  presence = null,
  address = "",
  role = "Replica",
  app = "",
  self,
  hub,
  backup,
  state,
  actions,
  grouped = false,
  divider = false,
}) {
  const { s, c, wide: wideLayout, fontScale = 1 } = useDesign();
  const wide = wideLayout && foldRowFits(fontScale);
  const tone = machineTone(state);
  const player = role === "Player";
  const os = (player && app) || platformName(platform);
  const identity = (
    <View style={[s.machineIdentity, s.machineIdentityWrap]}>
      <Text numberOfLines={1} style={[s.rowTitle, s.machineName]}>
        {name}
      </Text>
      {self && <Tag variant="self">This device</Tag>}
    </View>
  );
  const tile = (
    <View
      style={[
        s.tile,
        s.machineTile,
        !wide && s.machineTileTop,
        hub && !tone && s.hubTile,
        tone === "danger" && s.tileDanger,
        tone === "neutral" && s.tileNeutral,
      ]}
    >
      <Icon
        size={wide ? 20 : 16}
        color={tone === "danger" ? c.danger : tone === "neutral" ? c.soft : hub ? c.onAccent : undefined}
        name={deviceIcon({ hub, player, platform })}
      />
      {!wide && !!presence && <View style={[s.presenceBadge, !presence.connected && s.presenceOff]} />}
    </View>
  );
  const chip = <RoleChip role={role} hub={hub} backup={backup} />;
  return (
    <View
      style={[s.card, s.machineRow, grouped && s.groupedMachineRow, divider && s.separator]}
      accessibilityLabel={machineLabel({
        name,
        role,
        self,
        backup,
        segments: wide ? segments.filter((segment) => !segment.warning && !segment.version) : segments,
        address,
        state,
        presence,
        version: wide ? cells?.version?.label : "",
      })}
    >
      {wide ? (
        <View style={[s.row, s.machineColumns]}>
          {tile}
          <View style={[s.stack, s.machineNameBlock]}>
            {identity}
            {!!(os || address) && (
              <DeviceLine segments={[os, address].filter(Boolean).map((part) => ({ parts: [part] }))} />
            )}
          </View>
          <View style={[s.machineCell, s.machineCellVersion]}>
            {!!cells?.version && (
              <View style={s.machineVersion}>
                {cells.version.older && <Icon name="circle-arrow-up" size={g.pillIcon} color={c.warning} />}
                <Text style={[s.machineCellText, cells.version.older && s.stateWordWarning]}>{cells.version.text}</Text>
              </View>
            )}
          </View>
          <View style={[s.machineCell, s.machineCellFolders]}>
            {!!cells?.totals && (
              <>
                <Text style={s.machineCellText}>{cells.totals[0]}</Text>
                <Text style={[s.machineCellText, s.machineCellMute]}>{cells.totals[1]}</Text>
              </>
            )}
          </View>
          <View style={[s.machineCell, s.machineCellSeen]}>
            {!!presence && (
              <View style={s.machineSeen}>
                <View style={[s.presenceDot, !presence.connected && s.presenceOff]} />
                <Text style={s.machineCellText}>{presence.label}</Text>
              </View>
            )}
          </View>
          <View style={s.machineEnd}>
            {!!state && <Badge>{state}</Badge>}
            {actions}
            {chip}
          </View>
        </View>
      ) : (
        <View style={[s.row, s.machinePhoneRow]}>
          <View style={s.leadSlot}>{tile}</View>
          <View style={[s.flex, s.stack]}>
            <View style={s.machineHead}>
              {identity}
              <View style={s.machineEnd}>
                {!!actions && <View style={s.machineHeadAction}>{actions}</View>}
                {chip}
              </View>
            </View>
            {!!segments.length && <DeviceLine segments={segments} />}
            {!!address && <Text style={s.caption}>{address}</Text>}
          </View>
        </View>
      )}
    </View>
  );
}

export function SettingsGroup({ children }) {
  const { s } = useDesign();
  return (
    <View style={s.group}>
      {React.Children.toArray(children).map((child, index) =>
        React.cloneElement(child, { grouped: true, divider: index > 0 }),
      )}
    </View>
  );
}

export function SegmentedControl({ options, value, onChange, scroll = false, fit = false, clearable = false }) {
  const { s } = useDesign();
  const { duration, easing } = useMotion();
  const [boxes, setBoxes] = useState({});
  const slide = useRef(new Animated.Value(0)).current;
  const placed = useRef(false);
  const [settled, setSettled] = useState(false);
  const box = boxes[value];
  useEffect(() => {
    if (!box) return;
    if (!placed.current) {
      placed.current = true;
      slide.setValue(box.x);
      setSettled(true);
    } else
      Animated.timing(slide, {
        toValue: box.x,
        duration: duration(motion.fast),
        easing,
        useNativeDriver: true,
      }).start();
  }, [box?.x]);
  const control = (
    <View style={[s.segments, scroll && s.segmentsScroll, fit && s.segmentsFit]}>
      {!!box && (
        <Animated.View
          pointerEvents="none"
          style={[
            s.segmentSelected,
            s.segmentThumb,
            { width: box.width, height: box.height, opacity: settled ? 1 : 0, transform: [{ translateX: slide }] },
          ]}
        />
      )}
      {options.map((option) => (
        <Pressable
          key={option.value}
          accessibilityRole="button"
          accessibilityState={{ selected: value === option.value }}
          accessibilityHint={clearable && value === option.value ? "Tap again to clear" : undefined}
          hitSlop={touchSlop(Platform.OS, g.touchHeight)}
          onPress={() => onChange(option.value)}
          onLayout={({ nativeEvent: { layout } }) =>
            setBoxes((boxes) => {
              const known = boxes[option.value];
              return known &&
                known.x === layout.x &&
                known.width === layout.width &&
                known.height === layout.height
                ? boxes
                : { ...boxes, [option.value]: layout };
            })
          }
          style={({ pressed }) => [s.segment, scroll && s.segmentScroll, fit && s.segmentFit, value === option.value && !box && s.segmentSelected, pressed && s.pressedFade]}
        >
          <Text
            numberOfLines={1}
            style={[
              s.buttonLabel,
              s.segmentText,
              value === option.value && s.segmentTextSelected,
            ]}
          >
            {option.label}
          </Text>
        </Pressable>
      ))}
    </View>
  );
  return scroll || fit ? (
    <ScrollView
      horizontal
      showsHorizontalScrollIndicator={false}
      contentContainerStyle={fit ? s.segmentsFitContent : undefined}
    >
      {control}
    </ScrollView>
  ) : (
    control
  );
}

// Approval is composed from the shared sheet, reference panel, rows and controls.
export function ApprovalSheet({
  request,
  hubName,
  busy,
  error,
  onDecision,
  closing = false,
  onExited,
}) {
  const { s, c } = useDesign();
  const [now, setNow] = useState(Date.now());
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, []);
  const seconds = Math.max(0, Math.ceil((request.expires - now) / 1000));
  const remaining = `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, "0")}`;
  const age = Math.max(0, Math.floor((now - request.created) / 60000));
  const requested = age > 0 ? `${age} min ago` : "Just now";
  const [reference, setReference] = useState("");
  useEffect(() => setReference(""), [request.id]);
  return (
    <Sheet
      onClose={() => onDecision("deny")}
      busy={busy}
      closing={closing}
      onExited={onExited}
    >
      <Icon name="login" size={28} color={c.accent} />
      <Text accessibilityRole="header" style={s.approvalTitle}>
        Allow this browser to open {hubName}?
      </Text>
      <Text style={s.text}>
        Someone is signing in to the hub web. Allow it only if that is you,
        right now.
      </Text>
      <View style={s.requestReference}>
        <CodeInput
          key={request.id}
          eyebrow
          autofill={false}
          autoFocus
          label="Type the browser’s number"
          value={reference}
          onChangeText={setReference}
          editable={!busy}
        />
      </View>
      <View style={s.group}>
        {[
          ["globe", "Browser", request.browser || "Browser"],
          ["shield", "From", request.ip],
          ["link", "Address", request.host || ""],
          ["clock", "Requested", `${requested} · expires in ${remaining}`],
        ].map(([icon, label, value], index) => (
          <View
            key={label}
            style={[s.approvalRow, index > 0 && s.approvalRowBorder]}
          >
            <Icon name={icon} />
            <Text style={s.text}>{label}</Text>
            <Text style={[s.heading, s.approvalValue]}>{value}</Text>
          </View>
        ))}
      </View>
      <Text style={s.caption}>
        Grants a 24-hour session on that browser. Browser details are reported
        by the requester.
      </Text>
      {!!error && <InlineMessage tone="error">{error}</InlineMessage>}
      <SheetFooter>
        <View style={s.row}>
          <View style={s.flex}>
            <Button
              label="Deny"
              disabled={busy}
              onPress={() => onDecision("deny")}
            />
          </View>
          <View style={s.flex}>
            <Button
              primary
              label="Allow"
              disabled={busy || seconds === 0 || reference.length !== 6}
              onPress={() => onDecision("allow", reference)}
            />
          </View>
        </View>
      </SheetFooter>
    </Sheet>
  );
}
