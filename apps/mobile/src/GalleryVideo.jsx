import React, { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { AppState, Image, PanResponder, Pressable, View, useWindowDimensions } from "react-native";
import { Text } from "./Text";
import { requireOptionalNativeModule, useEvent } from "expo";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { Busy, Icon, useDesign } from "./components";
import { VIEWER_STRIP_HEIGHT, videoSurfaceMargins } from "./layout";
import { holdVideoPlayback, startVideoPlayback } from "./video-playback";
import { videoDragIntent } from "./viewer-gestures";
import { viewerWords } from "./media-words.js";

// An installed dev client can receive JS before its new native module is built.
const video = requireOptionalNativeModule("ExpoVideo")
  ? require("expo-video")
  : null;
const { useVideoPlayer, VideoView } = video || {};
const UNPLAYABLE = "This video format could not be played on this device.";

function Playback({ uri, held, onFailed }) {
  const { s, c } = useDesign();
  const insets = useSafeAreaInsets();
  const player = useVideoPlayer(null);
  const [loadError, setLoadError] = useState(null);
  const heldRef = useRef(held);
  heldRef.current = held;
  const hold = useRef({ resume: false });
  const { status, error } = useEvent(player, "statusChange", {
    status: player.status,
  });
  // Pause before useVideoPlayer releases the native instance in passive cleanup.
  useLayoutEffect(
    () =>
      startVideoPlayback(
        player,
        uri,
        AppState,
        setLoadError,
        () => heldRef.current,
      ),
    [player, uri],
  );
  useEffect(() => {
    holdVideoPlayback(player, held, hold.current);
  }, [player, held]);
  const failed = !!loadError || status === "error";
  useEffect(() => {
    if (failed) onFailed(loadError?.message || error?.message || UNPLAYABLE);
  }, [failed]);
  if (failed) return null;
  return (
    <View style={[s.viewerVideoSurface, videoSurfaceMargins(insets)]}>
      <VideoView
        player={player}
        style={s.viewerVideo}
        nativeControls
        contentFit="contain"
        surfaceType="textureView"
      />
      {(status === "loading" || status === "idle") && (
        <View pointerEvents="none" style={s.viewerVideoLoading}>
          <Busy color={c.onMedia} />
        </View>
      )}
    </View>
  );
}

export function GalleryVideo({ item, active, held, resolveVideo, frame, onDrag, onDragEnd, onAction }) {
  const { s, c } = useDesign();
  const [attempt, setAttempt] = useState(0);
  const [uri, setURI] = useState(null);
  const [error, setError] = useState("");
  const words = viewerWords(item);
  const start = useRef(0);
  const insets = useSafeAreaInsets();
  const { height } = useWindowDimensions();
  const intent = useRef({ ignored: false, height, controls: 0 });
  intent.current.height = height;
  intent.current.controls = insets.bottom + 2 * VIEWER_STRIP_HEIGHT;
  const responder = useMemo(
    () =>
      PanResponder.create({
        onStartShouldSetPanResponderCapture: () => {
          intent.current.ignored = false;
          return false;
        },
        onMoveShouldSetPanResponderCapture: (_, g) => {
          if (!onDrag) return false;
          const next = videoDragIntent({ dx: g.dx, dy: g.dy, moveY: g.moveY, height: intent.current.height, controls: intent.current.controls, ignored: intent.current.ignored });
          intent.current.ignored = next.ignored;
          return next.capture;
        },
        onPanResponderTerminationRequest: () => false,
        onPanResponderGrant: (_, g) => {
          start.current = g.dy;
        },
        onPanResponderMove: (_, g) => onDrag?.(g.dy - start.current),
        onPanResponderRelease: (_, g) => onDragEnd?.(g.dy - start.current, g.vy),
        onPanResponderTerminate: () => onDragEnd?.(0, 0),
      }),
    [onDrag, onDragEnd],
  );
  const actions = onAction
    ? {
        accessibilityActions: [
          { name: "details", label: words.details },
          { name: "dismiss", label: words.dismiss },
        ],
        onAccessibilityAction: (event) => onAction(event.nativeEvent.actionName),
      }
    : {};
  useEffect(() => {
    let current = true;
    setURI(null);
    setError("");
    if (active && video)
      resolveVideo(item)
        .then((value) => {
          if (current) setURI(value);
        })
        .catch((failure) => {
          if (current) setError(failure.message);
        });
    return () => {
      current = false;
    };
  }, [active, attempt, item.path, item.hash]);
  return (
    <View style={frame} accessibilityLabel={words.label} {...actions} {...responder.panHandlers}>
      {active && uri ? (
        <Playback
          key={uri}
          uri={uri}
          held={held}
          onFailed={(message) => {
            setURI(null);
            setError(message);
          }}
        />
      ) : (
        <>
          {!!item.poster && (
            <Image
              source={{ uri: item.poster }}
              resizeMode="contain"
              style={s.viewerVideoPoster}
            />
          )}
          {active && video && !error ? (
            <Busy color={c.onMedia} />
          ) : (
            <>
              <Pressable
                accessibilityRole="button"
                accessibilityLabel="Play video"
                {...actions}
                style={({ pressed }) => [s.viewerPlay, pressed && s.pressedFade]}
                onPress={() => {
                  if (!video) {
                    setError(
                      "Install the updated app to play videos.",
                    );
                    return;
                  }
                  setAttempt((value) => value + 1);
                }}
              >
                <Icon name="play" color={c.onMedia} size={32} />
              </Pressable>
              {!!error && (
                <Text accessibilityRole="alert" style={s.viewerCaption}>
                  {error}
                </Text>
              )}
            </>
          )}
        </>
      )}
    </View>
  );
}
