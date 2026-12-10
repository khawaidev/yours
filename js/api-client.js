/**
 * Yours AI Companion Platform - API Client Library
 * Connects Frontend HTML pages to Node.js / Supabase Backend Server
 */
const BACKEND_URL_LAYERS = [
  'https://yours-pc-api.khawain.in/api/v1',
  'https://yours-phone-api.khawain.in/api/v1',
  'https://yours-backend-e38m.onrender.com/api/v1',
];

function resolveBackendLayers() {
  if (Array.isArray(window.LOCATION_API_BASE_URLS) && window.LOCATION_API_BASE_URLS.length) {
    return window.LOCATION_API_BASE_URLS.slice();
  }
  if (window.LOCATION_API_BASE_URL) {
    return [window.LOCATION_API_BASE_URL];
  }
  if (/^(localhost|127\.0\.0\.1|10\.|192\.168\.)/.test(window.location.hostname || '')) {
    return ['http://' + (window.location.hostname || 'localhost') + ':5000/api/v1'];
  }
  return BACKEND_URL_LAYERS.slice();
}

const API_BASE_URL = resolveBackendLayers()[0];

const SWITCHABLE_HTTP_STATUSES = new Set([408, 429, 500, 502, 503, 504, 520, 521, 522, 523, 524]);
const NON_SWITCHABLE_HTTP_STATUSES = new Set([400, 401, 403, 404, 409, 422]);

function shouldSwitchOnStatus(status) {
  if (SWITCHABLE_HTTP_STATUSES.has(status)) return true;
  if (NON_SWITCHABLE_HTTP_STATUSES.has(status)) return false;
  return status >= 500;
}

function shouldSwitchOnError(err, callerAborted) {
  if (callerAborted) return false;
  if (!err) return false;
  if (typeof err.status === 'number') {
    return shouldSwitchOnStatus(err.status);
  }
  // Network error / DNS failure / Connection refused / Timeout
  return true;
}

/** True when `code` looks like a real ISO-3166-1 alpha-2 region. */
function isCountryCode(code) {
  if (!/^[A-Z]{2}$/.test(code)) return false;
  try {
    // Invalid region codes are echoed back unchanged by Intl.DisplayNames.
    var name = new Intl.DisplayNames(['en'], { type: 'region' }).of(code);
    return !!name && name.toUpperCase() !== code;
  } catch (e) {
    return false;
  }
}

class YoursAPI {
  // In-memory cache bucket (per-page lifetime). sessionStorage is used as a
  // persistence layer for the larger, rarely-changing reads (characters).
  static _mem = {};

  /**
   * TTL-memoized async helper. `fetcher` must return a Promise. Results are
   * kept in memory (and optionally sessionStorage) for `ttl` ms, so repeated
   * reads across pages skip the network.
   */
  static _cached(key, ttl, fetcher, persist = false) {
    const now = Date.now();
    const hit = YoursAPI._mem[key];
    if (hit && now - hit.ts < ttl) return Promise.resolve(hit.val);
    if (persist) {
      try {
        const raw = sessionStorage.getItem('yours_cache_' + key);
        if (raw) {
          const c = JSON.parse(raw);
          if (c && now - c.ts < ttl) {
            YoursAPI._mem[key] = c;
            return Promise.resolve(c.val);
          }
        }
      } catch (e) {}
    }
    return Promise.resolve(fetcher()).then(function (val) {
      YoursAPI._mem[key] = { ts: now, val: val };
      if (persist) {
        try { sessionStorage.setItem('yours_cache_' + key, JSON.stringify({ ts: now, val: val })); } catch (e) {}
      }
      return val;
    });
  }

  /** Drop a single cache key (memory + sessionStorage). */
  static _bust(key) {
    delete YoursAPI._mem[key];
    try { sessionStorage.removeItem('yours_cache_' + key); } catch (e) {}
  }

