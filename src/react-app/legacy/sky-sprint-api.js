/**
 * sky-sprint-api.js — Real backend adapter for Sky Sprint
 *
 * Provides the same window.SkySprintEcosystem interface that game.js expects,
 * but replaces the localStorage simulation in ecosystem.js with real HTTP
 * calls to the Sky Sprint FastAPI backend.
 *
 * USAGE
 * -----
 * 1. Set the API base URL before this script loads:
 *      <script>window.SKY_SPRINT_API_URL = "https://your-api.example.com";</script>
 *      <script src="sky-sprint-api.js"></script>
 *      <script src="game.js"></script>
 *
 * 2. After the player logs in, call:
 *      SkySprintEcosystem.setAuthTokens({ accessToken, refreshToken })
 *
 * If no accessToken is present at run-start, the adapter logs a warning and
 * falls back to offline mode (run is not persisted).
 *
 * INTERFACE (mirrors ecosystem.js window.SkySprintEcosystem)
 * ----------------------------------------------------------
 *   getSelectedModeCode()          → string
 *   getDailyChallengeSeed()        → number
 *   startRunSession({ modeCode })  → { runId, modeCode }
 *   abandonRunSession(runId, why)  → void
 *   submitRunResult({ runId, scoreRaw, durationMs, endReason, modeCode }) → object
 *   renderPanel()                  → void
 *   state                          → debug snapshot object
 *
 * EXTRA (not in ecosystem.js)
 * ---------------------------
 *   setAuthTokens({ accessToken, refreshToken })
 *   clearAuthTokens()
 *   isAuthenticated()              → boolean
 *   login(email, password)         → Promise<{ accessToken, refreshToken }>
 *   register(email, username, password) → Promise<{ playerId, email }>
 */

