import { EntityEnums, RelationEnums } from "@inkvisitor/shared/enums";
import { contentFingerprint } from "@inkvisitor/shared/utils/content-fingerprint";
import {
  EntityTooltip,
  IAudit,
  IBatchSetAttributeChanges,
  IDocument,
  IDocumentExport,
  IEntity,
  IReference,
  IRequestQuery,
  IRequestStats,
  IResponseAudit,
  IResponseBackup,
  IResponseBookmarkFolder,
  IResponseDetail,
  IResponseEntity,
  IResponseClassifiedUnder,
  IResponseEntityExpansion,
  IResponseGeneric,
  IResponsePermission,
  IPropSpec,
  IResponseQuery,
  IResponseStatement,
  IResponseStats,
  IResponseTerritory,
  IResponseTree,
  IResponseUser,
  ISavedQuery,
  ISavedQueryCreate,
  ISavedQueryUpdate,
  IStatement,
  ITerritory,
  IUser,
  Query,
  Relation,
  RequestPermissionUpdate,
  IResponseEntityRelations,
} from "@inkvisitor/shared/types";
import * as errors from "@inkvisitor/shared/types/errors";
import { Explore } from "@inkvisitor/shared/types/query";
import { IResponseQueryExportJson } from "@inkvisitor/shared/types/response-query";
import { ExpansionGroup } from "@inkvisitor/shared/types/response-entity-expansion";
import { IRequestSearch } from "@inkvisitor/shared/types/request-search";
import { ISetting, ISettingGroup } from "@inkvisitor/shared/types/settings";
import { MAX_DOCUMENTS_EXPORT_BATCH } from "@inkvisitor/shared/constants";
import { defaultPing } from "Theme/constants";
import axios, {
  AxiosError,
  AxiosHeaders,
  AxiosInstance,
  AxiosRequestConfig,
  AxiosResponse,
  InternalAxiosRequestConfig,
} from "axios";
import { toast } from "react-toastify";
import io, { Socket } from "socket.io-client";
import { v4 as uuidv4 } from "uuid";
import { ErrorToast } from "components/basic/Toast/ErrorToast";
import { buildDocumentsZip } from "utils/documentExportZip";
import { buildExplorerJsonExport } from "utils/explorerJsonExport";
import packageJson from "../package.json";
import {
  formatRequestErrorDetails,
  readApiErrorPayload,
  readRequestError,
} from "utils/requestError";
import { storeRedirectTargetFromWindow } from "utils/redirectAfterLogin";
import {
  clearStoredUser,
  getStoredUserId,
  getStoredUsername,
  saveStoredUser,
} from "utils/userStorage";
import {
  EntitiesDeleteErrorResponse,
  EntitiesDeleteSuccessResponse,
  RelationsCreateErrorResponse,
  RelationsCreateSuccessResponse,
} from "types";

interface IApiOptions extends AxiosRequestConfig<any> {
  ignoreErrorToast: boolean;
}

// marks the single retry of a GET that came back as HTML, so it is never retried again
interface HtmlRetryConfig extends InternalAxiosRequestConfig {
  htmlRetried?: boolean;
}

// Mirrors @service/dbStats.IDbStats on the server side.
export interface IDbStats {
  ts: number;
  pool: {
    size: number;
    available: number;
    borrowed: number;
    pending: number;
    max: number;
  };
  mutex: {
    locked: boolean;
    queue: number;
  };
}

type IFilterUsers = {
  label?: string;
};

type IFilterDocuments = {
  documentIds?: string[];
};

/**
 * Diagnostic capture of the intermittent "Server returned HTML instead of JSON"
 * response. Shared between the api interceptor (writer, see captureHtmlResponse)
 * and the PageHeader UI (reader). The event lets the header react instantly in the
 * same tab, where the native "storage" event does not fire.
 */
export const HTML_CAPTURE_STORAGE_KEY = "inkvisitor:htmlResponseCaptures";
export const HTML_CAPTURE_EVENT = "inkvisitor:html-capture";

// parallel requests all receive the same proxy page, so one shared id keeps the
// burst to a single toast while it is on screen
const HTML_RESPONSE_TOAST_ID = "html-response";