  /** Read the current Supabase access token from browser storage. */
  static getAccessToken() {
    const keys = [
      'supabase.auth.token',
      'sb-dgbxcakkqrgrapwsvrol-auth-token',
      'sb-dgbxcakkqrgrapwsvrol-auth-token-code-verifier',
    ];
    let raw = null;
    for (const k of keys) {
      if (raw) break;
      try { raw = localStorage.getItem(k); } catch (e) {}
      if (!raw) { try { raw = sessionStorage.getItem(k); } catch (e) {} }
    }
    if (!raw) return null;
    try {
      const parsed = JSON.parse(raw);
      const s = parsed.currentSession || parsed;
      if (s && typeof s.access_token === 'string') return s.access_token;
    } catch (e) {}
    // Fallback: storage may hold the raw JWT string itself.
    if (/^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/.test(raw)) return raw;
    return null;
  }

  /**
   * Perform a fetch against backend layers in order (layer 1 -> 2 -> 3 -> 1 loop)
   * and fail over only on network/timeout/5xx/408/429 errors.
   */
  static async _fetchWithFailover(endpoint, options = {}, { parseJson = true, includeJsonContentType = true } = {}) {
    const layers = resolveBackendLayers();
    const { timeoutMs: customTimeoutMs, signal: callerSignal, headers: optionHeaders, ...fetchOptions } = options;
    const headers = {
      ...(includeJsonContentType ? { 'Content-Type': 'application/json' } : {}),
      ...optionHeaders,
    };

    // Attach the caller's session token so the backend can verify identity.
    const token = YoursAPI.getAccessToken();
    if (token && !headers.Authorization) headers.Authorization = 'Bearer ' + token;

    const timeoutMs = typeof customTimeoutMs === 'number'
      ? customTimeoutMs
      : (endpoint.startsWith('/ai/') ? 90000 : 20000);

    let layerIdx = 0; // Every request starts at the first layer
    let lastErr = null;

    for (let attempt = 0; attempt < layers.length; attempt++) {
      const baseUrl = layers[layerIdx];
      const url = `${baseUrl}${endpoint}`;
      const ctrl = typeof AbortController !== 'undefined' ? new AbortController() : null;
      let timedOut = false;
      let callerAborted = false;
      let onCallerAbort = null;

      if (ctrl && callerSignal) {
        if (callerSignal.aborted) {
          callerAborted = true;
          ctrl.abort(callerSignal.reason);
        } else {
          onCallerAbort = () => {
            callerAborted = true;
            ctrl.abort(callerSignal.reason);
          };
          callerSignal.addEventListener('abort', onCallerAbort, { once: true });
        }
      }

      const timer = ctrl && timeoutMs > 0
        ? setTimeout(() => { timedOut = true; ctrl.abort(); }, timeoutMs)
        : null;

      try {
        const response = await fetch(url, {
          ...fetchOptions,
          headers,
          ...(ctrl ? { signal: ctrl.signal } : (callerSignal ? { signal: callerSignal } : {})),
        });

        if (!parseJson) {
          if (!response.ok) {
            const err = new Error(`HTTP error ${response.status}`);
            err.status = response.status;
            throw err;
          }
          return response;
        }

        let data = {};
        try {
          data = await response.json();
        } catch (parseErr) {
          data = {};
        }

        if (!response.ok) {
          const err = new Error((data && data.error) || `HTTP error ${response.status}`);
          err.status = response.status;
          if (data && data.code) err.code = data.code;
          if (data && data.balance !== undefined) err.balance = data.balance;
          if (data && data.required !== undefined) err.required = data.required;
          throw err;
        }

        return data;
      } catch (err) {
        if (timedOut && err && err.name === 'AbortError') {
          const timeoutErr = new Error(`Request timeout after ${timeoutMs}ms`);
          timeoutErr.name = 'TimeoutError';
          timeoutErr.isTimeout = true;
          err = timeoutErr;
        }
        lastErr = err;

        const canSwitch = shouldSwitchOnError(err, callerAborted);
        if (!canSwitch || attempt === layers.length - 1) {
          console.error(`API Error [${endpoint}] (${baseUrl}):`, err);
          throw err;
        }
        const nextIdx = (layerIdx + 1) % layers.length;
        console.warn(
          `API layer ${layerIdx + 1} (${baseUrl}) failed for [${endpoint}], switching to layer ${nextIdx + 1} (${layers[nextIdx]}):`,
          err && err.message ? err.message : err
        );
        layerIdx = nextIdx;
      } finally {
        if (timer) clearTimeout(timer);
        if (callerSignal && onCallerAbort) {
          callerSignal.removeEventListener('abort', onCallerAbort);
        }
      }
    }

    throw lastErr;
  }

