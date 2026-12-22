import { Scaffold } from "./components";
import { ErrorNotice } from "./Notice";
import React, { useEffect, useState } from "react";
import { Pressable, View } from "react-native";
import { Text } from "./Text";
import { EmptyState, HistoryGlyph, Icon, OfflineEmpty, OfflineNote, useDesign } from "./components";
import { historyCaption, historyPath } from "./home-data";
import { bytes } from "./format";
import { offlineHistory } from "./history-empty.js";
import { recentWhen } from "./history-days.js";
import { knownRecent, rememberRecent } from "./recent-cache";

// Recent means accepted hub revisions on every client, not filesystem mtimes.
export function FolderRecent({
  volume,
  scope,
  connected,
  load,
  updated,
  offline,
  reconnect,
  date,
  open,
  devices,
  onLoading,
  hubName,
}) {
  const { s, c, wide } = useDesign();
  const key = `${scope}:${volume}`;
  const [loaded, setLoaded] = useState(null),
    [error, setError] = useState("");
  const page = loaded?.key === key ? loaded.value : knownRecent.get(key);
  const [attempt, retry] = useState(0);
  useEffect(() => {
    let active = true;
    setLoaded({ key, value: knownRecent.get(key) });
    onLoading?.(!!connected);
    setError("");
    if (connected)
      load(`/v1/activity?${new URLSearchParams({ volume, limit: "4" })}`)
        .then((value) => {
          if (active) {
            rememberRecent(key, value);
            setLoaded({ key, value });
          }
        })
        .catch((e) => {
          if (active) setError(e.message);
        })
        .finally(() => {
          if (active) onLoading?.(false);
        });
    return () => {
      active = false;
      onLoading?.(false);
    };
  }, [key, connected, updated, offline, attempt, onLoading]);
  if (!connected && !page)
    return (
      <OfflineEmpty
        {...offlineHistory("No saved versions")}
        retry={() => {
          reconnect?.();
          retry((n) => n + 1);
        }}
        devices={devices}
      />
    );
  if (error && !page)
    return <ErrorNotice error={error} hubName={hubName} hubOnly retry={() => retry((n) => n + 1)} />;
  if (!page) return <Scaffold kind="history" label="Loading recent changes" />;
  const unreachable = !!page.offline || !!offline;
  if (!page.versions.length && unreachable)
    return (
      <OfflineEmpty
        {...offlineHistory("No saved versions")}
        retry={() => {
          reconnect?.();
          retry((n) => n + 1);
        }}
      />
    );
  return (
    <View style={s.section}>
      {error && <ErrorNotice error={error} hubName={hubName} hubOnly retry={() => retry((n) => n + 1)} />}
      {(!connected || page.offline) && (
        <OfflineNote>showing saved versions</OfflineNote>
      )}
      {!!page.versions.length && (
        <View style={s.group}>
          {page.versions.map((row, index) => (
            <Pressable
              key={row.rev}
              accessibilityRole="button"
              accessibilityLabel={`View history for ${row.path}`}
              onPress={() => open(row)}
              style={({ pressed }) => [s.settingRow, s.settingRowTall, s.row, index > 0 && s.separator, pressed && s.pressed]}
            >
              <HistoryGlyph row={row} />
              <View style={[s.flex, s.stack]}>
                <Text
                  numberOfLines={1}
                  style={[s.rowTitle, row.deleted && s.deletedFile]}
                >
                  {historyPath(row.path).name}
                </Text>
                <Text style={s.caption}>
                  {!!historyPath(row.path).dir && `${historyPath(row.path).dir} · `}
                  {historyCaption(row, bytes(row.size))}
                  {!wide && !!row.created && (
                    <Text style={s.tabularTime}>{` · ${recentWhen(row.created)}`}</Text>
                  )}
                </Text>
              </View>
              {wide && <Text numberOfLines={1} style={[s.mono, s.historyRevision]}>rev {row.rev}</Text>}
              {wide && <Text style={[s.caption, s.historyDate]}>{date(row.created)}</Text>}
              <Icon name="chevron" color={c.mute} />
            </Pressable>
          ))}
        </View>
      )}
      {!page.versions.length && (
        <EmptyState
          icon="history"
          title="No versions yet"
          text="History appears after the first sync."
        />
      )}
    </View>
  );
}