/** Local time as 2026-11-24_17-02-03: no spaces, commas or slashes, and file names sort by date. */
const fileNameTimestamp = (date: Date) => {
  const pad = (value: number) => String(value).padStart(2, "0");
  const day = `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
  return `${day}_${pad(date.getHours())}-${pad(date.getMinutes())}-${pad(date.getSeconds())}`;
};

const triggerDownload = (blob: Blob, fileName: string) => {
  const url = window.URL.createObjectURL(blob);
  const a = document.createElement("a");

  a.href = url;
  a.download = fileName;
  document.body.appendChild(a);
  a.click();

  window.URL.revokeObjectURL(url);
  document.body.removeChild(a);
};

class Api {
  private baseUrl: string;
  readonly apiUrl: string;
  private headers: object;
  private connection: AxiosInstance;
  private ws?: Socket;
  private ping: number;
  private dbStats: IDbStats | null = null;

  private lastError: any = null;
  private errorTimeout: any;

  // URLs that recently returned HTML instead of JSON — subsequent requests
  // to these paths get cache-busting headers so stale proxy/browser cache
  // doesn't keep serving the bad response after the server recovers.
  private poisonedPaths = new Set<string>();

  constructor() {
    this.baseUrl = process.env.APIURL || window.location.origin;
    this.apiUrl = this.baseUrl + "/api/v1";

    this.ping = defaultPing;

    this.headers = {
      "Content-Type": "application/json",
      "X-InkVisitor-Client": "1",
      //"Content-Encoding": "gzip",
    };

    this.connection = axios.create({
      baseURL: this.apiUrl,
      timeout: 15000,
      responseType: "json",
      headers: this.headers,
      // Send the HttpOnly session cookie on every request so the server can
      // authenticate us. Replaces the previous Authorization: Bearer JWT.
      withCredentials: true,
    });
  }

  /**
   * Initializes websocket logic
   */
  initWs() {
    const url = new URL(this.baseUrl);

    this.ws = io(url.origin, {
      path: (url.pathname + "/socket.io").replace(`//`, "/"),
      // Send the session cookie on the WS handshake so the server can gate
      // db:stats to Admin/Owner sockets based on the live DB role.
      withCredentials: true,
    });
    this.ws.on("connect", () => {
      console.log("Socket.IO connected");
      // Clear any stale -1/-2 left by a previous (possibly intentional)
      // disconnect and sample latency immediately instead of waiting up to
      // 5s for the interval — otherwise login/logout reconnects briefly show
      // "Server is down".
      this.ping = defaultPing;
      this.pingNow();
    });
    this.ws.on("disconnect", () => {
      this.ping = -1;
      console.log("Socket.IO disconnected");
    });
    this.ws.on("error", (error) => {
      this.ping = -1;
      console.error("Socket error:", error);
    });
    this.ws.on("connect_error", (error) => {
      this.ping = -2;
      console.error("Socket connection error:", error);
    });
    this.ws.on("connect_timeout", () => {
      console.error("Socket connection timeout.");
    });
    this.ws.on("db:stats", (stats: IDbStats) => {
      this.dbStats = stats;
    });

    setInterval(() => {
      this.pingNow();
    }, 5000);
  }

  /** Emits a single ping and records the round-trip latency. */
  private pingNow() {
    if (!this.ws) return;
    const start = Date.now();

    this.ws.emit("ping", (ack: any) => {
      if (ack instanceof Error) {
        console.error("Socket ping error:", ack);
      } else {
        const duration = Date.now() - start;
        this.ping = duration;
      }
    });
  }

  /** Socket id of the live connection, undefined while disconnected. */
  wsId(): string | undefined {
    return this.ws?.id;
  }

  /**
   * Subscribes to a websocket event.
   * @returns an unsubscribe function; calling it twice is safe
   */
  wsOn(event: string, handler: (payload: any) => void): () => void {
    this.ws?.on(event, handler);
    return () => {
      this.ws?.off(event, handler);
    };
  }

  /**
   * Fires an event. Silently dropped while the socket is down.
   * @param ack Socket.IO acknowledgement; it must be the last argument on the
   * wire, so it is only appended when the caller wants a reply.
   */
  wsEmit(event: string, payload: unknown, ack?: (response: any) => void): void {
    if (ack) {
      this.ws?.emit(event, payload, ack);
    } else {
      this.ws?.emit(event, payload);
    }
  }

  /**
   * Subscribes to (re)connections. A reconnect arrives with a new socket id and
   * no server-side room membership, so subscribers must restore both.
   * @returns an unsubscribe function
   */
  wsOnConnect(handler: () => void): () => void {
    this.ws?.on("connect", handler);
    return () => {
      this.ws?.off("connect", handler);
    };
  }

  /**
   * Uses default request interceptors — adds a per-request correlation id and
   * cache-busting headers for paths that previously returned HTML. Auth is not
   * handled here: the HttpOnly session cookie rides every request via
   * withCredentials, so no Authorization header is set.
   */
  useDefaultRequestInterceptors() {
    this.connection.interceptors.request.use((config) => {
      // Per-request correlation id. Lets us match a client-observed bad response
      // (see rejectIfNonJsonApiBody) against front-proxy / server access logs and
      // confirm whether the request ever reached Node at all.
      if (!config.headers["x-inkvisitor-request-id"]) {
        config.headers["x-inkvisitor-request-id"] = uuidv4();
      }

      // Lets the server leave the originating tab out of the change broadcast
      // it triggers. A second tab of the same user still receives it.
      const socketId = this.wsId();
      if (socketId) {
        config.headers["x-inkvisitor-socket-id"] = socketId;
      }

      // A proxy error page sent as a cacheable 200 stays in the browser cache under
      // the request URL. no-cache on that same URL skips the stored copy and stores
      // the fresh response over it; a cache-busting query param would leave it there.
      const path = config.url || "";
      if (this.poisonedPaths.has(path)) {
        config.headers["Cache-Control"] = "no-cache";
        config.headers["Pragma"] = "no-cache";
      }

      return config;
    });
  }

  /**
   * Diagnostics for the intermittent "Server returned HTML instead of JSON".
   * The bug is not reproducible, so we capture the offending response the moment
   * it is detected. The header fingerprint (server/via/x-cache/cf-ray/...) tells us
   * WHICH layer produced the HTML, and `containsAppConfigMarker` distinguishes our
   * own index.html (served by the SPA fallback) from a foreign proxy/CDN page.
   *
   * Records go to the console AND a capped localStorage ring buffer so an occurrence
   * can be inspected after the fact, even if the console was not open:
   *   JSON.parse(localStorage.getItem("inkvisitor:htmlResponseCaptures"))
   * Must never throw — logging cannot be allowed to break the interceptor.
   */
  private captureHtmlResponse(response: AxiosResponse): void {
    try {
      const data = typeof response.data === "string" ? response.data : "";
      const headers: Record<string, any> =
        response.headers && typeof (response.headers as any).toJSON === "function"
          ? (response.headers as any).toJSON()
          : { ...(response.headers as any) };

      const record = {
        ts: new Date().toISOString(),
        requestId: (response.config?.headers as any)?.["x-inkvisitor-request-id"],
        method: response.config?.method,
        url: (response.config?.baseURL || "") + (response.config?.url || ""),
        finalUrl: (response.request as any)?.responseURL,
        status: response.status,
        statusText: response.statusText,
        contentType: headers["content-type"] ?? headers["Content-Type"],
        // header fingerprint — identifies the layer that produced the HTML
        server: headers["server"],
        via: headers["via"],
        xCache: headers["x-cache"],
        age: headers["age"],
        cfRay: headers["cf-ray"],
        xVercelCache: headers["x-vercel-cache"],
        xServedBy: headers["x-served-by"],
        allHeaders: headers,
        // our SPA fallback injects `window.appConfig`; a foreign page won't have it
        containsAppConfigMarker: data.includes("window.appConfig"),
        bodyPrefix: data.slice(0, 200),
      };

      // eslint-disable-next-line no-console
      console.error("[html-instead-of-json] non-JSON API response captured:", record);

      try {
        const prev = JSON.parse(localStorage.getItem(HTML_CAPTURE_STORAGE_KEY) || "[]");
        prev.push(record);
        localStorage.setItem(HTML_CAPTURE_STORAGE_KEY, JSON.stringify(prev.slice(-20)));
        // notify the header (same-tab; native "storage" event only fires cross-tab)
        window.dispatchEvent(new Event(HTML_CAPTURE_EVENT));
      } catch {
        // localStorage unavailable / quota exceeded — console.error still fired
      }
    } catch {
      // capture must never break the response interceptor
    }
  }

  /**
   * Proxies / overload pages often return HTML while the client uses responseType "json".
   * Axios then leaves the raw string in response.data (silent JSON parse). Callers assume
   * objects and crash — coerce that to a failed request instead.
   */
  private rejectIfNonJsonApiBody(response: AxiosResponse): AxiosResponse | Promise<AxiosResponse> {
    const rt = response.config?.responseType;
    if (rt === "blob" || rt === "arraybuffer" || rt === "document" || rt === "stream") {
      return response;
    }

    if (typeof response.data !== "string") {
      this.poisonedPaths.delete(response.config?.url || "");
      return response;
    }

    const ctRaw = response.headers?.["content-type"] ?? response.headers?.["Content-Type"] ?? "";
    const ct = String(ctRaw).toLowerCase();
    const trimmed = response.data.trimStart();
    const lowerHead = trimmed.slice(0, 16).toLowerCase();

    if (
      ct.includes("text/html") ||
      lowerHead.startsWith("<!doctype html") ||
      lowerHead.startsWith("<html") ||
      lowerHead.startsWith("<body") ||
      lowerHead.startsWith("<div")
    ) {
      this.captureHtmlResponse(response);
      this.poisonedPaths.add(response.config?.url || "");

      // The HTML may be a stale copy from the browser cache. One immediate GET retry
      // goes out with no-cache (see the request interceptor), so a healthy server
      // answers it and its response replaces the cached copy for later page loads.
      const config = response.config as HtmlRetryConfig | undefined;
      if (config && config.method === "get" && !config.htmlRetried) {
        const headers = new AxiosHeaders(config.headers);
        // the retry is a separate request in proxy and server logs, so it gets its own id
        headers.delete("x-inkvisitor-request-id");
        return this.connection.request({ ...config, headers, htmlRetried: true } as HtmlRetryConfig);
      }

      toast.error(
        <ErrorToast
          title={errors.HtmlResponseError.title}
          message={errors.HtmlResponseError.message}
        />,
        { toastId: HTML_RESPONSE_TOAST_ID },
      );
      return Promise.reject(
        new AxiosError(
          "Server returned HTML instead of JSON (service may be overloaded or missing DB index).",
          AxiosError.ERR_BAD_RESPONSE,
          response.config,
          response.request,
          response,
        ),
      );
    }

    return response;
  }

  /**
   * Uses default response interceptors - mainly checking for error and shows the toaster
   */
  useDefaultResponseInterceptors() {
    this.connection.interceptors.response.use(
      (response) => {
        // Any status code that lie within the range of 2xx cause this function to trigger
        return this.rejectIfNonJsonApiBody(response);
      },
      (error: AxiosError) => {
        // a cancelled request was aborted by the app's own code, so nothing failed
        const cancelled = axios.isCancel(error);
        //@ts-ignore
        if (!error.config?.ignoreErrorToast && !cancelled) {
          // Any status codes that falls outside the range of 2xx cause this function to trigger
          // Do something with response error
          if (this.shouldShowErrorToast(error)) {
            this.showErrorToast(error);
          }
        }

        if (error.status === 401) {
          // Don't redirect on 401 for signin endpoint - let the login page handle the error
          const requestUrl = error.config?.url || "";
          const isSignInRequest = requestUrl.includes("/users/signin");

          if (!isSignInRequest) {
            // Session is no longer valid - drop stale local user state so route
            // guards (isLoggedIn) reflect reality, then bounce to login.
            clearStoredUser();
            // the bounce is a full page load, so the place the user was working
            // in only survives when it is written down first
            storeRedirectTargetFromWindow();
            // a whole address rather than a path: the search and hash of the
            // dead session have no business on the login screen, and they are
            // written down above for the trip back
            const rootUrl = process.env.ROOT_URL || "";
            // ROOT_URL may be stored with or without slashes at either end. An
            // address that does not open with one is read as relative to the
            // directory the user happens to be in, and a trailing one meets the
            // slash below as a doubled separator.
            const trimmedRoot = rootUrl.replace(/^\/+/, "").replace(/\/+$/, "");
            const basename = trimmedRoot ? `/${trimmedRoot}` : "";
            window.location.assign(`${basename}/login`);
          }
        }

        return Promise.reject(error);
      },
    );
  }

  shouldShowErrorToast(error: any) {
    if (this.lastError && this.lastError.message === error.message) {
      // Same error as the last one, don't show the toast
      return false;
    }

    // Update the last error to the current error
    this.lastError = error;

    // Clear the previous timeout if it exists
    if (this.errorTimeout) {
      clearTimeout(this.errorTimeout);
    }

    this.errorTimeout = setTimeout(() => {
      this.lastError = null;
    }, 600);

    return true;
  }

  getPing() {
    return this.ping;
  }

  /** The socket lost the server (-1) or cannot reach it (-2). */
  isServerDown(): boolean {
    return this.ping === -1 || this.ping === -2;
  }

  getDbStats(): IDbStats | null {
    return this.dbStats;
  }

  async health(
    options?: IApiOptions,
  ): Promise<AxiosResponse<{ result: boolean; buildTimestamp?: string }>> {
    try {
      const response = await this.connection.get(`/health`, options);
      return response;
    } catch (err) {
      throw this.handleError(err);
    }
  }

  handleError = (err: any | AxiosError) => {
    // a cancelled request stays recognisable to callers through axios.isCancel
    if (axios.isCancel(err)) {
      return err;
    }
    // callers read fields of our server's own error body, such as its data
    const data = axios.isAxiosError(err) ? err.response?.data : undefined;
    if (readApiErrorPayload(data)) {
      return data;
    }
    const { signature } = readRequestError(err);
    if (signature.error === errors.ClientError.TYPE) {
      // eslint-disable-next-line no-console
      console.error(err);
    }
    return errors.getErrorByCode(signature);
  };

  showErrorToast(err: any) {
    const { signature, reportable } = readRequestError(err);
    const hydratedError = errors.getErrorByCode(signature);
    const details = reportable
      ? formatRequestErrorDetails(err, signature, new Date(), window.location.href)
      : undefined;

    // delay is necessary to resolve toast duplicities before firing the toast
    setTimeout(() => {
      toast.error(
        <ErrorToast
          title={hydratedError.title}
          message={hydratedError.message}
          details={details}
        />,
        // time to read the error and reach the copy button
        details ? { autoClose: 10000 } : undefined,
      );
    }, 50);
  }

  // Cookie-session auth: the HttpOnly session cookie is the source of truth and
  // is not readable from JS. These localStorage values are non-sensitive display
  // metadata only (used for UI/role gating); the server always re-authorizes from
  // the DB-loaded user. A stale value just means the next request 401s and the
  // response interceptor clears it and redirects to login.
  isLoggedIn = () => {
    const storedUserId = getStoredUserId();
    const storedUsername = getStoredUsername();
    return storedUserId && storedUsername ? true : false;
  };

  saveLogin(newUserName: string, newUserId: string, newUserRole: string) {
    saveStoredUser(newUserName, newUserId, newUserRole);
    // Re-handshake so the server can re-evaluate role-gated channels (db:stats)
    // for the new cookie session without requiring a page refresh.
    this.reconnectWs();
  }

  private reconnectWs() {
    if (!this.ws) return;
    // Intentional reconnect (login/logout re-handshake) — show "loading"
    // rather than letting the disconnect handler flag "Server is down".
    this.ping = defaultPing;
    this.ws.disconnect();
    this.ws.connect();
  }

  /**
   * Clones the api wrapper with basic functionality without response interceptors
   * @returns Api
   */
  withoutToaster() {
    // The clone's own axios instance already sends the session cookie
    // (withCredentials), so it is authenticated just like the original.
    const newApi = new Api();
    return newApi;
  }

  /** Development server only: GET /dev/simulate-html-error (HTML body, not JSON). */
  async devSimulateHtmlError(options?: IApiOptions): Promise<void> {
    const response = await this.connection.get("/dev/simulate-html-error", options);
    return response.data.filter((item: any) => item.name === "John");
  }

  async signIn(login: string, password: string, options?: IApiOptions): Promise<any> {
    try {
      const response = await this.connection.post(
        "/users/signin",
        {
          login,
          password,
        },
        options,
      );

      if (response.status === 200) {
        // The server set the HttpOnly session cookie on this response; the body
        // is the IResponseUser. Persist only display metadata - no token.
        const user = response.data;
        this.saveLogin(user.name, user.id, user.role);
        toast.success("Logged in");
      }
      return { ...response.data };
    } catch (err) {
      throw this.handleError(err);
    }
  }

  async signOut() {
    const wasLoggedIn = this.isLoggedIn();
    clearStoredUser();

    // Tell the server to destroy the session (clears the cookie). Best-effort:
    // local state is already gone, and the endpoint is public so a dead session
    // is harmless. Skip the call when we were not logged in to avoid spurious
    // requests (e.g. PublicPath re-signing-out on the login page).
    if (wasLoggedIn) {
      try {
        await this.connection.post("/users/signout", undefined, {
          ignoreErrorToast: true,
        } as IApiOptions);
      } catch {
        // ignore - session is being torn down anyway
      }
    }

    // Drop the privileged db:stats stream the previous session may have unlocked.
    this.reconnectWs();
  }

  /**
   * Users
   */

  async passwordChangeRequest(
    email: string,
    options?: IApiOptions,
  ): Promise<AxiosResponse<IResponseGeneric>> {
    try {
      const response = await this.connection.post(
        `/users/password_reset`,
        {
          email,
        },
        options,
      );
      return response;
    } catch (err) {
      throw this.handleError(err);
    }
  }

  async passwordSetRequest(
    hash: string,
    password: string,
    passwordRepeat: string,
    options?: IApiOptions,
  ): Promise<AxiosResponse<IResponseGeneric>> {
    try {
      const response = await this.connection.put(
        `/users/password_reset?hash=${hash}`,
        {
          password,
          passwordRepeat,
        },
        options,
      );
      return response;
    } catch (err) {
      throw this.handleError(err);
    }
  }

  async passwordResetExists(
    hash: string,
    options?: IApiOptions,
  ): Promise<AxiosResponse<IResponseGeneric>> {
    try {
      const response = await this.connection.get(`/users/password_reset?hash=${hash}`, options);
      return response;
    } catch (err) {
      throw this.handleError(err);
    }
  }

  async usersGet(userId: string, options?: IApiOptions): Promise<AxiosResponse<IResponseUser>> {
    try {
      const response = await this.connection.get(`/users/${userId}`, options);
      return response;
    } catch (err) {
      throw this.handleError(err);
    }
  }

  async usersGetMore(
    filters: IFilterUsers,
    options?: IApiOptions,
  ): Promise<AxiosResponse<IResponseUser[]>> {
    try {
      const response = await this.connection.get(`/users?label=${filters.label || ""}`, options);
      return response;
    } catch (err) {
      throw this.handleError(err);
    }
  }

  async usersGetSimplified(
    options?: IApiOptions,
  ): Promise<AxiosResponse<{ id: string; name: string }[]>> {
    try {
      const response = await this.connection.get(`/users/simplified`, options);
      return response;
    } catch (err) {
      throw this.handleError(err);
    }
  }

  async usersCreate(
    userData: {
      email: string;
    },
    options?: IApiOptions,
  ): Promise<AxiosResponse<IResponseGeneric>> {
    try {
      const response = await this.connection.post(`/users`, userData, options);
      return response;
    } catch (err) {
      throw this.handleError(err);
    }
  }

  async usersUpdate(
    userId: string,
    changes: Partial<IUser>,
    options?: IApiOptions,
  ): Promise<AxiosResponse<IResponseGeneric>> {
    try {
      const response = await this.connection.put(`/users/${userId}`, changes, options);
      return response;
    } catch (err) {
      throw this.handleError(err);
    }
  }

  async usersDelete(
    userId: string,
    options?: IApiOptions,
  ): Promise<AxiosResponse<IResponseGeneric>> {
    try {
      const response = await this.connection.delete(`/users/${userId}`, options);
      return response;
    } catch (err) {
      throw this.handleError(err);
    }
  }

  /*
    This request will restart the password of the user with userId and send the new password to his email address
  */
  async resetPassword(
    userId: string,
    options?: IApiOptions,
  ): Promise<AxiosResponse<IResponseGeneric>> {
    try {
      const response = await this.connection.patch(`/users/${userId}/password`, undefined, options);
      return response;
    } catch (err) {
      throw this.handleError(err);
    }
  }

  /*
    This request will update the password of the user represented by userId
    Optionally use "me" as placeholder for the userId
  */
  async updatePassword(
    userId: string,
    password: string,
    options?: IApiOptions,
  ): Promise<AxiosResponse<IResponseGeneric>> {
    try {
      const response = await this.connection.put(
        `/users/${userId}`,
        {
          password,
        },
        options,
      );
      return response;
    } catch (err) {
      throw this.handleError(err);
    }
  }

  /*
    Same request as resetPassword, just using currenly logged user for specyfing the target
  */
  async resetMyPassword(): Promise<AxiosResponse<IResponseGeneric>> {
    return this.resetPassword("me");
  }

  /*
    This request will attempt to send test email to current user's email address
  */
  async testEmail(testEmail: string): Promise<AxiosResponse<IResponseGeneric>> {
    try {
      const response = await this.connection.get(`/users/me/emails/test?email=${testEmail}`);
      return response;
    } catch (err) {
      throw this.handleError(err);
    }
  }

  /**
   * Bookmarks
   * Bookmarks container
   */
  async bookmarksGet(
    userId: string,
    options?: IApiOptions,
  ): Promise<AxiosResponse<IResponseBookmarkFolder[]>> {
    try {
      const response = await this.connection.get(`/users/${userId}/bookmarks`, options);
      return response;
    } catch (err) {
      throw this.handleError(err);
    }
  }

  /**
   * Entities
   * Suggester container
   */
  async entityGet(
    entityId: string,
    options?: IApiOptions,
  ): Promise<AxiosResponse<IResponseEntity>> {
    try {
      const response = await this.connection.get(`/entities/${entityId}`, options);
      return response;
    } catch (err) {
      throw this.handleError(err);
    }
  }

  async entitiesGet(
    entityIds: string[],
    options?: IApiOptions,
  ): Promise<AxiosResponse<IResponseEntity[]>> {
    try {
      const response = await this.connection.post(`/entities/batch`, { ids: entityIds }, options);
      return response;
    } catch (err) {
      throw this.handleError(err);
    }
  }

  async entitiesSearch(
    filter: IRequestSearch,
    options?: IApiOptions,
  ): Promise<AxiosResponse<IResponseEntity[]>> {
    try {
      if (!filter.class) {
        delete filter.class;
      }
      const response = await this.connection.get(`/entities`, {
        ...options,
        params: filter,
      });
      return response;
    } catch (err) {
      throw this.handleError(err);
    }
  }

  async entityCreate(
    newEntityData: IEntity | IStatement | ITerritory,
    options?: IApiOptions,
  ): Promise<AxiosResponse<IResponseGeneric>> {
    try {
      const response = await this.connection.post(`/entities`, newEntityData, options);
      return response;
    } catch (err) {
      throw this.handleError(err);
    }
  }

  async entityClone(
    originalId: string,
    options?: IApiOptions,
  ): Promise<AxiosResponse<IResponseGeneric>> {
    try {
      const response = await this.connection.post(
        `/entities/${originalId}/clone`,
        undefined,
        options,
      );
      return response;
    } catch (err) {
      throw this.handleError(err);
    }
  }

  async entityUpdate(
    entityId: string,
    changes: Partial<IEntity>,
    options?: IApiOptions,
  ): Promise<AxiosResponse<IResponseGeneric>> {
    try {
      const response = await this.connection.put(`/entities/${entityId}`, changes, options);
      return response;
    } catch (err) {
      throw this.handleError(err);
    }
  }

  async entityDelete(
    entityId: string,
    options?: IApiOptions,
  ): Promise<AxiosResponse<IResponseGeneric>> {
    try {
      const response = await this.connection.delete(`/entities/${entityId}`, options);
      return response;
    } catch (err) {
      throw this.handleError(err);
    }
  }

  async entitiesDelete(
    entityIds: string[],
    options?: IApiOptions,
  ): Promise<(EntitiesDeleteSuccessResponse | EntitiesDeleteErrorResponse)[]> {
    const out: (EntitiesDeleteSuccessResponse | EntitiesDeleteErrorResponse)[] = [];
    try {
      const response = await this.connection.delete(`/entities/`, {
        data: {
          entityIds,
        },
        ...options,
      });
      const data = (response.data as IResponseGeneric<Record<string, errors.CustomError | true>>)
        .data;
      if (data) {
        for (const errorEntityId of Object.keys(data)) {
          if (data[errorEntityId] === true) {
            out.push({ entityId: errorEntityId, details: data[errorEntityId] });
          } else {
            out.push({
              entityId: errorEntityId,
              error: true,
              details: data[errorEntityId],
            });
          }
        }
      }
    } catch (err) {
      for (const entityId of entityIds) {
        out.push({
          error: true,
          message: `Failed to delete entity ${entityId}`,
          entityId: entityId,
          details: this.handleError(err),
        });
      }
    }

    return out;
  }

  async entityRestore(entityId: string): Promise<AxiosResponse<IResponseGeneric>> {
    try {
      const response = await this.connection.post(`/entities/${entityId}/restore`);
      return response;
    } catch (err) {
      throw this.handleError(err);
    }
  }

  /**
   * Detail
   * Detail container
   */
  async detailGet(
    entityId: string,
    options?: IApiOptions,
  ): Promise<AxiosResponse<IResponseDetail>> {
    try {
      const response = await this.connection.get(`/entities/${entityId}/detail`, options);
      return response;
    } catch (err) {
      throw this.handleError(err);
    }
  }

  async entityUsedRelationsGet(
    entityId: string,
    options?: IApiOptions,
  ): Promise<AxiosResponse<IResponseEntityRelations>> {
    try {
      const response = await this.connection.get(`/entities/${entityId}/used-relations`, options);
      return response;
    } catch (err) {
      throw this.handleError(err);
    }
  }

  /**
   * Tree
   * Tree container
   */
  async treeGet(options?: IApiOptions): Promise<AxiosResponse<IResponseTree>> {
    try {
      const response = await this.connection.get(`/tree`, options);
      return response;
    } catch (err) {
      throw this.handleError(err);
    }
  }

  /**
   * Query
   */
  async query(
    queryData: IRequestQuery,
    options?: IApiOptions,
  ): Promise<AxiosResponse<IResponseQuery>> {
    try {
      const response = await this.connection.post(`/entities/query`, queryData, options);
      return response;
    } catch (err) {
      throw this.handleError(err);
    }
  }
  async queryExport(
    query: Query.INode,
    explore: Explore.IExplore,
    rowIndices: number[],
    options?: IApiOptions,
  ): Promise<any> {
    try {
      const response = await this.connection.post(
        `/entities/query-export`,
        { query, explore, rowIndices },
        options,
      );

      const tsvText = response.data.tsvText;

      const dateStamp = fileNameTimestamp(new Date());
      let fileName = `query-${dateStamp}`;

      const blob = new Blob([tsvText], { type: "text/tab-separated-values" });
      const url = window.URL.createObjectURL(blob);

      const a = document.createElement("a");

      a.href = url;
      a.download = `${fileName}.tsv`;
      document.body.appendChild(a);
      a.click();

      // Clean up
      window.URL.revokeObjectURL(url);
      document.body.removeChild(a);
    } catch (err) {
      console.log("err export", err);
      throw this.handleError(err);
    }
  }

  /**
   * Downloads the selected entities with their relations and audits as JSON
   * (owner only).
   * @param query the query the entities were selected from, saved in the file
   */
  async queryExportJson(
    entityIds: string[],
    query: Query.INode,
    options?: IApiOptions,
  ): Promise<void> {
    const exportedAt = new Date();
    let response: AxiosResponse<IResponseQueryExportJson>;
    try {
      response = await this.connection.post<IResponseQueryExportJson>(
        `/entities/query-export-json`,
        { entityIds },
        options,
      );
    } catch (err) {
      throw this.handleError(err);
    }
    try {
      const file = buildExplorerJsonExport(response.data, entityIds, {
        exportedAt: exportedAt.toISOString(),
        version: packageJson.version,
        query,
      });

      triggerDownload(
        new Blob([JSON.stringify(file, null, 2)], { type: "application/json" }),
        `query-${fileNameTimestamp(exportedAt)}.json`,
      );
    } catch (err) {
      // the response interceptor toasts failed requests only, not a failure building the file
      this.showErrorToast(err);
      throw this.handleError(err);
    }
  }

  /**
   * Saved queries
   */

  async savedQueriesGet(
    options?: IApiOptions,
  ): Promise<AxiosResponse<IResponseGeneric<ISavedQuery[]>>> {
    try {
      const response = await this.connection.get(`/saved-queries`, options);
      return response;
    } catch (err) {
      throw this.handleError(err);
    }
  }

  async savedQueryCreate(
    payload: ISavedQueryCreate,
    options?: IApiOptions,
  ): Promise<AxiosResponse<IResponseGeneric<ISavedQuery>>> {
    try {
      const response = await this.connection.post(`/saved-queries`, payload, options);
      return response;
    } catch (err) {
      throw this.handleError(err);
    }
  }

  async savedQueryUpdate(
    savedQueryId: string,
    payload: ISavedQueryUpdate,
    options?: IApiOptions,
  ): Promise<AxiosResponse<IResponseGeneric<ISavedQuery>>> {
    try {
      const response = await this.connection.put(`/saved-queries/${savedQueryId}`, payload, options);
      return response;
    } catch (err) {
      throw this.handleError(err);
    }
  }

  async savedQueryDelete(
    savedQueryId: string,
    options?: IApiOptions,
  ): Promise<AxiosResponse<IResponseGeneric>> {
    try {
      const response = await this.connection.delete(`/saved-queries/${savedQueryId}`, options);
      return response;
    } catch (err) {
      throw this.handleError(err);
    }
  }

  // this may include parent change
  async treeMoveTerritory(
    moveId: string,
    parentId: string,
    newIndex: number,
    options?: IApiOptions,
  ): Promise<AxiosResponse<IResponseGeneric>> {
    try {
      const response = await this.connection.patch(
        `/tree/${moveId}/position`,
        {
          parentId,
          newIndex,
        },
        options,
      );
      return response;
    } catch (err) {
      throw this.handleError(err);
    }
  }

  /**
   * Territory
   * List container
   */
  async territoryGet(
    territoryId: string,
    options?: IApiOptions,
    // the server checks every statement for warnings, the costly part of the call
    withWarnings: boolean = true,
  ): Promise<AxiosResponse<IResponseTerritory>> {
    try {
      const response = await this.connection.get(
        `/territories/${territoryId}?preload=1${withWarnings ? "&warnings=1" : ""}`,
        options,
      );
      return response;
    } catch (err) {
      throw this.handleError(err);
    }
  }

  /**
   * Territory
   * List statements
   */
  async territoryGetStatements(
    territoryId: string,
    options?: IApiOptions,
  ): Promise<AxiosResponse<IResponseStatement[]>> {
    try {
      const response = await this.connection.get(`/territories/${territoryId}/statements`, options);
      return response;
    } catch (err) {
      throw this.handleError(err);
    }
  }

  /**
   * Returns unique entity IDs referenced by all statements
   * on the given territory (actants, actions, props, tags, etc.).
   */
  // REMOVE: Unused endpoint, could be removed
  // it was used to get territory actants for EntitySuggester in StatementEditor (home icon)
  // but the identical list of entities exists in StatementEditor's territoryData
  async entityIdsInTerritory(
    territoryId: string,
    options?: IApiOptions,
  ): Promise<AxiosResponse<string[]>> {
    try {
      const response = await this.connection.get(`/territories/${territoryId}/entities`, options);
      return response;
    } catch (err) {
      throw this.handleError(err);
    }
  }

  async territoriesCopy(
    territoryId: string,
    targets: string[],
    withChildren: boolean,
    options?: IApiOptions,
  ): Promise<AxiosResponse<IResponseGeneric>> {
    try {
      const response = await this.connection.post(
        `/territories/${territoryId}/copy`,
        {
          targets,
          withChildren,
        },
        options,
      );
      return response;
    } catch (err) {
      throw this.handleError(err);
    }
  }

  /**
   * Tooltips
   */

  async tooltipGet(
    entityId: string,
    options?: IApiOptions,
  ): Promise<AxiosResponse<EntityTooltip.IResponse>> {
    try {
      const response = await this.connection.get(`/entities/${entityId}/tooltip`, options);
      return response;
    } catch (err) {
      throw this.handleError(err);
    }
  }

  /**
   * Stats
   */
  async statsGet(
    data: IRequestStats,
    options?: IApiOptions,
  ): Promise<AxiosResponse<IResponseStats>> {
    try {
      const response = await this.connection.post(`/stats`, data, options);
      return response;
    } catch (err) {
      throw this.handleError(err);
    }
  }

  /**
   * Stats Materialized
   */
  async statsMaterializedGet(
    data: IRequestStats,
    options?: IApiOptions,
  ): Promise<AxiosResponse<IResponseStats>> {
    try {
      const response = await this.connection.post(`/stats/materialized`, data, options);
      return response;
    } catch (err) {
      throw this.handleError(err);
    }
  }

  /**
   * Stats Aggregate - Manual aggregation trigger
   */
  async statsAggregate(
    data: {
      fromDate: number;
      toDate: number;
      timeUnits?: string[];
      aggregateBy?: string[];
    },
    options?: IApiOptions,
  ): Promise<AxiosResponse<{ message: string; recordsProcessed: number }>> {
    try {
      const response = await this.connection.post(`/stats/aggregate`, data, options);
      return response;
    } catch (err) {
      throw this.handleError(err);
    }
  }

  /**
   * Backups
   * Lists all available DB backup archives (admin/owner only).
   */
  async backupsGet(options?: IApiOptions): Promise<AxiosResponse<IResponseBackup[]>> {
    try {
      const response = await this.connection.get(`/backups`, options);
      return response;
    } catch (err) {
      throw this.handleError(err);
    }
  }

  /**
   * Asks the server for the URL the browser can navigate to directly to download
   * a backup. The download is authenticated by the HttpOnly session cookie that
   * rides the same-origin <a download> navigation - no token in the URL. This
   * avoids buffering the archive into a blob URL (which the browser treats as a
   * programmatic download, so 2nd+ clicks get blocked) and lets the browser
   * stream the file straight to disk.
   * @param backupId relative archive id from backupsGet, e.g. "20240101/inkvisitor_backup.tar.gz"
   * @returns absolute URL pointing at the download endpoint, ready to drop into `<a href>`
   */
  async backupDownloadUrl(backupId: string): Promise<string> {
    try {
      const response = await this.connection.get<{ url: string }>(`/backups/download-url`, {
        params: { file: backupId },
      });
      // Anchor the URL to window.location.origin (not this.baseUrl) so it is
      // same-origin to the browser: this both lets <a download> work (browsers
      // ignore the attribute cross-origin) and ensures the session cookie is
      // sent. In dev a cross-origin APIURL is routed through the Vite proxy.
      return `${window.location.origin}${response.data.url}`;
    } catch (err) {
      throw this.handleError(err);
    }
  }

  /**
   * Audit
   */
  async auditGet(
    entityId: string,
    relationsLimit = 10,
    options?: IApiOptions,
  ): Promise<AxiosResponse<IResponseAudit>> {
    try {
      const response = await this.connection.get(`/entities/${entityId}/audits`, {
        ...options,
        params: {
          ...(options?.params as Record<string, unknown>),
          relationsLimit,
        },
      });
      return response;
    } catch (err) {
      throw this.handleError(err);
    }
  }

  /**
   * Document audits response: IResponseAudit
   * - modelId: documentId
   * - auditScope: "document"
   * - last: IAudit[] (up to noAudits most recent, default 5)
   * - first?: IAudit (oldest, if any)
   *
   * Each IAudit when auditScope is document:
   * - id, modelId, auditScope, user, date, type: EventType
   * - changes: IDocumentAuditAnchorChanges
   *   - changes: { anchor: string, occurrence: number }[]  (anchors whose content was edited)
   *   - additions: { anchor: string, occurrence: number }[]
   *   - removals: { anchor: string, occurrence: number }[]
   */
  async auditGetByDocument(
    documentId: string,
    noAudits = 5,
    options?: IApiOptions,
  ): Promise<AxiosResponse<IResponseAudit>> {
    try {
      const response = await this.connection.get(`/documents/${documentId}/audits`, {
        ...options,
        params: {
          ...(options?.params as Record<string, unknown>),
          noAudits,
        },
      });
      return response;
    } catch (err) {
      throw this.handleError(err);
    }
  }

  async auditGetFirst(options?: IApiOptions): Promise<AxiosResponse<IResponseGeneric<IAudit>>> {
    try {
      const response = await this.connection.get(`/audits?skip=0&take=1&from=1970`, options);
      return response;
    } catch (err) {
      throw this.handleError(err);
    }
  }

  /**
   * Statement
   * Editor container
   */
  async statementGet(
    statementId: string,
    options?: IApiOptions,
  ): Promise<AxiosResponse<IResponseStatement>> {
    try {
      const response = await this.connection.get(`/statements/${statementId}`, options);
      return response;
    } catch (err) {
      throw this.handleError(err);
    }
  }

  async statementsBatchMove(
    statementsIds: string[],
    territoryId: string,
    options?: IApiOptions,
  ): Promise<AxiosResponse<IResponseGeneric>> {
    try {
      const response = await this.connection.put(
        `/statements/batch-move?ids=${statementsIds.join(",")}`,
        {
          territoryId,
        },
        options,
      );
      return response;
    } catch (err) {
      throw this.handleError(err);
    }
  }

  async statementsBatchCopy(
    statementsIds: string[],
    territoryId?: string,
    options?: IApiOptions,
  ): Promise<AxiosResponse<IResponseGeneric>> {
    try {
      if (!territoryId) {
        if (!statementsIds.length) {
          throw new Error("No statements to duplicate");
        }

        let lastResponse: AxiosResponse<IResponseGeneric> | undefined;
        let failureCount = 0;
        const cloneOpts: IApiOptions = {
          ...options,
          ignoreErrorToast: options?.ignoreErrorToast ?? true,
        };

        for (const statementId of statementsIds) {
          try {
            lastResponse = await this.entityClone(statementId, cloneOpts);
          } catch {
            failureCount++;
          }
        }

        // attach failure count to last response
        const taggedLast = lastResponse as AxiosResponse<IResponseGeneric> & {
          incompleteCloneFailures?: number;
        };

        if (taggedLast) {
          taggedLast.incompleteCloneFailures = failureCount;
        }

        // show toast if some statements could not be duplicated
        if (failureCount > 0) {
          const failedLabel = failureCount === 1 ? "statement" : "statements";
          toast.warning(
            failureCount === statementsIds.length
              ? `${failureCount} ${failedLabel} could not be duplicated.`
              : `Some statements could not be duplicated (${failureCount} of ${statementsIds.length}).`,
          );
          if (!lastResponse) {
            throw new Error(`All statement duplicates failed (${failureCount}).`);
          }
        }

        return lastResponse as AxiosResponse<IResponseGeneric>;
      }

      const response = await this.connection.post(
        `/statements/batch-copy?ids=${statementsIds.join(",")}`,
        {
          territoryId,
        },
        options,
      );
      return response;
    } catch (err) {
      throw this.handleError(err);
    }
  }

  async statementsBatchReorder(
    updates: { id: string; order: number }[],
    options?: IApiOptions,
  ): Promise<AxiosResponse<IResponseGeneric>> {
    try {
      const response = await this.connection.put(
        `/statements/batch-reorder`,
        {
          updates,
        },
        options,
      );
      return response;
    } catch (err) {
      throw this.handleError(err);
    }
  }

  async statementsReferencesReplace(
    statementsIds: string[],
    references: IReference[],
    options?: IApiOptions,
  ): Promise<AxiosResponse<IResponseGeneric>> {
    try {
      const response = await this.connection.put(
        `/statements/references?ids=${statementsIds.join(",")}&replace=true`,
        references,
        options,
      );
      return response;
    } catch (err) {
      throw this.handleError(err);
    }
  }

  async statementsReferencesAppend(
    statementsIds: string[],
    references: IReference[],
    options?: IApiOptions,
  ): Promise<AxiosResponse<IResponseGeneric>> {
    try {
      const response = await this.connection.put(
        `/statements/references?ids=${statementsIds.join(",")}`,
        references,
        options,
      );
      return response;
    } catch (err) {
      throw this.handleError(err);
    }
  }

  /**
   * Pernmissions
   */

  async getAclPermissions(options?: IApiOptions): Promise<AxiosResponse<IResponsePermission[]>> {
    try {
      const response = await this.connection.get(`/acls`, options);
      return response;
    } catch (err) {
      throw this.handleError(err);
    }
  }

  async updatePermission(
    permissionId: string,
    data: RequestPermissionUpdate,
    options?: IApiOptions,
  ): Promise<AxiosResponse<IResponseGeneric>> {
    try {
      const response = await this.connection.put(`/acls/${permissionId}`, data, options);
      return response;
    } catch (err) {
      throw this.handleError(err);
    }
  }

  async activation(
    hash: string,
    password: string,
    passwordRepeat: string,
    username: string,
    options?: IApiOptions,
  ): Promise<AxiosResponse<IResponseGeneric>> {
    try {
      const response = await this.connection.post(
        `/users/activation?hash=${hash}`,
        {
          password,
          passwordRepeat,
          username,
        },
        options,
      );
      return response;
    } catch (err) {
      throw this.handleError(err);
    }
  }

  async activationExists(
    hash: string,
    options?: IApiOptions,
  ): Promise<AxiosResponse<IResponseGeneric>> {
    try {
      const response = await this.connection.get(`/users/activation?hash=${hash}`, options);
      return response;
    } catch (err) {
      throw this.handleError(err);
    }
  }

  async relationsGet(
    entityId: string,
    filters: { relationType?: RelationEnums.Type },
    forward: boolean = true,
    options?: IApiOptions,
  ): Promise<AxiosResponse<Relation.IRelation[]>> {
    try {
      const response = await this.connection.get(`entities/${entityId}/relations`, {
        ...options,
        params: {
          filters,
          forward,
        },
      });
      return response;
    } catch (err) {
      throw this.handleError(err);
    }
  }

  /**
   * Entities added to a pinned query-node entity by its EQ / SUB toggles.
   * `totals` are exact even when the row lists were capped server-side.
   */
  async entityExpansion(
    entityId: string,
    params: Record<ExpansionGroup, boolean>,
    options?: IApiOptions,
  ): Promise<AxiosResponse<IResponseEntityExpansion>> {
    try {
      const response = await this.connection.get(`entities/${entityId}/expansion`, {
        ...options,
        params,
      });
      return response;
    } catch (err) {
      throw this.handleError(err);
    }
  }

  /**
   * The entities classified under any of the Concepts, or under a subclass or a
   * synonym of one, and how each got there. Only the classifications are
   * answered for: the caller knows which of the entities it lists it cares about.
   */
  async entitiesClassifiedUnder(
    concepts: string[],
    options?: IApiOptions,
  ): Promise<AxiosResponse<IResponseClassifiedUnder>> {
    try {
      const response = await this.connection.get(`entities/classified-under`, {
        ...options,
        params: { concepts: concepts.join(",") },
      });
      return response;
    } catch (err) {
      throw this.handleError(err);
    }
  }

  /**
   * Relations
   */
  async relationUpdate(
    relationId: string,
    changes: Partial<Relation.IRelation>,
    options?: IApiOptions,
  ): Promise<AxiosResponse<IResponseGeneric>> {
    try {
      const response = await this.connection.put(`/relations/${relationId}`, changes, options);
      return response;
    } catch (err) {
      throw this.handleError(err);
    }
  }

  async relationCreate(
    newRelation: Relation.IRelation,
    options?: IApiOptions,
  ): Promise<AxiosResponse<IResponseGeneric>> {
    try {
      const response = await this.connection.post(`/relations`, newRelation, options);
      return response;
    } catch (err) {
      throw this.handleError(err);
    }
  }

  async relationsCreate(
    newRelations: Relation.IRelation[],
    options?: IApiOptions,
  ): Promise<(RelationsCreateSuccessResponse | RelationsCreateErrorResponse)[]> {
    const out = [];

    for (const newRelation of newRelations) {
      try {
        const response = await this.connection.post(`/relations`, newRelation, options);
        out.push({ relation: newRelation, details: response });
      } catch (err) {
        out.push({
          error: true,
          message: `Failed to create relation ${newRelation.id}`,
          relation: newRelation,
          details: this.handleError(err),
        });
      }
    }

    return out;
  }

  async relationDelete(
    relationId: string,
    options?: IApiOptions,
  ): Promise<AxiosResponse<IResponseGeneric>> {
    try {
      const response = await this.connection.delete(`/relations/${relationId}`, options);
      return response;
    } catch (err) {
      throw this.handleError(err);
    }
  }

  /**
   * Document
   */

  async documentsGet(
    filter: IFilterDocuments,
    options?: IApiOptions,
  ): Promise<AxiosResponse<IDocument[]>> {
    try {
      const response = await this.connection.get(`/documents/`, {
        ...options,
        params: filter,
      });
      return response;
    } catch (err) {
      throw this.handleError(err);
    }
  }

  async documentGet(documentId: string, options?: IApiOptions): Promise<AxiosResponse<IDocument>> {
    try {
      const response = await this.connection.get(`/documents/${documentId}`, options);
      return response;
    } catch (err) {
      throw this.handleError(err);
    }
  }

  async documentDelete(
    documentId: string,
    options?: IApiOptions,
  ): Promise<AxiosResponse<IDocument>> {
    try {
      const response = await this.connection.delete(`/documents/${documentId}`, options);
      return response;
    } catch (err) {
      throw this.handleError(err);
    }
  }

  async documentUpload(
    document: Partial<IDocument>,
    options?: IApiOptions,
  ): Promise<AxiosResponse<IDocument>> {
    try {
      const response = await this.connection.post(`/documents`, document, options);
      return response;
    } catch (err) {
      throw this.handleError(err);
    }
  }

  async documentExport(
    documentId: string,
    exportedEntities: EntityEnums.Class[],
    fileName: string,
  ): Promise<any> {
    try {
      const response = await this.connection.post(
        `/documents/export`,
        {
          documentId,
          exportedEntities,
        },
        { responseType: "blob" },
      );

      triggerDownload(response.data, `${fileName}.txt`);
    } catch (err) {
      throw this.handleError(err);
    }
  }

  /**
   * Downloads several documents as one archive. The anchor classes to keep are
   * the same for every document of the batch; the server rejects the whole
   * request when any of the documents may not be exported by this user.
   *
   * The selection is sent in requests of MAX_DOCUMENTS_EXPORT_BATCH documents -
   * the size the server accepts - one after another, so the server holds one
   * chunk at a time. A rejected chunk aborts the whole export before any
   * archive is built.
   */
  async documentsExportZip(
    documentIds: string[],
    exportedEntities: EntityEnums.Class[],
    zipFileName: string,
  ): Promise<void> {
    try {
      const exports: IDocumentExport[] = [];

      for (let i = 0; i < documentIds.length; i += MAX_DOCUMENTS_EXPORT_BATCH) {
        const response = await this.connection.post<IDocumentExport[]>(
          `/documents/export-batch`,
          {
            documentIds: documentIds.slice(i, i + MAX_DOCUMENTS_EXPORT_BATCH),
            exportedEntities,
          },
        );

        exports.push(...response.data);
      }

      triggerDownload(await buildDocumentsZip(exports), zipFileName);
    } catch (err) {
      throw this.handleError(err);
    }
  }

  async documentGetAnchorText(
    documentId: string,
    entityId: string,
    anchorIndex: number,
    options?: IApiOptions,
  ): Promise<AxiosResponse<IResponseGeneric<string>>> {
    try {
      const response = await this.connection.get(
        `/documents/${documentId}/anchors?entityId=${entityId}&index=${anchorIndex}`,
        options,
      );
      return response;
    } catch (err) {
      throw this.handleError(err);
    }
  }

  async documentRemoveAnchors(
    documentId: string,
    // can be both single string or array of strings
    entityIds: string[] | string,
    options?: IApiOptions,
  ): Promise<AxiosResponse<IResponseGeneric>> {
    try {
      const response = await this.connection.patch(
        `/documents/${documentId}/removeAnchors?entityId=${entityIds}`,
        undefined,
        options,
      );
      return response;
    } catch (err) {
      throw this.handleError(err);
    }
  }

  async documentRemoveAnchor(
    documentId: string,
    entityId: string,
    anchorIndex: number,
    options?: IApiOptions,
  ): Promise<AxiosResponse<IResponseGeneric>> {
    try {
      const response = await this.connection.patch(
        `/documents/${documentId}/removeAnchor`,
        {
          entityId,
          anchorIndex,
        },
        options,
      );
      return response;
    } catch (err) {
      throw this.handleError(err);
    }
  }

  /**
   * Document update.
   * @param baseContent the content the caller's edit was derived from. Sent as
   * a fingerprint so the server can refuse the write if the stored content has
   * moved on. Omit to write unconditionally - the deliberate-overwrite path.
   */
  async documentUpdate(
    documentId: string,
    document: Partial<IDocument>,
    options?: IApiOptions,
    baseContent?: string,
  ): Promise<AxiosResponse<IDocument>> {
    try {
      const response = await this.connection.put(`/documents/${documentId}`, document, {
        ...options,
        headers: {
          ...options?.headers,
          ...(baseContent !== undefined
            ? { "x-inkvisitor-document-base": contentFingerprint(baseContent) }
            : {}),
        },
      });
      return response;
    } catch (err) {
      throw this.handleError(err);
    }
  }

  /**
   * Setting get
   * @param settingId
   * @param options
   * @returns
   */
  async settingGet(
    settingId: string,
    options?: IApiOptions,
  ): Promise<AxiosResponse<IResponseGeneric<ISetting>>> {
    try {
      const response = await this.connection.get(`/settings/${settingId}`, options);
      return response;
    } catch (err) {
      throw this.handleError(err);
    }
  }

  /**
   * Setting group get
   * @param settingId
   * @param options
   * @returns
   */
  async settingGroupGet(
    settingGroupId: string,
    options?: IApiOptions,
  ): Promise<AxiosResponse<IResponseGeneric<ISettingGroup>>> {
    try {
      const response = await this.connection.get(`/settings/group/${settingGroupId}`, options);
      return response;
    } catch (err) {
      throw this.handleError(err);
    }
  }

  /**
   * Setting group get
   * @param settingId
   * @param data
   * @param options
   * @returns
   */
  async settingGroupUpdate(
    settingGroupId: string,
    data: { id: string; value: unknown }[],
    options?: IApiOptions,
  ): Promise<AxiosResponse<IResponseGeneric<ISettingGroup>>> {
    try {
      const response = await this.connection.put(
        `/settings/group/${settingGroupId}`,
        data,
        options,
      );
      return response;
    } catch (err) {
      throw this.handleError(err);
    }
  }

  /**
   * Setting update
   * @param settingId
   * @param data
   * @param options
   * @returns
   */
  async settingUpdate(
    settingId: string,
    data: { value: unknown },
    options?: IApiOptions,
  ): Promise<AxiosResponse<IResponseGeneric>> {
    try {
      const response = await this.connection.put(`/settings/${settingId}`, data, options);
      return response;
    } catch (err) {
      throw this.handleError(err);
    }
  }

  /**
   * Get owner's info
   * @param settingId
   * @param options
   * @returns
   */
  async usersGetOwner(options?: IApiOptions): Promise<AxiosResponse<IResponseGeneric<string>>> {
    try {
      const response = await this.connection.get(`/users/owner`, options);
      return response;
    } catch (err) {
      throw this.handleError(err);
    }
  }

  async batchEntityAddMetaprop(
    entityIds: string[],
    propData: {
      logic: EntityEnums.Logic;
      certainty: EntityEnums.Certainty;
      mood: EntityEnums.Mood[];
      moodvariant: EntityEnums.MoodVariant;
      type: IPropSpec;
      value: IPropSpec;
    },
    options?: IApiOptions,
  ): Promise<AxiosResponse<IResponseGeneric>> {
    try {
      const response = await this.connection.post(
        `/entities/batchAddMetaprop`,
        { entityIds, propData },
        options,
      );
      return response;
    } catch (err) {
      throw this.handleError(err);
    }
  }

  /**
   * valueLabel makes the server create a V per entity in the batch, since a V
   * is an endpoint and must not be shared between the entities it is added to.
   */
  async batchEntityAddReference(
    entityIds: string[],
    resourceEntityId: string,
    valueLabel?: string,
    options?: IApiOptions,
  ): Promise<AxiosResponse<IResponseGeneric>> {
    try {
      const response = await this.connection.post(
        `/entities/batchAddReference`,
        { entityIds, resourceEntityId, valueLabel },
        options,
      );
      return response;
    } catch (err) {
      throw this.handleError(err);
    }
  }
  async batchEntitySetAttribute(
    entityIds: string[],
    changes: IBatchSetAttributeChanges,
    options?: IApiOptions,
  ): Promise<AxiosResponse<IResponseGeneric>> {
    try {
      const response = await this.connection.post(
        `/entities/batchSetAttribute`,
        { entityIds, changes },
        options,
      );
      return response;
    } catch (err) {
      throw this.handleError(err);
    }
  }
  async batchEntityAddRelation(
    entityIds: string[],
    relationType: string,
    targetEntityId: string,
    options?: IApiOptions,
  ): Promise<AxiosResponse<IResponseGeneric>> {
    try {
      const response = await this.connection.post(
        `/entities/batchAddRelation`,
        { entityIds, relationType, targetEntityId },
        options,
      );
      return response;
    } catch (err) {
      throw this.handleError(err);
    }
  }
}

const apiSingleton = new Api();
// The session cookie (if any) rides the socket handshake automatically via
// withCredentials; the server reads it to decide whether to emit db:stats.
apiSingleton.initWs();
apiSingleton.useDefaultRequestInterceptors();
apiSingleton.useDefaultResponseInterceptors();

export default apiSingleton;

/**
 * A rejected document write, refused because the stored content moved after the
 * client loaded it. The thrown value is the API error payload, not an Error.
 */
export const isDocumentChangedConcurrently = (err: unknown): boolean =>
  typeof err === "object" &&
  err !== null &&
  (err as { error?: unknown }).error === "DocumentChangedConcurrently";