  /**
   * Helper to perform fetch requests
   */
  static async request(endpoint, options = {}) {
    return this._fetchWithFailover(endpoint, options, {
      parseJson: true,
      includeJsonContentType: true,
    });
  }

  // --- PRICING ---
  static async getPricingForCountry(countryCode, fresh) {
    const q = new URLSearchParams();
    if (countryCode) q.set('country', countryCode);
    if (fresh) q.set('fresh', '1');
    const query = q.toString() ? `?${q.toString()}` : '';
    return this.request(`/pricing/regions${query}`);
  }

  /**
   * Best-effort country detection from the browser locale.
   * Returns an ISO-2 country code (e.g. 'IN', 'US') or 'US' as a safe default.
   */
  static detectCountry() {
    try {
      const cached = sessionStorage.getItem('yours_country');
      // Older builds could cache a language subtag ("EN") instead of a region.
      if (cached && isCountryCode(cached)) return cached;
      if (cached) sessionStorage.removeItem('yours_country');
    } catch (e) {}
    let code = '';
    try {
      // Prefer the region subtag: "en-US" → US, "pt-BR" → BR, "zh-Hant-HK" → HK.
      const locales =
        (navigator.languages && navigator.languages.length)
          ? navigator.languages
          : [navigator.language || ''];
      for (let l = 0; l < locales.length && !code; l++) {
        const parts = String(locales[l] || '').toLowerCase().split(/[-_]/);
        for (let i = parts.length - 1; i >= 1; i--) {
          if (/^[a-z]{2}$/.test(parts[i])) { code = parts[i].toUpperCase(); break; }
        }
      }
    } catch (e) {}
    if (!code || !isCountryCode(code)) {
      code = '';
      try {
        const region = Intl.DateTimeFormat().resolvedOptions().locale;
        const m = region.match(/[_-]([A-Za-z]{2})$/);
        if (m) code = m[1].toUpperCase();
      } catch (e) {}
    }
    if (!code || !isCountryCode(code)) code = 'US';
    try {
      sessionStorage.setItem('yours_country', code);
      // Remember that this is only a locale guess; detectLocation() may still
      // replace it with the IP-based country.
      sessionStorage.setItem('yours_country_source', 'locale');
    } catch (e) {}
    return code;
  }

  /**
   * Detect the user's actual location from their IP (async).
   * Tries a couple of free, CORS-enabled IP geolocation services and falls
   * back to the locale-based `detectCountry()` on failure. Results are cached
   * in sessionStorage so repeat calls are instant and cheap.
   */
  static async detectLocation() {
    try {
      const cached = sessionStorage.getItem('yours_country');
      const source = sessionStorage.getItem('yours_country_source');
      // A locale guess must not short-circuit the IP lookup.
      if (cached && (source === 'ip' || source === 'fallback') && isCountryCode(cached)) return cached;
    } catch (e) {}

    const services = ['https://ipwho.is/', 'https://ipapi.co/json/'];
    for (let i = 0; i < services.length; i++) {
      const url = services[i];
      try {
        const ctrl = new AbortController();
        const timer = setTimeout(function () { ctrl.abort(); }, 4000);
        const res = await fetch(url, { signal: ctrl.signal });
        clearTimeout(timer);
        if (!res.ok) continue;
        const data = await res.json();
        const code = (data.country_code2 || data.country_code || data.countryCode || '').toUpperCase();
        if (isCountryCode(code)) {
          try {
            sessionStorage.setItem('yours_country', code);
            sessionStorage.setItem('yours_country_source', 'ip');
          } catch (e) {}
          return code;
        }
      } catch (e) { /* try next service */ }
    }

    const code = this.detectCountry();
    try {
      sessionStorage.setItem('yours_country', code);
      sessionStorage.setItem('yours_country_source', 'fallback');
    } catch (e) {}
    return code;
  }

