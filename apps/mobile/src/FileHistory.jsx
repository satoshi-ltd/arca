import { StickyDetailSide } from "./StickyDetailSide";
import { Scaffold } from "./components";
import { Eyebrow, Section } from "./components";
import { ErrorNotice } from "./Notice";
import React from "react";
import { View } from "react-native";
import { Text } from "./Text";
import { offlineHistory } from "./history-empty.js";
import { Badge, Button, Card, EmptyState, Icon, OfflineEmpty, OfflineNote, useDesign } from "./components";
import { bytes } from "./format";
import { FilePreview } from "./FilePreview";
import { missingNote, restorable } from "./file-history.js";

export function FileHistory({
  target,
  history,
  volume,
  date,
  locked,
  connected,
  offline = false,
  restore,
  reviewConflict,
  canResolve,
  loadMore,
  openFolder,
  loading = false,
  loadingMore = false,
  error = "",
  localEntry,
  files,
  retry,
  devices,
  author,
  hubName,
}) {
  const { s, c, wide } = useDesign();
  const current = history.versions[0];
  const reachable = connected && !offline;
  const missing = missingNote({ localEntry, connected, offline, current });
  return (
    <>
      <ErrorNotice error={error} hubName={hubName} hubOnly retry={retry} />
      {!reachable && !!history.versions.length && (
        <OfflineNote>showing saved versions</OfflineNote>
      )}
      {!!missing && <Text style={s.caption}>{missing}</Text>}
      {!!localEntry && <FilePreview entry={localEntry} files={files} />}
      {target.path.includes(".conflict-") &&
        current &&
        !current.local &&
        !current.deleted &&
        !current.resolved && (
          <Card title="Conflict copy">
            <Text style={s.text}>
              Two versions were kept. Choose which content to use for the
              original file.
            </Text>
            {!canResolve && (
              <Text style={s.caption}>
                Start syncing this folder before resolving conflicts.
              </Text>
            )}
            <Button
              label="Resolve conflict…"
              icon="conflict"
              disabled={locked || !reachable || !canResolve}
              onPress={reviewConflict}
            />
          </Card>
        )}
      <View style={[s.group, s.statsGrid]}>
        {[
          [
            "Status on hub",
            current
              ? current.local
                ? "Local copy"
                : current.deleted
                  ? "Deleted"
                  : current.resolved
                    ? "Resolved"
                    : "Available"
              : loading
                ? "Loading…"
                : "Not verified",
          ],
          [
            current ? "File size" : "Local file size",
            current || localEntry
              ? bytes(current?.size ?? localEntry?.size)
              : "Unknown",
          ],
          ["Latest version", current ? `rev ${current.rev}` : "Unknown"],
          [
            "Last changed",
            current?.created ? date(current.created) : "Unknown",
          ],
        ].map(([label, value], index) => (
          <View
            key={label}
            style={[s.statCell, index % (wide ? 4 : 2) > 0 && s.statDivider]}
          >
            <Text style={s.caption}>{label}</Text>
            <Text style={wide ? s.statValue : s.heading}>{value}</Text>
          </View>
        ))}
      </View>
      <View style={s.detailGrid}>
        <View style={s.detailMain}>
          <Section>
            <Eyebrow>File versions</Eyebrow>
            {!!history.versions.length && (
              <View style={s.group}>
                {history.versions.map((row, index) => (
                  <View
                    key={row.rev}
                    style={[s.settingRow, index > 0 && s.separator]}
                  >
                    <View style={s.row}>
                      <Icon
                        name={row.deleted ? "trash" : "revision"}
                        size={18}
                        color={row.deleted ? c.mute : c.accent}
                      />
                      <View style={[s.flex, s.stack]}>
                        <Text style={s.rowTitle}>
                          {row.created ? date(row.created) : "This device"}
                        </Text>
                        <Text style={s.caption}>
                          {row.deleted ? "Deleted" : bytes(row.size)}
                          {row.local
                            ? " · Local copy"
                            : author
                              ? ` · ${author(row.author)}`
                              : ""}
                        </Text>
                      </View>
                      {wide && <Text numberOfLines={1} style={[s.mono, s.historyRevision]}>rev {row.rev}</Text>}
                      {(wide || row.rev === target.currentRev || restorable(row)) && (
                        <View style={wide && s.versionAction}>
                          {row.rev === target.currentRev ? (
                            <Badge>Current</Badge>
                          ) : (
                            restorable(row) && (
                              <Button
                                ghost
                                label="Restore"
                                icon="restore"
                                disabled={locked || !reachable}
                                onPress={() => restore(row)}
                              />
                            )
                          )}
                        </View>
                      )}
                    </View>
                  </View>
                ))}
              </View>
            )}
          </Section>
          {loading && <Scaffold kind="history" label="Loading file history" />}
          {!loading &&
            !history.versions.length &&
            (!reachable && !error ? (
              <OfflineEmpty
                {...offlineHistory("No saved versions for this file")}
                retry={connected ? retry : undefined}
                devices={connected ? undefined : devices}
              />
            ) : (
              !error && (
                <EmptyState
                  icon="history"
                  title="No retained versions"
                  text="Older versions appear here when the hub retains them."
                />
              )
            ))}
          {history.next && (
            <Button
              label="Show more versions"
              disabled={locked}
              busy={loadingMore}
              onPress={loadMore}
            />
          )}
        </View>
        <StickyDetailSide>
          <Section>
            <Eyebrow>File location</Eyebrow>
            <Card title={volume?.name || "Shared folder"}>
              <Text selectable style={s.mono}>
                {target.path}
              </Text>
              {openFolder && (
                <Button
                  label="View folder"
                  icon="folders"
                  onPress={openFolder}
                />
              )}
            </Card>
          </Section>
        </StickyDetailSide>
      </View>
    </>
  );
}