(() => {
  // ---------------------------------------------------------------------------
  // Configuration
  // ---------------------------------------------------------------------------

  // Default to same-origin ("") so that when this file is served by the
  // FastAPI backend (production) the client fetches /auth/login etc.
  // relative to the current host with no CORS involved.  Override via
  // `window.SKY_SPRINT_API_URL` in local-config.js for cross-origin dev.
  const BASE_URL = (window.SKY_SPRINT_API_URL || "/api").replace(/\/$/, "");
  const HEARTBEAT_INTERVAL_MS = 5_000;  // send heartbeat every 5 s
  const LS_ACCESS_KEY  = "sky_sprint_access_token";
  const LS_REFRESH_KEY = "sky_sprint_refresh_token";
  const LS_CLAIMS_KEY = "sky_sprint_claims";
  // Local stash for runs whose /run/submit failed (auth, network, tab
  // closed mid-submit). Each entry preserves the run details so the
  // player can retry once they're re-authenticated, and at minimum sees
  // their time recorded locally even if it never publishes to the
  // leaderboard. See _stashRun / _replayStashedRuns below.
  const LS_STASHED_RUNS_KEY = "sky_sprint_stashed_runs";
  // Cap on how many failed runs we keep around — bounded so an offline
  // play session doesn't fill localStorage indefinitely. Oldest first
  // gets evicted when the cap is exceeded.
  const STASHED_RUNS_MAX = 20;
  // After this long, a stashed run is too stale to attempt retrying
  // (server clock-skew checks would BLEMISH it anyway). 7 days is
  // generous; keeps the entry visible as a personal record but
  // disables the Retry button.
  const STASHED_RUN_RETRY_MAX_AGE_MS = 7 * 24 * 60 * 60 * 1000;

  // ---------------------------------------------------------------------------
  // State
  // ---------------------------------------------------------------------------

  let _accessToken  = localStorage.getItem(LS_ACCESS_KEY)  || null;
  let _refreshToken = localStorage.getItem(LS_REFRESH_KEY) || null;
  let _claims = (() => {
    try {
      return JSON.parse(localStorage.getItem(LS_CLAIMS_KEY) || "null");
    } catch {
      return null;
    }
  })();

  // Per-run state (reset on each startRunSession / abandonRunSession)
  let _selectedModeCode     = "ranked";
  let _activeStartPromise   = null;  // Promise<StartResult | null>
  let _heartbeatTimer       = null;
  let _lastOutcome          = null;  // { run_id, status, time_ms, blemish_reasons } | null

  // ---------------------------------------------------------------------------
  // HTTP helpers
  // ---------------------------------------------------------------------------

  /**
   * Low-level fetch wrapper.
   * Throws an enriched Error (with .status) on non-2xx responses.
   */
  async function _request(method, path, body = null) {
    const headers = { "Content-Type": "application/json" };
    if (_accessToken) {
      headers["Authorization"] = `Bearer ${_accessToken}`;
    }
    const response = await fetch(`${BASE_URL}${path}`, {
      method,
      headers,
      credentials: "same-origin",
      body: body !== null ? JSON.stringify(body) : undefined,
    });
    if (!response.ok) {
      let detail = `HTTP ${response.status}`;
      try {
        const json = await response.json();
        detail = typeof json.detail === "string" ? json.detail : JSON.stringify(json.detail);
      } catch {
        // ignore JSON parse failure
      }
      const err = new Error(detail);
      err.status = response.status;
      throw err;
    }
    // 204 No Content
    if (response.status === 204) return null;
    return response.json();
  }

  /**
   * Like _request, but retries once after a transparent token refresh on 401.
   *
   * When refresh fails (refresh token also expired, or never issued),
   * we replace the wire-level "Invalid or expired token" error with a
   * friendlier "Your session has expired. Please sign in again." and
   * dispatch a `sky-sprint:session-expired` event so any UI surface
   * can react (e.g. the dashboard auto-switches to the Account tab
   * to surface the sign-in form rather than leaving stale "fetch
   * failed: ..." errors on whatever tab the user was on).
   */
  async function _requestAuth(method, path, body = null) {
    try {
      return await _request(method, path, body);
    } catch (err) {
      if (err.status === 401 && _refreshToken) {
        try {
          const refreshed = await _request("POST", "/auth/refresh", {
            refresh_token: _refreshToken,
          });
          if (refreshed.user) {
            _setClaims(refreshed.user);
          }
          _setAccessToken(refreshed.access_token);
          return await _request(method, path, body);
        } catch (refreshErr) {
          // Refresh failed — clear tokens, signal session-expired,
          // and translate the error so callers display a friendly message.
          _clearTokenStorage();
          _signalSessionExpired();
          throw _sessionExpiredError("Your session has expired. Please sign in again.");
        }
      }
      // No refresh token available at all (signed out / token cleared).
      // Same friendly translation so dashboard renderers don't echo the
      // wire-level 401 detail.
      if (err.status === 401 && !_refreshToken) {
        _signalSessionExpired();
        throw _sessionExpiredError("Please sign in to continue.");
      }
      throw err;
    }
  }

  function _sessionExpiredError(message) {
    const e = new Error(message);
    e.status = 401;
    e.sessionExpired = true;
    return e;
  }

  // One-shot flag for the "Your session expired — please sign in
  // again" banner that appears above the sign-in form on the Account
  // tab. Set when session-expired fires; cleared on next render.
  let _justExpiredBanner = false;

  // Dispatched at most once per "session expiry event" so the dashboard
  // doesn't get spammed with re-renders if multiple in-flight requests
  // all 401 within the same window.
  let _sessionExpiredEventInFlight = false;
  function _signalSessionExpired() {
    if (_sessionExpiredEventInFlight) return;
    _sessionExpiredEventInFlight = true;
    window.dispatchEvent(new CustomEvent("sky-sprint:session-expired"));
    // Reset the latch on the next tick so a future expiry still fires.
    setTimeout(() => { _sessionExpiredEventInFlight = false; }, 0);
  }

  // ---------------------------------------------------------------------------
  // Token helpers
  // ---------------------------------------------------------------------------

  function _setAccessToken(token) {
    _accessToken = token;
    localStorage.setItem(LS_ACCESS_KEY, token);
    _dispatchAuthChanged();
    _cancelProactiveRefresh();
  }

  function _setClaims(claims) {
    _claims = claims || null;
    if (_claims) {
      localStorage.setItem(LS_CLAIMS_KEY, JSON.stringify(_claims));
    } else {
      localStorage.removeItem(LS_CLAIMS_KEY);
    }
  }

  function _clearTokenStorage() {
    _accessToken  = null;
    _refreshToken = null;
    _claims = null;
    localStorage.removeItem(LS_ACCESS_KEY);
    localStorage.removeItem(LS_REFRESH_KEY);
    localStorage.removeItem(LS_CLAIMS_KEY);
    _cancelProactiveRefresh();
    _dispatchAuthChanged();
  }

  // ---------------------------------------------------------------------------
  // Pre-emptive JWT refresh
  // ---------------------------------------------------------------------------
  //
  // The transparent retry-on-401 in _requestAuth covers the case where a
  // request lands at the server with an expired token: refresh, retry. But
  // it leaves three failure modes:
  //   1. /run/submit fires while the JWT is expired -> the retry ALSO
  //      needs the run's session_token to still be alive in Redis. If the
  //      JWT was very expired, the player may have been AFK long enough
  //      for the session token to GC too.
  //   2. The first request after a long idle period returns the friendly
  //      session-expired prompt at exactly the wrong moment (e.g. mid
  //      Lock click).
  //   3. A 401 + refresh round-trip still adds latency to the request.
  //
  // The fix: decode the JWT exp claim and schedule a refresh ~2 minutes
  // before the natural expiry. As long as the page stays open and the
  // refresh token is alive (30-day default), the access token never goes
  // stale. Failures are silent (transparent retry still catches them at
  // the actual request time).
  //
  // Cancelled on logout, rescheduled on every successful refresh.

  // Refresh this many seconds BEFORE the JWT exp time. Two minutes is a
  // generous buffer that handles client clock skew, slow networks, and
  // the brief window where multiple in-flight requests could each see
  // the expiring token.
  const PROACTIVE_REFRESH_LEAD_SECONDS = 120;
  let _proactiveRefreshTimer = null;

  function _cancelProactiveRefresh() {
    if (_proactiveRefreshTimer !== null) {
      clearTimeout(_proactiveRefreshTimer);
      _proactiveRefreshTimer = null;
    }
  }

  function _scheduleProactiveRefresh() {
    _cancelProactiveRefresh();
    if (!_accessToken || !_refreshToken) return;

    const claims = _decodeJwt(_accessToken);
    if (!claims || typeof claims.exp !== "number") return;

    const nowSec = Math.floor(Date.now() / 1000);
    const secondsUntilRefresh = claims.exp - nowSec - PROACTIVE_REFRESH_LEAD_SECONDS;

    if (secondsUntilRefresh <= 0) {
      // Already past the lead window — refresh immediately. Don't await
      // here; let it run in the background.
      void _runProactiveRefresh();
      return;
    }

    // setTimeout maxes out around 24.8 days; cap to 1 day so we re-arm
    // periodically even for absurdly long-lived tokens.
    const delayMs = Math.min(secondsUntilRefresh * 1000, 24 * 60 * 60 * 1000);
    _proactiveRefreshTimer = setTimeout(_runProactiveRefresh, delayMs);
  }

  async function _runProactiveRefresh() {
    _proactiveRefreshTimer = null;
    if (!_refreshToken) return;
    try {
      const refreshed = await _request("POST", "/auth/refresh", {
        refresh_token: _refreshToken,
      });
      // Honour rotated refresh_tokens when the server issues one.
      if (refreshed.refresh_token) {
        _refreshToken = refreshed.refresh_token;
        localStorage.setItem(LS_REFRESH_KEY, refreshed.refresh_token);
      }
      if (refreshed.user) {
        _setClaims(refreshed.user);
      }
      _setAccessToken(refreshed.access_token);
    } catch (err) {
      // Refresh failed — stay quiet, the next user-initiated request
      // will hit the existing session-expired UX. Don't proactively
      // alarm since the user might not have anything in flight.
      console.debug("[SkySprintAPI] proactive refresh failed:", err.message);
    }
  }

  /**
   * Notify the rest of the page (game.js, in particular) when the auth
   * state changes so they can re-evaluate role-gated UI without us
   * having to import them. Fired on login, logout, and refresh.
   */
  function _dispatchAuthChanged() {
    const claims = _claims;
    window.dispatchEvent(
      new CustomEvent("sky-sprint:auth-changed", {
        detail: {
          authenticated: Boolean(_accessToken),
          claims,
          isAdmin:
            (Array.isArray(claims?.roles) && claims.roles.includes("ADMIN")) ||
            claims?.is_admin === true,
        },
      }),
    );
  }

  // ---------------------------------------------------------------------------
  // Heartbeat
  // ---------------------------------------------------------------------------

  function _startHeartbeat() {
    _stopHeartbeat();
    _heartbeatTimer = setInterval(async () => {
      if (!_activeStartPromise) return;
      const result = await _activeStartPromise;
      if (!result?.sessionToken) return;
      try {
        await _requestAuth("POST", `/run/heartbeat/${result.sessionToken}`);
      } catch (err) {
        // Non-fatal — a missed heartbeat is logged server-side as an anti-cheat
        // signal but doesn't terminate the run.
        console.debug("[SkySprintAPI] heartbeat missed:", err.message);
      }
    }, HEARTBEAT_INTERVAL_MS);
  }

  function _stopHeartbeat() {
    if (_heartbeatTimer !== null) {
      clearInterval(_heartbeatTimer);
      _heartbeatTimer = null;
    }
  }

  // ---------------------------------------------------------------------------
  // Daily challenge seed
  //
  // The backend computes a deterministic seed_value = sha256(date:salt) and
  // returns it from GET /challenge/today.  ALL players must share that exact
  // value or the leaderboard ranks runs against different maps.  We cache the
  // backend value here and feed it to the game's seeded PRNG.
  //
  // Until the network call resolves we fall back to a local UTC-date hash so
  // the game still loads offline / on first paint.  Once the cache is warm,
  // every subsequent run uses the canonical server value.
  // ---------------------------------------------------------------------------

  let _cachedDailySeedValue = null;
  let _cachedLevelName = null;
  // The daily-rollover TZ controls "what date is today?" for the
  // server. Cached from /challenge/today so frontend day-key helpers
  // (lock-target date, reset countdown, day-key for streak counters)
  // honour the same wall-clock day boundary as the server. Defaults
  // to the production setting; overwritten on the first cache warm.
  let _cachedDailyTz = "America/Los_Angeles";

  function _setSeedCache(value) {
    _cachedDailySeedValue = value;
  }

  /** Read accessor — exported so other modules (game.js) can read the
   * server-configured daily-rollover TZ for their own day-boundary
   * decisions without re-fetching /challenge/today. */
  function getDailyTz() {
    return _cachedDailyTz;
  }

  /** Return today's calendar date (YYYY-MM-DD) in the configured
   * daily-rollover TZ. Use this — not new Date().toISOString() — for
   * any client-side decision about "today's run / today's lock /
   * today's quota window". */
  function getTodayInDailyTz() {
    try {
      // 'en-CA' formats as 2026-04-28 which slices cleanly.
      return new Intl.DateTimeFormat("en-CA", {
        timeZone: _cachedDailyTz,
        year: "numeric", month: "2-digit", day: "2-digit",
      }).format(new Date());
    } catch {
      // Defensive: bad TZ string would throw; fall back to UTC.
      return new Date().toISOString().slice(0, 10);
    }
  }

  // Mirrors the locked level's friendly name into the HUD chip
  // (#level-name) so the player sees what they're racing rather than
  // a raw seed hex. Falls back to '—' when no name is available
  // (legacy direct-snapshot lock or pre-lock day in dev grace mode).
  function _setLevelNameCache(name) {
    _cachedLevelName = name;
    if (typeof document === "undefined") return;
    const el = document.getElementById("level-name");
    if (!el) return;
    const display = typeof name === "string" && name.trim().length > 0
      ? name.trim()
      : "—";
    el.textContent = display;
    if (display.length > 28) {
      el.title = display;
    }
  }

  async function _fetchAndCacheDailySeed() {
    if (!_accessToken) return null;
    try {
      const data = await _requestAuth("GET", "/challenge/today");
      if (data && typeof data.seed_value === "string" && data.seed_value.length > 0) {
        _setSeedCache(data.seed_value);
      }
      // The seed id stays as background metadata; the HUD shows the
      // friendly name. /challenge/today now returns level_name from the
      // outer-join with admin_levels (null for legacy locks).
      _setLevelNameCache(data?.level_name ?? null);
      // Cache the server-configured daily-rollover TZ so frontend
      // day-boundary helpers stay in lockstep with backend semantics.
      if (typeof data?.daily_tz === "string" && data.daily_tz.length > 0) {
        _cachedDailyTz = data.daily_tz;
      }
      return _cachedDailySeedValue;
    } catch (err) {
      console.warn("[SkySprintAPI] Could not warm daily seed cache:", err.message);
      return null;
    }
  }

  function getDailyChallengeSeed() {
    if (_cachedDailySeedValue) {
      return _cachedDailySeedValue;
    }
    // Fallback for the brief window before the API responds. Note: this is a
    // LOCAL hash and will diverge across players if the run starts before the
    // cache warms — guard against it by warming on login (see setAuthTokens).
    const key = getTodayInDailyTz();
    let hash = 0;
    for (let i = 0; i < key.length; i += 1) {
      hash = (hash * 31 + key.charCodeAt(i)) >>> 0;
    }
    return hash;
  }

  // ---------------------------------------------------------------------------
  // getSelectedModeCode
  // ---------------------------------------------------------------------------

  function getSelectedModeCode() {
    return _selectedModeCode;
  }

  // ---------------------------------------------------------------------------
  // startRunSession — returns synchronously; backend call is async
  // ---------------------------------------------------------------------------

  /**
   * Kick off a new run.
   *
   * Returns a local `{ runId, modeCode }` object immediately (game.js expects
   * a synchronous return value).  The network call to `POST /run/start` is
   * handled asynchronously; the resulting session_token is captured in
   * `_activeStartPromise` for use by submitRunResult / heartbeat.
   *
   * If the player is not authenticated or the API call fails, the adapter logs
   * a warning and sets the promise to null so submitRunResult degrades
   * gracefully without persistence.
   */
  function startRunSession({ modeCode, isDevMode = false }) {
    _selectedModeCode = modeCode;
    _stopHeartbeat();

    const startedAt = new Date().toISOString();
    const localRunId = `api_${Date.now()}`;

    if (!_accessToken) {
      console.warn("[SkySprintAPI] Not authenticated — run will not be persisted.");
      _activeStartPromise = Promise.resolve(null);
      return { runId: localRunId, modeCode };
    }

    _activeStartPromise = (async () => {
      try {
        // 1. Fetch today's seed (also refreshes the cached seed_value used by
        //    getDailyChallengeSeed — guarantees the run plays the canonical map).
        const seedData = await _requestAuth("GET", "/challenge/today");
        const seedId = seedData.seed_id;
        if (typeof seedData.seed_value === "string" && seedData.seed_value.length > 0) {
          _setSeedCache(seedData.seed_value);
        }

        // 2. Request a session token from the run-start endpoint. The server
        //    echoes back the canonical seed_value bound to this session so we
        //    can replay it on /run/submit; if the value drifts the run gets
        //    BLEMISHED_SEED instead of silently scoring on a stale map. The
        //    server also delivers the admin-locked level_snapshot — every
        //    client racing this date renders this exact JSON world.
        const runData = await _requestAuth("POST", "/run/start", {
          seed_id: seedId,
          is_dev_mode: !!isDevMode,
        });
        const sessionToken = runData.session_token;
        const sessionSeedValue =
          typeof runData.seed_value === "string" && runData.seed_value.length > 0
            ? runData.seed_value
            : null;
        if (sessionSeedValue) {
          _setSeedCache(sessionSeedValue);
        }
        const levelSnapshot =
          runData.level_snapshot && typeof runData.level_snapshot === "object"
            ? runData.level_snapshot
            : null;

        // 3. Begin heartbeat loop
        _startHeartbeat();

        return {
          sessionToken,
          seedId,
          seedValue: sessionSeedValue,
          startedAt,
          levelSnapshot,
        };
      } catch (err) {
        // 409 = today's daily isn't admin-locked yet. Surface this as a
        // distinct, non-error result so game.js can show a "today's daily
        // isn't published yet" overlay rather than falling back to a
        // client-generated level (ranked play must never).
        if (err && err.status === 409) {
          let detail = err.message;
          try {
            const parsed = JSON.parse(err.message);
            if (parsed && parsed.error === "daily_level_not_published") {
              detail = parsed.message || detail;
            }
          } catch {
            // detail already holds the stringified payload
          }
          console.info("[SkySprintAPI] Daily level not published yet:", detail);
          return { dailyNotPublished: true, message: detail };
        }
        // 429 = daily quota exhausted. The level is still today's daily
        // (game.js seeded gameplayRandom from the cached seed_value before
        // this network call), the run just can't be submitted to the
        // leaderboard. Make that explicit so the user doesn't think the
        // level itself changed.
        if (err && err.status === 429) {
          console.info(
            "[SkySprintAPI] Daily quota exhausted — run won't count for the " +
              "leaderboard, but the level is still today's daily seed.",
          );
          return { quotaExhausted: true, message: err.message };
        }
        // 403 with dev_mode_admin_only = the client requested a dev-mode
        // run but the player isn't admin. Surface this as a distinct
        // result so game.js can show a clear message rather than 'failed'.
        if (err && err.status === 403) {
          let detail = err.message;
          try {
            const parsed = JSON.parse(err.message);
            if (parsed && parsed.error === "dev_mode_admin_only") {
              detail = parsed.message || detail;
            }
          } catch {
            // fall through with raw message
          }
          console.warn("[SkySprintAPI] Dev-mode start rejected:", detail);
          return { devModeRejected: true, message: detail };
        }
        console.warn(
          "[SkySprintAPI] /run/start failed — run won't be persisted, " +
            "but the level is still seeded from today's daily.",
          err.message,
        );
        return null;
      }
    })();

    return { runId: localRunId, modeCode };
  }

  // ---------------------------------------------------------------------------
  // abandonRunSession
  // ---------------------------------------------------------------------------

  function abandonRunSession(runId, reason = "abandoned") {
    _stopHeartbeat();
    // The backend has no explicit abandon endpoint — the session token will
    // simply expire (TTL in Redis).  No network call needed.
    _activeStartPromise = null;
  }

  /**
   * Resolve to the active /run/start result so game.js can apply the
   * server-delivered level_snapshot before generating its world.
   *
   * Resolves to one of:
   *   - { sessionToken, seedId, seedValue, startedAt, levelSnapshot }
   *   - { dailyNotPublished: true, message }   (HTTP 409)
   *   - null                                   (offline / unauthenticated / network error)
   */
  function awaitRunStart() {
    return _activeStartPromise || Promise.resolve(null);
  }

  // ---------------------------------------------------------------------------
  // Stashed-runs persistence — failed-submit safety net
  // ---------------------------------------------------------------------------
  //
  // When /run/submit fails (auth expired, network drop, tab closed
  // during fire-and-forget), we want to preserve the player's run data
  // so they can:
  //   - See their time recorded locally (morale: "my run mattered")
  //   - Retry submission once they're re-authenticated
  // Stored entries are bounded (STASHED_RUNS_MAX) and aged out beyond
  // STASHED_RUN_RETRY_MAX_AGE_MS for retry purposes (display still
  // works after that, just no Retry button).
  //
  // Schema per entry:
  //   {
  //     stashId:        unique client-side id (timestamp-based)
  //     runId:          local run id from startRunSession
  //     submitBody:     full request body to retry POST /run/submit
  //     submittedAt:    ISO timestamp of the original failed attempt
  //     attempts:       integer count of retry attempts
  //     errorMessage:   stringified error from the last attempt
  //   }

  function _readStashedRuns() {
    try {
      const raw = localStorage.getItem(LS_STASHED_RUNS_KEY);
      if (!raw) return [];
      const parsed = JSON.parse(raw);
      return Array.isArray(parsed) ? parsed : [];
    } catch {
      return [];
    }
  }

  function _writeStashedRuns(entries) {
    try {
      // Cap newest-first; oldest evicted when we exceed the cap.
      const trimmed = entries.slice(-STASHED_RUNS_MAX);
      localStorage.setItem(LS_STASHED_RUNS_KEY, JSON.stringify(trimmed));
    } catch (err) {
      console.warn("[SkySprintAPI] Could not write stashed runs:", err.message);
    }
  }

  function _stashRun(entry) {
    const all = _readStashedRuns();
    all.push(entry);
    _writeStashedRuns(all);
    window.dispatchEvent(new CustomEvent("sky-sprint:run-stashed", {
      detail: { entry, total: Math.min(all.length, STASHED_RUNS_MAX) },
    }));
  }

  function _removeStashedRun(stashId) {
    const remaining = _readStashedRuns().filter((e) => e.stashId !== stashId);
    _writeStashedRuns(remaining);
  }

  /**
   * Public: list the player's stashed (failed-submit) runs. Used by the
   * post-run banner and any dashboard surface that wants to show
   * "you have N runs that didn't publish".
   */
  function getStashedRuns() {
    return _readStashedRuns();
  }

  /**
   * Public: attempt to re-submit a stashed run. Resolves to:
   *   { ok: true, receipt }            on success (entry is also removed)
   *   { ok: false, reason: "stale" }   when the entry is too old to retry
   *   { ok: false, reason, message }   on a server-side failure
   * The original session_token is reused; thanks to the heartbeat-driven
   * sliding TTL on the server, a session_token can survive much longer
   * than the 5-min default if the player was actively heartbeating, but
   * will be GC'd if they were AFK. Either way, we don't fabricate new
   * tokens — anti-cheat semantics stay intact.
   */
  async function retryStashedRun(stashId) {
    const all = _readStashedRuns();
    const entry = all.find((e) => e.stashId === stashId);
    if (!entry) return { ok: false, reason: "not_found" };
    const ageMs = Date.now() - new Date(entry.submittedAt).getTime();
    if (ageMs > STASHED_RUN_RETRY_MAX_AGE_MS) {
      return { ok: false, reason: "stale", message: "Too old to retry." };
    }
    try {
      const receipt = await _requestAuth("POST", "/run/submit", entry.submitBody);
      _removeStashedRun(stashId);
      // Update _lastOutcome so the post-run screen + dashboard pick
      // up the late-arriving placement just like a normal submit.
      _lastOutcome = {
        run_id:         receipt.run_id,
        status:         receipt.status,
        time_ms:        receipt.time_ms,
        blemish_reasons: receipt.blemish_reasons ?? [],
        placement:      receipt.placement ?? null,
      };
      window.dispatchEvent(new CustomEvent("sky-sprint:run-outcome", {
        detail: { outcome: _lastOutcome, fromStash: true },
      }));
      return { ok: true, receipt };
    } catch (err) {
      // Keep the entry in stash for another future retry. Update the
      // attempt counter so the UI can stop offering retries after a
      // few attempts (player will see the "preserved as a local
      // record" framing instead).
      const next = _readStashedRuns().map((e) => (
        e.stashId === stashId
          ? { ...e, attempts: (e.attempts || 0) + 1, errorMessage: err.message }
          : e
      ));
      _writeStashedRuns(next);
      return {
        ok: false,
        reason: err.sessionExpired ? "session_expired" : "submit_failed",
        message: err.message,
      };
    }
  }

  /**
   * Called from _bootUi() — surface stashed runs to subscribers
   * (post-run banner, dashboard) on cold boot. Doesn't auto-retry;
   * the player decides via the Retry button. We only emit the event
   * when there's something to surface so subscribers don't render
   * empty banners.
   */
  function _replayStashedRuns() {
    const stashed = _readStashedRuns();
    if (stashed.length === 0) return;
    window.dispatchEvent(new CustomEvent("sky-sprint:stashed-runs-loaded", {
      detail: { entries: stashed },
    }));
  }

  // ---------------------------------------------------------------------------
  // submitRunResult — fire-and-forget async submit
  // ---------------------------------------------------------------------------

  /**
   * Submit the completed run to the backend.
   *
   * game.js calls this synchronously at run end and does not await the result.
   * The submit is therefore fire-and-forget; the panel is re-rendered once the
   * backend responds so the player can see their confirmed status.
   *
   * @param {object} params
   * @param {string} params.runId       - local run id from startRunSession
   * @param {number} params.scoreRaw    - client-computed score (for local display only)
   * @param {number} params.durationMs  - elapsed time in milliseconds → maps to time_ms
   * @param {string} params.endReason   - "summit" | "lives" | etc.
   * @param {string} params.modeCode    - game mode code
   * @param {number} [params.livesRemaining] - lives the player finished with;
   *   drives the "Overall" leaderboard ranking. Optional for callers that
   *   don't track lives.
   * @returns {{ runId, status, score }} - synchronous local snapshot (not from API)
   */
  function submitRunResult({ runId, scoreRaw, durationMs, endReason, modeCode, livesRemaining }) {
    const submittedAt = new Date().toISOString();
    const startPromise = _activeStartPromise;

    // Fire async without blocking game.js
    (async () => {
      try {
        _stopHeartbeat();

        const startResult = await startPromise;
        if (!startResult || !startResult.sessionToken) {
          console.info("[SkySprintAPI] No session token — run not persisted.");
          return;
        }

        const submitBody = {
          session_token: startResult.sessionToken,
          time_ms: Math.round(durationMs),   // durationMs is the run time
          // Backend gates leaderboard / PB on summit_reached. game.js passes
          // endReason="summit" only when the climb actually completed.
          summit_reached: endReason === "summit",
          submitted_at: submittedAt,
          started_at: startResult.startedAt,
        };
        if (startResult.seedValue) {
          submitBody.seed_value = startResult.seedValue;
        }
        if (typeof livesRemaining === "number" && Number.isFinite(livesRemaining)) {
          submitBody.lives_remaining = Math.max(0, Math.floor(livesRemaining));
        }
        let receipt;
        try {
          receipt = await _requestAuth("POST", "/run/submit", submitBody);
        } catch (err) {
          // Submit failed — stash the run details so the player can
          // retry once they're re-authenticated and at minimum sees
          // their time recorded locally. We deliberately stash
          // BEFORE re-throwing so a fall-through console.warn /
          // console.info doesn't lose the data.
          const stashEntry = {
            stashId: `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
            runId,
            submitBody,
            submittedAt,
            attempts: 0,
            errorMessage: err && err.message ? err.message : String(err),
            wasSummit: submitBody.summit_reached,
            timeMs: submitBody.time_ms,
            livesRemaining: submitBody.lives_remaining ?? null,
          };
          _stashRun(stashEntry);
          // Surface the failure to subscribers — the post-run banner
          // listens for this and shows a "saved locally — retry?" UI
          // instead of the silent fire-and-forget no-op we had before.
          window.dispatchEvent(new CustomEvent("sky-sprint:run-submit-failed", {
            detail: { entry: stashEntry, error: err },
          }));
          throw err;
        }

        _lastOutcome = {
          run_id:         receipt.run_id,
          status:         receipt.status,
          time_ms:        receipt.time_ms,
          blemish_reasons: receipt.blemish_reasons ?? [],
          // Placement block from the run-submit response: rank,
          // total_players, percentile_top, tier_*, is_finalized.
          // Null when the run wasn't leaderboard-eligible. Drives
          // the "You placed Xth of Y - finalized at midnight UTC"
          // post-run message.
          placement:      receipt.placement ?? null,
        };

        console.info("[SkySprintAPI] Run submitted →", receipt.status, receipt.time_ms + "ms");
        // Notify any listener (post-run screen, dashboard tab) that
        // the async submit completed and _lastOutcome is now fresh.
        // Custom event rather than a callback so multiple subscribers
        // can react without us threading callbacks through the API.
        window.dispatchEvent(new CustomEvent("sky-sprint:run-outcome", {
          detail: { outcome: _lastOutcome },
        }));
        renderPanel();
      } catch (err) {
        console.warn("[SkySprintAPI] Run submit failed:", err.message);
      } finally {
        _activeStartPromise = null;
      }
    })();

    // Synchronous return — local estimate only (game.js ignores the value)
    return { runId, status: "submitted", score: scoreRaw };
  }

  // ---------------------------------------------------------------------------
  // Auth helpers (called by the host page / login form)
  // ---------------------------------------------------------------------------

  /**
   * Persist auth tokens received after a successful login.
   * Call this from your login page after POST /auth/login succeeds.
   *
   * @param {{ accessToken: string, refreshToken?: string }} tokens
   */
  function setAuthTokens({ accessToken, refreshToken = null, claims = null }) {
    _accessToken = accessToken;
    localStorage.setItem(LS_ACCESS_KEY, accessToken);
    if (refreshToken) {
      _refreshToken = refreshToken;
      localStorage.setItem(LS_REFRESH_KEY, refreshToken);
    }
    _setClaims(claims);
    // Warm the daily-seed cache so a run started immediately after login
    // already has the canonical backend seed_value, not the local fallback.
    _fetchAndCacheDailySeed();
    renderPanel();
    // Notify everything subscribed to auth state — identity widget label,
    // dashboard role classes (.is-admin → dev-mode pill), game.js's
    // refreshLobbyUi. Without this, logging in via the form requires a
    // page refresh before the dev pill / Dev tab become visible.
    _dispatchAuthChanged();
  }

  /** Remove stored tokens (e.g. on logout). */
  function clearAuthTokens() {
    _clearTokenStorage();
    renderPanel();
    _updateMenuToggleLabel();
  }

  /** Returns true if an access token is currently stored. */
  function isAuthenticated() {
    return Boolean(_accessToken);
  }

  /**
   * Log in with email + password.
   * Automatically calls setAuthTokens() on success.
   *
   * @param {string} email
   * @param {string} password
   * @returns {Promise<{ accessToken: string, refreshToken: string }>}
   */
  async function login(email, password) {
    const data = await _request("POST", "/auth/login", { email, password });
    setAuthTokens({
      accessToken: data.access_token,
      refreshToken: data.refresh_token,
      claims: data.user || null,
    });
    return { accessToken: data.access_token, refreshToken: data.refresh_token };
  }

  /**
   * Register a new player account.
   *
   * @param {string} email
   * @param {string} username
   * @param {string} password
   * @returns {Promise<{ playerId: string, email: string }>}
   */
  async function register(email, username, password) {
    const data = await _request("POST", "/auth/register", { email, username, password });
    return { playerId: data.player_id, email: data.email };
  }

  // ---------------------------------------------------------------------------
  // Debug / status panel
  // ---------------------------------------------------------------------------

  /**
   * Refresh the (hidden) status pill node and reflect connection state on
   * the identity widget's avatar border. The standalone pill that lived
   * at bottom-left used to read 'API Connected · CLEAN · 19108ms', but
   * the post-run screen now shows the run outcome and the identity widget
   * shows sign-in state. The DOM node is kept (offscreen) so any external
   * code that queries it doesn't break, but it's not visible to the user.
   */
  function renderPanel() {
    let panel = document.getElementById("sky-sprint-api-status");
    if (!panel) {
      panel = document.createElement("aside");
      panel.id = "sky-sprint-api-status";
      panel.style.display = "none"; // intentionally invisible
      document.body.appendChild(panel);
    }

    const online = Boolean(_accessToken);
    const outcome = _lastOutcome
      ? `${_lastOutcome.status} · ${_lastOutcome.time_ms}ms`
      : "no run yet";
    panel.dataset.online = online ? "1" : "0";
    panel.dataset.outcome = outcome;

    // Mirror connection state onto the identity widget so the avatar
    // gives a passive 'we're talking to the server' signal — green dot
    // when connected, dim when not. Done here so renderPanel keeps being
    // the single source of API-connection truth.
    const widget = document.getElementById("sky-sprint-menu-toggle");
    if (widget) {
      widget.classList.toggle("is-online", online);
    }
  }

  // ---------------------------------------------------------------------------
  // JWT decoding (client-side peek only — server still validates on every call)
  // ---------------------------------------------------------------------------

  function _decodeJwt(token) {
    if (!token) return null;
    const parts = token.split(".");
    if (parts.length !== 3) return null;
    try {
      const payload = parts[1].replace(/-/g, "+").replace(/_/g, "/");
      const pad = payload.length % 4 === 0 ? "" : "=".repeat(4 - (payload.length % 4));
      const json = atob(payload + pad);
      return JSON.parse(json);
    } catch {
      return null;
    }
  }

  /** Return decoded JWT claims for the current access token, or null. */
  function getClaims() {
    return _claims;
  }

  // ---------------------------------------------------------------------------
  // Data fetchers for the dashboard
  // ---------------------------------------------------------------------------

  async function getLeaderboardToday() {
    return await _requestAuth("GET", "/leaderboard/today");
  }

  async function getTodayChallenge() {
    return await _requestAuth("GET", "/challenge/today");
  }

  /**
   * Fetch the public profile for any player (engagement layer).
   * Returns username, member_since, aggregate stats (total runs,
   * summits, best time, longest+current streaks), earned achievements.
   * Throws on 404 (player not found).
   */
  async function getPlayerProfile(playerId) {
    return await _requestAuth("GET", `/players/${playerId}/profile`);
  }

  /**
   * Fetch the active achievement catalogue. Used on the Profile tab
   * to render "earned vs locked" — locked entries show only name +
   * description (no spoilers needed; criteria are visible in /achievements).
   */
  async function getAchievementCatalog() {
    return await _requestAuth("GET", "/achievements");
  }

  // ---------------------------------------------------------------------------
  // Public library (admin-curated levels visible to any auth'd player)
  // ---------------------------------------------------------------------------
  //
  // Backed by /levels/library/* — the admin /admin/levels/* endpoints
  // remain admin-gated. Same data store (admin_levels table) but
  // narrower projection (no snapshot JSON, no notes, no archived flag,
  // no version refs, no author_id).

  /** Browse public+ready library entries with optional filters. */
  async function getPublicLibrary({
    search = null,
    tag = null,
    difficultyMin = null,
    difficultyMax = null,
    limit = 200,
  } = {}) {
    const params = new URLSearchParams();
    if (search) params.set("search", search);
    if (tag) params.set("tag", tag);
    if (Number.isFinite(difficultyMin)) params.set("difficulty_min", difficultyMin);
    if (Number.isFinite(difficultyMax)) params.set("difficulty_max", difficultyMax);
    params.set("limit", limit);
    return await _requestAuth("GET", `/levels/library?${params}`);
  }

  /** Public detail for one library entry. 404 if not publicly visible. */
  async function getPublicLibraryEntry(levelId) {
    return await _requestAuth("GET", `/levels/library/${levelId}`);
  }

  /** Public stats (lock count, summit rate, avg/best summit times) for one entry. */
  async function getPublicLibraryEntryStats(levelId) {
    return await _requestAuth("GET", `/levels/library/${levelId}/stats`);
  }

  /**
   * Fetch the signed-in player's live placement for today's seed.
   * Returns null when the player has no qualifying CLEAN+summit run yet.
   * Shape: { seed_date, rank, total_players, percentile_top, tier_*,
   *          is_finalized: false, finalized_at: null }
   */
  async function getMyPlacementToday() {
    if (!_accessToken) return null;
    try {
      return await _requestAuth("GET", "/placement/today");
    } catch (err) {
      console.warn("[SkySprintAPI] getMyPlacementToday failed:", err.message);
      return null;
    }
  }

  /**
   * Fetch the last N days of finalized placements for a player.
   * Powers the public-profile "Daily Results" section.
   * Shape: { player_id, items: [{ seed_date, final_rank, total_players,
   *          percentile_top, tier_*, time_ms, finalized_at }, ...] }
   */
  async function getPlayerPlacements(playerId, days = 14) {
    return await _requestAuth(
      "GET",
      `/players/${playerId}/placements?days=${days}`,
    );
  }

  /**
   * Synchronous read of the last completed run's outcome (run_id,
   * status, time_ms, blemish_reasons, placement). Returns null until
   * the first run completes. Updated whenever the async submit
   * resolves; subscribers can listen for the
   * `sky-sprint:run-outcome` window event for an event-driven
   * notification rather than polling.
   */
  function getLastOutcome() {
    return _lastOutcome;
  }

  /**
   * Fetch the signed-in player's stats for today: best clean time among
   * summit-completed runs against today's seed. Used by the home screen
   * to show "Your best today: 17.4s" without rummaging through history.
   *
   * Returns null if the player isn't signed in. Returns the raw response
   * shape from `/players/{id}/stats`:
   *   { player_id, daily_best_ms, seed_date }
   * with `daily_best_ms` null if no clean summit run today.
   */
  async function getMyDailyStats() {
    if (!_accessToken) return null;
    const claims = getClaims();
    const playerId = claims?.sub;
    if (!playerId) return null;
    try {
      return await _requestAuth("GET", `/players/${playerId}/stats`);
    } catch (err) {
      console.warn("[SkySprintAPI] getMyDailyStats failed:", err.message);
      return null;
    }
  }

  /**
   * Admin-only: fetch lock status for a given date.
   * Returns { seed_id, date, seed_value, is_locked, locked_at, locked_by } on
   * success; null when the daily seed row doesn't exist (404) or the user
   * isn't admin (403).  Other failures bubble as exceptions so callers can
   * show a status message.
   */
  async function getDailyAdminStatus(seedDate) {
    if (!_accessToken) return null;
    try {
      return await _requestAuth("GET", `/admin/daily/${seedDate}`);
    } catch (err) {
      if (err.status === 404 || err.status === 403) return null;
      throw err;
    }
  }

  /**
   * Admin-only: fetch the at-a-glance health card for a date — lock
   * status + run/leaderboard/blemish breakdown. Returns null on 404
   * (date has no daily_seeds row yet) or 403 (non-admin) so callers
   * can render an empty state without bubbling errors.
   */
  async function getDailyAdminHealth(seedDate) {
    if (!_accessToken) return null;
    try {
      return await _requestAuth("GET", `/admin/daily/${seedDate}/health`);
    } catch (err) {
      if (err.status === 404 || err.status === 403) return null;
      throw err;
    }
  }

  /**
   * Admin-only: post a captured level snapshot to lock that date's daily.
   * `payload` is { level_snapshot, seed_value? } as per the backend
   * router schema. Returns the response object on success
   * { seed_id, date, locked_at, locked_by } so the caller can refresh UI.
   */
  async function lockDailySnapshot(seedDate, payload) {
    return await _requestAuth("POST", `/admin/daily/${seedDate}/lock`, payload);
  }

  /**
   * Admin-only: fetch the last N days of daily seeds (default 14) with
   * lock state.  Returns { items: [{ seed_id, date, seed_value,
   * is_locked, locked_at, locked_by, locked_from_level_id?,
   * locked_from_level_name? }, ...] } sorted newest-first.
   * Returns null if the user isn't admin (403) — UI shows empty state.
   */
  async function getDailyAdminHistory(days = 14) {
    if (!_accessToken) return null;
    try {
      return await _requestAuth("GET", `/admin/daily/history?days=${days}`);
    } catch (err) {
      if (err.status === 403) return null;
      throw err;
    }
  }

  /**
   * Admin-only: calendar window combining past + future dates so the
   * scheduler UI can show both 'what's been published' and 'what's
   * still open to schedule'. Returns { items: [...] } sorted newest-first.
   * Each item carries the same fields as history plus is_today / is_past
   * convenience booleans, and seed_id may be null for future dates that
   * haven't had a seed-job run yet.
   */
  async function getDailyAdminCalendar(daysBack = 7, daysForward = 14) {
    if (!_accessToken) return null;
    try {
      return await _requestAuth(
        "GET",
        `/admin/daily/calendar?days_back=${daysBack}&days_forward=${daysForward}`,
      );
    } catch (err) {
      if (err.status === 403) return null;
      throw err;
    }
  }

  /**
   * Admin-only destructive: purge all runs for the given date (plus
   * receipts, status changes, fraud flags, leaderboard snapshots, and
   * the day's quota counters). The DailySeed row itself stays.
   * Returns counts of rows deleted in each table.
   */
  async function resetDailyRuns(seedDate) {
    return await _requestAuth("DELETE", `/admin/daily/${seedDate}/runs`);
  }

  // ---------------------------------------------------------------------------
  // Admin level library — saved snapshots admins curate independently of
  // which date(s) they're locked to. Each entry holds a full level
  // snapshot (System A format); locking copies it into daily_seeds.
  // All endpoints under /admin/levels require ADMIN role server-side.
  // ---------------------------------------------------------------------------

  /**
   * Save a fresh snapshot to the library as a new level (v1).
   *
   * Now accepts the curation fields added in Phase 4:
   *   notes — long-form admin notes (~4000 chars)
   *   status — 'draft' / 'ready' / 'archived' (default 'ready')
   *   pinned — top-of-list flag
   *
   * To save a NEW version of an EXISTING level (rather than a new
   * row), use saveAdminLevelVersion(levelId, ...) instead.
   */
  async function saveAdminLevel({
    name,
    description = "",
    notes,
    tags = [],
    status,
    pinned,
    snapshot,
    difficulty_score,
    estimated_completion_seconds,
  }) {
    const body = { name, description, tags, snapshot };
    if (notes != null) body.notes = notes;
    if (status != null) body.status = status;
    if (pinned != null) body.pinned = pinned;
    if (difficulty_score != null) body.difficulty_score = difficulty_score;
    if (estimated_completion_seconds != null) {
      body.estimated_completion_seconds = estimated_completion_seconds;
    }
    return await _requestAuth("POST", "/admin/levels", body);
  }

  /**
   * Save a new snapshot version of an existing level. Server appends
   * v(N+1) to admin_level_versions and updates the level's mirror.
   * Returns the level with the new latest_version_number.
   */
  async function saveAdminLevelVersion(levelId, {
    snapshot,
    notes,
    difficulty_score,
    estimated_completion_seconds,
  }) {
    const body = { snapshot };
    if (notes != null) body.notes = notes;
    if (difficulty_score != null) body.difficulty_score = difficulty_score;
    if (estimated_completion_seconds != null) {
      body.estimated_completion_seconds = estimated_completion_seconds;
    }
    return await _requestAuth(
      "POST", `/admin/levels/${levelId}/versions`, body,
    );
  }

  /** List versions for a level (newest first). */
  async function listAdminLevelVersions(levelId) {
    return await _requestAuth("GET", `/admin/levels/${levelId}/versions`);
  }

  /** Restore an old version's snapshot as a new latest version. */
  async function revertAdminLevelToVersion(levelId, versionNumber) {
    return await _requestAuth(
      "POST",
      `/admin/levels/${levelId}/revert/${versionNumber}`,
    );
  }

  /** Aggregated per-level analytics (lock count, scheduled dates,
   * summit rate, avg/best summit time). */
  async function getAdminLevelStats(levelId) {
    return await _requestAuth("GET", `/admin/levels/${levelId}/stats`);
  }

  /** List saved levels (lightweight summaries). All filters optional.
   *
   * Filters: search, tag, includeArchived, status (string or array of
   * 'draft'/'ready'/'archived'), difficultyMin/Max (0..100), limit.
   * Returns null on 403 so non-admin UI can render an empty state. */
  async function listAdminLevels({
    search, tag, includeArchived, status, difficultyMin, difficultyMax, limit,
  } = {}) {
    if (!_accessToken) return null;
    const params = new URLSearchParams();
    if (search) params.set("search", search);
    if (tag) params.set("tag", tag);
    if (includeArchived) params.set("include_archived", "true");
    if (status) {
      const statusValue = Array.isArray(status) ? status.join(",") : status;
      params.set("status", statusValue);
    }
    if (difficultyMin != null) params.set("difficulty_min", String(difficultyMin));
    if (difficultyMax != null) params.set("difficulty_max", String(difficultyMax));
    if (limit) params.set("limit", String(limit));
    const qs = params.toString();
    const path = `/admin/levels${qs ? `?${qs}` : ""}`;
    try {
      return await _requestAuth("GET", path);
    } catch (err) {
      if (err.status === 403) return null;
      throw err;
    }
  }

  /** Fetch one saved level with its full snapshot — for preview / test play. */
  async function getAdminLevel(levelId) {
    return await _requestAuth("GET", `/admin/levels/${levelId}`);
  }

  /** Partial update — pass only the fields you want to change. */
  async function updateAdminLevel(levelId, patch) {
    return await _requestAuth("PATCH", `/admin/levels/${levelId}`, patch);
  }

  /** Hard delete. Prefer updateAdminLevel(id, { archived: true }) for soft. */
  async function deleteAdminLevel(levelId) {
    return await _requestAuth("DELETE", `/admin/levels/${levelId}`);
  }

  /** Lock the saved level to a date — copies its snapshot into that day's
   * daily_seeds row. Date must be today or later (server enforces). */
  async function lockAdminLevelToDate(levelId, seedDate) {
    const result = await _requestAuth("POST", `/admin/levels/${levelId}/lock`, {
      seed_date: seedDate,
    });
    // If the admin just locked TODAY's date, the in-memory daily-seed cache
    // (which feeds the HUD #level-name chip) is now stale — its level_name
    // field still reflects whatever was locked before this call. Re-warm
    // it so the HUD updates without forcing a page reload.
    try {
      if (seedDate === getTodayInDailyTz()) {
        await _fetchAndCacheDailySeed();
      }
    } catch {
      // Cache refresh is best-effort; the lock itself succeeded so don't
      // bubble a refresh failure into the lock action result.
    }
    return result;
  }

  /** Server-side duplicate of a saved level — returns a new row with
   * '(copy)' suffix on the name and lock counters reset. The copy can
   * then be renamed / edited / re-saved without disturbing the original. */
  async function duplicateAdminLevel(levelId) {
    return await _requestAuth("POST", `/admin/levels/${levelId}/duplicate`);
  }

  /**
   * Pure-JS difficulty scorer. Computes a 0..100 score and an estimated
   * completion time from a snapshot's platform layout + hazard density.
   * Lives in the client because game.js owns the snapshot schema; the
   * server stores the scalar values without re-parsing the JSON.
   *
   * Score breakdown (rough heuristic, tune later from real play data):
   *   - Avg vertical jump distance vs. MAX_REACH_VERTICAL  (40% weight)
   *   - Avg horizontal jump distance vs. MAX_REACH_HORIZONTAL (30% weight)
   *   - Hazard count per 100m altitude                     (20% weight)
   *   - Moving / blink / crumbly platform density           (10% weight)
   *
   * Estimated time: based on platform-row count × avg seconds-per-row.
   */
  function scoreLevelSnapshot(snapshot) {
    if (!snapshot || typeof snapshot !== "object") {
      return { difficulty_score: null, estimated_completion_seconds: null };
    }
    const platforms = Array.isArray(snapshot.platforms) ? snapshot.platforms : [];
    const hazards = Array.isArray(snapshot.hazards) ? snapshot.hazards : [];
    if (platforms.length < 2) {
      return { difficulty_score: null, estimated_completion_seconds: null };
    }
    // Sort platforms bottom-up (largest y first; y is negative going up)
    // and pair each with its nearest reachable upper neighbour.
    const sorted = [...platforms].sort((a, b) => b.y - a.y);
    let dySum = 0;
    let dxSum = 0;
    let pairs = 0;
    for (let i = 0; i < sorted.length - 1; i += 1) {
      const lower = sorted[i];
      let bestDy = Infinity;
      let bestDx = Infinity;
      for (let j = i + 1; j < sorted.length; j += 1) {
        const upper = sorted[j];
        const dy = lower.y - upper.y;
        if (dy <= 0) continue;
        if (dy > 220) break; // sorted; further rows are even higher
        const dx = Math.abs(upper.x - lower.x);
        const score = dy + dx * 0.6;
        if (score < bestDy + bestDx * 0.6) {
          bestDy = dy;
          bestDx = dx;
        }
      }
      if (Number.isFinite(bestDy)) {
        dySum += bestDy;
        dxSum += bestDx;
        pairs += 1;
      }
    }
    const avgDy = pairs > 0 ? dySum / pairs : 100;
    const avgDx = pairs > 0 ? dxSum / pairs : 100;
    const altitudeMeters = Math.max(
      1,
      ((sorted[0]?.y ?? 0) - (sorted[sorted.length - 1]?.y ?? 0)) / 10,
    );

    // Each component 0..1, then weighted to a 0..100 sum.
    const dyComponent = Math.min(1, avgDy / 168);
    const dxComponent = Math.min(1, avgDx / 220);
    const hazardComponent = Math.min(1, (hazards.length / altitudeMeters) * 50);
    const trickyTypes = platforms.filter(
      (p) => p.type === "moving" || p.type === "blink" || p.type === "crumbly",
    ).length;
    const trickyComponent = Math.min(1, trickyTypes / Math.max(1, platforms.length / 6));

    const score =
      dyComponent * 40 + dxComponent * 30 + hazardComponent * 20 + trickyComponent * 10;

    // Crude time estimate: 0.85s per platform row, plus a hazard tax.
    const estimated =
      platforms.length * 0.85 + hazards.length * 0.4 + trickyTypes * 0.6;

    return {
      difficulty_score: Math.round(score * 10) / 10,
      estimated_completion_seconds: Math.round(estimated * 10) / 10,
    };
  }

  /**
   * Admin-only: drop every leaderboard snapshot (and its entries via
   * CASCADE) for the given date's daily seed. Runs stay intact; next
   * CLEAN summit submission rebuilds a fresh snapshot.
   */
  async function resetDailyLeaderboard(seedDate) {
    return await _requestAuth("DELETE", `/admin/daily/${seedDate}/leaderboard`);
  }

  /**
   * Best-effort current quota probe. Calls the /players/{id}/quota endpoint
   * and returns { used_count, cap, remaining } or null on failure / signed-out.
   * Lets the home screen show server-truth quota state instead of
   * reconstructing it from localStorage.
   */
  async function getMyQuota() {
    if (!_accessToken) return null;
    const claims = getClaims();
    const playerId = claims?.sub;
    if (!playerId) return null;
    try {
      return await _requestAuth("GET", `/players/${playerId}/quota`);
    } catch (err) {
      console.warn("[SkySprintAPI] getMyQuota failed:", err.message);
      return null;
    }
  }

  // ---------------------------------------------------------------------------
  // Local run history (last 20 runs, stored in localStorage)
  // ---------------------------------------------------------------------------

  const LS_HISTORY_KEY = "sky_sprint_run_history";

  function _loadHistory() {
    try {
      return JSON.parse(localStorage.getItem(LS_HISTORY_KEY) || "[]");
    } catch {
      return [];
    }
  }

  function _pushHistory(entry) {
    const history = _loadHistory();
    history.unshift({ ...entry, at: new Date().toISOString() });
    const trimmed = history.slice(0, 20);
    try {
      localStorage.setItem(LS_HISTORY_KEY, JSON.stringify(trimmed));
    } catch {
      // localStorage full or disabled — ignore
    }
  }

  function getRunHistory() {
    return _loadHistory();
  }

  // ---------------------------------------------------------------------------
  // Dashboard UI — Profile / Leaderboard / Account
  // ---------------------------------------------------------------------------

  let _dashboardEl = null;
  let _activeTab = "profile";

  function _formatTimeMs(ms) {
    if (ms == null) return "—";
    const seconds = (ms / 1000).toFixed(2);
    return `${seconds}s`;
  }

  function _shortId(id) {
    if (!id) return "—";
    return String(id).slice(0, 8);
  }

  // Username comes from the API and lands inside innerHTML in the leaderboard
  // table; escape so a username like "<script>" can't break out.
  function _escapeHtml(s) {
    return String(s ?? "")
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;")
      .replace(/'/g, "&#39;");
  }

  function _ensureDashboard() {
    if (_dashboardEl) return _dashboardEl;

    // Identity widget (replaces the old plain '\u2630 Menu' toggle).
    // Renders avatar / username / role badge when signed in, or 'Sign in'
    // when signed out. Clicking either state opens the dashboard.
    const toggle = document.createElement("button");
    toggle.type = "button";
    toggle.className = "sky-sprint-identity";
    toggle.id = "sky-sprint-menu-toggle";
    toggle.innerHTML = `
      <span class="sky-sprint-identity__avatar" aria-hidden="true">\u00b7</span>
      <span class="sky-sprint-identity__main">
        <span class="sky-sprint-identity__name">Sign in</span>
        <span class="sky-sprint-identity__role" hidden></span>
      </span>
    `;
    toggle.addEventListener("click", openDashboard);
    document.body.appendChild(toggle);

    // Dashboard shell
    const root = document.createElement("aside");
    root.className = "sky-sprint-dashboard";
    root.id = "sky-sprint-dashboard";
    root.setAttribute("role", "dialog");
    root.setAttribute("aria-modal", "true");
    root.setAttribute("aria-label", "Sky Sprint dashboard");
    root.innerHTML = `
      <header class="sky-sprint-dashboard__header">
        <div class="sky-sprint-dashboard__tabs">
          <button class="sky-sprint-dashboard__tab" data-tab="profile">Profile</button>
          <button class="sky-sprint-dashboard__tab" data-tab="leaderboard">Leaderboard</button>
          <button class="sky-sprint-dashboard__tab" data-tab="library">Library</button>
          <button class="sky-sprint-dashboard__tab" data-tab="settings">Settings</button>
          <button class="sky-sprint-dashboard__tab" data-tab="account">Account</button>
          <button class="sky-sprint-dashboard__tab is-dev-only" data-tab="dev">Dev</button>
        </div>
        <div class="sky-sprint-dashboard__header-actions">
          <button type="button" class="sky-sprint-devmode-pill"
                  id="sky-sprint-devmode-pill" aria-pressed="false"
                  title="Toggle developer mode (admins only)">
            <span class="sky-sprint-devmode-pill__indicator"></span>
            <span class="sky-sprint-devmode-pill__label">Dev mode</span>
          </button>
          <button class="sky-sprint-dashboard__close" type="button"
                  aria-label="Close menu (Esc)" title="Close (Esc)">
            <span aria-hidden="true">✕</span>
            <span class="sky-sprint-dashboard__close-label">Close</span>
          </button>
        </div>
      </header>
      <div class="sky-sprint-dashboard__body">
        <section class="sky-sprint-dashboard__view" data-view="profile"></section>
        <section class="sky-sprint-dashboard__view" data-view="leaderboard"></section>
        <section class="sky-sprint-dashboard__view" data-view="library"></section>
        <section class="sky-sprint-dashboard__view" data-view="settings"></section>
        <section class="sky-sprint-dashboard__view" data-view="account"></section>
        <section class="sky-sprint-dashboard__view" data-view="dev"></section>
      </div>
    `;
    document.body.appendChild(root);

    // Wire tab buttons
    root.querySelectorAll(".sky-sprint-dashboard__tab").forEach((btn) => {
      btn.addEventListener("click", () => _switchTab(btn.dataset.tab));
    });
    // Close button
    root.querySelector(".sky-sprint-dashboard__close").addEventListener("click", closeDashboard);
    // Dev-mode pill (admin-only; CSS-gated by .is-admin on the dashboard
    // root). Toggling flips playerProfile.developerMode in game.js, which
    // dispatches sky-sprint:dev-mode-changed back to us so the Dev tab
    // and the pill's pressed-state stay in sync without us tracking it.
    const devPill = root.querySelector("#sky-sprint-devmode-pill");
    devPill?.addEventListener("click", () => {
      const dev = window.SkySprintDev;
      if (!dev?.setDevMode) return;
      const next = !dev.isDevModeOn?.();
      dev.setDevMode(next);
    });
    // Esc closes the dashboard. Handled exclusively in game.js's
    // onKeyDown so we don't have two listeners (document-level here +
    // window-level in game.js) racing each other — when both ran, the
    // document handler closed the dashboard, then the window handler
    // saw 'closed' state and re-opened it. A single toggle in game.js
    // fixes both directions cleanly.

    _dashboardEl = root;
    return root;
  }

  function _switchTab(tab) {
    _activeTab = tab;
    const root = _ensureDashboard();
    root.querySelectorAll(".sky-sprint-dashboard__tab").forEach((btn) => {
      btn.classList.toggle("is-active", btn.dataset.tab === tab);
    });
    root.querySelectorAll(".sky-sprint-dashboard__view").forEach((view) => {
      view.classList.toggle("is-active", view.dataset.view === tab);
    });
    _renderActiveTab();
  }

  function _renderActiveTab() {
    if (_activeTab === "profile") _renderProfileView();
    else if (_activeTab === "leaderboard") _renderLeaderboardView();
    else if (_activeTab === "library") _renderLibraryView();
    else if (_activeTab === "settings") _renderSettingsView();
    else if (_activeTab === "account") _renderAccountView();
    else if (_activeTab === "dev") _renderDevView();
    // Legacy 'admin' fallback — old bookmarks / saved tab state may
    // still set _activeTab='admin'. Redirect to dev where the content
    // now lives.
    else if (_activeTab === "admin") _switchTab("dev");
  }

  /**
   * Toggle the dashboard's role-gated tabs based on the current claims +
   * dev mode state. Called from boot, login, logout, and the
   * auth-changed / dev-mode-changed event listeners.
   *
   *   .is-admin → Admin tab visible (claims.roles ⊇ ADMIN or legacy flag)
   *   .is-dev   → Dev tab visible (developerMode flag on, which itself is
   *              admin-gated upstream by game.js's updateDeveloperAccess)
   */
  function _refreshDashboardRoleClasses() {
    const root = document.getElementById("sky-sprint-dashboard");
    if (!root) return;
    const claims = getClaims();
    const isAdmin =
      (Array.isArray(claims?.roles) && claims.roles.includes("ADMIN")) ||
      claims?.is_admin === true;
    const isDev = !!window.SkySprintDev?.isDevModeOn?.();
    root.classList.toggle("is-admin", isAdmin);
    root.classList.toggle("is-dev", isDev);
    // Sync the header dev-mode pill's pressed state + label.
    const pill = root.querySelector("#sky-sprint-devmode-pill");
    if (pill) {
      pill.setAttribute("aria-pressed", isDev ? "true" : "false");
      pill.classList.toggle("is-on", isDev);
      const label = pill.querySelector(".sky-sprint-devmode-pill__label");
      if (label) label.textContent = isDev ? "Dev mode: ON" : "Dev mode";
    }
    // If the user lost dev access (signed out, switched accounts, or
    // toggled off mid-session) and was on the Dev tab, kick back to
    // Profile so they're not staring at a stale view.
    if (!isDev && _activeTab === "dev") _switchTab("profile");
  }

  // ---------------------------------------------------------------------------
  // Settings — local preferences stored in localStorage
  // ---------------------------------------------------------------------------
  // The first surface where players can actually configure how the game
  // behaves (vs the lobby form which only controlled tier + character
  // appearance).  Settings dispatch a 'sky-sprint:settings-changed' event
  // on window so game.js can react in real time without us coupling
  // directly to the canvas runtime.

  const LS_SETTINGS_KEY = "sky_sprint_settings_v1";
  const DEFAULT_SETTINGS = Object.freeze({
    reduceMotion: false,
    showFps: false,
    sfxVolume: 0.8,
    musicVolume: 0.5,
  });

  function _loadSettings() {
    try {
      const raw = JSON.parse(localStorage.getItem(LS_SETTINGS_KEY) || "{}");
      return { ...DEFAULT_SETTINGS, ...raw };
    } catch {
      return { ...DEFAULT_SETTINGS };
    }
  }

  function _saveSettings(next) {
    try {
      localStorage.setItem(LS_SETTINGS_KEY, JSON.stringify(next));
    } catch {
      // localStorage full / disabled — settings won't persist but the
      // current session still works
    }
    window.dispatchEvent(
      new CustomEvent("sky-sprint:settings-changed", { detail: next }),
    );
  }

  /** Public getter so game.js can read settings without importing them. */
  function getSettings() {
    return _loadSettings();
  }

  function _renderSettingsView() {
    const root = _ensureDashboard();
    const view = root.querySelector('[data-view="settings"]');
    const settings = _loadSettings();

    view.innerHTML = `
      <div class="sky-sprint-card">
        <h2>Display</h2>
        <label class="sky-sprint-setting">
          <input type="checkbox" data-setting="reduceMotion"
                 ${settings.reduceMotion ? "checked" : ""} />
          <span>
            <strong>Reduce motion</strong>
            <small>Disables camera shake and the summit fireworks burst.</small>
          </span>
        </label>
        <label class="sky-sprint-setting">
          <input type="checkbox" data-setting="showFps"
                 ${settings.showFps ? "checked" : ""} />
          <span>
            <strong>Show FPS counter</strong>
            <small>Tiny readout in the top-left while playing.</small>
          </span>
        </label>
      </div>

      <div class="sky-sprint-card">
        <h2>Audio</h2>
        <p style="margin:0 0 .55rem;font-size:.78rem;opacity:.66">
          Audio isn't shipped yet — these sliders persist your preference
          for when it lands.
        </p>
        <label class="sky-sprint-setting sky-sprint-setting--slider">
          <span>
            <strong>SFX</strong>
            <small data-display="sfxVolume">${Math.round(settings.sfxVolume * 100)}%</small>
          </span>
          <input type="range" min="0" max="1" step="0.05"
                 data-setting="sfxVolume" value="${settings.sfxVolume}" />
        </label>
        <label class="sky-sprint-setting sky-sprint-setting--slider">
          <span>
            <strong>Music</strong>
            <small data-display="musicVolume">${Math.round(settings.musicVolume * 100)}%</small>
          </span>
          <input type="range" min="0" max="1" step="0.05"
                 data-setting="musicVolume" value="${settings.musicVolume}" />
        </label>
      </div>

      <div class="sky-sprint-card">
        <h2>Controls</h2>
        <ul class="sky-sprint-controls-list">
          <li><kbd>A</kbd>/<kbd>D</kbd> or <kbd>←</kbd>/<kbd>→</kbd>  Move</li>
          <li><kbd>W</kbd>, <kbd>↑</kbd>, <kbd>Space</kbd>  Jump</li>
          <li><kbd>Shift</kbd> or <kbd>J</kbd>  Dash</li>
          <li><kbd>S</kbd>/<kbd>↓</kbd>  Ground pound · drop through one-way</li>
          <li><kbd>Esc</kbd>  Open this menu</li>
          <li><kbd>Enter</kbd>/<kbd>Space</kbd>  Start / restart run</li>
        </ul>
        <p style="margin:.55rem 0 0;font-size:.78rem;opacity:.6">
          Key remapping is on the roadmap.
        </p>
      </div>

      <div class="sky-sprint-card">
        <h2>Help</h2>
        <button type="button" id="sky-sprint-replay-onboarding"
                class="sky-sprint-admin-btn-secondary">
          Replay welcome tour
        </button>
      </div>
    `;

    // Replay onboarding (calls into the global game.js helper).
    view.querySelector("#sky-sprint-replay-onboarding")?.addEventListener(
      "click",
      () => {
        if (typeof window.__skySprintShowOnboarding === "function") {
          closeDashboard();
          window.__skySprintShowOnboarding();
        }
      },
    );

    // Wire each setting input — checkbox or range — to write back
    // immediately and dispatch the change event.
    view.querySelectorAll("[data-setting]").forEach((input) => {
      const key = input.dataset.setting;
      input.addEventListener("input", () => {
        const current = _loadSettings();
        const value =
          input.type === "checkbox" ? input.checked : Number(input.value);
        const next = { ...current, [key]: value };
        _saveSettings(next);
        // Update the inline % readout for sliders.
        const display = view.querySelector(`[data-display="${key}"]`);
        if (display && input.type === "range") {
          display.textContent = `${Math.round(Number(input.value) * 100)}%`;
        }
      });
    });
  }

  function _renderProfileView() {
    const root = _ensureDashboard();
    const view = root.querySelector('[data-view="profile"]');
    const claims = getClaims();

    if (!claims) {
      view.innerHTML = `
        <div class="sky-sprint-empty">
          Sign in on the <strong>Account</strong> tab to see your profile.
        </div>
      `;
      return;
    }

    const playerId = claims.sub || "—";
    const roles = Array.isArray(claims.roles) && claims.roles.length
      ? claims.roles.join(", ")
      : "PLAYER";
    const isAdmin = claims.is_admin === true ? "yes" : "no";
    const tokenExpiresAt = claims.exp
      ? new Date(claims.exp * 1000).toLocaleString()
      : "—";

    const history = getRunHistory();
    const bestRun = history
      .filter((h) => h.time_ms != null && h.status === "accepted")
      .sort((a, b) => a.time_ms - b.time_ms)[0];
    const lastOutcomeText = _lastOutcome
      ? `${_lastOutcome.status.toUpperCase()} &middot; ${_formatTimeMs(_lastOutcome.time_ms)}`
      : "No run submitted yet in this session.";

    const historyRows = history.length
      ? history.map((h) => `
          <tr>
            <td>${new Date(h.at).toLocaleString()}</td>
            <td>${h.status || "—"}</td>
            <td>${_formatTimeMs(h.time_ms)}</td>
          </tr>
        `).join("")
      : `<tr><td colspan="3" class="sky-sprint-empty">No recent runs yet.</td></tr>`;

    view.innerHTML = `
      <div class="sky-sprint-card">
        <h2>Identity</h2>
        <dl>
          <dt>Player ID</dt><dd>${playerId}</dd>
          <dt>Roles</dt><dd>${roles}</dd>
          <dt>Admin</dt><dd>${isAdmin}</dd>
          <dt>Token expires</dt><dd>${tokenExpiresAt}</dd>
        </dl>
      </div>
      <div class="sky-sprint-card">
        <h2>Latest Run</h2>
        <p>${lastOutcomeText}</p>
        ${bestRun ? `<p><strong>Personal best:</strong> ${_formatTimeMs(bestRun.time_ms)}</p>` : ""}
      </div>
      <div class="sky-sprint-card">
        <h2>Recent Runs (this browser)</h2>
        <table class="sky-sprint-leaderboard-table">
          <thead><tr><th>When</th><th>Status</th><th>Time</th></tr></thead>
          <tbody>${historyRows}</tbody>
        </table>
      </div>
    `;
  }

  // ---------------------------------------------------------------------------
  // Public-profile modal (engagement layer)
  //
  // Opened from leaderboard username click-throughs. Renders the
  // /players/{id}/profile payload — username, member-since, aggregate
  // stats (total runs, summits, best time, longest+current streaks),
  // earned achievements list. Modal lives in document.body so it
  // overlays everything; closes on backdrop click or X button.
  // ---------------------------------------------------------------------------
  let _profileModalEl = null;

  function _ensureProfileModal() {
    if (_profileModalEl) return _profileModalEl;
    const wrap = document.createElement("div");
    wrap.id = "sky-sprint-profile-modal";
    Object.assign(wrap.style, {
      position: "fixed",
      inset: "0",
      background: "rgba(7, 32, 58, 0.62)",
      display: "none",
      alignItems: "center",
      justifyContent: "center",
      zIndex: "30",
    });
    wrap.innerHTML = `
      <div class="sky-sprint-profile-card"
           style="background:var(--color-surface-light,#f9fcff);
                  color:var(--color-text-on-light,#1a2740);
                  width:min(28rem,92vw); max-height:84vh; overflow-y:auto;
                  border-radius:0.85rem; padding:1.1rem 1.2rem;
                  box-shadow:0 12px 38px rgba(7,32,58,.45); position:relative">
        <button type="button" class="sky-sprint-profile-close"
                aria-label="Close profile"
                style="position:absolute;top:.45rem;right:.55rem;
                       width:1.6rem;height:1.6rem;border:0;background:transparent;
                       font-size:1.15rem;cursor:pointer;color:rgba(7,32,58,.6)">×</button>
        <div class="sky-sprint-profile-body"></div>
      </div>
    `;
    wrap.addEventListener("click", (e) => {
      if (e.target === wrap) _closeProfileModal();
    });
    wrap.querySelector(".sky-sprint-profile-close").addEventListener(
      "click", _closeProfileModal,
    );
    document.body.appendChild(wrap);
    _profileModalEl = wrap;
    return wrap;
  }

  function _closeProfileModal() {
    if (_profileModalEl) _profileModalEl.style.display = "none";
  }

  function _renderProfileBody(profile) {
    const stats = profile.stats || {};
    const memberSince = profile.member_since
      ? new Date(profile.member_since).toLocaleDateString()
      : "—";
    const bestTime = Number.isFinite(stats.best_summit_ms)
      ? _formatTimeMs(stats.best_summit_ms)
      : "—";

    const achievementsHtml = (profile.achievements || []).length === 0
      ? `<p class="sky-sprint-empty" style="margin:.4rem 0 0">
           No achievements earned yet.
         </p>`
      : `<ul style="list-style:none;padding:0;margin:.4rem 0 0;
                    display:grid;gap:.4rem">
           ${profile.achievements.map((a) => `
             <li style="padding:.45rem .6rem;border-radius:.55rem;
                        background:rgba(255,183,3,0.12);
                        border:1px solid rgba(255,183,3,0.45)">
               <div style="font-weight:700;font-size:.86rem">
                 🏆 ${_escapeHtml(a.name)}
               </div>
               <div style="font-size:.78rem;opacity:.78;margin-top:.1rem">
                 ${_escapeHtml(a.description)}
               </div>
               <div style="font-size:.7rem;opacity:.55;margin-top:.15rem">
                 Earned ${new Date(a.earned_at).toLocaleDateString()}
               </div>
             </li>
           `).join("")}
         </ul>`;

    return `
      <h2 style="margin:0 0 .15rem;font-size:1.25rem">
        ${_escapeHtml(profile.username)}
      </h2>
      <p style="margin:0 0 .85rem;opacity:.62;font-size:.78rem">
        Member since ${memberSince}
      </p>

      <div style="display:grid;grid-template-columns:1fr 1fr;gap:.5rem .85rem;
                  margin-bottom:.95rem">
        <div>
          <div style="font-size:.68rem;letter-spacing:.06em;
                      text-transform:uppercase;opacity:.6">Total runs</div>
          <strong style="font-size:1.05rem">${stats.total_runs ?? 0}</strong>
        </div>
        <div>
          <div style="font-size:.68rem;letter-spacing:.06em;
                      text-transform:uppercase;opacity:.6">Summits</div>
          <strong style="font-size:1.05rem">${stats.total_summits ?? 0}</strong>
        </div>
        <div>
          <div style="font-size:.68rem;letter-spacing:.06em;
                      text-transform:uppercase;opacity:.6">Best summit</div>
          <strong style="font-size:1.05rem">${bestTime}</strong>
        </div>
        <div>
          <div style="font-size:.68rem;letter-spacing:.06em;
                      text-transform:uppercase;opacity:.6">Current streak</div>
          <strong style="font-size:1.05rem">
            ${stats.current_streak_days ?? 0}d
          </strong>
        </div>
        <div>
          <div style="font-size:.68rem;letter-spacing:.06em;
                      text-transform:uppercase;opacity:.6">Longest streak</div>
          <strong style="font-size:1.05rem">
            ${stats.longest_streak_days ?? 0}d
          </strong>
        </div>
      </div>

      <h3 style="margin:0;font-size:.92rem;letter-spacing:.04em">
        Achievements (${(profile.achievements || []).length})
      </h3>
      ${achievementsHtml}
    `;
  }

  function _renderDailyResultsBlock(items) {
    if (!items || items.length === 0) {
      return `<p class="sky-sprint-empty" style="margin:.4rem 0 0">
                No finalized daily results yet.
              </p>`;
    }
    return `
      <ul style="list-style:none;padding:0;margin:.4rem 0 0;
                  display:grid;gap:.35rem">
        ${items.map((d) => `
          <li style="padding:.4rem .55rem;border-radius:.5rem;
                     background:rgba(7,32,58,.04);
                     border:1px solid rgba(7,32,58,.1);
                     display:grid;grid-template-columns:auto 1fr auto;
                     align-items:center;gap:.55rem">
            <span style="font-size:1.1rem">${d.tier_emoji}</span>
            <div>
              <div style="font-size:.82rem;font-weight:700">
                ${_escapeHtml(d.tier_label)}
              </div>
              <div style="font-size:.7rem;opacity:.66">
                ${new Date(d.seed_date).toLocaleDateString()}
                · #${d.final_rank} of ${d.total_players}
                · top ${d.percentile_top}%
              </div>
            </div>
            <div style="font-size:.78rem;font-variant-numeric:tabular-nums;
                        opacity:.78">
              ${_formatTimeMs(d.time_ms)}
            </div>
          </li>
        `).join("")}
      </ul>
    `;
  }

  async function _openProfileModal(playerId) {
    const wrap = _ensureProfileModal();
    const body = wrap.querySelector(".sky-sprint-profile-body");
    body.innerHTML = `<div class="sky-sprint-empty">Loading profile…</div>`;
    wrap.style.display = "flex";
    try {
      // Profile + placement history are independent endpoints; fetch
      // in parallel and tolerate one failing without blocking the other.
      const [profile, placementsRes] = await Promise.allSettled([
        getPlayerProfile(playerId),
        getPlayerPlacements(playerId, 14),
      ]);
      if (profile.status !== "fulfilled") {
        const err = profile.reason || new Error("profile fetch failed");
        body.innerHTML = `
          <div class="sky-sprint-empty">
            Could not load profile: ${_escapeHtml(err.message || String(err))}
          </div>
        `;
        return;
      }
      const placementItems = placementsRes.status === "fulfilled"
        ? (placementsRes.value?.items || [])
        : [];
      // Compose: profile (stats + achievements) + placement history.
      body.innerHTML = `
        ${_renderProfileBody(profile.value)}
        <h3 style="margin:1rem 0 0;font-size:.92rem;letter-spacing:.04em">
          Daily Results (last ${placementItems.length || 14} day${placementItems.length === 1 ? "" : "s"})
        </h3>
        ${_renderDailyResultsBlock(placementItems)}
      `;
    } catch (err) {
      body.innerHTML = `
        <div class="sky-sprint-empty">
          Could not load profile: ${_escapeHtml(err.message || String(err))}
        </div>
      `;
    }
  }

  // Persisted across re-renders (within the session) so flipping tabs
  // and coming back doesn't throw the user back to the default view.
  let _leaderboardActiveMode = "overall";

  function _renderLeaderboardRows(snapshot, mode, myId) {
    const entries = snapshot.entries.slice();
    if (mode === "overall") {
      // Prefer the server-computed overall_rank when present (post-migration
      // snapshots). Older snapshots only have time-based `rank`, so fall
      // back to it — those entries lose the lives-aware sort but still
      // render cleanly instead of showing "—" for the rank column.
      const hasOverall = entries.some((e) => Number.isFinite(e.overall_rank));
      if (hasOverall) {
        entries.sort((a, b) => {
          const ra = Number.isFinite(a.overall_rank) ? a.overall_rank : Infinity;
          const rb = Number.isFinite(b.overall_rank) ? b.overall_rank : Infinity;
          if (ra !== rb) return ra - rb;
          return a.rank - b.rank;
        });
      } else {
        entries.sort((a, b) => a.rank - b.rank);
      }
    } else {
      entries.sort((a, b) => a.rank - b.rank);
    }

    return entries.map((e) => {
      const displayRank = mode === "overall"
        ? (Number.isFinite(e.overall_rank) ? e.overall_rank : e.rank)
        : e.rank;
      const lives = Number.isFinite(e.lives_remaining)
        ? `${e.lives_remaining}`
        : "—";
      const youTag = e.player_id === myId ? " <em>(you)</em>" : "";
      const livesCell = mode === "overall"
        ? `<td style="text-align:center">${lives}</td>`
        : "";
      // Username is a clickable button that opens the public profile
      // modal. Falls back to the shortened player_id when no username
      // is set on the entry (legacy snapshots).
      const usernameLabel = _escapeHtml(e.username || _shortId(e.player_id));
      return `
        <tr class="${e.player_id === myId ? "is-me" : ""}">
          <td>#${displayRank}</td>
          <td>
            <button type="button" class="sky-sprint-username-link"
                    data-player-id="${e.player_id}"
                    title="View ${usernameLabel}'s profile">
              ${usernameLabel}
            </button>${youTag}
          </td>
          ${livesCell}
          <td>${_formatTimeMs(e.time_ms)}</td>
        </tr>
      `;
    }).join("");
  }

  function _renderLeaderboardCard(snapshot, mode, myId) {
    const rows = _renderLeaderboardRows(snapshot, mode, myId);
    const createdAt = snapshot.created_at
      ? new Date(snapshot.created_at).toLocaleString()
      : "—";

    const overallActive = mode === "overall" ? "is-active" : "";
    const speedActive = mode === "speed" ? "is-active" : "";

    const headerCells = mode === "overall"
      ? `<th>Rank</th><th>Player</th><th style="text-align:center">Lives</th><th>Time</th>`
      : `<th>Rank</th><th>Player</th><th>Time</th>`;

    const subtitle = mode === "overall"
      ? "Sorted by lives remaining, then by time."
      : "Sorted purely by time.";

    return `
      <div class="sky-sprint-card">
        <h2>Today's Leaderboard</h2>
        <div class="sky-sprint-segmented" role="tablist" style="display:inline-flex;gap:.4rem;margin:.2rem 0 .6rem">
          <button type="button" class="sky-sprint-seg ${overallActive}" data-mode="overall" role="tab" aria-selected="${mode === "overall"}">Overall</button>
          <button type="button" class="sky-sprint-seg ${speedActive}" data-mode="speed" role="tab" aria-selected="${mode === "speed"}">Speed</button>
        </div>
        <p style="font-size:.82rem;opacity:.72;margin:0 0 .6rem">
          ${subtitle} &middot; Snapshot ${_shortId(snapshot.snapshot_id)} &middot; created ${createdAt}
        </p>
        <table class="sky-sprint-leaderboard-table">
          <thead><tr>${headerCells}</tr></thead>
          <tbody>${rows}</tbody>
        </table>
      </div>
    `;
  }

  async function _renderLeaderboardView() {
    const root = _ensureDashboard();
    const view = root.querySelector('[data-view="leaderboard"]');

    if (!_accessToken) {
      view.innerHTML = `
        <div class="sky-sprint-empty">
          Sign in on the <strong>Account</strong> tab to see today's leaderboard.
        </div>
      `;
      return;
    }

    view.innerHTML = `<div class="sky-sprint-empty">Loading today's leaderboard...</div>`;

    try {
      const snapshot = await getLeaderboardToday();
      const claims = getClaims();
      const myId = claims?.sub || null;

      if (!snapshot || !Array.isArray(snapshot.entries) || snapshot.entries.length === 0) {
        view.innerHTML = `
          <div class="sky-sprint-card">
            <h2>Today's Leaderboard</h2>
            <div class="sky-sprint-empty">
              No snapshot has been published yet today. Complete a run to be among the first!
            </div>
          </div>
        `;
        return;
      }

      const renderInto = (mode) => {
        view.innerHTML = _renderLeaderboardCard(snapshot, mode, myId);
        view.querySelectorAll(".sky-sprint-seg").forEach((btn) => {
          btn.addEventListener("click", () => {
            const next = btn.getAttribute("data-mode");
            if (next && next !== _leaderboardActiveMode) {
              _leaderboardActiveMode = next;
              renderInto(next);
            }
          });
        });
        // Username click-throughs to the public profile modal.
        view.querySelectorAll(".sky-sprint-username-link").forEach((btn) => {
          btn.addEventListener("click", () => {
            const pid = btn.getAttribute("data-player-id");
            if (pid) _openProfileModal(pid);
          });
        });
      };
      renderInto(_leaderboardActiveMode);
    } catch (err) {
      view.innerHTML = `
        <div class="sky-sprint-card">
          <h2>Today's Leaderboard</h2>
          <div class="sky-sprint-empty">
            Could not load leaderboard: ${err.message || err}
          </div>
        </div>
      `;
    }
  }

  // ---------------------------------------------------------------------------
  // Library tab — public level browser (admin actions overlay conditionally)
  // ---------------------------------------------------------------------------
  //
  // Reads from /levels/library/* (the public read surface). Visible to
  // any auth'd player. Admin-only actions (Lock to date / Edit / Delete /
  // Save Version / Revert / Duplicate) render conditionally on is_admin
  // — non-admin players see a read-only catalogue with detail + stats.
  //
  // The Dev tab's existing library section continues to work for admins
  // who want the full admin-flavoured surface; this new tab is the
  // foundation that the dev surface layers on top of.

  // Filter state persisted in-session so flipping tabs doesn't reset it.
  const _libraryFilters = {
    search: "",
    tag: "",
    difficultyMin: null,
    difficultyMax: null,
  };

  function _renderLibraryFiltersBar() {
    return `
      <div class="sky-sprint-library-filters"
           style="display:grid;grid-template-columns:2fr 1fr 1fr 1fr auto;
                  gap:.5rem;align-items:end;margin-bottom:.65rem">
        <label style="display:grid;gap:.18rem;font-size:.7rem;
                      letter-spacing:.06em;text-transform:uppercase;opacity:.72">
          Search
          <input type="text" id="lib-search" placeholder="name · description"
                 value="${_escapeHtml(_libraryFilters.search || "")}"
                 style="font:inherit;font-size:.85rem;padding:.32rem .42rem;
                        border-radius:.4rem;border:1px solid rgba(255,255,255,.18);
                        background:rgba(7,32,58,.5);color:inherit" />
        </label>
        <label style="display:grid;gap:.18rem;font-size:.7rem;
                      letter-spacing:.06em;text-transform:uppercase;opacity:.72">
          Tag
          <input type="text" id="lib-tag" placeholder="exact match"
                 value="${_escapeHtml(_libraryFilters.tag || "")}"
                 style="font:inherit;font-size:.85rem;padding:.32rem .42rem;
                        border-radius:.4rem;border:1px solid rgba(255,255,255,.18);
                        background:rgba(7,32,58,.5);color:inherit" />
        </label>
        <label style="display:grid;gap:.18rem;font-size:.7rem;
                      letter-spacing:.06em;text-transform:uppercase;opacity:.72">
          Diff. min
          <input type="number" id="lib-diff-min" min="0" max="100" step="1"
                 value="${_libraryFilters.difficultyMin ?? ""}"
                 style="font:inherit;font-size:.85rem;padding:.32rem .42rem;
                        border-radius:.4rem;border:1px solid rgba(255,255,255,.18);
                        background:rgba(7,32,58,.5);color:inherit" />
        </label>
        <label style="display:grid;gap:.18rem;font-size:.7rem;
                      letter-spacing:.06em;text-transform:uppercase;opacity:.72">
          Diff. max
          <input type="number" id="lib-diff-max" min="0" max="100" step="1"
                 value="${_libraryFilters.difficultyMax ?? ""}"
                 style="font:inherit;font-size:.85rem;padding:.32rem .42rem;
                        border-radius:.4rem;border:1px solid rgba(255,255,255,.18);
                        background:rgba(7,32,58,.5);color:inherit" />
        </label>
        <button type="button" id="lib-refresh"
                style="font:inherit;font-size:.82rem;padding:.42rem .85rem;
                       border-radius:.5rem;border:1px solid rgba(79,163,255,.45);
                       background:rgba(79,163,255,.18);color:inherit;cursor:pointer">
          Refresh
        </button>
      </div>
    `;
  }

  function _renderLibraryRows(items) {
    if (items.length === 0) {
      return `<tr><td colspan="5" class="sky-sprint-empty">
                No public levels match these filters.
              </td></tr>`;
    }
    return items.map((it) => {
      const diff = Number.isFinite(it.difficulty_score)
        ? it.difficulty_score.toFixed(1)
        : "—";
      const lastLocked = it.last_locked_at
        ? new Date(it.last_locked_at).toLocaleDateString()
        : "—";
      const tags = (it.tags || []).slice(0, 3).map((t) =>
        `<span style="display:inline-block;font-size:.7rem;padding:.08rem .35rem;
                      border-radius:.3rem;background:rgba(255,255,255,.08);
                      margin-right:.2rem">${_escapeHtml(t)}</span>`,
      ).join("");
      return `
        <tr>
          <td>
            <button type="button" class="sky-sprint-lib-detail-link"
                    data-level-id="${it.level_id}"
                    style="appearance:none;border:0;background:transparent;
                           color:inherit;cursor:pointer;font:inherit;
                           text-decoration:underline dotted;text-underline-offset:2px;
                           padding:0">${_escapeHtml(it.name)}</button>
            ${it.pinned ? '<span style="margin-left:.3rem;color:rgb(255,222,122)" title="Pinned">📌</span>' : ""}
            <div style="font-size:.7rem;opacity:.6;margin-top:.1rem">
              ${_escapeHtml(it.author_username || "—")} · ${it.platform_count} platforms
            </div>
          </td>
          <td>${tags || "—"}</td>
          <td style="font-variant-numeric:tabular-nums">${diff}</td>
          <td style="font-variant-numeric:tabular-nums">${it.times_locked}</td>
          <td style="font-size:.78rem">${lastLocked}</td>
        </tr>
      `;
    }).join("");
  }

  function _renderLibraryCard(items) {
    return `
      <div class="sky-sprint-card">
        <h2>Level Library</h2>
        <p style="font-size:.82rem;opacity:.72;margin:0 0 .6rem">
          Admin-curated public levels. Click a name to see detail and stats.
        </p>
        ${_renderLibraryFiltersBar()}
        <table class="sky-sprint-leaderboard-table">
          <thead><tr>
            <th>Name</th><th>Tags</th><th>Diff.</th><th>Locks</th><th>Last locked</th>
          </tr></thead>
          <tbody id="lib-rows">${_renderLibraryRows(items)}</tbody>
        </table>
      </div>
    `;
  }

  async function _refreshLibraryFromState(view) {
    const tbody = view.querySelector("#lib-rows");
    if (!tbody) return;
    tbody.innerHTML = `<tr><td colspan="5" class="sky-sprint-empty">Loading…</td></tr>`;
    try {
      const data = await getPublicLibrary({
        search: _libraryFilters.search || null,
        tag: _libraryFilters.tag || null,
        difficultyMin: _libraryFilters.difficultyMin,
        difficultyMax: _libraryFilters.difficultyMax,
      });
      tbody.innerHTML = _renderLibraryRows(data.items || []);
      _wireLibraryRowHandlers(view);
    } catch (err) {
      tbody.innerHTML = `<tr><td colspan="5" class="sky-sprint-empty">
        Could not load library: ${_escapeHtml(err.message || String(err))}
      </td></tr>`;
    }
  }

  function _wireLibraryRowHandlers(view) {
    view.querySelectorAll(".sky-sprint-lib-detail-link").forEach((btn) => {
      btn.addEventListener("click", () => {
        const id = btn.getAttribute("data-level-id");
        if (id) _openLibraryDetailModal(id);
      });
    });
  }

  async function _openLibraryDetailModal(levelId) {
    // Reuse the profile-modal scaffold (same styling pattern, different body).
    const wrap = _ensureProfileModal();
    const body = wrap.querySelector(".sky-sprint-profile-body");
    body.innerHTML = `<div class="sky-sprint-empty">Loading level…</div>`;
    wrap.style.display = "flex";
    try {
      const [detail, statsRes] = await Promise.allSettled([
        getPublicLibraryEntry(levelId),
        getPublicLibraryEntryStats(levelId),
      ]);
      if (detail.status !== "fulfilled") {
        const err = detail.reason || new Error("detail fetch failed");
        body.innerHTML = `<div class="sky-sprint-empty">
          Could not load level: ${_escapeHtml(err.message || String(err))}
        </div>`;
        return;
      }
      const d = detail.value;
      const s = statsRes.status === "fulfilled" ? statsRes.value : null;
      const tags = (d.tags || []).map((t) =>
        `<span style="display:inline-block;font-size:.72rem;padding:.1rem .4rem;
                      border-radius:.32rem;background:rgba(255,255,255,.08);
                      margin:0 .15rem .15rem 0">${_escapeHtml(t)}</span>`,
      ).join("");
      const summitRate = s?.summit_rate != null
        ? `${(s.summit_rate * 100).toFixed(1)}%` : "—";
      const avgSecs = s?.avg_summit_seconds != null
        ? `${s.avg_summit_seconds.toFixed(1)}s` : "—";
      const bestSecs = s?.best_summit_seconds != null
        ? `${s.best_summit_seconds.toFixed(1)}s` : "—";
      body.innerHTML = `
        <h2 style="margin:0 0 .15rem;font-size:1.2rem">
          ${_escapeHtml(d.name)} ${d.pinned ? "📌" : ""}
        </h2>
        <p style="margin:0 0 .55rem;opacity:.62;font-size:.78rem">
          By ${_escapeHtml(d.author_username || "—")} ·
          ${d.platform_count} platforms ·
          created ${new Date(d.created_at).toLocaleDateString()}
        </p>
        <p style="margin:0 0 .85rem;font-size:.86rem;line-height:1.4">
          ${_escapeHtml(d.description || "(no description)")}
        </p>
        ${tags ? `<div style="margin-bottom:.85rem">${tags}</div>` : ""}
        <h3 style="margin:0;font-size:.92rem;letter-spacing:.04em">Stats</h3>
        <div style="display:grid;grid-template-columns:1fr 1fr;
                    gap:.4rem .85rem;margin-top:.4rem">
          <div>
            <div style="font-size:.66rem;letter-spacing:.06em;
                        text-transform:uppercase;opacity:.62">Times locked</div>
            <strong style="font-size:1.05rem">${d.times_locked}</strong>
          </div>
          <div>
            <div style="font-size:.66rem;letter-spacing:.06em;
                        text-transform:uppercase;opacity:.62">Difficulty</div>
            <strong style="font-size:1.05rem">${
              Number.isFinite(d.difficulty_score) ? d.difficulty_score.toFixed(1) : "—"
            }</strong>
          </div>
          <div>
            <div style="font-size:.66rem;letter-spacing:.06em;
                        text-transform:uppercase;opacity:.62">Summit rate</div>
            <strong style="font-size:1.05rem">${summitRate}</strong>
          </div>
          <div>
            <div style="font-size:.66rem;letter-spacing:.06em;
                        text-transform:uppercase;opacity:.62">Best summit</div>
            <strong style="font-size:1.05rem">${bestSecs}</strong>
          </div>
          <div>
            <div style="font-size:.66rem;letter-spacing:.06em;
                        text-transform:uppercase;opacity:.62">Avg summit</div>
            <strong style="font-size:1.05rem">${avgSecs}</strong>
          </div>
          <div>
            <div style="font-size:.66rem;letter-spacing:.06em;
                        text-transform:uppercase;opacity:.62">Total runs</div>
            <strong style="font-size:1.05rem">${s?.runs_total ?? "—"}</strong>
          </div>
        </div>
      `;
    } catch (err) {
      body.innerHTML = `<div class="sky-sprint-empty">
        Could not load level: ${_escapeHtml(err.message || String(err))}
      </div>`;
    }
  }

  async function _renderLibraryView() {
    const root = _ensureDashboard();
    const view = root.querySelector('[data-view="library"]');

    if (!_accessToken) {
      view.innerHTML = `
        <div class="sky-sprint-empty">
          Sign in on the <strong>Account</strong> tab to browse the Level Library.
        </div>
      `;
      return;
    }

    view.innerHTML = `<div class="sky-sprint-empty">Loading library…</div>`;

    try {
      const data = await getPublicLibrary({
        search: _libraryFilters.search || null,
        tag: _libraryFilters.tag || null,
        difficultyMin: _libraryFilters.difficultyMin,
        difficultyMax: _libraryFilters.difficultyMax,
      });
      // Player-facing browse card on top, then a dev-admin section
      // below that hosts the full admin library + lock workflow when
      // the user is admin (gated internally by _renderAdminContent).
      // The admin section moved here from the Dev tab so all level-
      // creation work lives in one place — Dev tab now just has live
      // tools + cheat sheet.
      view.innerHTML = `${_renderLibraryCard(data.items || [])}
        <div id="dev-admin-section"></div>`;
      // Wire filter inputs — debounced refresh on change so the user
      // doesn't fire a request on every keystroke.
      const onFilterChange = () => {
        _libraryFilters.search = view.querySelector("#lib-search")?.value || "";
        _libraryFilters.tag = view.querySelector("#lib-tag")?.value || "";
        const dmin = view.querySelector("#lib-diff-min")?.value;
        const dmax = view.querySelector("#lib-diff-max")?.value;
        _libraryFilters.difficultyMin = dmin === "" ? null : Number(dmin);
        _libraryFilters.difficultyMax = dmax === "" ? null : Number(dmax);
        _refreshLibraryFromState(view);
      };
      view.querySelector("#lib-refresh")?.addEventListener("click", onFilterChange);
      ["#lib-search", "#lib-tag", "#lib-diff-min", "#lib-diff-max"].forEach((sel) => {
        const el = view.querySelector(sel);
        el?.addEventListener("change", onFilterChange);
      });
      _wireLibraryRowHandlers(view);
      // Admin section — own try/catch so a backend hiccup here doesn't
      // hide the player browse card above.
      const adminSection = view.querySelector("#dev-admin-section");
      if (adminSection) _renderAdminContent(adminSection).catch(() => {});
    } catch (err) {
      view.innerHTML = `
        <div class="sky-sprint-card">
          <h2>Level Library</h2>
          <div class="sky-sprint-empty">
            Could not load library: ${_escapeHtml(err.message || String(err))}
          </div>
        </div>
      `;
    }
  }

  // ---------------------------------------------------------------------------
  // Admin tab — daily lock workflow, replaces /admin.html standalone page
  // ---------------------------------------------------------------------------

  const SNAPSHOT_LS_KEY = "skysprint:lastCapturedSnapshot";

  /**
   * Read the most recent captured snapshot (set by F8 / 📸 Capture in
   * dev mode) so the Admin view can show 'what would I be locking?'
   */
  function _loadCapturedSnapshot() {
    try {
      const raw = localStorage.getItem(SNAPSHOT_LS_KEY);
      if (!raw) return null;
      return JSON.parse(raw);
    } catch {
      return null;
    }
  }

  function _formatLockedAt(iso) {
    if (!iso) return "—";
    try {
      return new Date(iso).toLocaleString();
    } catch {
      return iso;
    }
  }

  /**
   * Renders the admin work content (lock today / calendar / captured
   * snapshot / library / danger zone) into the given view element.
   * Used to live in its own tab; now embedded inside the Dev tab so
   * admin work and dev tools share one surface.
   *
   * @param {HTMLElement} view  destination element. innerHTML is replaced.
   */
  async function _renderAdminContent(view) {
    if (!view) return;

    const claims = getClaims();
    const isAdmin =
      (Array.isArray(claims?.roles) && claims.roles.includes("ADMIN")) ||
      claims?.is_admin === true;
    if (!isAdmin) {
      view.innerHTML = `
        <div class="sky-sprint-card">
          <h2>Admin tools</h2>
          <p class="sky-sprint-empty">
            Sign in with an admin account to lock today's daily.
          </p>
        </div>
      `;
      return;
    }

    const today = getTodayInDailyTz();
    const snap = _loadCapturedSnapshot();
    const snapPlatformCount = snap?.snapshot?.platforms?.length ?? 0;
    const snapHazardCount = snap?.snapshot?.hazards?.length ?? 0;
    const snapBytes = snap ? JSON.stringify(snap).length : 0;
    const snapDate = snap?.date || "—";
    const snapSeed = snap?.seedValue || "—";
    const snapCapturedAt = snap?.capturedAt
      ? new Date(snap.capturedAt).toLocaleString()
      : "—";

    view.innerHTML = `
      <div class="sky-sprint-card" id="admin-health-card">
        <h2 style="display:flex;align-items:center;gap:.4rem;justify-content:space-between">
          <span>📊 Today's daily — health</span>
          <button type="button" id="admin-health-refresh"
                  class="sky-sprint-admin-btn-secondary"
                  style="font-size:.74rem">↻ Refresh</button>
        </h2>
        <div id="admin-health-body" class="sky-sprint-empty">Loading…</div>
      </div>

      <div class="sky-sprint-card">
        <h2>Lock today's daily</h2>
        <p style="margin:0 0 .65rem;font-size:.82rem;opacity:.74">
          Preview a daily run in dev mode, capture a snapshot you like
          (📸 button on the dev toolbar, or F8), then publish it here so
          every player sees the same level.
        </p>
        <div class="sky-sprint-admin-row">
          <label>
            Date (PT)
            <input id="admin-date" type="date" value="${today}" />
          </label>
          <button type="button" id="admin-refresh" class="sky-sprint-admin-btn-secondary">
            Refresh
          </button>
        </div>
        <dl id="admin-status-dl" class="sky-sprint-admin-status">
          <dt>Status</dt><dd id="admin-status-pill"><span class="sky-sprint-pill is-muted">—</span></dd>
          <dt>seed_value</dt><dd id="admin-status-seed">—</dd>
          <dt>locked_at</dt><dd id="admin-status-locked-at">—</dd>
          <dt>locked_by</dt><dd id="admin-status-locked-by">—</dd>
        </dl>
        <p id="admin-status-message" class="sky-sprint-admin-status-msg"></p>
      </div>

      <div class="sky-sprint-card">
        <h2>Calendar</h2>
        <p style="margin:0 0 .55rem;font-size:.82rem;opacity:.74">
          Past 7 + next 14 days. Click <strong>📅 Lock from library</strong>
          on any open future date to schedule one of your saved levels
          there. The library section below has the level list.
        </p>
        <table class="sky-sprint-leaderboard-table sky-sprint-history-table">
          <thead>
            <tr>
              <th>Date</th>
              <th>Seed</th>
              <th>Status</th>
              <th>Locked from</th>
              <th>Action</th>
            </tr>
          </thead>
          <tbody id="admin-history-body">
            <tr><td colspan="5" class="sky-sprint-empty">Loading…</td></tr>
          </tbody>
        </table>
      </div>

      <div class="sky-sprint-card">
        <h2>Captured snapshot</h2>
        <dl class="sky-sprint-admin-status">
          <dt>Source date</dt><dd>${_escapeHtml(snapDate)}</dd>
          <dt>Seed value</dt><dd>${_escapeHtml(snapSeed)}</dd>
          <dt>Captured at</dt><dd>${_escapeHtml(snapCapturedAt)}</dd>
          <dt>Platforms</dt><dd>${snapPlatformCount}</dd>
          <dt>Hazards</dt><dd>${snapHazardCount}</dd>
          <dt>JSON size</dt><dd>${snapBytes ? snapBytes + " bytes" : "—"}</dd>
        </dl>
        ${snap ? "" : `
          <p class="sky-sprint-empty" style="margin-top:.5rem">
            No snapshot captured yet — press F8 or click '📸 Capture snapshot'
            on the dev toolbar after playing a daily.
          </p>
        `}
        <div class="sky-sprint-admin-row" style="margin-top:.6rem">
          <button type="button" id="admin-lock-btn" disabled
                  class="sky-sprint-admin-btn-primary">
            Lock &amp; publish
          </button>
          <button type="button" id="admin-reload-snap" class="sky-sprint-admin-btn-secondary">
            Reload snapshot
          </button>
        </div>
        <p id="admin-lock-message" class="sky-sprint-admin-status-msg"></p>
      </div>

      <div class="sky-sprint-card">
        <h2>Level library</h2>
        <p style="margin:0 0 .55rem;font-size:.82rem;opacity:.74">
          Saved snapshots you can re-lock to any future date. The
          captured snapshot above is the source for 'Save current'.
          'Lock' uses the date selected at the top of this tab.
        </p>
        <div class="sky-sprint-admin-row" style="align-items:end">
          <label>
            Save as
            <select id="admin-lib-save-mode">
              <option value="new">New level</option>
              <option value="version">New version of existing</option>
            </select>
          </label>
          <label data-save-mode="new" style="flex:1">
            Level name
            <input id="admin-lib-name" type="text" maxlength="120"
                   placeholder="e.g. Fortress Run" />
          </label>
          <label data-save-mode="version" style="flex:1;display:none">
            Existing level
            <select id="admin-lib-existing-select">
              <option value="">— none —</option>
            </select>
          </label>
          <label data-save-mode="new">
            Tags <small style="opacity:.6">(comma-separated)</small>
            <input id="admin-lib-tags" type="text"
                   placeholder="speedrun, low-hazard" />
          </label>
          <button type="button" id="admin-lib-save"
                  class="sky-sprint-admin-btn-primary" disabled>
            Save current
          </button>
        </div>
        <p id="admin-lib-save-msg" class="sky-sprint-admin-status-msg"></p>

        <div class="sky-sprint-admin-row sky-sprint-lib-filters" style="margin-top:.6rem">
          <label style="flex:1.4">
            Search
            <input id="admin-lib-search" type="text"
                   placeholder="name · description · notes" />
          </label>
          <label>
            Status
            <select id="admin-lib-status-filter">
              <option value="">All (excl. archived)</option>
              <option value="draft">Draft</option>
              <option value="ready">Ready</option>
              <option value="archived">Archived only</option>
              <option value="draft,ready,archived">All incl. archived</option>
            </select>
          </label>
          <label style="max-width:6.5rem">
            Diff. min
            <input id="admin-lib-diff-min" type="number"
                   min="0" max="100" step="1" placeholder="0" />
          </label>
          <label style="max-width:6.5rem">
            Diff. max
            <input id="admin-lib-diff-max" type="number"
                   min="0" max="100" step="1" placeholder="100" />
          </label>
          <button type="button" id="admin-lib-refresh"
                  class="sky-sprint-admin-btn-secondary">
            Refresh
          </button>
        </div>
        <table class="sky-sprint-leaderboard-table sky-sprint-library-table">
          <thead>
            <tr>
              <th>Name</th>
              <th>Tags</th>
              <th title="0..100 estimate from platform spacing + hazard density">
                Difficulty
              </th>
              <th title="Number of times this level has been locked to a date">
                Locks
              </th>
              <th>Last locked</th>
              <th>Actions</th>
            </tr>
          </thead>
          <tbody id="admin-lib-body">
            <tr><td colspan="6" class="sky-sprint-empty">Loading…</td></tr>
          </tbody>
        </table>
      </div>

      <div class="sky-sprint-card sky-sprint-card--danger">
        <h2>Danger zone</h2>
        <p style="margin:0 0 .55rem;font-size:.82rem;opacity:.74">
          Destructive operations on the date selected above. Both
          require a confirmation prompt.
        </p>
        <div class="sky-sprint-admin-row" style="gap:.5rem">
          <button type="button" id="admin-reset-runs"
                  class="sky-sprint-admin-btn-danger">
            🗑 Reset runs for this date
          </button>
          <button type="button" id="admin-reset-leaderboard"
                  class="sky-sprint-admin-btn-danger sky-sprint-admin-btn-danger--soft">
            ↻ Reset leaderboard only
          </button>
        </div>
        <p id="admin-reset-message" class="sky-sprint-admin-status-msg"></p>
        <details style="margin-top:.55rem">
          <summary style="cursor:pointer;font-size:.78rem;opacity:.7">
            What gets deleted?
          </summary>
          <ul style="margin:.45rem 0 0;padding-left:1.1rem;font-size:.78rem;
                     opacity:.78;line-height:1.4">
            <li><strong>Reset runs:</strong> every run for the date,
              plus its receipts, status changes, fraud flags, leaderboard
              snapshots, and the day's quota counters. The DailySeed row
              and lock state survive.</li>
            <li><strong>Reset leaderboard only:</strong> drops the
              leaderboard snapshots for the date but keeps the runs.
              Next CLEAN summit submission rebuilds a fresh snapshot.</li>
          </ul>
        </details>
      </div>
    `;

    let currentStatus = null;
    const setStatusMsg = (id, msg, kind = "") => {
      const el = view.querySelector(`#${id}`);
      if (!el) return;
      el.textContent = msg;
      el.className = `sky-sprint-admin-status-msg${kind ? " is-" + kind : ""}`;
    };

    async function refreshStatus() {
      const date = view.querySelector("#admin-date")?.value || today;
      setStatusMsg("admin-status-message", "Fetching…");
      try {
        const data = await getDailyAdminStatus(date);
        currentStatus = data;
        const pillEl = view.querySelector("#admin-status-pill");
        if (!data) {
          pillEl.innerHTML = `<span class="sky-sprint-pill is-muted">No row for ${_escapeHtml(date)}</span>`;
          view.querySelector("#admin-status-seed").textContent = "—";
          view.querySelector("#admin-status-locked-at").textContent = "—";
          view.querySelector("#admin-status-locked-by").textContent = "—";
          setStatusMsg(
            "admin-status-message",
            `No daily seed exists for ${date} yet. The backend lazy-creates today's row at startup; future dates need a seed-job run.`,
            "warn",
          );
          return;
        }
        pillEl.innerHTML = data.is_locked
          ? '<span class="sky-sprint-pill is-good">LOCKED</span>'
          : '<span class="sky-sprint-pill is-bad">OPEN — runs blocked</span>';
        view.querySelector("#admin-status-seed").textContent = data.seed_value;
        view.querySelector("#admin-status-locked-at").textContent = _formatLockedAt(
          data.locked_at,
        );
        view.querySelector("#admin-status-locked-by").textContent =
          data.locked_by ? _shortId(data.locked_by) : "—";
        setStatusMsg("admin-status-message", "");
      } catch (err) {
        setStatusMsg(
          "admin-status-message",
          `Status fetch failed: ${err.message}`,
          "error",
        );
      }
      evaluateLockEligibility();
    }

    function evaluateLockEligibility() {
      const btn = view.querySelector("#admin-lock-btn");
      if (!btn) return;
      const reasons = [];
      if (!snap) reasons.push("no captured snapshot");
      if (!currentStatus) reasons.push("no daily seed status loaded");
      if (
        snap &&
        currentStatus &&
        snap.seedValue &&
        snap.seedValue !== currentStatus.seed_value
      ) {
        reasons.push(
          `seed mismatch (snapshot=${snap.seedValue.slice(0, 8)}… vs daily=${currentStatus.seed_value.slice(0, 8)}…)`,
        );
      }
      btn.disabled = reasons.length > 0;
      btn.title = reasons.join(" · ");
    }

    async function lockNow() {
      if (!snap || !currentStatus) return;
      const date = view.querySelector("#admin-date")?.value || today;
      setStatusMsg("admin-lock-message", "Posting snapshot…");
      try {
        const data = await lockDailySnapshot(date, {
          level_snapshot: snap.snapshot,
          seed_value: snap.seedValue || undefined,
        });
        const purgedRuns = Number(data.purged_run_count) || 0;
        // Server auto-purges prior runs + leaderboard when a re-lock
        // installs a different snapshot — surface the count so the
        // admin can confirm what got wiped.
        const purgedSuffix = purgedRuns > 0
          ? ` · auto-purged ${purgedRuns} prior run${purgedRuns === 1 ? "" : "s"} (different map)`
          : "";
        setStatusMsg(
          "admin-lock-message",
          `Locked. seed_id=${_shortId(data.seed_id)} · ${_formatLockedAt(data.locked_at)}${purgedSuffix}`,
          "good",
        );
        await Promise.all([refreshStatus(), refreshHistory()]);
      } catch (err) {
        setStatusMsg(
          "admin-lock-message",
          `Lock failed: ${err.message}`,
          "error",
        );
      }
    }

    async function refreshHistory() {
      const body = view.querySelector("#admin-history-body");
      if (!body) return;
      body.innerHTML = `<tr><td colspan="5" class="sky-sprint-empty">Loading…</td></tr>`;
      try {
        const data = await getDailyAdminCalendar(7, 14);
        const items = data?.items ?? [];
        if (items.length === 0) {
          body.innerHTML = `<tr><td colspan="5" class="sky-sprint-empty">No calendar entries yet.</td></tr>`;
          return;
        }
        body.innerHTML = items
          .map((it) => {
            const seedCell = it.seed_value
              ? `<code>${_escapeHtml(it.seed_value.slice(0, 8))}…</code>`
              : '<small style="opacity:.5">no seed yet</small>';
            const statusPill = it.is_locked
              ? '<span class="sky-sprint-pill is-good">LOCKED</span>'
              : it.is_past
                ? '<span class="sky-sprint-pill is-muted">PAST · OPEN</span>'
                : '<span class="sky-sprint-pill is-bad">OPEN</span>';
            const lockedFrom = it.locked_from_level_name
              ? `<strong>${_escapeHtml(it.locked_from_level_name)}</strong><br>` +
                `<small style="opacity:.6">${_formatLockedAt(it.locked_at)}</small>`
              : it.is_locked
                ? `<small style="opacity:.6">one-shot capture<br>${_formatLockedAt(it.locked_at)}</small>`
                : "—";
            const action = (!it.is_past && !it.is_locked && it.seed_id)
              ? `<button type="button" class="sky-sprint-admin-btn-secondary"
                         data-act="lock-from-library" data-cal-date="${_escapeHtml(it.date)}">
                   📅 Lock from library
                 </button>`
              : "";
            return `
              <tr class="${it.is_today ? "is-me" : ""}">
                <td>
                  ${_escapeHtml(it.date)}
                  ${it.is_today ? ' <span class="sky-sprint-pill is-good">TODAY</span>' : ""}
                </td>
                <td>${seedCell}</td>
                <td>${statusPill}</td>
                <td>${lockedFrom}</td>
                <td>${action}</td>
              </tr>
            `;
          })
          .join("");
      } catch (err) {
        body.innerHTML = `<tr><td colspan="5" class="sky-sprint-empty">Calendar fetch failed: ${_escapeHtml(err.message)}</td></tr>`;
      }
    }

    // Calendar action handler — 'Lock from library' opens a small picker
    // sourced from the saved levels list, then posts the lock for the
    // chosen date. Lives on the calendar table directly.
    view.querySelector("#admin-history-body")?.addEventListener("click", async (event) => {
      const btn = event.target?.closest?.("[data-act='lock-from-library']");
      if (!btn) return;
      const calDate = btn.dataset.calDate;
      if (!calDate) return;
      try {
        const data = await listAdminLevels({ limit: 100 });
        const items = data?.items ?? [];
        if (items.length === 0) {
          window.alert(
            "No saved levels yet. Capture a snapshot and use 'Save current' " +
              "in the library section below first.",
          );
          return;
        }
        const lines = items
          .map((it, i) => `${i + 1}. ${it.name} (${it.platform_count} platforms)`)
          .join("\n");
        const choice = window.prompt(
          `Lock which level to ${calDate}? Type the number:\n\n${lines}`,
          "1",
        );
        const idx = parseInt(choice, 10) - 1;
        if (!Number.isFinite(idx) || idx < 0 || idx >= items.length) return;
        const picked = items[idx];
        const lockResult = await lockAdminLevelToDate(picked.level_id, calDate);
        const purgedRuns = Number(lockResult?.purged_run_count) || 0;
        if (purgedRuns > 0) {
          window.alert(
            `Locked. Auto-purged ${purgedRuns} prior run${purgedRuns === 1 ? "" : "s"} ` +
            "from this date — they raced a different map and were excluded " +
            "from the leaderboard.",
          );
        }
        await Promise.all([refreshStatus(), refreshHistory(), refreshLibrary()]);
      } catch (err) {
        window.alert(`Lock-from-library failed: ${err.message}`);
      }
    });

    async function resetRunsForDate() {
      const date = view.querySelector("#admin-date")?.value || today;
      const ok = window.confirm(
        `Permanently delete every run submitted for ${date}?\n\n` +
          "This also clears the leaderboard, fraud flags, and quota " +
          "counters for that day. The DailySeed row and lock state " +
          "are preserved. This cannot be undone.",
      );
      if (!ok) return;
      setStatusMsg("admin-reset-message", "Deleting…");
      try {
        const data = await resetDailyRuns(date);
        setStatusMsg(
          "admin-reset-message",
          `Reset complete · runs ${data.runs_deleted} · receipts ${data.receipts_deleted}` +
            ` · status changes ${data.status_changes_deleted} · fraud ${data.fraud_flags_deleted}` +
            ` · leaderboard ${data.leaderboard_snapshots_deleted} · quotas ${data.quota_rows_deleted}`,
          "good",
        );
        await Promise.all([refreshStatus(), refreshHistory()]);
      } catch (err) {
        setStatusMsg(
          "admin-reset-message",
          `Reset failed: ${err.message}`,
          "error",
        );
      }
    }

    async function resetLeaderboardForDate() {
      const date = view.querySelector("#admin-date")?.value || today;
      const ok = window.confirm(
        `Drop the leaderboard snapshot(s) for ${date}?\n\n` +
          "Runs are kept; the next CLEAN summit submission for this date " +
          "will rebuild a fresh snapshot. This cannot be undone.",
      );
      if (!ok) return;
      setStatusMsg("admin-reset-message", "Deleting leaderboard…");
      try {
        const data = await resetDailyLeaderboard(date);
        setStatusMsg(
          "admin-reset-message",
          `Leaderboard reset · ${data.leaderboard_snapshots_deleted} snapshot(s) deleted`,
          "good",
        );
        await Promise.all([refreshStatus(), refreshHistory()]);
      } catch (err) {
        setStatusMsg(
          "admin-reset-message",
          `Leaderboard reset failed: ${err.message}`,
          "error",
        );
      }
    }

    // ── Level library section wiring ────────────────────────────────
    const saveBtn = view.querySelector("#admin-lib-save");
    const nameInput = view.querySelector("#admin-lib-name");
    const tagsInput = view.querySelector("#admin-lib-tags");
    const searchInput = view.querySelector("#admin-lib-search");
    const libBody = view.querySelector("#admin-lib-body");
    const saveModeSelect = view.querySelector("#admin-lib-save-mode");
    const existingSelect = view.querySelector("#admin-lib-existing-select");

    // Save mode toggle — show name+tags inputs when 'New level' selected,
    // show the existing-level dropdown when 'New version of existing'.
    function applySaveModeUi() {
      const mode = saveModeSelect?.value || "new";
      view.querySelectorAll("[data-save-mode]").forEach((el) => {
        el.style.display = el.dataset.saveMode === mode ? "" : "none";
      });
      evaluateSaveEligibility();
    }
    saveModeSelect?.addEventListener("change", applySaveModeUi);

    // Save button is enabled iff a snapshot is captured AND either a
    // name was typed (new-level mode) or an existing level was picked
    // (new-version mode).
    function evaluateSaveEligibility() {
      if (!saveBtn) return;
      const mode = saveModeSelect?.value || "new";
      const hasName = (nameInput?.value || "").trim().length > 0;
      const hasExisting = !!existingSelect?.value;
      const ready = !!snap && (
        (mode === "new" && hasName) ||
        (mode === "version" && hasExisting)
      );
      saveBtn.disabled = !ready;
      saveBtn.title = !snap
        ? "Capture a snapshot first (📸 button on the dev toolbar or F8)"
        : (mode === "new" && !hasName)
          ? "Type a name above"
          : (mode === "version" && !hasExisting)
            ? "Pick an existing level to version"
            : "";
    }
    nameInput?.addEventListener("input", evaluateSaveEligibility);
    existingSelect?.addEventListener("change", evaluateSaveEligibility);
    evaluateSaveEligibility();

    function setLibSaveMsg(msg, kind = "") {
      const el = view.querySelector("#admin-lib-save-msg");
      if (!el) return;
      el.textContent = msg;
      el.className = `sky-sprint-admin-status-msg${kind ? " is-" + kind : ""}`;
    }

    /**
     * Fetch + render the rich detail view for one library row.
     * Sub-row beneath the main row, toggled by clicking the level
     * name. Includes notes editor, stats summary (locks, summit
     * rate, avg/best summit), schedule history, full version
     * list with revert buttons, and rename/archive/delete actions
     * promoted out of the row's compact action set.
     */
    async function _renderDetailInto(cell, levelId) {
      if (!cell) return;
      cell.innerHTML =
        '<div class="sky-sprint-library-detail__loading">Loading detail…</div>';
      try {
        const [level, versions, stats] = await Promise.all([
          getAdminLevel(levelId),
          listAdminLevelVersions(levelId),
          getAdminLevelStats(levelId).catch(() => null),
        ]);
        const versionItems = versions?.items ?? [];
        const versionsHtml = versionItems
          .map((v) => {
            const created = _formatLockedAt(v.created_at);
            const score =
              v.difficulty_score != null
                ? ` · diff ${v.difficulty_score.toFixed(1)}`
                : "";
            const eta =
              v.estimated_completion_seconds != null
                ? ` · ~${v.estimated_completion_seconds.toFixed(0)}s`
                : "";
            const revertBtn = v.is_current
              ? '<span class="sky-sprint-pill is-good">CURRENT</span>'
              : `<button type="button" class="sky-sprint-admin-btn-secondary"
                         data-version-action="revert"
                         data-level-id="${levelId}"
                         data-version-number="${v.version_number}">
                   ↩ Revert
                 </button>`;
            return `
              <div class="sky-sprint-library-version">
                <div>
                  <strong>v${v.version_number}</strong>
                  <small style="opacity:.65">${created}${score}${eta}</small>
                  ${v.notes ? `<div style="opacity:.72;font-size:.78rem;margin-top:.18rem">${_escapeHtml(v.notes).slice(0, 280)}</div>` : ""}
                </div>
                <div>${revertBtn}</div>
              </div>
            `;
          })
          .join("");

        const stat = stats || {};
        const statsLine = `
          ${stat.times_locked ?? level.times_locked} locks ·
          ${stat.runs_total ?? 0} plays ·
          summit rate
          ${stat.summit_rate != null
            ? `<strong>${(stat.summit_rate * 100).toFixed(0)}%</strong>`
            : '<span style="opacity:.5">—</span>'} ·
          avg
          ${stat.avg_summit_seconds != null
            ? `<strong>${stat.avg_summit_seconds.toFixed(1)}s</strong>`
            : '<span style="opacity:.5">—</span>'} ·
          best
          ${stat.best_summit_seconds != null
            ? `<strong>${stat.best_summit_seconds.toFixed(1)}s</strong>`
            : '<span style="opacity:.5">—</span>'}
        `;
        const lockedDates =
          (stat.locked_dates ?? []).length > 0
            ? `<div style="margin-top:.25rem;font-size:.82rem;opacity:.72">
                 📅 Scheduled: ${stat.locked_dates.map((d) => _escapeHtml(d)).join(", ")}
               </div>`
            : '<div style="margin-top:.25rem;font-size:.82rem;opacity:.5">📅 Not yet locked to any date</div>';

        cell.innerHTML = `
          <div class="sky-sprint-library-detail__inner">
            <div class="sky-sprint-library-detail__col">
              <h3>Notes</h3>
              <textarea id="lib-detail-notes" rows="6" maxlength="4000"
                        placeholder="Long-form notes — play tips, known quirks, scheduling intent…"
                        >${_escapeHtml(level.notes || "")}</textarea>
              <div class="sky-sprint-admin-row" style="margin-top:.4rem">
                <button type="button" id="lib-detail-save-notes"
                        class="sky-sprint-admin-btn-primary">Save notes</button>
                <select id="lib-detail-status" data-current="${level.status}">
                  <option value="draft" ${level.status === "draft" ? "selected" : ""}>Draft</option>
                  <option value="ready" ${level.status === "ready" ? "selected" : ""}>Ready</option>
                  <option value="archived" ${level.status === "archived" ? "selected" : ""}>Archived</option>
                </select>
                <button type="button" id="lib-detail-rename"
                        class="sky-sprint-admin-btn-secondary">✏ Rename</button>
                <button type="button" id="lib-detail-retag"
                        class="sky-sprint-admin-btn-secondary">🏷 Retag</button>
                <button type="button" id="lib-detail-delete"
                        class="sky-sprint-admin-btn-danger">🗑 Delete</button>
              </div>
              <p id="lib-detail-msg" class="sky-sprint-admin-status-msg"></p>
            </div>

            <div class="sky-sprint-library-detail__col">
              <h3>Stats</h3>
              <p style="font-size:.86rem;line-height:1.55">${statsLine}</p>
              ${lockedDates}

              <h3 style="margin-top:.85rem">Versions (${versionItems.length})</h3>
              <div class="sky-sprint-library-versions__list">${versionsHtml}</div>
            </div>
          </div>
        `;

        // ── Wire detail-pane handlers ───────────────────────────
        const setMsg = (msg, kind = "") => {
          const el = cell.querySelector("#lib-detail-msg");
          if (!el) return;
          el.textContent = msg;
          el.className = `sky-sprint-admin-status-msg${kind ? " is-" + kind : ""}`;
        };
        cell.querySelector("#lib-detail-save-notes")?.addEventListener(
          "click",
          async () => {
            const value = cell.querySelector("#lib-detail-notes")?.value || "";
            try {
              await updateAdminLevel(levelId, { notes: value });
              setMsg("Notes saved", "good");
            } catch (err) {
              setMsg(`Save failed: ${err.message}`, "error");
            }
          },
        );
        cell.querySelector("#lib-detail-status")?.addEventListener(
          "change",
          async (event) => {
            const next = event.target.value;
            try {
              await updateAdminLevel(levelId, { status: next });
              setMsg(`Status → ${next}`, "good");
              await refreshLibrary();
            } catch (err) {
              setMsg(`Status change failed: ${err.message}`, "error");
            }
          },
        );
        cell.querySelector("#lib-detail-rename")?.addEventListener(
          "click",
          async () => {
            const next = window.prompt("New name:", level.name);
            if (!next || !next.trim()) return;
            try {
              await updateAdminLevel(levelId, { name: next.trim() });
              await refreshLibrary();
              // Re-open the detail row after refresh.
              const reopened = libBody.querySelector(`[data-detail-for="${levelId}"]`);
              if (reopened) {
                reopened.hidden = false;
                _renderDetailInto(reopened.querySelector("td"), levelId);
              }
            } catch (err) {
              setMsg(`Rename failed: ${err.message}`, "error");
            }
          },
        );
        cell.querySelector("#lib-detail-retag")?.addEventListener(
          "click",
          async () => {
            const next = window.prompt(
              "Tags (comma-separated):",
              (level.tags || []).join(", "),
            );
            if (next == null) return;
            const tags = next.split(",").map((t) => t.trim()).filter(Boolean);
            try {
              await updateAdminLevel(levelId, { tags });
              await refreshLibrary();
              const reopened = libBody.querySelector(`[data-detail-for="${levelId}"]`);
              if (reopened) {
                reopened.hidden = false;
                _renderDetailInto(reopened.querySelector("td"), levelId);
              }
            } catch (err) {
              setMsg(`Retag failed: ${err.message}`, "error");
            }
          },
        );
        cell.querySelector("#lib-detail-delete")?.addEventListener(
          "click",
          async () => {
            if (
              !window.confirm(
                "Permanently delete this saved level (and all its versions)? Prefer Archive (status select above) if you might want it back.",
              )
            ) return;
            try {
              await deleteAdminLevel(levelId);
              await refreshLibrary();
            } catch (err) {
              setMsg(`Delete failed: ${err.message}`, "error");
            }
          },
        );
      } catch (err) {
        cell.innerHTML = `<div class="sky-sprint-empty">Detail fetch failed: ${_escapeHtml(err.message)}</div>`;
      }
    }

    async function _renderVersionsInto(cell, levelId) {
      if (!cell) return;
      cell.innerHTML =
        '<div class="sky-sprint-library-versions__loading">Loading versions…</div>';
      try {
        const data = await listAdminLevelVersions(levelId);
        const versions = data?.items ?? [];
        if (versions.length === 0) {
          cell.innerHTML = '<div class="sky-sprint-empty">No versions yet.</div>';
          return;
        }
        cell.innerHTML = `
          <div class="sky-sprint-library-versions__list">
            ${versions
              .map((v) => {
                const created = _formatLockedAt(v.created_at);
                const score =
                  v.difficulty_score != null
                    ? ` · diff ${v.difficulty_score.toFixed(1)}`
                    : "";
                const eta =
                  v.estimated_completion_seconds != null
                    ? ` · ~${v.estimated_completion_seconds.toFixed(0)}s`
                    : "";
                const revertBtn = v.is_current
                  ? '<span class="sky-sprint-pill is-good">CURRENT</span>'
                  : `<button type="button" class="sky-sprint-admin-btn-secondary"
                             data-version-action="revert"
                             data-level-id="${levelId}"
                             data-version-number="${v.version_number}">
                       ↩ Revert
                     </button>`;
                return `
                  <div class="sky-sprint-library-version">
                    <div>
                      <strong>v${v.version_number}</strong>
                      <small style="opacity:.65">${created}${score}${eta}</small>
                      ${v.notes ? `<div style="opacity:.72;font-size:.78rem">${_escapeHtml(v.notes).slice(0, 200)}</div>` : ""}
                    </div>
                    <div>${revertBtn}</div>
                  </div>
                `;
              })
              .join("")}
          </div>
        `;
      } catch (err) {
        cell.innerHTML = `<div class="sky-sprint-empty">Versions fetch failed: ${_escapeHtml(err.message)}</div>`;
      }
    }

    async function refreshLibrary() {
      if (!libBody) return;
      libBody.innerHTML =
        '<tr><td colspan="6" class="sky-sprint-empty">Loading…</td></tr>';
      try {
        const statusFilterEl = view.querySelector("#admin-lib-status-filter");
        const diffMinEl = view.querySelector("#admin-lib-diff-min");
        const diffMaxEl = view.querySelector("#admin-lib-diff-max");
        const statusValue = statusFilterEl?.value || "";
        const diffMinRaw = diffMinEl?.value;
        const diffMaxRaw = diffMaxEl?.value;
        const data = await listAdminLevels({
          search: (searchInput?.value || "").trim() || undefined,
          status: statusValue || undefined,
          difficultyMin:
            diffMinRaw && Number.isFinite(Number(diffMinRaw)) ? Number(diffMinRaw) : undefined,
          difficultyMax:
            diffMaxRaw && Number.isFinite(Number(diffMaxRaw)) ? Number(diffMaxRaw) : undefined,
        });
        const items = data?.items ?? [];
        if (items.length === 0) {
          libBody.innerHTML =
            '<tr><td colspan="6" class="sky-sprint-empty">' +
            "No saved levels yet. Capture a snapshot, name it, then 'Save current'." +
            "</td></tr>";
          return;
        }
        libBody.innerHTML = items
          .map((it) => {
            const tagsHtml = (it.tags || [])
              .map((t) => `<span class="sky-sprint-pill is-muted">${_escapeHtml(t)}</span>`)
              .join(" ");
            const lastLocked = it.last_locked_at
              ? _formatLockedAt(it.last_locked_at)
              : "—";
            const author = it.author_username
              ? `by ${_escapeHtml(it.author_username)} · `
              : "";
            // Status pill — colour-coded.
            const statusBand =
              it.status === "ready" ? "is-good"
              : it.status === "draft" ? "is-muted"
              : "is-bad";
            const statusPill = `<span class="sky-sprint-pill ${statusBand}">${(it.status || "ready").toUpperCase()}</span>`;
            // Difficulty cell.
            let difficultyCell;
            if (it.difficulty_score == null) {
              difficultyCell = '<small style="opacity:.5">—</small>';
            } else {
              const ds = it.difficulty_score;
              const band = ds < 35 ? "is-good" : ds < 65 ? "is-muted" : "is-bad";
              const eta = it.estimated_completion_seconds != null
                ? `<br><small style="opacity:.6">~${it.estimated_completion_seconds.toFixed(0)}s</small>`
                : "";
              difficultyCell = `<span class="sky-sprint-pill ${band}">${ds.toFixed(1)}</span>${eta}`;
            }
            const star = it.pinned
              ? '<span class="sky-sprint-lib-star is-pinned" data-act="pin" title="Unpin">★</span>'
              : '<span class="sky-sprint-lib-star" data-act="pin" title="Pin to top">☆</span>';
            // Visibility pill — scannable in the name column AND clickable
            // to toggle. Public rows are the ones non-admin players can see
            // in the Library tab, so this is the single most important
            // privacy control on the row.
            const isPublic = it.visibility === "public";
            const visibilityPill = isPublic
              ? '<span class="sky-sprint-pill is-good" data-act="visibility" title="Public — visible to all players in the Library tab. Click to make private." style="cursor:pointer">🌐 PUBLIC</span>'
              : '<span class="sky-sprint-pill is-muted" data-act="visibility" title="Private — admin-only. Click to publish to the Library." style="cursor:pointer">🔒 PRIVATE</span>';
            return `
              <tr data-level-id="${it.level_id}" class="sky-sprint-lib-row${it.pinned ? " is-pinned" : ""}">
                <td>
                  <div class="sky-sprint-lib-name">
                    ${star}
                    <button type="button" class="sky-sprint-lib-name-btn"
                            data-act="detail" title="Open detail">
                      <strong>${_escapeHtml(it.name)}</strong>
                    </button>
                    ${statusPill}
                    ${visibilityPill}
                  </div>
                  <small style="opacity:.6">${author}v${it.latest_version_number ?? 1} · ${it.platform_count} platforms</small>
                </td>
                <td>${tagsHtml || '<small style="opacity:.5">—</small>'}</td>
                <td>${difficultyCell}</td>
                <td>${it.times_locked}</td>
                <td>${lastLocked}</td>
                <td class="sky-sprint-library-actions">
                  <button type="button" data-act="test"
                          title="Test play (no submission, no quota)">▶ Test</button>
                  <button type="button" data-act="edit"
                          title="Open in editor">✏ Edit</button>
                  <button type="button" data-act="lock-today"
                          title="Lock this level to today's date (quick action)">🗓 Today</button>
                  <button type="button" data-act="lock"
                          title="Lock to the date selected at the top of this tab">📅 Lock</button>
                  <button type="button" data-act="duplicate"
                          title="Duplicate">📋</button>
                </td>
              </tr>
              <tr class="sky-sprint-library-detail-row" data-detail-for="${it.level_id}" hidden>
                <td colspan="6" class="sky-sprint-library-detail">
                  <div class="sky-sprint-library-detail__loading">Loading detail…</div>
                </td>
              </tr>
            `;
          })
          .join("");
      } catch (err) {
        libBody.innerHTML = `<tr><td colspan="6" class="sky-sprint-empty">Library fetch failed: ${_escapeHtml(err.message)}</td></tr>`;
      }

      // Re-populate the existing-level select used by the
      // 'Save as new version of existing' mode. Preserve the prior
      // selection when possible so a refresh mid-edit doesn't lose it.
      if (existingSelect) {
        try {
          const allData = await listAdminLevels({ limit: 200 });
          const allItems = allData?.items ?? [];
          const prior = existingSelect.value;
          existingSelect.innerHTML =
            '<option value="">— pick a level —</option>' +
            allItems
              .map(
                (it) =>
                  `<option value="${it.level_id}">${_escapeHtml(it.name)} (v${it.latest_version_number ?? 1})</option>`,
              )
              .join("");
          if (prior && allItems.some((it) => it.level_id === prior)) {
            existingSelect.value = prior;
          }
          evaluateSaveEligibility();
        } catch {
          // Quietly ignore — primary list above is the canonical view.
        }
      }
    }

    // One delegated click handler covers all action buttons across rows.
    libBody?.addEventListener("click", async (event) => {
      // Revert button lives inside the versions sub-row, has its own
      // data-version-action attribute. Handle that first since the
      // closest('[data-act]') below would never match it.
      const revertBtn = event.target?.closest?.("[data-version-action='revert']");
      if (revertBtn) {
        const id = revertBtn.dataset.levelId;
        const versionNumber = parseInt(revertBtn.dataset.versionNumber, 10);
        if (!id || !Number.isFinite(versionNumber)) return;
        if (
          !window.confirm(
            `Revert to v${versionNumber}? This creates a new latest version restoring that snapshot — the current version stays in history.`,
          )
        ) return;
        try {
          await revertAdminLevelToVersion(id, versionNumber);
          setLibSaveMsg(`Reverted to v${versionNumber} (saved as new latest)`, "good");
          await refreshLibrary();
          // Re-open the versions row so the admin sees the new version land.
          const versionsRow = libBody.querySelector(
            `[data-versions-for="${id}"]`,
          );
          if (versionsRow) {
            versionsRow.hidden = false;
            await _renderVersionsInto(versionsRow.querySelector("td"), id);
          }
        } catch (err) {
          setLibSaveMsg(`Revert failed: ${err.message}`, "error");
        }
        return;
      }

      const btn = event.target?.closest?.("[data-act]");
      if (!btn) return;
      const row = btn.closest("[data-level-id]");
      const id = row?.dataset?.levelId;
      if (!id) return;
      const act = btn.dataset.act;
      try {
        if (act === "detail") {
          const detailRow = libBody.querySelector(`[data-detail-for="${id}"]`);
          if (!detailRow) return;
          const opening = detailRow.hidden;
          // Close any other open detail rows for tidiness.
          libBody.querySelectorAll(".sky-sprint-library-detail-row").forEach((r) => {
            if (r !== detailRow) r.hidden = true;
          });
          detailRow.hidden = !opening;
          if (opening) {
            await _renderDetailInto(detailRow.querySelector("td"), id);
          }
          return;
        }
        if (act === "pin") {
          // Star button — toggle pinned. Read state from the star's
          // class because the row's data isn't reflected in DOM attrs.
          const starEl = btn;
          const wasPinned = starEl.classList.contains("is-pinned");
          await updateAdminLevel(id, { pinned: !wasPinned });
          await refreshLibrary();
          return;
        }
        if (act === "visibility") {
          // Visibility pill — toggle public/private. The pill text is
          // the source of truth (not the row class) because the
          // visibility flag is independent of pin / archive state.
          const wasPublic = btn.textContent.trim().includes("PUBLIC");
          const next = wasPublic ? "private" : "public";
          if (
            wasPublic &&
            !window.confirm(
              "Hide this level from the player Library tab? Existing locks are unaffected.",
            )
          ) {
            return;
          }
          await updateAdminLevel(id, { visibility: next });
          setLibSaveMsg(
            wasPublic
              ? "Set to private — no longer visible in the player Library."
              : "Published to the player Library.",
            "good",
          );
          await refreshLibrary();
          return;
        }
        if (act === "test") {
          // Fetch the full snapshot (list summaries omit it for size).
          const full = await getAdminLevel(id);
          if (!window.SkySprintDev?.testPlay) {
            window.alert("Dev mode is required to test play.");
            return;
          }
          window.SkySprintDev.testPlay(full.snapshot, full.name);
          closeDashboard();
        } else if (act === "edit") {
          const full = await getAdminLevel(id);
          if (!window.SkySprintDev?.editFromSnapshot) {
            window.alert("Dev mode is required to edit.");
            return;
          }
          window.SkySprintDev.editFromSnapshot(full.snapshot);
          closeDashboard();
        } else if (act === "lock" || act === "lock-today") {
          // 'lock' uses the date selected at the top of the tab (legacy
          // sibling-input flow); 'lock-today' is the quick one-click
          // path that uses the configured daily-rollover TZ's today.
          const date = act === "lock-today"
            ? getTodayInDailyTz()
            : (view.querySelector("#admin-date")?.value || today);
          if (!window.confirm(`Lock this level to ${date}?`)) return;
          const data = await lockAdminLevelToDate(id, date);
          // Server auto-purges prior runs + leaderboard when re-locking
          // overwrites a different snapshot. Surface the count so the
          // admin understands what got wiped.
          const purgedRuns = Number(data.purged_run_count) || 0;
          const purgedSuffix = purgedRuns > 0
            ? ` · auto-purged ${purgedRuns} prior run${purgedRuns === 1 ? "" : "s"} (different map)`
            : "";
          setLibSaveMsg(
            `Locked to ${data.seed_date} · times_locked=${data.times_locked}${purgedSuffix}`,
            "good",
          );
          await Promise.all([refreshStatus(), refreshHistory(), refreshLibrary()]);
        } else if (act === "duplicate") {
          const created = await duplicateAdminLevel(id);
          setLibSaveMsg(
            `Duplicated as '${_escapeHtml(created.name)}'`,
            "good",
          );
          await refreshLibrary();
        } else if (act === "rename") {
          const newName = window.prompt("New name:", "");
          if (!newName || !newName.trim()) return;
          await updateAdminLevel(id, { name: newName.trim() });
          await refreshLibrary();
        } else if (act === "archive") {
          const tr = btn.closest("tr");
          const isArchived = tr?.querySelector(".sky-sprint-pill.is-muted")
            ?.textContent === "archived";
          await updateAdminLevel(id, { archived: !isArchived });
          await refreshLibrary();
        } else if (act === "delete") {
          if (
            !window.confirm(
              "Permanently delete this saved level? Prefer Archive if you might want it back.",
            )
          )
            return;
          await deleteAdminLevel(id);
          await refreshLibrary();
        }
      } catch (err) {
        setLibSaveMsg(`Action failed: ${err.message}`, "error");
      }
    });

    saveBtn?.addEventListener("click", async () => {
      if (!snap || saveBtn.disabled) return;
      const mode = saveModeSelect?.value || "new";
      setLibSaveMsg("Saving…");
      const score = scoreLevelSnapshot(snap.snapshot);
      try {
        if (mode === "version") {
          const targetId = existingSelect?.value;
          if (!targetId) return;
          const updated = await saveAdminLevelVersion(targetId, {
            snapshot: snap.snapshot,
            difficulty_score: score.difficulty_score,
            estimated_completion_seconds: score.estimated_completion_seconds,
          });
          setLibSaveMsg(
            `Saved as v${updated.latest_version_number} of '${_escapeHtml(updated.name)}'`,
            "good",
          );
        } else {
          const name = (nameInput?.value || "").trim();
          const tags = (tagsInput?.value || "")
            .split(",")
            .map((t) => t.trim())
            .filter(Boolean);
          const created = await saveAdminLevel({
            name,
            tags,
            snapshot: snap.snapshot,
            difficulty_score: score.difficulty_score,
            estimated_completion_seconds: score.estimated_completion_seconds,
          });
          const scoreNote =
            created.difficulty_score != null
              ? ` · difficulty ${created.difficulty_score.toFixed(1)}`
              : "";
          setLibSaveMsg(
            `Saved as '${_escapeHtml(created.name)}' v1${scoreNote}`,
            "good",
          );
          if (nameInput) nameInput.value = "";
          if (tagsInput) tagsInput.value = "";
        }
        evaluateSaveEligibility();
        await refreshLibrary();
      } catch (err) {
        setLibSaveMsg(`Save failed: ${err.message}`, "error");
      }
    });

    const statusFilter = view.querySelector("#admin-lib-status-filter");
    const diffMinInput = view.querySelector("#admin-lib-diff-min");
    const diffMaxInput = view.querySelector("#admin-lib-diff-max");
    searchInput?.addEventListener("change", refreshLibrary);
    statusFilter?.addEventListener("change", refreshLibrary);
    diffMinInput?.addEventListener("change", refreshLibrary);
    diffMaxInput?.addEventListener("change", refreshLibrary);
    view.querySelector("#admin-lib-refresh")
      ?.addEventListener("click", refreshLibrary);

    // Close any open detail row when the user clicks somewhere else
    // in the dashboard (UX: detail rows shouldn't cling open if the
    // admin is moving on to another card).
    // (Skipped — leaving detail open is fine for now; user closes via
    // re-clicking the name. Adding global click handlers here would
    // also need to defend against clicks inside the detail itself.)

    // Health card — at-a-glance "is today actually working".
    async function refreshHealth() {
      const body = view.querySelector("#admin-health-body");
      if (!body) return;
      body.innerHTML = '<span class="sky-sprint-empty">Loading…</span>';
      const data = await getDailyAdminHealth(today);
      if (!data) {
        body.innerHTML = `
          <p class="sky-sprint-empty">
            No daily seed for ${_escapeHtml(today)} yet —
            try Refresh after a player connects.
          </p>`;
        return;
      }
      const lockState = data.is_locked
        ? (data.auto_locked
            ? `<span class="sky-sprint-pill is-good">🤖 AUTO-LOCKED</span>`
            : `<span class="sky-sprint-pill is-good">🔒 LOCKED</span>`)
        : `<span class="sky-sprint-pill is-bad">⚠ UNLOCKED</span>`;
      const lockedFrom = data.locked_from_level_name
        ? `<strong>${_escapeHtml(data.locked_from_level_name)}</strong>`
        : (data.is_locked ? "<em>direct snapshot</em>" : "—");
      const lockedAtTxt = data.locked_at
        ? new Date(data.locked_at).toLocaleString()
        : "—";
      const blemishedRows = Object.entries(data.blemished_counts || {})
        .map(([k, v]) => `<dt>${_escapeHtml(k)}</dt><dd>${v}</dd>`)
        .join("") || `<dt>none</dt><dd>0</dd>`;
      const lbCount = data.leaderboard_entry_count || 0;
      const cleanCount = data.clean_summit_count || 0;
      const totalRuns = data.total_runs || 0;
      const lostToBlemish = totalRuns - lbCount - data.non_summit_count - data.held_count;
      body.innerHTML = `
        <dl class="sky-sprint-admin-status" style="margin:0">
          <dt>Lock state</dt><dd>${lockState}</dd>
          <dt>Locked from</dt><dd>${lockedFrom}</dd>
          <dt>Locked at</dt><dd>${_escapeHtml(lockedAtTxt)}</dd>
          <dt>Seed value</dt><dd><code>${_escapeHtml((data.seed_value || "").slice(0, 12))}…</code></dd>
        </dl>
        <hr style="margin:.6rem 0;border:0;border-top:1px solid rgba(255,255,255,.1)" />
        <dl class="sky-sprint-admin-status" style="margin:0">
          <dt>Total runs played</dt><dd>${totalRuns}</dd>
          <dt>On leaderboard</dt><dd><strong>${lbCount}</strong> CLEAN summits</dd>
          <dt>Out (no summit)</dt><dd>${data.non_summit_count || 0}</dd>
          <dt>Out (HELD anti-cheat)</dt><dd>${data.held_count || 0}</dd>
          <dt>Out (blemished)</dt>
          <dd>${Math.max(0, lostToBlemish)} total —
            <small style="opacity:.72">
              ${Object.entries(data.blemished_counts || {})
                .map(([k, v]) => `${k.replace("BLEMISHED_", "").toLowerCase()}: ${v}`)
                .join(" · ") || "none"}
            </small>
          </dd>
        </dl>
        ${!data.is_locked ? `
          <p style="margin:.55rem 0 0;font-size:.78rem;opacity:.78">
            ⚠ Today is unlocked. Players will fall back to procedural local
            generation; runs record but rank against potentially-different
            layouts. Lock a level via the Library list below or capture +
            publish a snapshot.
          </p>
        ` : ""}
      `;
    }

    view.querySelector("#admin-health-refresh")
      ?.addEventListener("click", refreshHealth);

    view.querySelector("#admin-refresh").addEventListener("click", () => {
      refreshStatus();
      refreshHistory();
      refreshLibrary();
      refreshHealth();
    });
    view.querySelector("#admin-date").addEventListener("change", refreshStatus);
    view.querySelector("#admin-reload-snap").addEventListener("click", () => {
      // Re-render the admin section in place (snapshot card etc.).
      // Easiest: just re-run _renderAdminContent on the same view.
      _renderAdminContent(view);
    });
    view.querySelector("#admin-lock-btn").addEventListener("click", lockNow);
    view.querySelector("#admin-reset-runs")
      ?.addEventListener("click", resetRunsForDate);
    view.querySelector("#admin-reset-leaderboard")
      ?.addEventListener("click", resetLeaderboardForDate);

    await Promise.all([refreshStatus(), refreshHistory(), refreshLibrary(), refreshHealth()]);
  }

  // ---------------------------------------------------------------------------
  // Dev tab — consolidates the Object Tuner launcher, the dev toolbar
  // actions (reroll / capture / reload / validate), and an F-key
  // cheat sheet into a single dashboard view.
  // ---------------------------------------------------------------------------

  /**
   * Dev tab — the consolidated admin-work + dev-tools surface.
   *
   * Stack (top → bottom):
   *   1. Live tools (reroll / capture / reload / validate / inspect / edit / open tuner)
   *   2. Admin work (lock today / calendar / captured snapshot / library / reset)
   *   3. Cheat sheet
   *
   * The admin section is rendered into its own sub-container so a
   * snapshot capture or library refresh only re-renders that section,
   * not the whole tab. Live tools at the top because that's where the
   * user goes most often during an authoring session.
   */
  function _renderDevView() {
    const root = _ensureDashboard();
    const view = root.querySelector('[data-view="dev"]');
    if (!view) return;

    const dev = window.SkySprintDev;
    const isDev = !!dev?.isDevModeOn?.();
    if (!isDev) {
      view.innerHTML = `
        <div class="sky-sprint-card">
          <h2>Dev tools</h2>
          <p class="sky-sprint-empty">
            Enable <strong>Dev mode</strong> via the toggle pill in the
            dashboard header (admin accounts only) to access the
            level-design tools.
          </p>
        </div>
      `;
      return;
    }

    const hasSnap = !!dev?.hasCapturedSnapshot?.();

    view.innerHTML = `
      <div class="sky-sprint-card">
        <h2>Live tools</h2>
        <p style="margin:0 0 .55rem;font-size:.82rem;opacity:.74">
          Manipulate the live world. Save / lock / library work moved
          to the <strong>Library</strong> tab so all level-creation
          flows live in one place.
        </p>
        <div class="sky-sprint-dev-actions">
          <button type="button" data-dev="reroll" class="sky-sprint-dev-btn">
            🎲 <span><strong>Reroll layout</strong><small>F7 · same seed, new variant</small></span>
          </button>
          <button type="button" data-dev="capture" class="sky-sprint-dev-btn">
            📸 <span><strong>Capture snapshot</strong><small>F8 · for the Library tab's Save form</small></span>
          </button>
          <button type="button" data-dev="reload" class="sky-sprint-dev-btn"
                  ${hasSnap ? "" : "disabled"}>
            🔁 <span><strong>Reload snapshot</strong><small>F9 · re-hydrate captured</small></span>
          </button>
          <button type="button" data-dev="validate" class="sky-sprint-dev-btn">
            🧪 <span><strong>Validate level</strong><small>BFS reachability scan</small></span>
          </button>
          <button type="button" data-dev="inspect" class="sky-sprint-dev-btn">
            🔍 <span><strong>Inspect entity</strong><small>click any platform / hazard</small></span>
          </button>
          <button type="button" data-dev="edit" class="sky-sprint-dev-btn">
            ✏ <span><strong>Edit level (E)</strong><small>drag · place · edit · 💾 Save to Library inline</small></span>
          </button>
          <button type="button" data-dev="open-tuner" class="sky-sprint-dev-btn">
            🛠 <span><strong>Open Object Editor</strong><small>per-object defaults · profiles · global tuning</small></span>
          </button>
        </div>
      </div>

      <div class="sky-sprint-card">
        <h2>Where things live</h2>
        <ul class="sky-sprint-controls-list" style="font-size:.84rem">
          <li><strong>Library tab</strong> — save snapshots, edit metadata, lock to a date, version history, visibility, calendar.</li>
          <li><strong>Edit mode</strong> — 💾 Save to Library inline (skips the capture-then-save hop).</li>
          <li><strong>Object Editor</strong> (<kbd>Esc</kbd> in dev) — per-object defaults that apply across runs.</li>
        </ul>
      </div>

      <div class="sky-sprint-card">
        <h2>Cheat sheet</h2>
        <ul class="sky-sprint-controls-list">
          <li><kbd>F7</kbd>  Reroll layout (same seed, different variant)</li>
          <li><kbd>F8</kbd>  Capture snapshot to localStorage</li>
          <li><kbd>F9</kbd>  Reload from captured snapshot</li>
          <li><kbd>E</kbd>  Enter edit mode</li>
          <li><kbd>Esc</kbd> / <kbd>M</kbd>  Open / close this menu</li>
        </ul>
        <p style="margin:.5rem 0 0;font-size:.78rem;opacity:.6">
          The floating bottom-right toolbar mirrors the live tools for
          quick access during a run.
        </p>
      </div>
    `;

    view.querySelectorAll("[data-dev]").forEach((btn) => {
      const action = btn.dataset.dev;
      btn.addEventListener("click", () => {
        if (!dev) return;
        switch (action) {
          case "reroll": dev.reroll?.(); break;
          case "capture":
            dev.capture?.();
            // Admin section moved to the Library tab — no in-tab
            // re-render needed here. Library tab will pull the fresh
            // captured snapshot from localStorage on next open.
            break;
          case "reload": dev.reload?.(); break;
          case "validate": dev.validate?.(); break;
          case "inspect":
            dev.inspect?.();
            closeDashboard();
            break;
          case "edit":
            dev.editLevel?.();
            closeDashboard();
            break;
          case "open-tuner":
            dev.openTuner?.();
            closeDashboard();
            break;
        }
      });
    });

    // Admin work section moved to the Library tab — Dev tab is now
    // just live tools + the 'Where things live' pointer + cheat sheet.
  }

  function _renderAccountView() {
    const root = _ensureDashboard();
    const view = root.querySelector('[data-view="account"]');

    if (_accessToken) {
      const claims = getClaims();
      // Reflect the current backing-store value so the dropdown shows
      // what game.js will actually use for quota math. Falls back to
      // 'standard' if the hidden select hasn't been initialised yet.
      const tierBackingEl = document.getElementById("account-tier");
      const currentTier = tierBackingEl?.value || "standard";
      view.innerHTML = `
        <div class="sky-sprint-card">
          <h2>Signed in</h2>
          <p>You're signed in as <strong>${_shortId(claims?.sub)}</strong>.</p>
          <button class="sky-sprint-auth-form secondary" id="sky-sprint-logout"
                  style="margin-top:.8rem;padding:.55rem 1.2rem;border-radius:999px;
                         border:1px solid rgba(255,255,255,.3);background:transparent;
                         color:inherit;cursor:pointer;">Sign out</button>
        </div>
        <div class="sky-sprint-card">
          <h2>Account tier</h2>
          <p style="font-size:.82rem;opacity:.72;margin:0 0 .6rem">
            Determines your daily run quota. Premium grants a larger cap; Standard is the default.
          </p>
          <label style="display:flex;flex-direction:column;gap:.3rem;font-size:.78rem;letter-spacing:.04em;text-transform:uppercase;opacity:.78">
            Tier
            <select id="sky-sprint-account-tier" style="font:inherit;padding:.45rem .7rem;border-radius:.4rem;border:1px solid rgba(255,255,255,.18);background:rgba(0,0,0,.25);color:inherit;text-transform:none;letter-spacing:0">
              <option value="standard"${currentTier === "standard" ? " selected" : ""}>Standard</option>
              <option value="premium"${currentTier === "premium" ? " selected" : ""}>Premium</option>
            </select>
          </label>
        </div>
      `;
      view.querySelector("#sky-sprint-logout").addEventListener("click", () => {
        clearAuthTokens();
        _renderActiveTab();
      });
      // Tier control mirrors the value into the hidden #account-tier
      // backing store and dispatches a 'change' event so game.js's
      // existing onAccountTierChange handler runs unchanged. This keeps
      // the dashboard-side UX in one place without re-implementing the
      // quota / character-color recompute logic over here.
      view.querySelector("#sky-sprint-account-tier")?.addEventListener("change", (e) => {
        const next = e.target.value;
        const backing = document.getElementById("account-tier");
        if (backing && backing.value !== next) {
          backing.value = next;
          backing.dispatchEvent(new Event("change", { bubbles: true }));
        }
      });
      return;
    }

    // One-shot session-expired banner: if the player landed here via
    // the auto-switch from a token expiry (rather than a deliberate
    // sign-out or first visit), tell them why. Cleared on render so
    // a deliberate sign-out + re-visit doesn't keep showing the banner.
    const expiredBanner = _justExpiredBanner ? `
      <div class="sky-sprint-card sky-sprint-session-expired">
        <strong>Your session has expired.</strong>
        Sign in again to continue.
      </div>
    ` : "";
    _justExpiredBanner = false;

    view.innerHTML = `
      ${expiredBanner}
      <div class="sky-sprint-card">
        <h2>Sign in</h2>
        <form class="sky-sprint-auth-form" id="sky-sprint-login-form">
          <label>Email<input type="email" name="email" autocomplete="email" required /></label>
          <label>Password<input type="password" name="password" autocomplete="current-password" required minlength="8" /></label>
          <button type="submit">Sign in</button>
          <div class="sky-sprint-auth-form__error" data-role="error"></div>
        </form>
      </div>
      <div class="sky-sprint-card">
        <h2>Create account</h2>
        <form class="sky-sprint-auth-form" id="sky-sprint-register-form">
          <label>Email<input type="email" name="email" autocomplete="email" required /></label>
          <label>Username<input type="text" name="username" autocomplete="username" required minlength="3" maxlength="50" /></label>
          <label>Password<input type="password" name="password" autocomplete="new-password" required minlength="8" maxlength="128" /></label>
          <button type="submit" class="secondary">Register</button>
          <div class="sky-sprint-auth-form__error" data-role="error"></div>
        </form>
      </div>
    `;

    const loginForm = view.querySelector("#sky-sprint-login-form");
    loginForm.addEventListener("submit", async (e) => {
      e.preventDefault();
      const err = loginForm.querySelector('[data-role="error"]');
      err.textContent = "";
      const formData = new FormData(loginForm);
      try {
        await login(formData.get("email"), formData.get("password"));
        _renderActiveTab();
        _updateMenuToggleLabel();
      } catch (ex) {
        err.textContent = ex.message || String(ex);
      }
    });

    const registerForm = view.querySelector("#sky-sprint-register-form");
    registerForm.addEventListener("submit", async (e) => {
      e.preventDefault();
      const err = registerForm.querySelector('[data-role="error"]');
      err.textContent = "";
      const formData = new FormData(registerForm);
      try {
        await register(
          formData.get("email"),
          formData.get("username"),
          formData.get("password"),
        );
        // Auto-sign-in after successful registration for convenience
        await login(formData.get("email"), formData.get("password"));
        _renderActiveTab();
        _updateMenuToggleLabel();
      } catch (ex) {
        err.textContent = ex.message || String(ex);
      }
    });
  }

  /**
   * Populate the identity widget with the current sign-in / role state.
   * Called whenever auth tokens change (login, logout, refresh) and at
   * boot once the dashboard is ensured.
   */
  function _updateMenuToggleLabel() {
    const toggle = document.getElementById("sky-sprint-menu-toggle");
    if (!toggle) return;
    const avatarEl = toggle.querySelector(".sky-sprint-identity__avatar");
    const nameEl = toggle.querySelector(".sky-sprint-identity__name");
    const roleEl = toggle.querySelector(".sky-sprint-identity__role");

    const claims = getClaims();
    if (!claims) {
      toggle.classList.remove("is-authed", "is-admin");
      if (avatarEl) avatarEl.textContent = "\u00b7";
      if (nameEl) nameEl.textContent = "Sign in";
      if (roleEl) {
        roleEl.textContent = "";
        roleEl.hidden = true;
      }
      toggle.setAttribute("aria-label", "Sign in / open menu");
      return;
    }

    toggle.classList.add("is-authed");
    const username =
      typeof claims.username === "string" && claims.username.length > 0
        ? claims.username
        : _shortId(claims.sub);
    const initials = String(username || "\u00b7")
      .split(/[\s_-]+/)
      .filter(Boolean)
      .slice(0, 2)
      .map((part) => part[0].toUpperCase())
      .join("") || "\u00b7";
    if (avatarEl) avatarEl.textContent = initials;
    if (nameEl) nameEl.textContent = username;

    const isAdmin =
      (Array.isArray(claims.roles) && claims.roles.includes("ADMIN")) ||
      claims.is_admin === true;
    toggle.classList.toggle("is-admin", isAdmin);
    if (roleEl) {
      if (isAdmin) {
        roleEl.textContent = "ADMIN";
        roleEl.hidden = false;
      } else {
        roleEl.textContent = "";
        roleEl.hidden = true;
      }
    }
    toggle.setAttribute("aria-label", `${username}${isAdmin ? " (admin)" : ""} \u2014 open menu`);
  }

  function openDashboard(tab = null) {
    const root = _ensureDashboard();
    root.classList.add("is-open");
    _switchTab(tab || _activeTab || "profile");
  }

  function closeDashboard() {
    const root = _ensureDashboard();
    root.classList.remove("is-open");
  }

  // ---------------------------------------------------------------------------
  // Hook run-submit to persist outcomes into local history
  // ---------------------------------------------------------------------------

  const _origSubmit = submitRunResult;
  function submitRunResultWithHistory(args) {
    const result = _origSubmit(args);
    // _lastOutcome is populated async inside submitRunResult — watch for it
    const startedAt = Date.now();
    const watch = setInterval(() => {
      if (_lastOutcome) {
        _pushHistory({
          run_id: _lastOutcome.run_id,
          status: _lastOutcome.status,
          time_ms: _lastOutcome.time_ms,
        });
        _updateMenuToggleLabel();
        if (_dashboardEl && _dashboardEl.classList.contains("is-open")) {
          _renderActiveTab();
        }
        clearInterval(watch);
      } else if (Date.now() - startedAt > 15000) {
        clearInterval(watch); // give up after 15s
      }
    }, 500);
    return result;
  }

  // ---------------------------------------------------------------------------
  // window.SkySprintEcosystem — public interface
  // ---------------------------------------------------------------------------

  window.SkySprintEcosystem = {
    // Core interface expected by game.js
    getSelectedModeCode,
    getDailyChallengeSeed,
    getDailyTz,
    getTodayInDailyTz,
    startRunSession,
    awaitRunStart,
    abandonRunSession,
    submitRunResult: submitRunResultWithHistory,
    renderPanel,

    // Auth management (called by login/host page, not by game.js)
    setAuthTokens,
    clearAuthTokens,
    isAuthenticated,
    login,
    register,
    getClaims,

    // Dashboard
    openDashboard,
    closeDashboard,

    // Data fetchers
    getLeaderboardToday,
    getPlayerProfile,
    getAchievementCatalog,
    getMyPlacementToday,
    getPlayerPlacements,
    getLastOutcome,
    getStashedRuns,
    retryStashedRun,
    getPublicLibrary,
    getPublicLibraryEntry,
    getPublicLibraryEntryStats,
    getTodayChallenge,
    getRunHistory,
    getMyDailyStats,
    getMyQuota,
    getDailyAdminStatus,
    getDailyAdminHealth,
    getDailyAdminHistory,
    getDailyAdminCalendar,
    lockDailySnapshot,
    resetDailyRuns,
    resetDailyLeaderboard,
    saveAdminLevel,
    saveAdminLevelVersion,
    listAdminLevelVersions,
    revertAdminLevelToVersion,
    getAdminLevelStats,
    listAdminLevels,
    getAdminLevel,
    updateAdminLevel,
    deleteAdminLevel,
    lockAdminLevelToDate,
    duplicateAdminLevel,
    scoreLevelSnapshot,
    getSettings,

    // Read-only debug snapshot
    get state() {
      return {
        selectedModeCode:  _selectedModeCode,
        lastOutcome:       _lastOutcome,
        isAuthenticated:   isAuthenticated(),
        baseUrl:           BASE_URL,
        hasActiveRun:      _activeStartPromise !== null,
      };
    },
  };

  // Render initial panel + menu toggle (shows "Offline" if no token is stored)
  function _bootUi() {
    renderPanel();
    _ensureDashboard();
    _updateMenuToggleLabel();
    _refreshDashboardRoleClasses();
    // Cold-start cache warm: if a token was loaded from localStorage (page
    // reload after a previous login), pull today's seed_value now so the
    // first run of the session uses the canonical backend seed rather than
    // the local-date fallback.
    if (_accessToken) {
      _fetchAndCacheDailySeed();
      // Arm the proactive refresh schedule for the persisted token.
      // _setAccessToken normally sets it, but on cold boot the token
      // came directly out of localStorage and bypassed the setter.
      _scheduleProactiveRefresh();
      // Surface any stashed unsubmitted runs from prior sessions so
      // the player gets a chance to retry publishing them.
      _replayStashedRuns();
    }
  }

  // Keep dashboard role gating in lockstep with auth state and dev mode.
  window.addEventListener("sky-sprint:auth-changed", () => {
    _updateMenuToggleLabel();
    _refreshDashboardRoleClasses();
  });
  window.addEventListener("sky-sprint:dev-mode-changed", () => {
    _refreshDashboardRoleClasses();
  });
  // Session-expired: when the access + refresh tokens are both invalid,
  // any stale tab content becomes useless. Set the one-shot banner
  // flag and (if the dashboard is open) switch to the Account tab so
  // the player sees the sign-in form instead of "Status fetch failed:
  // Invalid or expired token" on whatever tab they were on.
  window.addEventListener("sky-sprint:session-expired", () => {
    _justExpiredBanner = true;
    if (_dashboardEl && _dashboardEl.classList.contains("is-open")) {
      _switchTab("account");
    }
  });

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", _bootUi);
  } else {
    _bootUi();
  }
})();