  /**
   * Fetch regional pricing for the detected (or provided) country.
   * Pass `fresh=true` to bypass the backend cache (used right before opening
   * the payment sheet so the shown price is the current DB price).
   */
  static async getCountryPricing(countryCode, fresh) {
    const code = countryCode || this.detectCountry();
    const res = await this.getPricingForCountry(code, fresh);
    return res.pricing || null;
  }

  /**
   * Fetch token top-up packs from the backend (DB-driven, cached).
   * Pass `fresh=true` to bypass the backend cache.
   */
  static async getTokenPacks(fresh) {
    const query = fresh ? '?fresh=1' : '';
    return this.request(`/pricing/token-packs${query}`);
  }

  // --- PAYMENTS (Razorpay) ---
  static async getPaymentCatalog(fresh) {
    const query = fresh ? '?fresh=1' : '';
    return this.request(`/payments/catalog${query}`);
  }

  static async getSubscription(userId) {
    return this.request(`/payments/subscription?userId=${encodeURIComponent(userId)}`);
  }

  static async cancelSubscription(userId) {
    return this.request('/payments/subscription/cancel', {
      method: 'POST',
      body: JSON.stringify({ userId }),
    }).then(function (res) {
      try { localStorage.setItem('yours_plan', 'free'); } catch (e) {}
      return res;
    });
  }

  static async createPaymentOrder(userId, itemId, country) {
    return this.request('/payments/order', {
      method: 'POST',
      body: JSON.stringify({ userId, itemId, country }),
    });
  }

  static async verifyPayment(userId, { orderId, paymentId, signature, itemId }) {
    return this.request('/payments/verify', {
      method: 'POST',
      body: JSON.stringify({ userId, orderId, paymentId, signature, itemId }),
    }).then(function (res) {
      YoursAPI._bust('wallet_' + userId);
      if (res && res.wallet && res.wallet.credits != null) {
        YoursAPI.setCachedWalletCredits(userId, res.wallet.credits);
      }
      return res;
    });
  }

  // --- AUTH & PROFILE ---
  static async bootstrapProfile(profileData) {
    return this.request('/auth/profile', {
      method: 'POST',
      body: JSON.stringify(profileData),
    });
  }

  /**
   * Update mutable profile fields (name, declared age, profile icon). Only
   * the fields you pass get changed; pass { displayName } and/or
   * { declaredAge } and/or { profileIcon }.
   */
  static async updateProfile(userId, { displayName, declaredAge, profileIcon } = {}) {
    const body = { userId };
    if (displayName !== undefined) body.displayName = displayName;
    if (declaredAge !== undefined) body.declaredAge = declaredAge;
    if (profileIcon !== undefined) body.profileIcon = profileIcon;
    return this.request('/auth/profile', {
      method: 'PATCH',
      body: JSON.stringify(body),
    });
  }

  // --- PLAN / SUBSCRIPTION STATUS ---
  /**
   * Resolve whether the user is on a paid (Pro) plan.
   * Asks the backend subscription endpoint; falls back to the cached
   * 'yours_plan' value so the app still works offline.
   * Returns a Promise<boolean>.
   */
  static async isPro(userId) {
    try {
      if (userId) {
        const res = await this.getSubscription(userId);
        const sub = res && res.subscription;
        let pro = false;
        if (res && typeof res.active === 'boolean') {
          pro = res.active;
        } else if (sub && sub.plan_type) {
          const plan = String(sub.plan_type).toLowerCase();
          const isPaid = plan === 'plus' || plan === 'premium' || plan.startsWith('premium_');
          const active = sub.status !== 'cancelled' && sub.status !== 'expired' && !sub.cancel_at_period_end;
          const notExpired = !sub.current_period_end || new Date(sub.current_period_end).getTime() > Date.now();
          pro = isPaid && active && notExpired;
        }
        try { localStorage.setItem('yours_plan', pro ? 'pro' : 'free'); } catch (e) {}
        return pro;
      }
    } catch (e) {
      // Fall through to the cached value below when offline.
    }
    try {
      return localStorage.getItem('yours_plan') === 'pro';
    } catch (e) {
      return false;
    }
  }

