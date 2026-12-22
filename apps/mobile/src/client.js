import {
  abortable,
  abortRequest,
  cancellationReason,
} from "./request-control.js";
import { isHubUnreachable } from "../../desktop/src/notice-contract.js";
import { setTimeout, clearTimeout } from "./timers.js";
// Platform-independent replica client. Native persistence is injected.
export function hubAddress(input, privateNetwork = false) {
  let url;
  try {
    url = new URL(input.trim());
  } catch {
    throw new Error(
      "Enter the full hub address, including https:// and its port.",
    );
  }
  if (
    url.username ||
    url.password ||
    url.search ||
    url.hash ||
    !["", "/"].includes(url.pathname)
  )
    throw new Error("Enter only the hub address and port.");
  if (
    url.protocol !== "https:" &&
    !(privateNetwork && url.protocol === "http:")
  )
    throw new Error("Use HTTPS, or HTTP through a verified private network.");
  return url.origin;
}

export class HubError extends Error {
  constructor(message, status, code) {
    super(message);
    this.status = status;
    if (code) this.code = code;
    if ([502, 503, 504].includes(status)) this.hubUnavailable = true;
  }
}
const timedOut = () =>
  Object.assign(new Error("Hub request timed out"), { code: "HUB_TIMEOUT" });

export function createClient({
  secrets,
  cache,
  fetcher = globalThis.fetch,
  timeout = 15000,
  fileTransfers = false,
  resolvePrivateURL = null,
}) {
  let connection = null;
  let catalog = null;
  let busy = false;
  async function rawRequest(url, route, token, options = {}) {
    if (!route.startsWith("/v1/") && route !== "/pair" && route !== "/.well-known/arca")
      throw new Error("Invalid hub route");
    const limit = options.timeout || timeout;
    const deadline = Date.now() + limit;
    const controller = new AbortController();
    const cancel = () =>
      abortRequest(controller, cancellationReason(options.signal));
    if (options.signal?.aborted) cancel();
    else options.signal?.addEventListener("abort", cancel, { once: true });
    const timer = setTimeout(
      () => abortRequest(controller, timedOut()),
      limit,
    );
    let response;
    try {
      if (url.startsWith("http:")) {
        if (!resolvePrivateURL)
          throw new Error("Private network verification is unavailable");
        url = await abortable(() => resolvePrivateURL(url), controller.signal);
      }
      const perform = async () => {
        if (controller.signal.aborted)
          throw cancellationReason(controller.signal);
        return fetcher(url + route, {
          ...options,
          redirect: "error",
          signal: controller.signal,
          headers: {
            ...options.headers,
            "X-Arca-Directories": "1",
            "X-Arca-Path-Transitions": "1",
            "X-Arca-Unpublished": "1",
            ...(token ? { Authorization: `Bearer ${token}` } : {}),
          },
        });
      };
      // File writes finish in native code before cancellation releases the sync
      // turn, so a resumed download cannot race a late write to its partial file.
      response = options.transfer
        ? await perform()
        : await abortable(perform, controller.signal);
      if (controller.signal.aborted)
        throw cancellationReason(controller.signal);
    } catch (error) {
      if (controller.signal.aborted)
        throw cancellationReason(controller.signal);
      throw error;
    } finally {
      clearTimeout(timer);
      options.signal?.removeEventListener("abort", cancel);
    }
    const consume = async (method) => {
      if (
        response.buffered &&
        !controller.signal.aborted &&
        !options.signal?.aborted
      )
        return response[method]();
      const remaining = deadline - Date.now();
      if (remaining <= 0) abortRequest(controller, timedOut());
      if (options.signal?.aborted) cancel();
      else options.signal?.addEventListener("abort", cancel, { once: true });
      const bodyTimer = setTimeout(
        () => abortRequest(controller, timedOut()),
        Math.max(0, remaining),
      );
      try {
        return await abortable(() => response[method](), controller.signal);
      } finally {
        clearTimeout(bodyTimer);
        options.signal?.removeEventListener("abort", cancel);
      }
    };
    if (!response.ok) {
      let data;
      try {
        data = await consume("json");
      } catch (error) {
        if (controller.signal.aborted)
          throw cancellationReason(controller.signal) || error;
      }
      if (
        response.status === 401 &&
        token &&
        connection?.token === token &&
        !connection.leaving &&
        !options.probe
      ) {
        await secrets.clear();
        connection = null;
      }
      throw new HubError(
        data?.error ||
          ([502, 503, 504].includes(response.status)
            ? `Hub unavailable (HTTP ${response.status}).`
            : "The hub could not complete the request."),
        response.status,
        typeof data?.code === "string" ? data.code : undefined,
      );
    }
    return {
      ok: response.ok,
      status: response.status,
      headers: response.headers,
      bytesWritten: response.bytesWritten,
      json: () => consume("json"),
      arrayBuffer: () => consume("arrayBuffer"),
      text: () => consume("text"),
    };
  }
  async function request(url, route, token, body, options = {}) {
    const response = await rawRequest(url, route, token, {
      ...options,
      ...(body === undefined
        ? {}
        : {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify(body),
          }),
    });
    return response.json();
  }
  async function authenticated(route, options = {}) {
    if (!connection || connection.leaving)
      throw new Error("Connect to your hub first");
    return rawRequest(connection.url, route, connection.token, options);
  }
  function validateCatalog(data, id) {
    if (data?.protocol !== 1 || data.id !== id || !Array.isArray(data.volumes))
      throw new Error(
        "The hub identity or protocol changed. Reconnect from Devices.",
      );
    for (const volume of data.volumes) {
      if (
        typeof volume.id !== "string" ||
        typeof volume.name !== "string" ||
        !(
          (Number.isSafeInteger(volume.files) &&
            volume.files >= 0 &&
            Number.isSafeInteger(volume.bytes) &&
            volume.bytes >= 0) ||
          (typeof volume.policyError === "string" &&
            volume.files === null &&
            volume.bytes === null)
        )
      )
        throw new Error("The hub returned an invalid folder catalog.");
    }
    return data;
  }
  async function serial(work) {
    if (busy)
      throw Object.assign(
        new Error("Wait for the current operation to finish."),
        { code: "CLIENT_BUSY" },
      );
    busy = true;
    try {
      return await work();
    } finally {
      busy = false;
    }
  }
  function state() {
    return {
      connection: connection
        ? {
            id: connection.id,
            url: connection.url,
            hubId: connection.hubId,
            linked: !connection.leaving,
            leaving: !!connection.leaving,
          }
        : null,
      catalog,
    };
  }
  async function leave(options) {
    try {
      await request(connection.url, "/v1/leave", connection.token, {}, options);
    } catch (error) {
      if (![401, 403].includes(error.status)) throw error;
    }
    await secrets.clear();
    connection = null;
  }
  async function refresh() {
    if (!connection) return state();
    if (connection.leaving) {
      await leave({
        timeout: Math.min(timeout, 10000),
        signal: refreshController?.signal,
      });
      return state();
    }
    try {
      const next = validateCatalog(
        await request(
          connection.url,
          "/v1/catalog",
          connection.token,
          undefined,
          { timeout: Math.min(timeout, 10000), signal: refreshController?.signal },
        ),
        connection.hubId,
      );
      const saved = { ...next, fetchedAt: Date.now() };
      await cache.write(saved);
      catalog = saved;
    } catch (error) {
      if (error.status === 401) {
        await secrets.clear();
        connection = null;
      }
      throw error;
    }
    return state();
  }
  let refreshing = null;
  let refreshController = null;
  let refreshOwner = null;
  function cancelRefresh(owner) {
    if (refreshing && (!owner || refreshOwner === owner))
      abortRequest(
        refreshController,
        Object.assign(new Error("Request cancelled"), {
          code: "REQUEST_CANCELLED",
        }),
      );
  }
  async function exclusive(work) {
    cancelRefresh();
    await refreshing?.catch(() => {});
    return serial(work);
  }
  return {
    state,
    cancelRefresh,
    fileTransfers,
    raw: authenticated,
    async stream(route) {
      if (!connection || connection.leaving)
        throw new Error("Connect to your hub first");
      if (!route.startsWith("/v1/")) throw new Error("Invalid hub route");
      const { token } = connection;
      let url = connection.url;
      if (url.startsWith("http:")) {
        if (!resolvePrivateURL)
          throw new Error("Private network verification is unavailable");
        url = await resolvePrivateURL(url);
      }
      return { uri: url + route, headers: { Authorization: `Bearer ${token}` } };
    },
    async api(route, body, options = {}) {
      const r = await authenticated(route, {
        ...options,
        ...(body === undefined
          ? {}
          : {
              method: "POST",
              headers: { "Content-Type": "application/json" },
              body: JSON.stringify(body),
            }),
      });
      return r.json();
    },
    async load() {
      connection = await secrets.read();
      catalog = await cache.read();
      return state();
    },
    refresh: function shared(options = {}) {
      if (!refreshing) {
        refreshController = new AbortController();
        refreshOwner = options.owner ?? null;
        refreshing = serial(refresh).finally(() => {
          refreshing = null;
          refreshController = null;
          refreshOwner = null;
        });
      }
      const joined = refreshing;
      return options.signal ? abortable(() => joined, options.signal) : joined;
    },
    pair: (address, code, name) =>
      exclusive(async () => {
        if (connection)
          throw new Error("Disconnect the current hub before pairing again.");
        let url = hubAddress(address, !!resolvePrivateURL);
        if (url.startsWith("http:")) {
          const controller = new AbortController();
          const timer = setTimeout(
            () => abortRequest(controller, timedOut()),
            timeout,
          );
          try {
            url = await abortable(
              () => resolvePrivateURL(url),
              controller.signal,
            );
          } finally {
            clearTimeout(timer);
          }
        }
        const normalized = code.replace(/[\s-]/g, "");
        if (!/^\d{6}$/.test(normalized))
          throw new Error("Enter the six-digit pairing code.");
        const paired = await request(url, "/pair", null, {
          code: normalized,
          ...(name ? { name } : {}),
        });
        if (
          typeof paired.token !== "string" ||
          !paired.token ||
          typeof paired.id !== "string" ||
          typeof paired.hubId !== "string"
        )
          throw new Error("The hub returned an invalid pairing response.");
        // Persist immediately: the pairing code has now been consumed.
        const next = { url, ...paired };
        await secrets.write(next);
        connection = next;
        catalog = null;
        await cache.write(null);
        return refresh();
      }),
    destroy: () =>
      exclusive(async () => {
        if (connection) {
          // Hub cleanup is best effort; local destruction must work offline.
          const controller = new AbortController();
          let timer;
          try {
            await Promise.race([
              rawRequest(connection.url, "/v1/leave", connection.token, {
                method: "POST",
                headers: { "Content-Type": "application/json" },
                body: "{}",
                signal: controller.signal,
              }).catch(() => {}),
              new Promise((resolve) => {
                timer = setTimeout(() => {
                  controller.abort();
                  resolve();
                }, 1000);
              }),
            ]);
          } finally {
            clearTimeout(timer);
          }
        }
        await secrets.clear();
        connection = null;
        await cache.write(null);
        catalog = null;
        return state();
      }),
    relocate: (address, checks = []) =>
      exclusive(async () => {
        if (!connection || connection.leaving)
          throw new Error("Connect to your hub first");
        let url = hubAddress(address, !!resolvePrivateURL);
        const { token, hubId } = connection;
        if (url.startsWith("http:")) {
          const controller = new AbortController();
          const timer = setTimeout(() => abortRequest(controller, timedOut()), timeout);
          try {
            url = await abortable(() => resolvePrivateURL(url), controller.signal);
          } catch (error) {
            if (error instanceof HubError) throw error;
            throw new Error(error?.message || `Could not verify ${url} on your private network.`);
          } finally {
            clearTimeout(timer);
          }
        }
        const unreachable = (error) => {
          if (error instanceof HubError || error?.code === "REQUEST_CANCELLED") throw error;
          throw new Error(`Could not reach a hub at ${url}. Check the address and that the hub is running.`);
        };
        const older = (name) => {
          throw new Error(`The hub at that address does not have this phone’s latest copy of “${name}”: it is an older or different copy, or it is still finishing a change (try again in a minute). Otherwise pair this phone again.`);
        };
        const ask = (route) => request(url, route, token, undefined, { timeout: Math.min(timeout, 10000), probe: true }).catch(unreachable);
        const identity = await request(url, "/.well-known/arca", null, undefined, { timeout: Math.min(timeout, 10000), probe: true }).catch(unreachable);
        if (identity?.service !== "arca") unreachable();
        if (identity.role !== "hub" || identity.id !== hubId)
          throw new Error("That address belongs to a different hub. Pair this phone with it instead.");
        let next;
        try {
          next = validateCatalog(await ask("/v1/catalog"), hubId);
        } catch (error) {
          if (error.status === 401)
            throw new Error("The hub at that address does not accept this phone: it was removed there. Pair this phone again from that hub.");
          throw error;
        }
        for (const check of checks) {
          if (!next.volumes.some((volume) => volume.id === check.volume))
            throw new Error(`The hub at that address no longer has “${check.name}”.`);
          if (!check.cursor) continue;
          try {
            await ask(`/v1/changes?${new URLSearchParams({ volume: check.volume, after: String(check.cursor), through: String(check.cursor) })}`);
          } catch (error) {
            if (error.status === 409) older(check.name);
            throw error;
          }
          if (!check.last) continue;
          const history = await ask(`/v1/history?${new URLSearchParams({ volume: check.volume, path: check.last.path })}`);
          const versions = Array.isArray(history?.versions) ? history.versions : [];
          const same = versions.find((row) => row.rev === check.last.rev);
          if (same ? (same.hash ?? null) !== (check.last.hash ?? null) || !!same.deleted !== !!check.last.deleted : !versions.length || versions.some((row) => row.rev < check.last.rev))
            older(check.name);
        }
        if (connection?.token !== token || connection.hubId !== hubId || connection.leaving)
          throw new Error("The hub connection changed meanwhile. Try again.");
        const moved = { ...connection, url };
        await secrets.write(moved);
        connection = moved;
        const saved = { ...next, fetchedAt: Date.now() };
        await cache.write(saved);
        catalog = saved;
        return state();
      }),
    disconnect: () =>
      exclusive(async () => {
        if (!connection) return state();
        connection = { ...connection, leaving: true };
        await secrets.write(connection);
        try {
          await leave({ timeout: Math.min(timeout, 10000) });
        } catch (error) {
          if (!isHubUnreachable(error)) throw error;
        }
        return state();
      }),
    forgetHub: () =>
      exclusive(async () => {
        if (!connection?.leaving) return state();
        await secrets.clear();
        connection = null;
        return state();
      }),
    history: (volume, before) =>
      serial(async () => {
        if (!connection || connection.leaving)
          throw new Error("Connect to your hub to view history.");
        await refresh();
        const query = new URLSearchParams({
          ...(volume ? { volume } : {}),
          limit: "50",
          ...(before ? { before: String(before) } : {}),
        });
        return request(
          connection.url,
          `/v1/activity?${query}`,
          connection.token,
        );
      }),
  };
}
