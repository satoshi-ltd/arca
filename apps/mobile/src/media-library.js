import * as MediaLibrary from "expo-media-library/legacy";
import { Linking, Platform } from "react-native";
import { native } from "./private-network";
import { PAGE, offsetPage } from "./library-pages.js";

export const mediaLibrary = {
  permission(videos, request = false) {
    return MediaLibrary[
      request ? "requestPermissionsAsync" : "getPermissionsAsync"
    ](false, videos ? ["photo", "video"] : ["photo"]);
  },
  albums: () => MediaLibrary.getAlbumsAsync({ includeSmartAlbums: true }),
  allowMore: () =>
    Platform.OS === "ios"
      ? MediaLibrary.presentPermissionsPickerAsync()
      : Linking.openSettings(),
  changes: (listener) => MediaLibrary.addListener(listener),
  page(source) {
    const query = (after, first) =>
      MediaLibrary.getAssetsAsync({
        first,
        ...(after ? { after } : {}),
        ...(source.albumId ? { album: source.albumId } : {}),
        mediaType: source.videos ? ["photo", "video"] : ["photo"],
        sortBy: [[source.recent ? "modificationTime" : "creationTime", false]],
      });
    // iOS pages by asset, so a library that changes under a scan keeps its place there.
    return Platform.OS === "android" ? offsetPage(query, source.after) : query(source.after, PAGE);
  },
  async preview(id) {
    // Never fetch a cloud original just to render the gallery screen.
    const asset = await MediaLibrary.getAssetInfoAsync(id, {
      shouldDownloadFromNetwork: false,
    });
    return {
      uri:
        asset.localUri ||
        (asset.uri?.startsWith("file:") || asset.uri?.startsWith("content:")
          ? asset.uri
          : null),
      video: asset.mediaType === "video",
      modificationTime: asset.modificationTime,
    };
  },
  async exists(id) {
    try {
      return !!(await MediaLibrary.getAssetInfoAsync(id, {
        shouldDownloadFromNetwork: false,
      }));
    } catch {
      return true;
    }
  },
  export: (id, destination) => native.exportGalleryAsset(id, destination),
  cancelExport: (destination) => native.cancelGalleryExport(destination),
  exportMoves: (destination) => native.galleryExportMoves(destination),
};