  /**
   * Resolve the current signed-in user from the persisted Supabase session.
   * supabase-js v2 stores the session in localStorage under 'supabase.auth.token'
   * (older pages read sessionStorage, which is always empty for v2).
   * Returns { id, email, displayName, avatarUrl } or null when signed out.
   */
  static getCurrentUser() {
    return YoursAPI.getUserFromStorage();
  }

  /**
   * Read the persisted Supabase session from browser storage and extract the
   * current user. Tries localStorage first (supabase-js v2 default), then
   * sessionStorage (legacy). Handles both storage key formats:
   *   - 'supabase.auth.token' (older supabase-js v2)
   *   - 'sb-<project-ref>-auth-token' (newer supabase-js v2 default)
   */
  static getUserFromStorage() {
    const keys = [
      'supabase.auth.token',
      'sb-dgbxcakkqrgrapwsvrol-auth-token',
      'sb-dgbxcakkqrgrapwsvrol-auth-token-code-verifier',
    ];
    let sess = null;
    for (const k of keys) {
      if (sess) break;
      try { sess = localStorage.getItem(k); } catch (e) {}
      if (!sess) { try { sess = sessionStorage.getItem(k); } catch (e) {} }
    }
    if (!sess) return null;
    try {
      const parsed = JSON.parse(sess);
      const u = (parsed.currentSession && parsed.currentSession.user) || parsed.user || null;
      if (!u || !u.id) return null;
      const meta = u.user_metadata || {};
      return {
        id: u.id,
        email: u.email || meta.email || null,
        displayName: meta.full_name || meta.name || null,
        avatarUrl: meta.avatar_url || meta.picture || null,
      };
    } catch (e) {
      return null;
    }
  }

  static async updateOnboardingState(userId, state, preferences) {
    return this.request('/auth/onboarding', {
      method: 'POST',
      body: JSON.stringify({ userId, state, preferences }),
    });
  }

  static async deleteAccount(userId) {
    return this.request('/auth/account', {
      method: 'DELETE',
      body: JSON.stringify({ userId }),
    });
  }

  // --- CHARACTERS ---
  static getPublicCharacters() {
    return this._cached('characters', 5 * 60 * 1000, function () {
      return YoursAPI.request('/characters');
    }, true);
  }

  static getCharacter(characterId) {
    return this._cached('character_' + characterId, 10 * 60 * 1000, function () {
      return YoursAPI.request(`/characters/${characterId}`);
    }, true);
  }

  static async saveCharacter(userId, characterId) {
    this._bust('saved_' + userId);
    this._bust('characters');
    return this.request(`/characters/${characterId}/save`, {
      method: 'POST',
      body: JSON.stringify({ userId }),
    });
  }

  static async unsaveCharacter(userId, characterId) {
    this._bust('saved_' + userId);
    this._bust('characters');
    return this.request(`/characters/${characterId}/save`, {
      method: 'DELETE',
      body: JSON.stringify({ userId }),
    });
  }

  static getSavedCharacters(userId) {
    return this._cached('saved_' + userId, 3 * 60 * 1000, function () {
      return YoursAPI.request(`/characters/saved?userId=${encodeURIComponent(userId)}`);
    }, true);
  }

  static async favoriteCharacter(userId, characterId) {
    this._bust('favorites_' + userId);
    return this.request(`/characters/${characterId}/favorite`, {
      method: 'POST',
      body: JSON.stringify({ userId }),
    });
  }

  static async unfavoriteCharacter(userId, characterId) {
    this._bust('favorites_' + userId);
    return this.request(`/characters/${characterId}/favorite`, {
      method: 'DELETE',
      body: JSON.stringify({ userId }),
    });
  }

  static getFavoriteCharacters(userId) {
    return this._cached('favorites_' + userId, 3 * 60 * 1000, function () {
      return YoursAPI.request(`/characters/favorites?userId=${encodeURIComponent(userId)}`);
    }, true);
  }

  static async generateCharacterImage(characterId, prompt, userId, conversationId) {
    const body = { prompt };
    if (userId) body.userId = userId;
    if (conversationId) body.conversationId = conversationId;
    return this.request(`/characters/${characterId}/generate-image`, {
      method: 'POST',
      body: JSON.stringify(body),
    });
  }

  static async generateVoiceMessage(characterId, prompt, userId, conversationId) {
    const body = { prompt };
    if (userId) body.userId = userId;
    if (conversationId) body.conversationId = conversationId;
    return this.request(`/characters/${characterId}/generate-voice`, {
      method: 'POST',
      body: JSON.stringify(body),
    });
  }

  static async generateVideoMessage(characterId, prompt, userId, conversationId) {
    const body = { prompt };
    if (userId) body.userId = userId;
    if (conversationId) body.conversationId = conversationId;
    return this.request(`/characters/${characterId}/generate-video`, {
      method: 'POST',
      body: JSON.stringify(body),
    });
  }

  // Private album: photos the current user generated in chat with a character.
  // Cached by the caller (sessionStorage) so reloads don't hit the API again.
  static async getCharacterChatMedia(characterId, userId) {
    return this.request(`/characters/${characterId}/chat-media?userId=${encodeURIComponent(userId)}`);
  }

  // --- STATELESS AI (local-first) ---
  // The backend only performs inference/generation; the browser persists all
  // user content in IndexedDB + OPFS.

  static TOKEN_RATES = {
    IMAGE_GENERATION: 40,
    VIDEO_GENERATION_5S: 220,
    VOICE_CALL_PER_MIN: 60,
    TEXT_PER_10K_MODEL_TOKENS: 12,
    VOICE_MESSAGE_PER_SEC: 1,
  };

  static _syncWalletFromResponse(userId, res) {
    if (!userId || !res || !res.wallet || res.wallet.credits == null) return;
    YoursAPI._bust('wallet_' + userId);
    YoursAPI.setCachedWalletCredits(userId, res.wallet.credits);
    try {
      window.dispatchEvent(new CustomEvent('yours:wallet-updated', {
        detail: { userId, credits: res.wallet.credits, tokensCharged: res.tokensCharged || 0 },
      }));
    } catch (e) {}
  }

  /** Classify a turn and generate the text/acknowledgement. Writes nothing. */
  static async aiRespond(payload) {
    const res = await this.request('/ai/respond', {
      method: 'POST',
      body: JSON.stringify(payload || {}),
    });
    if (payload && payload.userId) YoursAPI._syncWalletFromResponse(payload.userId, res);
    return res;
  }

  /** Generate an image; returns { dataUrl, mimeType, tokensCharged, wallet }. */
  static async aiGenerateImage(payload) {
    const res = await this.request('/ai/generate-image', {
      method: 'POST',
      body: JSON.stringify(payload || {}),
    });
    if (payload && payload.userId) YoursAPI._syncWalletFromResponse(payload.userId, res);
    return res;
  }

  /** Generate a short video; returns { dataUrl, mimeType, tokensCharged, wallet }. */
  static async aiGenerateVideo(payload) {
    const res = await this.request('/ai/generate-video', {
      method: 'POST',
      body: JSON.stringify(payload || {}),
    });
    if (payload && payload.userId) YoursAPI._syncWalletFromResponse(payload.userId, res);
    return res;
  }

  /** Generate a voice note; returns { audioBase64, mimeType, transcript, durationSeconds, tokensCharged, wallet }. */
  static async aiGenerateVoice(payload) {
    const res = await this.request('/ai/generate-voice', {
      method: 'POST',
      body: JSON.stringify(payload || {}),
    });
    if (payload && payload.userId) YoursAPI._syncWalletFromResponse(payload.userId, res);
    return res;
  }

  /** One-time legacy export from Supabase/R2 (chat + media references). */
  static async exportLegacyData(userId) {
    return this.request(`/ai/migrate/export?userId=${encodeURIComponent(userId)}`);
  }

  /** Download legacy media bytes through the backend (CORS-safe). */
  static async fetchLegacyMedia(url) {
    const res = await this._fetchWithFailover(
      '/ai/migrate/fetch-media?url=' + encodeURIComponent(url),
      {},
      { parseJson: false, includeJsonContentType: false }
    );
    return res.blob();
  }

  /** Purge the user's cloud chat/media/memories after a verified local import. */
  static async purgeLegacyData(userId) {
    return this.request('/ai/migrate/purge', {
      method: 'POST',
      body: JSON.stringify({ userId }),
    });
  }


  // --- CONVERSATIONS & MESSAGES ---
  static async getOrCreateConversation(userId, characterId) {
    return this.request('/conversations', {
      method: 'POST',
      body: JSON.stringify({ userId, characterId }),
    });
  }

  static getMessages(conversationId, userId) {
    const q = userId ? `?userId=${encodeURIComponent(userId)}` : '';
    return this._cached('messages_' + conversationId, 15 * 1000, function () {
      return YoursAPI.request(`/conversations/${conversationId}/messages${q}`);
    });
  }

  static async sendMessage(conversationId, userId, characterId, content, imageDataUrl) {
    const body = { userId, characterId, content };
    if (imageDataUrl) body.image = imageDataUrl;
    return this.request(`/conversations/${conversationId}/messages`, {
      method: 'POST',
      body: JSON.stringify(body),
    }).then(function (res) {
      // A new message was written, so the cached history is stale.
      YoursAPI._bust('messages_' + conversationId);
      return res;
    });
  }

  static async resetConversation(conversationId, userId) {
    return this.request(`/conversations/${conversationId}`, {
      method: 'DELETE',
      body: JSON.stringify({ userId }),
    }).then(function (res) {
      YoursAPI._bust('messages_' + conversationId);
      return res;
    });
  }

  // --- MEDIA ASSETS (Cloudflare R2) ---
  static async getUploadUrl(filename, mimeType) {
    return this.request('/media/upload-url', {
      method: 'POST',
      body: JSON.stringify({ filename, mimeType }),
    });
  }

  static async createMediaAsset(assetMetadata) {
    return this.request('/media/assets', {
      method: 'POST',
      body: JSON.stringify(assetMetadata),
    });
  }

  static async getMediaAsset(mediaId) {
    return this.request(`/media/${mediaId}`);
  }

  // --- WALLET & CREDITS ---
  static getCachedWalletCredits(userId) {
    try {
      const uid = userId || (YoursAPI.getCurrentUser() && YoursAPI.getCurrentUser().id);
      if (!uid) return null;
      const raw = localStorage.getItem('yours_wallet_credits_' + uid);
      if (raw == null || raw === '') return null;
      const n = Number(raw);
      return Number.isFinite(n) ? Math.floor(n) : null;
    } catch (e) {
      return null;
    }
  }

  static setCachedWalletCredits(userId, credits) {
    try {
      if (!userId || credits == null) return;
      const n = Number(credits);
      if (!Number.isFinite(n)) return;
      localStorage.setItem('yours_wallet_credits_' + userId, String(Math.floor(n)));
    } catch (e) {}
  }

  static getWallet(userId) {
    return this._cached('wallet_' + userId, 30 * 1000, function () {
      return YoursAPI.request(`/wallet?userId=${encodeURIComponent(userId)}`).then(function (res) {
        if (res && res.wallet && res.wallet.credits != null) {
          YoursAPI.setCachedWalletCredits(userId, res.wallet.credits);
        }
        return res;
      });
    });
  }

  /**
   * Deduct `amount` credits from the user's wallet (atomic ledger).
   * Bumps the cached wallet so the UI balance stays correct immediately.
   */
  static async spend(userId, amount, description) {
    return this.request('/wallet/spend', {
      method: 'POST',
      body: JSON.stringify({ userId, amount: Number(amount), description }),
    }).then(function (res) {
      YoursAPI._bust('wallet_' + userId);
      if (res && res.wallet && res.wallet.credits != null) {
        YoursAPI.setCachedWalletCredits(userId, res.wallet.credits);
      }
      return res;
    });
  }

  // --- GIFTS HISTORY ---
  // Gifts a user sent to a character (newest first). characterId optional.
  static async getGifts(userId, characterId) {
    let q = `/gifts?userId=${encodeURIComponent(userId)}`;
    if (characterId) q += `&characterId=${encodeURIComponent(characterId)}`;
    return this.request(q);
  }

  // Record a gift the user sent to a character.
  static async sendGift(userId, characterId, giftName, giftImage) {
    return this.request('/gifts', {
      method: 'POST',
      body: JSON.stringify({ userId, characterId, giftName, giftImage: giftImage || null }),
    });
  }

  // --- DAILY LOGIN REWARDS ---
  static async getDailyReward(userId) {
    return this.request(`/rewards/daily?userId=${encodeURIComponent(userId)}`);
  }

  static async claimDailyReward(userId, pro = false) {
    return this.request('/rewards/daily/claim', {
      method: 'POST',
      body: JSON.stringify({ userId, pro: !!pro }),
    }).then(function (res) {
      // The reward credits change the wallet balance.
      YoursAPI._bust('wallet_' + userId);
      if (res && res.wallet && res.wallet.credits != null) {
        YoursAPI.setCachedWalletCredits(userId, res.wallet.credits);
      }
      return res;
    });
  }

  // --- TELEMETRY / ANALYTICS ---
  static async trackEvent(eventName, payload = {}, userId = null) {
    return this.request('/analytics/events', {
      method: 'POST',
      body: JSON.stringify({ userId, eventName, payload }),
    });
  }

  // --- AI VOICE CALLS ---
  /** Begin a voice call. Returns { callId, call }. */
  static async startCall(userId, characterId, conversationId) {
    return this.request('/calls', {
      method: 'POST',
      body: JSON.stringify({ userId, characterId, conversationId: conversationId || null }),
    });
  }

  /**
   * Record the real call start once the live session is ready. The backend
   * stamps the authoritative time and bills from it, not from startCall().
   */
  static async markCallStarted(callId, userId, startedAt) {
    return this.request(`/calls/${encodeURIComponent(callId)}/start`, {
      method: 'POST',
      body: JSON.stringify({ userId, startedAt: startedAt || Date.now() }),
    });
  }

  /** Finish a call with metrics; backend drops a "Call ended (time)" bubble and settles tokens. */
  static async endCall(callId, userId, metrics) {
    const res = await this.request(`/calls/${encodeURIComponent(callId)}/end`, {
      method: 'POST',
      body: JSON.stringify({ userId, metrics: metrics || {} }),
    });
    YoursAPI._syncWalletFromResponse(userId, res);
    return res;
  }

  /** Save post-call feedback (rating, issues, comment) → Supabase + Telegram. */
  static async submitCallFeedback(callId, userId, { rating, issues, comment } = {}) {
    return this.request(`/calls/${encodeURIComponent(callId)}/feedback`, {
      method: 'POST',
      body: JSON.stringify({ userId, rating: rating || null, issues: issues || [], comment: comment || '' }),
    });
  }

  /** Return the ordered list of backend API base URLs (layer 1 -> 2 -> 3). */
  static getBackendLayers() {
    return resolveBackendLayers();
  }

  /** Build the ordered live-call WebSocket URLs from the backend layers. */
  static getCallWebSocketUrls() {
    return resolveBackendLayers().map(
      (base) => base.replace(/^http/, 'ws').replace(/\/api\/v1\/?$/, '') + '/api/v1/calls/live'
    );
  }

  /** Build the primary live-call WebSocket URL from the REST base (ws://host:PORT/api/v1/calls/live). */
  static getCallWebSocketUrl() {
    return YoursAPI.getCallWebSocketUrls()[0];
  }
}

window.YoursAPI = YoursAPI;
