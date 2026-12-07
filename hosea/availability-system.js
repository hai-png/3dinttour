/**
 * Availability System - Complete Rewrite
 * 
 * A clean, modular availability management system with proper separation of concerns.
 * 
 * Architecture:
 * - AvailabilitySystem: Main facade and public API
 * - StateManager: Centralized state management with immutable updates
 * - FirebaseAdapter: Firebase connection and data synchronization
 * - AuthAdapter: Authentication with Firebase Auth
 * - OfflineQueueManager: Queue management for offline operations
 * - UIManager: UI rendering and user interactions
 * - TourDataSync: Sync with external tour data systems
 * 
 * @version 2.0.0
 * @author Hosea Real Estate
 */

(function(global) {
  'use strict';

  // ============================================================================
  // UTILITIES
  // ============================================================================

  const VALID_STATUSES = new Set(['available', 'reserved', 'sold', 'unavailable']);

  const Utils = {
    /** Generate unique ID */
    uid() {
      return Date.now().toString(36) + Math.random().toString(36).slice(2, 11);
    },

    /** Brand-scoped localStorage key to prevent cross-brand collisions on same origin */
    storageKey(baseKey) {
      if (typeof global.FirebaseConfig !== 'undefined' && typeof global.FirebaseConfig.getStoragePrefix === 'function') {
        return global.FirebaseConfig.getStoragePrefix() + baseKey;
      }
      try {
        const parts = (global.location?.pathname || '').split('/').filter(Boolean);
        const last = parts[parts.length - 1];
        const slug = (last && last.includes('.') ? parts[parts.length - 2] : last || 'default')
          .toLowerCase()
          .replace(/[^a-z0-9_-]/g, '') || 'default';
        return `tour_${slug}_${baseKey}`;
      } catch (_) {
        return `tour_default_${baseKey}`;
      }
    },

    /** Project Firebase User or plain auth objects into a clone-safe plain object */
    serializeUser(user) {
      if (!user || typeof user !== 'object') return null;
      return {
        uid: user.uid || user.id || '',
        id: user.id || user.uid || '',
        email: user.email || '',
        name: user.name || user.displayName || '',
        displayName: user.displayName || user.name || '',
        role: user.role || 'viewer',
        isDemo: Boolean(user.isDemo),
        emailVerified: Boolean(user.emailVerified)
      };
    },

    /** Clamp status string to an allowlisted CSS-safe lowercase token */
    safeStatus(status) {
      const normalized = Utils.denormalizeStatus(status);
      return VALID_STATUSES.has(normalized) ? normalized : 'available';
    },

    /** Escape value for CSS attribute selector */
    escapeSelector(value) {
      const str = String(value == null ? '' : value);
      if (typeof CSS !== 'undefined' && typeof CSS.escape === 'function') {
        return CSS.escape(str);
      }
      return str.replace(/["\\]/g, '\\$&');
    },

    /** Deep clone object safely (falls back gracefully on non-cloneable host/class objects) */
    clone(obj) {
      if (obj === null || obj === undefined || typeof obj !== 'object') return obj;

      if (typeof structuredClone === 'function') {
        try {
          return structuredClone(obj);
        } catch (_) {
          // Fall through for non-cloneable objects containing methods (e.g. Firebase User)
        }
      }

      try {
        return JSON.parse(JSON.stringify(obj));
      } catch (_) {
        return Array.isArray(obj) ? obj.slice() : { ...obj };
      }
    },

    /** Debounce function */
    debounce(fn, delay) {
      let timer;
      return function(...args) {
        clearTimeout(timer);
        timer = setTimeout(() => fn.apply(this, args), delay);
      };
    },

    /** Safe date formatting */
    formatDate(timestamp) {
      if (!timestamp) return '';
      const date = new Date(timestamp);
      return date.toLocaleDateString() + ' ' + date.toLocaleTimeString();
    },

    /** Capitalize first letter */
    capitalize(str) {
      if (!str) return '';
      return str.charAt(0).toUpperCase() + str.slice(1).toLowerCase();
    },

    /** Normalize status to capitalized form */
    normalizeStatus(status) {
      if (!status) return 'Available';
      const lower = String(status).toLowerCase();
      const map = {
        'available': 'Available',
        'reserved': 'Reserved',
        'sold': 'Sold',
        'unavailable': 'Unavailable'
      };
      return map[lower] || Utils.capitalize(status);
    },

    /** Denormalize status to lowercase for storage */
    denormalizeStatus(status) {
      if (!status) return 'available';
      return String(status).toLowerCase();
    },

    /** Debug logger (enable via window.__DEBUG_AVAILABILITY__ = true) */
    log(...args) {
      if (global.__DEBUG_AVAILABILITY__) {
        console.log('[Availability]', ...args);
      }
    },

    /** Error logger */
    error(...args) {
      console.error('[Availability]', ...args);
    },

    /**
     * Sanitize HTML to prevent XSS attacks
     * Pure string escaping (fast and safe in both browser & Node environments)
     */
    escapeHtml(str) {
      if (str === null || str === undefined) return '';
      return String(str)
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;')
        .replace(/'/g, '&#x27;');
    },

    /**
     * Sanitize string for safe HTML insertion
     * Alias for escapeHtml for better readability
     */
    sanitize(str) {
      return Utils.escapeHtml(str);
    },

    /**
     * Create safe HTML attribute value
     * Ensures values are properly escaped for use in HTML attributes
     */
    escapeAttr(value) {
      if (value === null || value === undefined) return '';
      return String(value)
        .replace(/&/g, '&amp;')
        .replace(/"/g, '&quot;')
        .replace(/'/g, '&#x27;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;');
    }
  };

  // ============================================================================
  // STATE MANAGER
  // ============================================================================

  class StateManager {
    constructor() {
      this.state = {
        availability: {},      // Unit availability data
        tourUnits: [],         // Tour data units (external sync)
        currentUser: null,     // Authenticated user (clone-safe plain projection)
        isConnected: false,    // Firebase connection status
        isOnline: typeof navigator !== 'undefined' ? navigator.onLine : true,
        isLoading: false,      // Loading state
        pendingChanges: {},    // Unsaved changes
        offlineQueue: [],      // Queued operations
        lastSyncTime: null     // Last successful sync
      };
      this.listeners = new Map();
      this._uid = Utils.uid();
    }

    /**
     * Subscribe to state changes
     * @param {string} key - State key to watch
     * @param {function} callback - Handler function
     * @returns {function} Unsubscribe function
     */
    subscribe(key, callback) {
      if (!this.listeners.has(key)) {
        this.listeners.set(key, new Set());
      }
      this.listeners.get(key).add(callback);
      return () => this.listeners.get(key).delete(callback);
    }

    /**
     * Notify listeners of state change
     * @private
     */
    _notify(key, value, prevState) {
      // Notify specific key listeners
      if (this.listeners.has(key)) {
        this.listeners.get(key).forEach(cb => {
          try {
            cb(value, prevState);
          } catch (err) {
            Utils.error('StateManager:listener', err);
          }
        });
      }
      // Also notify global state change listeners (only if key is not 'state' to avoid infinite loop)
      if (key !== 'state' && this.listeners.has('state')) {
        this.listeners.get('state').forEach(cb => {
          try {
            cb(this.state, prevState);
          } catch (err) {
            Utils.error('StateManager:listener', err);
          }
        });
      }
    }

    /**
     * Update state immutably
     * @param {string} key - State key
     * @param {any} value - New value
     */
    set(key, value) {
      const prev = this.state[key];
      const next = key === 'currentUser' ? Utils.serializeUser(value) : Utils.clone(value);
      this.state[key] = next;
      this._notify(key, next, prev);
    }

    /**
     * Get state or nested value
     * @param {string} key - State key or dot-notation path
     * @returns {any} State value
     */
    get(key) {
      if (key.includes('.')) {
        return key.split('.').reduce((obj, k) => obj?.[k], this.state);
      }
      return Utils.clone(this.state[key]);
    }

    /**
     * Get entire state
     * @returns {object} Current state
     */
    getState() {
      return Utils.clone(this.state);
    }

    /**
     * Merge availability data
     * @param {object} data - Availability data to merge
     */
    mergeAvailability(data) {
      const prev = this.state.availability;
      // Use shallow copy instead of deep clone for better performance
      const next = { ...prev, ...data };
      this.state.availability = next;
      this._notify('availability', next, prev);
    }

    /**
     * Update single unit availability
     * @param {string} unitKey - Unit identifier
     * @param {object} data - Unit data
     */
    updateUnit(unitKey, data) {
      const prevUnit = this.state.availability[unitKey];
      const next = { ...prevUnit, ...data };
      this.state.availability = { ...this.state.availability, [unitKey]: next };
      this._notify('availability', this.state.availability, prevUnit);
      this._notify(`availability.${unitKey}`, next, prevUnit);
    }

    /**
     * Batch update multiple units with a single availability notification
     * @param {object} updates - Map of unitKey -> partial data
     */
    updateUnitsBatch(updates) {
      if (!updates || typeof updates !== 'object') return;
      const prev = this.state.availability;
      const next = { ...prev };
      for (const [key, data] of Object.entries(updates)) {
        next[key] = { ...prev[key], ...data };
      }
      this.state.availability = next;
      this._notify('availability', next, prev);
    }

    /**
     * Clear all state
     */
    clear() {
      const prev = Utils.clone(this.state);
      this.state = {
        availability: {},
        tourUnits: [],
        currentUser: null,
        isConnected: false,
        isOnline: typeof navigator !== 'undefined' ? navigator.onLine : true,
        isLoading: false,
        pendingChanges: {},
        offlineQueue: [],
        lastSyncTime: null
      };
      this._notify('state', this.state, prev);
    }
  }

  // ============================================================================
  // FIREBASE ADAPTER
  // ============================================================================

  class FirebaseAdapter {
    constructor(state) {
      this.state = state;
      // Use centralized Firebase config if available, otherwise fallback to hardcoded config
      this.config = typeof FirebaseConfig !== 'undefined' 
        ? FirebaseConfig.firebase 
        : {
            apiKey: "AIzaSyCtjYMbznVZ1-x2Yqu5wQ_zz9PU92UYxRE",
            authDomain: "availability-fe35f.firebaseapp.com",
            projectId: "availability-fe35f",
            storageBucket: "availability-fe35f.firebasestorage.app",
            messagingSenderId: "1031392756810",
            appId: "1:1031392756810:web:7c3dfdf4e40307589992b3",
            measurementId: "G-5QSYX7XDM2",
            databaseURL: "https://availability-fe35f-default-rtdb.firebaseio.com/"
          };
      this.app = null;
      this.db = null;
      this.auth = null;
      this.listeners = [];
      this._syncActive = false;
    }

    /**
     * Resolve Firebase availability DB path (supports optional per-brand namespacing)
     * @private
     */
    _availabilityPath() {
      if (typeof global.FirebaseConfig !== 'undefined' && typeof global.FirebaseConfig.getAvailabilityPath === 'function') {
        return global.FirebaseConfig.getAvailabilityPath().replace(/^\/+/, '');
      }
      return 'availability';
    }

    /**
     * Initialize Firebase
     * @returns {Promise<boolean>} Success status
     */
    async init() {
      try {
        await this._loadSDK();

        // Guard against duplicate default app initialization
        if (firebase.apps && firebase.apps.length > 0) {
          this.app = firebase.app();
        } else {
          this.app = firebase.initializeApp(this.config);
        }
        this.db = firebase.database();
        this.auth = firebase.auth();

        Utils.log('FirebaseAdapter', 'Initialized successfully');
        return true;
      } catch (err) {
        Utils.error('FirebaseAdapter', 'Initialization failed:', err);
        return false;
      }
    }

    /**
     * Load Firebase SDK from CDN
     * @private
     */
    async _loadSDK() {
      if (typeof firebase !== 'undefined') {
        return;
      }

      const sdkVersion = (typeof global.FirebaseConfig !== 'undefined' && global.FirebaseConfig.sdkVersion)
        ? global.FirebaseConfig.sdkVersion
        : '9.22.0';

      const loadScript = (src) => new Promise((resolve, reject) => {
        const script = document.createElement('script');
        script.src = src;
        script.async = true;
        script.onload = resolve;
        script.onerror = reject;
        document.head.appendChild(script);
      });

      await loadScript(`https://www.gstatic.com/firebasejs/${sdkVersion}/firebase-app-compat.js`);
      await loadScript(`https://www.gstatic.com/firebasejs/${sdkVersion}/firebase-database-compat.js`);
      await loadScript(`https://www.gstatic.com/firebasejs/${sdkVersion}/firebase-auth-compat.js`);
    }

    /**
     * Setup connection and auth listeners
     */
    setupListeners() {
      // Network status
      window.addEventListener('online', () => this._onOnline());
      window.addEventListener('offline', () => this._onOffline());

      // Firebase connection status
      if (this.db) {
        const connectedRef = this.db.ref('.info/connected');
        connectedRef.on('value', (snap) => {
          const connected = snap.val() === true;
          this.state.set('isConnected', connected);
          Utils.log('FirebaseAdapter', 'Connection:', connected ? 'connected' : 'disconnected');

          if (connected && this.state.get('isOnline')) {
            this._emit('connected');
            this.stopSync();
            this.startSync();
            // Drain any writes queued while Firebase socket was disconnected
            this.processQueue();
          } else {
            this._emit('disconnected');
            this.stopSync();
          }
        });
      }

      // Auth state (fetch role from /users/<uid>/role when signed in)
      if (this.auth) {
        this.auth.onAuthStateChanged(async (user) => {
          if (user) {
            const safeUser = Utils.serializeUser(user);
            if (this.db && safeUser.uid) {
              try {
                const roleSnap = await this.db.ref(`users/${safeUser.uid}/role`).once('value');
                if (roleSnap.exists() && typeof roleSnap.val() === 'string') {
                  safeUser.role = roleSnap.val();
                }
              } catch (_) {
                // Keep default viewer role if user doc isn't readable yet
              }
            }
            this.state.set('currentUser', safeUser);
            Utils.log('FirebaseAdapter', 'Auth:', safeUser.email, 'role:', safeUser.role);
            this._emit('auth:login', safeUser);
            if (!this._syncActive) {
              this.startSync();
            }
          } else {
            this.state.set('currentUser', null);
            Utils.log('FirebaseAdapter', 'Auth: logged out');
            this._emit('auth:logout');
          }
        });
      }
    }

    /**
     * Start realtime sync for availability data
     */
    startSync() {
      if (!this.db || this._syncActive || !this.state.get('isConnected')) {
        Utils.log('FirebaseAdapter', 'StartSync skipped - db:', !!this.db, 'active:', this._syncActive, 'connected:', this.state.get('isConnected'));
        return;
      }

      this._syncActive = true;
      const dbPath = this._availabilityPath();
      const ref = this.db.ref(dbPath);
      const cacheKey = Utils.storageKey('availability_cache');
      let isFirstSnapshot = true;

      // Single continuous 'value' listener delivers the initial snapshot immediately
      ref.on('value', (snapshot) => {
        const data = snapshot.val() || {};
        this.state.mergeAvailability(data);
        this.state.set('lastSyncTime', Date.now());
        try {
          if (data && Object.keys(data).length > 0) {
            localStorage.setItem(cacheKey, JSON.stringify(data));
          }
        } catch (e) {
          Utils.error('FirebaseAdapter', 'Failed to cache update:', e);
        }
        if (isFirstSnapshot) {
          isFirstSnapshot = false;
          this._emit('sync:initial', data);
        } else {
          this._emit('sync:update', data);
        }
      }, (err) => {
        Utils.error('FirebaseAdapter', 'Sync listener error:', err);
      });

      ref.on('child_changed', (snapshot) => {
        this._emit('sync:childChanged', {
          key: snapshot.key,
          data: snapshot.val()
        });
      });

      ref.on('child_added', (snapshot) => {
        this._emit('sync:childAdded', {
          key: snapshot.key,
          data: snapshot.val()
        });
      });

      Utils.log('FirebaseAdapter', 'Realtime sync active on', dbPath);
    }

    /**
     * Stop realtime sync
     */
    stopSync() {
      if (!this.db) return;

      Utils.log('FirebaseAdapter', 'Stopping sync');
      this.db.ref(this._availabilityPath()).off();
      this._syncActive = false;
    }

    /**
     * Check if a Firebase error is an auth/permission denial (must NOT be queued)
     * @private
     */
    _isPermissionError(err) {
      const code = String(err?.code || '').toUpperCase();
      const msg = String(err?.message || '').toUpperCase();
      return code.includes('PERMISSION_DENIED') ||
        code.includes('UNAUTHENTICATED') ||
        msg.includes('PERMISSION_DENIED');
    }

    /**
     * Update unit availability
     * @param {string} unitKey - Unit identifier
     * @param {object} data - Update data
     * @returns {Promise<object>} Result with success/queued status
     */
    async update(unitKey, data) {
      const update = {
        ...data,
        updatedAt: (typeof firebase !== 'undefined' && firebase.database?.ServerValue?.TIMESTAMP) || Date.now()
      };

      const dbPath = `${this._availabilityPath()}/${unitKey}`;

      // Try immediate update if online and connected
      if (this.db && this.state.get('isOnline') && this.state.get('isConnected')) {
        try {
          await this.db.ref(dbPath).update(update);
          Utils.log('FirebaseAdapter', 'Updated:', unitKey);
          return { success: true, queued: false };
        } catch (err) {
          if (this._isPermissionError(err)) {
            Utils.error('FirebaseAdapter', 'Permission denied updating', unitKey, err);
            return { success: false, queued: false, error: 'Permission denied. Please sign in with an authorized account.' };
          }
          Utils.error('FirebaseAdapter', 'Update failed, queuing:', err);
          return this._queueUpdate(unitKey, update);
        }
      }

      // Queue for offline sync only when genuinely offline/disconnected
      return this._queueUpdate(unitKey, update);
    }

    /**
     * Queue update for offline sync
     * @private
     */
    _queueUpdate(unitKey, data) {
      const queueItem = {
        id: Utils.uid(),
        unitKey,
        data,
        timestamp: Date.now()
      };

      const queue = [...this.state.get('offlineQueue'), queueItem];
      this.state.set('offlineQueue', queue);
      this._saveQueue(queue);

      this._emit('queue:added', queueItem);
      Utils.log('FirebaseAdapter', 'Queued:', unitKey);

      return { success: false, queued: true, item: queueItem };
    }

    /**
     * Process offline queue
     */
    async processQueue() {
      const queue = this.state.get('offlineQueue');
      if (!Array.isArray(queue) || queue.length === 0 || !this.db) return;
      if (!this.state.get('isOnline') || !this.state.get('isConnected')) return;

      Utils.log('FirebaseAdapter', 'Processing queue:', queue.length, 'items');

      const basePath = this._availabilityPath();
      const failed = [];

      for (const item of queue) {
        try {
          await this.db.ref(`${basePath}/${item.unitKey}`).update(item.data);
          this._emit('queue:synced', item);
          Utils.log('FirebaseAdapter', 'Synced:', item.unitKey);
        } catch (err) {
          if (this._isPermissionError(err)) {
            Utils.error('FirebaseAdapter', 'Dropping unauthorized queued update:', item.unitKey);
            continue;
          }
          failed.push(item);
          Utils.error('FirebaseAdapter', 'Sync failed:', item.unitKey, err);
        }
      }

      this.state.set('offlineQueue', failed);
      this._saveQueue(failed);
    }

    /**
     * Save queue to brand-scoped localStorage
     * @private
     */
    _saveQueue(queue) {
      try {
        localStorage.setItem(Utils.storageKey('availability_offline_queue'), JSON.stringify(queue));
      } catch (err) {
        Utils.error('FirebaseAdapter', 'Failed to save queue:', err);
      }
    }

    /**
     * Load queue from brand-scoped localStorage
     */
    loadQueue() {
      try {
        const saved = localStorage.getItem(Utils.storageKey('availability_offline_queue'));
        if (saved) {
          const queue = JSON.parse(saved);
          if (Array.isArray(queue)) {
            this.state.set('offlineQueue', queue);
          }
        }
      } catch (err) {
        Utils.error('FirebaseAdapter', 'Failed to load queue:', err);
      }
    }

    /**
     * Sign in
     * @param {string} email
     * @param {string} password
     * @returns {Promise<object>} Result
     */
    async signIn(email, password) {
      if (!this.auth) {
        return { success: false, error: 'Auth not initialized' };
      }

      try {
        const result = await this.auth.signInWithEmailAndPassword(email, password);
        Utils.log('FirebaseAdapter', 'Signed in:', result.user.email);
        return { success: true, user: result.user };
      } catch (err) {
        const message = this._getAuthErrorMessage(err.code);
        Utils.error('FirebaseAdapter', 'Sign in failed:', message);
        return { success: false, error: message };
      }
    }

    /**
     * Sign out
     */
    async signOut() {
      if (!this.auth) return { success: true };
      
      try {
        await this.auth.signOut();
        Utils.log('FirebaseAdapter', 'Signed out');
        return { success: true };
      } catch (err) {
        Utils.error('FirebaseAdapter', 'Sign out failed:', err);
        return { success: false, error: err.message };
      }
    }

    /**
     * Get current user
     */
    getCurrentUser() {
      return this.auth?.currentUser || null;
    }

    /**
     * Check if authenticated
     */
    isAuthenticated() {
      return !!this.auth?.currentUser;
    }

    /**
     * Handle online event
     * @private
     */
    _onOnline() {
      this.state.set('isOnline', true);
      this._emit('online');
      
      // Process offline queue first
      this.processQueue();
      
      // Refresh availability data from Firebase after reconnecting
      // This ensures we have the latest data from other devices/users
      if (this.db && this.state.get('isConnected')) {
        Utils.log('FirebaseAdapter', 'Refreshing availability data from Firebase...');
        this.db.ref(this._availabilityPath()).once('value')
          .then((snapshot) => {
            const data = snapshot.val() || {};
            if (data && Object.keys(data).length > 0) {
              this.state.mergeAvailability(data);
              this.state.set('lastSyncTime', Date.now());
              try {
                localStorage.setItem(Utils.storageKey('availability_cache'), JSON.stringify(data));
              } catch (e) {
                Utils.error('FirebaseAdapter', 'Failed to refresh cache:', e);
              }
              this._emit('sync:update', data);
              Utils.log('FirebaseAdapter', '✅ Refreshed', Object.keys(data).length, 'units from Firebase');
            }
          })
          .catch((err) => {
            Utils.error('FirebaseAdapter', 'Failed to refresh data:', err);
          });
      }
    }

    /**
     * Handle offline event
     * @private
     */
    _onOffline() {
      this.state.set('isOnline', false);
      this._emit('offline');
    }

    /**
     * Get auth error message
     * @private
     */
    _getAuthErrorMessage(code) {
      const messages = {
        'auth/invalid-email': 'Invalid email address',
        'auth/user-disabled': 'Account disabled',
        'auth/user-not-found': 'No account found',
        'auth/wrong-password': 'Incorrect password',
        'auth/invalid-credential': 'Invalid email or password',
        'auth/too-many-requests': 'Too many attempts. Try again later',
        'auth/network-request-failed': 'Network error',
        'auth/operation-not-allowed': 'Sign-in not enabled'
      };
      return messages[code] || 'Authentication failed';
    }

    /**
     * Subscribe to Firebase events
     * @param {function} callback
     * @returns {function} Unsubscribe
     */
    onEvent(callback) {
      this.listeners.push(callback);
      return () => {
        this.listeners = this.listeners.filter(l => l !== callback);
      };
    }

    /**
     * Emit event to listeners
     * @private
     */
    _emit(event, data) {
      this.listeners.forEach(cb => {
        try {
          cb(event, data);
        } catch (err) {
          Utils.error('FirebaseAdapter:listener', err);
        }
      });
    }
  }

  // ============================================================================
  // AUTH ADAPTER (Fallback for non-Firebase auth)
  // ============================================================================

  class AuthAdapter {
    constructor(state) {
      this.state = state;
      this.config = {
        get tokenKey() { return Utils.storageKey('auth_token'); },
        get userKey() { return Utils.storageKey('auth_user'); },
        get expiryKey() { return Utils.storageKey('auth_expiry'); }
      };
      this.listeners = [];
    }

    /**
     * Initialize auth adapter
     */
    init() {
      this._restoreSession();
      this._setupNetworkListener();
      return this;
    }

    /**
     * Restore session from storage
     * @private
     */
    _restoreSession() {
      try {
        const storage = localStorage;
        const user = storage.getItem(this.config.userKey);
        const expiry = storage.getItem(this.config.expiryKey);

        if (user && expiry) {
          const expiryTime = parseInt(expiry, 10);
          if (Date.now() < expiryTime) {
            const userData = JSON.parse(user);
            this.state.set('currentUser', userData);
            Utils.log('AuthAdapter', 'Session restored');
            this._emit('restored', userData);
            return;
          }
        }
        this._clearSession();
      } catch (err) {
        Utils.error('AuthAdapter', 'Failed to restore session:', err);
        this._clearSession();
      }
    }

    /**
     * Login with configured demo credentials (only when Firebase Auth is unavailable
     * AND brand config explicitly defines demo users with non-empty passwords).
     * @param {string} email
     * @param {string} password
     * @returns {Promise<object>} Result
     */
    async login(email, password) {
      const normalizedEmail = String(email || '').trim().toLowerCase();
      const rawPassword = String(password || '');

      if (!normalizedEmail || !rawPassword) {
        return {
          success: false,
          error: 'Email and password are required.'
        };
      }

      Utils.log('AuthAdapter', 'Demo login attempt:', normalizedEmail);

      const brandAuth = (typeof global !== 'undefined' && global.BRAND && global.BRAND.auth) || {};
      const demoUsersRaw = brandAuth.demoUsers || {};
      const demoUsers = {};
      for (const [keyEmail, info] of Object.entries(demoUsersRaw)) {
        if (!info || typeof info !== 'object') continue;
        // Require explicit password for demo accounts; never authenticate passwordless accounts
        if (typeof info.password !== 'string' || info.password.length === 0) continue;
        demoUsers[keyEmail.toLowerCase()] = {
          id: info.id || keyEmail,
          uid: info.id || keyEmail,
          email: keyEmail.toLowerCase(),
          name: info.name || 'User',
          role: info.role || 'viewer',
          isDemo: true,
          _password: info.password
        };
      }

      if (Object.keys(demoUsers).length === 0) {
        return {
          success: false,
          error: 'Demo sign-in is disabled. Please connect to sign in with Firebase Auth.'
        };
      }

      const candidate = demoUsers[normalizedEmail];
      if (!candidate || candidate._password !== rawPassword) {
        return {
          success: false,
          error: 'Invalid email or password.'
        };
      }

      const user = Utils.serializeUser(candidate);
      const token = 'demo_session_' + Utils.uid();
      const expiry = Date.now() + (24 * 60 * 60 * 1000); // 24 hours

      this._storeSession(user, token, expiry);
      this._emit('login', user);

      Utils.log('AuthAdapter', 'Demo login successful');
      return { success: true, user };
    }

    /**
     * Check whether the currently authenticated user holds one of the required roles.
     * @param {string|string[]} roles
     * @returns {boolean}
     */
    hasRole(roles) {
      const user = this.state.get('currentUser');
      if (!user || !user.role) return false;
      const allowed = Array.isArray(roles) ? roles : [roles];
      return allowed.map((r) => String(r).toLowerCase()).includes(String(user.role).toLowerCase());
    }

    /**
     * Store session
     * @private
     */
    _storeSession(user, token, expiry) {
      try {
        localStorage.setItem(this.config.tokenKey, token);
        localStorage.setItem(this.config.userKey, JSON.stringify(user));
        localStorage.setItem(this.config.expiryKey, expiry.toString());
        this.state.set('currentUser', user);
      } catch (err) {
        Utils.error('AuthAdapter', 'Failed to store session:', err);
        throw err;
      }
    }

    /**
     * Clear session
     * @private
     */
    _clearSession() {
      try {
        localStorage.removeItem(this.config.tokenKey);
        localStorage.removeItem(this.config.userKey);
        localStorage.removeItem(this.config.expiryKey);
        this.state.set('currentUser', null);
      } catch (err) {
        Utils.error('AuthAdapter', 'Failed to clear session:', err);
      }
    }

    /**
     * Logout
     */
    logout() {
      Utils.log('AuthAdapter', 'Logging out');
      this._clearSession();
      this._emit('logout');
    }

    /**
     * Setup network listener
     * @private
     */
    _setupNetworkListener() {
      window.addEventListener('online', () => this._emit('online'));
      window.addEventListener('offline', () => this._emit('offline'));
    }

    /**
     * Subscribe to auth events
     * @param {function} callback
     */
    onChange(callback) {
      this.listeners.push(callback);
      // Call immediately with current state
      callback(this.state.get('currentUser'));
      return () => {
        this.listeners = this.listeners.filter(l => l !== callback);
      };
    }

    /**
     * Emit event
     * @private
     */
    _emit(event, data) {
      this.listeners.forEach(cb => {
        try {
          cb(event, data);
        } catch (err) {
          Utils.error('AuthAdapter:listener', err);
        }
      });
    }
  }

  // ============================================================================
  // TOUR DATA SYNC
  // ============================================================================

  class TourDataSync {
    constructor(state) {
      this.state = state;
      this.isReady = false;
      this.syncQueue = [];
    }

    /**
     * Mark tour data as ready
     */
    markReady() {
      Utils.log('TourDataSync', 'Tour data ready, isReady = true');
      this.isReady = true;

      // Check if TD and Srch are available
      const TD = global.TD || window.TD;
      const Srch = global.Srch || window.Srch;

      if (TD && TD.units && TD.units.length > 0 && Srch) {
        Utils.log('TourDataSync', 'TD and Srch available, triggering sync immediately');
        this.syncQueue = [];
        this.sync();
      } else {
        this.syncQueue.push(true);
        let attempts = 0;
        const maxAttempts = 25;
        const retry = () => {
          if (this.syncQueue.length === 0) return;
          const curTD = global.TD || (typeof window !== 'undefined' ? window.TD : null);
          const curSrch = global.Srch || (typeof window !== 'undefined' ? window.Srch : null);
          if (curTD && curTD.units && curTD.units.length > 0 && curSrch) {
            this.syncQueue = [];
            this.sync();
          } else if (++attempts < maxAttempts) {
            setTimeout(retry, 150);
          } else {
            this.syncQueue = [];
          }
        };
        setTimeout(retry, 100);
      }
    }

    /**
     * Sync availability with tour data
     */
    sync() {
      const TD = global.TD || window.TD;
      if (!TD || !TD.units) {
        if (!this.isReady) {
          Utils.log('TourDataSync', 'Not ready, queueing sync');
          this.syncQueue.push(true);
        } else {
          Utils.log('TourDataSync', 'TD.units not available yet');
        }
        return;
      }

      // Check for Srch availability
      const Srch = global.Srch || window.Srch;
      if (!Srch) {
        Utils.log('TourDataSync', 'Srch not available yet, queuing sync');
        this.syncQueue.push(true);
        return;
      }

      const availability = this.state.get('availability');
      let updatedCount = 0;
      let syncedCount = 0;
      let defaultCount = 0;
      let unchangedCount = 0;

      Utils.log('TourDataSync', 'Starting sync - TD.units.length:', TD.units.length, 'availability keys:', Object.keys(availability).length);

      TD.units.forEach(unit => {
        const availData = availability[unit.id] || availability[unit.unitNumber];
        const oldStatus = unit.status;
        
        if (availData?.status) {
          const normalizedStatus = Utils.normalizeStatus(availData.status);
          if (unit.status !== normalizedStatus) {
            Utils.log('TourDataSync', 'Updating unit', unit.id, '(' + unit.unitNumber + ')', 'status:', unit.status, '→', normalizedStatus);
            updatedCount++;
          } else {
            unchangedCount++;
          }
          unit.status = normalizedStatus;
          if (typeof availData.notes === 'string') {
            unit.notes = availData.notes;
          }
          syncedCount++;
        } else {
          if (typeof availData?.notes === 'string') {
            unit.notes = availData.notes;
          }
          // Ensure unit has a default status if not set
          if (!unit.status) {
            unit.status = 'Available';
            defaultCount++;
          }
        }
      });

      Utils.log('TourDataSync', '✅ Sync complete:', updatedCount, 'updated,', unchangedCount, 'unchanged,', syncedCount, 'total synced,', defaultCount, 'set to default');
      Utils.log('TourDataSync', 'Sample units after sync:', TD.units.slice(0, 3).map(u => u.id + ':' + u.status).join(', '));

      // Refresh search UI - call sync to ensure highlights are updated
      if (typeof Srch.sync === 'function') {
        Utils.log('TourDataSync', 'Calling Srch.sync() to refresh search results');
        // Use requestAnimationFrame to ensure DOM is ready
        requestAnimationFrame(() => {
          try {
            Srch.sync();
            Utils.log('TourDataSync', 'Srch.sync() completed successfully');
          } catch (err) {
            Utils.error('TourDataSync', 'Srch.sync() failed:', err);
          }
        });
      } else if (typeof Srch.render === 'function') {
        Utils.log('TourDataSync', 'Calling Srch.render() to refresh search results');
        requestAnimationFrame(() => {
          try {
            Srch.render(TD.units);
          } catch (err) {
            Utils.error('TourDataSync', 'Srch.render() failed:', err);
          }
        });
      } else {
        Utils.log('TourDataSync', 'Srch found but no sync/render method available');
      }

      this._emit('synced', { count: updatedCount, total: syncedCount, defaults: defaultCount });
    }

    /**
     * Subscribe to sync events
     */
    onSync(callback) {
      if (!this._listeners) this._listeners = [];
      this._listeners.push(callback);
      return () => {
        this._listeners = this._listeners.filter(l => l !== callback);
      };
    }

    /**
     * Emit sync event
     * @private
     */
    _emit(event, data) {
      if (this._listeners) {
        this._listeners.forEach(cb => cb(event, data));
      }
    }
  }

  // ============================================================================
  // UI MANAGER
  // ============================================================================

  class UIManager {
    constructor(system) {
      this.system = system;
      this.elements = {};
    }

    /**
     * Initialize UI manager
     */
    init() {
      this._cacheElements();
      this._setupEventListeners();
      this._setupSubscriptions();
      Utils.log('UIManager', 'Initialized');
    }

    /**
     * Cache DOM elements
     * @private
     */
    _cacheElements() {
      this.elements = {
        loginBtn: document.getElementById('login-btn'),
        logoutBtn: document.getElementById('logout-btn'),
        adminBtn: document.getElementById('admin-btn'),
        userInfo: document.getElementById('user-info'),
        authModal: document.getElementById('auth-modal'),
        authForm: document.getElementById('auth-form'),
        authEmail: document.getElementById('auth-email'),
        authPassword: document.getElementById('auth-password'),
        authError: document.getElementById('auth-error'),
        authSubmit: document.getElementById('auth-submit'),
        adminPanel: document.getElementById('availability-admin-panel'),
        unitsList: document.getElementById('availability-units-list'),
        saveAllBtn: document.getElementById('am-save-all-btn'),
        connectionStatus: document.getElementById('connection-status')
      };
    }

    /**
     * Setup event listeners
     * @private
     */
    _setupEventListeners() {
      const { authForm } = this.elements;

      if (authForm && !authForm.dataset.amBound) {
        authForm.dataset.amBound = '1';
        authForm.removeAttribute('onsubmit');
        authForm.addEventListener('submit', (e) => {
          this.system.handleLogin(e);
        });
      }

      // Close modal on outside click
      if (this.elements.authModal) {
        this.elements.authModal.addEventListener('click', (e) => {
          if (e.target === this.elements.authModal) {
            this.hideLoginModal();
          }
        });
      }
    }

    /**
     * Setup state subscriptions
     * @private
     */
    _setupSubscriptions() {
      const state = this.system.state;

      // Auth state
      state.subscribe('currentUser', (user) => {
        this._updateAuthUI(user);
        if (user) {
          this.renderUnitsList();
        }
      });

      // Availability data - only update admin panel UI
      // (Tour data sync is handled by AvailabilitySystem._setupAutoSync)
      state.subscribe('availability', (data) => {
        Utils.log('UIManager', 'Availability data changed, re-rendering units list...');
        this.renderUnitsList();
      });

      // Pending changes
      state.subscribe('pendingChanges', (changes) => {
        this._updateSaveAllButton(Object.keys(changes).length);
      });

      // Connection status
      state.subscribe('isConnected', (connected) => {
        this._updateConnectionStatus(connected);
      });

      // Offline sync queue badge
      state.subscribe('offlineQueue', (queue) => {
        this._updateQueueCount(Array.isArray(queue) ? queue.length : 0);
      });

      // Online status
      state.subscribe('isOnline', (online) => {
        this._updateConnectionStatus(online && state.get('isConnected'));
        if (!online) {
          this.showToast('Offline - changes will sync when online', 'info');
        }
      });

      // Set initial indicator states
      this._updateConnectionStatus(state.get('isOnline') && state.get('isConnected'));
      this._updateQueueCount((state.get('offlineQueue') || []).length);
    }

    /**
     * Update auth UI
     * @private
     */
    _updateAuthUI(user) {
      const { loginBtn, logoutBtn, adminBtn, userInfo } = this.elements;
      const loginHdrBtn = document.getElementById('login-hdr-btn');

      // Show login button in header when not logged in
      if (loginHdrBtn) {
        loginHdrBtn.style.display = user ? 'none' : 'flex';
      }

      // Legacy buttons (if they exist)
      if (loginBtn) loginBtn.style.display = user ? 'none' : 'flex';
      if (logoutBtn) logoutBtn.style.display = user ? 'flex' : 'none';
      if (adminBtn) adminBtn.style.display = user ? 'flex' : 'none';

      // Update auth section in availability panel
      this._renderAuthSection(user);

      if (userInfo) {
        if (user) {
          userInfo.style.display = 'flex';
          const initial = user.email?.[0]?.toUpperCase() || '👤';
          const safeEmail = Utils.escapeHtml(user.email || 'User');
          userInfo.innerHTML = `
            <span class="ui-avatar">${initial}</span>
            <span class="ui-name">${safeEmail}</span>
          `;
        } else {
          userInfo.style.display = 'none';
        }
      }
    }

    /**
     * Render auth section in availability panel
     * @private
     */
    _renderAuthSection(user) {
      const authSection = document.getElementById('am-auth-section');
      if (!authSection) return;

      if (user) {
        const safeInitial = Utils.escapeHtml(user.email?.[0]?.toUpperCase() || '👤');
        const safeEmail = Utils.escapeHtml(user.email || 'User');
        authSection.innerHTML = `
          <div style="display:flex;align-items:center;justify-content:space-between;gap:8px">
            <div style="display:flex;align-items:center;gap:6px;flex:1;min-width:0">
              <span class="ui-avatar" style="width:24px;height:24px;font-size:12px;flex-shrink:0">${safeInitial}</span>
              <span class="am-auth-email" style="flex:1;min-width:0">${safeEmail}</span>
            </div>
            <button type="button" class="am-btn am-btn-secondary" id="am-inline-logout-btn" style="padding:4px 8px;font-size:9px;flex-shrink:0">🚪 Logout</button>
          </div>
        `;
        authSection.querySelector('#am-inline-logout-btn')?.addEventListener('click', () => {
          this.system.logout();
        });
      } else {
        authSection.innerHTML = `
          <form id="am-login-form" style="display:flex;flex-direction:column;gap:6px">
            <input type="email" id="am-login-email" class="am-input" placeholder="Email" autocomplete="username" style="padding:6px 8px;font-size:10px" required>
            <input type="password" id="am-login-password" class="am-input" placeholder="Password" autocomplete="current-password" style="padding:6px 8px;font-size:10px" required>
            <div id="am-inline-auth-error" style="display:none;font-size:9px;color:var(--err)"></div>
            <div style="display:flex;gap:6px">
              <button type="submit" class="am-btn am-btn-primary" style="flex:1;padding:6px 10px;font-size:9.5px">🔐 Login</button>
              <button type="button" class="am-btn am-btn-secondary" id="am-inline-close-btn" style="padding:6px 10px;font-size:9.5px">✕</button>
            </div>
          </form>
          <div style="font-size:8.5px;color:var(--t3);text-align:center;margin-top:4px" id="admin-panel-hint"></div>
        `;
        authSection.querySelector('#am-login-form')?.addEventListener('submit', (e) => {
          this.system.handleLogin(e);
        });
        authSection.querySelector('#am-inline-close-btn')?.addEventListener('click', () => {
          this.hideAdminPanel();
        });
        const hintEl = authSection.querySelector('#admin-panel-hint');
        if (hintEl) {
          const brandAuth = (typeof global !== 'undefined' && global.BRAND && global.BRAND.auth) || {};
          const emails = Object.keys(brandAuth.demoUsers || {});
          hintEl.textContent = emails.length ? `Admin: ${emails[0]}` : 'Sign in with your Firebase admin account';
        }
      }
    }

    /**
     * Update connection status indicators (header + admin panel)
     * @private
     */
    _updateConnectionStatus(connected) {
      const el = this.elements.connectionStatus;
      if (el) {
        el.className = `connection-status ${connected ? 'online' : 'offline'}`;
        el.innerHTML = `<span class="cs-dot"></span><span class="cs-txt">${connected ? 'Online' : 'Offline'}</span>`;
      }
      const amStatus = document.getElementById('am-connection-status');
      if (amStatus) {
        amStatus.textContent = connected ? '🟢 Online (Firebase)' : (navigator.onLine ? '🟡 Connecting…' : '🔴 Offline');
      }
    }

    /**
     * Update queued offline sync counter badge
     * @private
     */
    _updateQueueCount(count) {
      const badge = document.getElementById('sync-queue-count');
      if (!badge) return;
      if (count > 0) {
        badge.textContent = `${count} pending sync`;
        badge.style.display = 'inline';
      } else {
        badge.textContent = '';
        badge.style.display = 'none';
      }
    }

    /**
     * Update save all button state
     * @private
     */
    _updateSaveAllButton(count) {
      const btn = this.elements.saveAllBtn;
      if (!btn) return;

      btn.disabled = count === 0;
      btn.innerHTML = `<span class="ico">💾</span> Save All${count > 0 ? ` (${count})` : ''}`;
      btn.style.opacity = count === 0 ? '0.5' : '1';
    }

    /**
     * Render units list in admin panel while preserving any unsaved pending edits
     */
    renderUnitsList() {
      const container = this.elements.unitsList;
      if (!container) return;

      const availability = this.system.state.get('availability') || {};
      const pending = this.system.state.get('pendingChanges') || {};
      const keys = Object.keys(availability).sort();

      const countEl = document.getElementById('am-units-count');
      if (countEl) {
        countEl.textContent = `${keys.length} unit${keys.length === 1 ? '' : 's'}`;
      }

      if (keys.length === 0) {
        container.innerHTML = `
          <div class="am-empty">
            <div class="am-empty-icon">📭</div>
            <div class="am-empty-txt">No units found</div>
            <small>Add data to Firebase /availability/ path</small>
          </div>
        `;
        return;
      }

      const frag = document.createDocumentFragment();
      keys.forEach((key) => {
        const unit = availability[key] || {};
        const pendingEdit = pending[key];
        const effectiveUnit = pendingEdit
          ? { ...unit, status: pendingEdit.status ?? unit.status, notes: pendingEdit.notes ?? unit.notes }
          : unit;
        const row = this._createUnitRow(key, effectiveUnit, Boolean(pendingEdit));
        frag.appendChild(row);
      });
      container.replaceChildren(frag);
    }

    /**
     * Create unit row element
     * @private
     */
    _createUnitRow(key, unit, hasPending = false) {
      const row = document.createElement('div');
      row.className = 'am-unit-row';
      row.dataset.unit = key;

      // Clamp status to allowlisted CSS-safe token
      const status = Utils.safeStatus(unit.status);
      const notes = unit.notes || '';
      const name = unit.name || unit.unitName || key;
      const type = unit.type || unit.unitType || '';
      const area = unit.area || '';
      const bedrooms = unit.bedrooms || '';
      const price = unit.priceFormatted || unit.price || '';
      const updatedBy = unit.updatedBy || 'Unknown';

      const safeName = Utils.escapeHtml(name);
      const safeType = Utils.escapeHtml(type);
      const safeArea = Utils.escapeHtml(area);
      const safeBedrooms = Utils.escapeHtml(bedrooms);
      const safePrice = Utils.escapeHtml(price);
      const safeNotes = Utils.escapeAttr(notes);
      const safeUpdatedBy = Utils.escapeHtml(updatedBy);
      const safeStatusLabel = Utils.escapeHtml(this._getStatusLabel(status));

      row.innerHTML = `
        <div class="am-unit-header">
          <div class="am-unit-name">${safeName} ${safeType ? '(' + safeType + ')' : ''} ${safeArea ? '• ' + safeArea + 'm²' : ''} ${safeBedrooms ? '• ' + safeBedrooms + 'BR' : ''}</div>
          <div class="am-unit-status am-status-${status}" data-status="${status}">${safeStatusLabel}</div>
        </div>
        <div class="am-unit-body">
          ${safePrice ? `<div style="font-size:11px;color:var(--pri-text,var(--pri));font-weight:700;margin-bottom:8px">${safePrice}</div>` : ''}
          <div class="am-status-toggle">
            <label>Status</label>
            <div class="am-status-buttons">
              <button type="button" class="am-status-btn ${status === 'available' ? 'active' : ''}" data-status="available">✅ Available</button>
              <button type="button" class="am-status-btn ${status === 'reserved' ? 'active' : ''}" data-status="reserved">⏸️ Reserved</button>
              <button type="button" class="am-status-btn ${status === 'sold' ? 'active' : ''}" data-status="sold">❌ Sold</button>
              <button type="button" class="am-status-btn ${status === 'unavailable' ? 'active' : ''}" data-status="unavailable">🚫 Unavailable</button>
            </div>
          </div>
          <div class="am-notes">
            <label>Notes (optional)</label>
            <input type="text" class="am-input" data-action="notes" value="${safeNotes}" placeholder="Add notes...">
          </div>
          <div class="am-actions">
            <div class="am-sync-status"></div>
            <span class="am-pending-badge" style="display:${hasPending ? 'inline' : 'none'};font-size:9px;color:var(--warn);font-weight:600;margin-left:auto">● Unsaved</span>
          </div>
          ${unit.updatedAt ? `<div class="am-updated">Updated: ${Utils.escapeHtml(Utils.formatDate(unit.updatedAt))} by ${safeUpdatedBy}</div>` : ''}
        </div>
      `;

      this._setupRowListeners(row, key);
      return row;
    }

    /**
     * Setup unit row event listeners
     * @private
     */
    _setupRowListeners(row, key) {
      const statusBtns = row.querySelectorAll('.am-status-btn');
      const notesInput = row.querySelector('[data-action="notes"]');
      const pendingBadge = row.querySelector('.am-pending-badge');

      statusBtns.forEach(btn => {
        btn.addEventListener('click', () => {
          statusBtns.forEach(b => b.classList.remove('active'));
          btn.classList.add('active');
          this._markUnitPending(key, row);
        });
      });

      notesInput.addEventListener('input', () => {
        this._markUnitPending(key, row);
      });
    }

    /**
     * Mark unit as having pending changes
     * @private
     */
    _markUnitPending(key, row) {
      const activeBtn = row.querySelector('.am-status-btn.active');
      const status = activeBtn?.dataset.status || 'available';
      const notes = row.querySelector('[data-action="notes"]')?.value.trim() || '';
      const pendingBadge = row.querySelector('.am-pending-badge');

      this.system.state.set('pendingChanges', {
        ...this.system.state.get('pendingChanges'),
        [key]: {
          status,
          notes,
          updatedAt: Date.now(),
          updatedBy: this.system.state.get('currentUser')?.email || 'unknown'
        }
      });

      if (pendingBadge) pendingBadge.style.display = 'inline-block';
    }

    /**
     * Get status label
     * @private
     */
    _getStatusLabel(status) {
      const labels = {
        available: 'Available',
        reserved: 'Reserved',
        sold: 'Sold',
        unavailable: 'Unavailable'
      };
      return labels[status] || status;
    }

    /**
     * Show login modal
     */
    showLoginModal() {
      const modal = this.elements.authModal;
      if (modal) {
        modal.classList.add('open');
        this.elements.authEmail?.focus();
      }
    }

    /**
     * Hide login modal
     */
    hideLoginModal() {
      const modal = this.elements.authModal;
      if (modal) {
        modal.classList.remove('open');
      }
    }

    /**
     * Show admin panel
     */
    showAdminPanel() {
      const panel = this.elements.adminPanel;
      if (panel) panel.classList.add('open');
    }

    /**
     * Hide admin panel
     */
    hideAdminPanel() {
      const panel = this.elements.adminPanel;
      if (panel) panel.classList.remove('open');
    }

    /**
     * Toggle admin panel
     */
    toggleAdminPanel() {
      if (typeof navigator !== 'undefined' && !navigator.onLine) {
        if (typeof global.showToast === 'function') {
          global.showToast('⚠️ You are offline - changes will sync when connection is restored', 'warning', 4000);
        } else {
          this.showToast('You are offline - changes will sync when connection is restored', 'info');
        }
      }

      const panel = this.elements.adminPanel;
      if (panel) panel.classList.toggle('open');
    }

    /**
     * Show auth error in modal
     * @param {string} message
     */
    showAuthError(message) {
      const errorEl = this.elements.authError;
      const inlineErrorEl = document.getElementById('am-inline-auth-error');
      const submitBtn = this.elements.authSubmit;

      if (errorEl) {
        errorEl.textContent = message;
        errorEl.style.display = 'block';
      }
      if (inlineErrorEl) {
        inlineErrorEl.textContent = message;
        inlineErrorEl.style.display = 'block';
      }
      if (submitBtn) {
        submitBtn.disabled = false;
        submitBtn.textContent = 'Sign In';
      }
    }

    /**
     * Set auth form loading state
     * @param {boolean} loading
     */
    setAuthLoading(loading) {
      const submitBtn = this.elements.authSubmit;
      const errorEl = this.elements.authError;
      const inlineErrorEl = document.getElementById('am-inline-auth-error');

      if (submitBtn) {
        submitBtn.disabled = loading;
        submitBtn.textContent = loading ? 'Signing in...' : 'Sign In';
      }
      if (errorEl) errorEl.style.display = 'none';
      if (inlineErrorEl) inlineErrorEl.style.display = 'none';
    }

    /**
     * Show toast notification
     * @param {string} message
     * @param {string} type
     */
    showToast(message, type = 'info') {
      const toast = document.createElement('div');
      toast.className = `am-toast am-toast-${type}`;
      const safeMessage = Utils.escapeHtml(message);
      toast.innerHTML = `
        <span class="am-toast-icon">${type === 'success' ? '✅' : type === 'error' ? '❌' : 'ℹ️'}</span>
        <span class="am-toast-msg">${safeMessage}</span>
      `;

      document.body.appendChild(toast);

      requestAnimationFrame(() => toast.classList.add('am-toast-show'));

      setTimeout(() => {
        toast.classList.remove('am-toast-show');
        setTimeout(() => toast.remove(), 300);
      }, 3000);
    }

    /**
     * Update unit row UI
     * @param {string} key
     * @param {object} data
     */
    updateUnitRow(key, data) {
      const row = document.querySelector(`[data-unit="${Utils.escapeSelector(key)}"]`);
      if (!row) return;

      const status = Utils.safeStatus(data.status);
      const statusBadge = row.querySelector('.am-unit-status');
      const statusBtns = row.querySelectorAll('.am-status-btn');
      const notesInput = row.querySelector('[data-action="notes"]');
      const updatedDiv = row.querySelector('.am-updated');
      const pendingBadge = row.querySelector('.am-pending-badge');
      if (pendingBadge) pendingBadge.style.display = 'none';

      if (statusBadge) {
        statusBadge.className = `am-unit-status am-status-${status}`;
        statusBadge.textContent = this._getStatusLabel(status);
      }

      statusBtns.forEach(btn => {
        btn.classList.toggle('active', btn.dataset.status === status);
      });

      if (notesInput) notesInput.value = data.notes || '';

      if (updatedDiv && data.updatedAt) {
        updatedDiv.textContent = `Updated: ${Utils.formatDate(data.updatedAt)} by ${data.updatedBy || 'Unknown'}`;
      }

      // Hide pending badge
      const badge = row.querySelector('.am-pending-badge');
      if (badge) badge.style.display = 'none';
    }
  }

  // ============================================================================
  // MAIN SYSTEM (FACADE)
  // ============================================================================

  class AvailabilitySystem {
    constructor() {
      this.state = new StateManager();
      this.firebase = new FirebaseAdapter(this.state);
      this.auth = new AuthAdapter(this.state);
      this.tourSync = new TourDataSync(this.state);
      this.ui = new UIManager(this);
      this._initialized = false;
    }

    /**
     * Initialize the system
     */
    async init() {
      if (this._initialized) {
        Utils.log('AvailabilitySystem', 'Already initialized');
        return;
      }

      Utils.log('AvailabilitySystem', 'Initializing...');

      // Load cached availability data FIRST (before Firebase) so offline mode has data
      this._loadCachedData();

      // Initialize Firebase
      const firebaseReady = await this.firebase.init();
      if (firebaseReady) {
        this.firebase.setupListeners();
        this.firebase.loadQueue();
      }

      // Initialize auth adapter
      this.auth.init();

      // Initialize UI
      this.ui.init();

      // Setup global event handlers
      this._setupGlobalHandlers();

      // Setup auto-sync with tour data when availability changes
      this._setupAutoSync();

      this._initialized = true;
      Utils.log('AvailabilitySystem', 'Initialized successfully');
    }

    /**
     * Load cached availability data from localStorage
     * This ensures offline mode has the last known data
     * @private
     */
    _loadCachedData() {
      try {
        const key = Utils.storageKey('availability_cache');
        const cached = localStorage.getItem(key);
        if (cached) {
          const data = JSON.parse(cached);
          if (data && Object.keys(data).length > 0) {
            Utils.log('AvailabilitySystem', 'Loaded', Object.keys(data).length, 'units from cache');
            this.state.mergeAvailability(data);
          }
        }
      } catch (e) {
        Utils.log('AvailabilitySystem', 'Failed to load cached data:', e.message);
      }
    }

    /**
     * Save availability data to brand-scoped localStorage cache
     * @private
     */
    _saveCachedData() {
      try {
        const data = this.state.get('availability');
        if (data && Object.keys(data).length > 0) {
          localStorage.setItem(Utils.storageKey('availability_cache'), JSON.stringify(data));
        }
      } catch (e) {
        Utils.log('AvailabilitySystem', 'Failed to save cache:', e.message);
      }
    }

    /**
     * Setup auto-sync with tour data when availability changes
     * @private
     */
    _setupAutoSync() {
      // Subscribe to availability changes from Firebase (including changes from other devices)
      // IMPORTANT: Only sync AFTER tourSync.isReady is true to avoid race conditions
      this.subscribe('availability', (data) => {
        // Always save to localStorage cache when data changes
        this._saveCachedData();

        // Skip initial load - only sync when tourSync is ready (after boot() calls markReady)
        if (data && Object.keys(data).length > 0 && this.tourSync.isReady) {
          Utils.log('AvailabilitySystem', '🔄 Availability changed from Firebase, syncing with tour data...');
          // Debounce to avoid rapid successive syncs
          if (this._syncDebounce) clearTimeout(this._syncDebounce);
          this._syncDebounce = setTimeout(() => {
            Utils.log('AvailabilitySystem', 'Triggering tour data sync...');
            this.tourSync.sync();
          }, 150);
        } else if (data && Object.keys(data).length > 0 && !this.tourSync.isReady) {
          Utils.log('AvailabilitySystem', '⏳ Availability loaded but tourSync not ready yet, waiting...');
        }
      });
    }

    /**
     * Setup global event handlers without clobbering the AvailabilitySystem instance
     * @private
     */
    _setupGlobalHandlers() {
      // Preserve full AvailabilitySystem facade on window/global
      global.AvailabilitySystemCore = this;
      global.AvailabilitySystem = this;
      global.AvailabilityManager = this;

      // Refresh admin hint when brand config arrives asynchronously
      if (typeof global.addEventListener === 'function' && !this._brandListenerBound) {
        this._brandListenerBound = true;
        global.addEventListener('brand-ready', () => {
          this.ui._renderAuthSection(this.state.get('currentUser'));
        });
      }
    }

    /**
     * Modal & admin panel helpers directly on the facade
     */
    showLoginModal() { this.ui.showLoginModal(); }
    hideLoginModal() { this.ui.hideLoginModal(); }
    showAdminPanel() { this.ui.showAdminPanel(); }
    hideAdminPanel() { this.ui.hideAdminPanel(); }
    toggleAdminPanel() { this.ui.toggleAdminPanel(); }
    processOfflineQueue() { return this.firebase.processQueue(); }

    /**
     * Login user
     * @param {string} email
     * @param {string} password
     */
    async login(email, password) {
      Utils.log('AvailabilitySystem', 'Login:', email);

      this.ui.setAuthLoading(true);

      // Try Firebase auth first
      if (this.firebase.auth) {
        const result = await this.firebase.signIn(email, password);
        if (result.success) {
          this.ui.hideLoginModal();
          this.ui.showToast('Signed in successfully', 'success');
          return;
        }
        // Firebase auth failed, show error
        this.ui.showAuthError(result.error);
        return;
      }

      // Fallback to demo auth
      const result = await this.auth.login(email, password);
      if (result.success) {
        this.ui.hideLoginModal();
        this.ui.showToast('Signed in successfully', 'success');
      } else {
        this.ui.showAuthError(result.error);
      }
    }

    /**
     * Logout user
     */
    async logout() {
      Utils.log('AvailabilitySystem', 'Logout');

      if (this.firebase.auth) {
        await this.firebase.signOut();
      }
      this.auth.logout();
      this.ui.showToast('Signed out successfully', 'success');
    }

    /**
     * Handle login form submission for BOTH modal (#auth-form) and inline (#am-login-form)
     * @param {Event} event
     */
    async handleLogin(event) {
      if (event) event.preventDefault();
      const form = event?.target?.closest ? event.target.closest('form') : null;
      const emailInput = form?.querySelector('input[type="email"]')
        || document.getElementById('auth-email')
        || document.getElementById('am-login-email');
      const passwordInput = form?.querySelector('input[type="password"]')
        || document.getElementById('auth-password')
        || document.getElementById('am-login-password');

      const email = (emailInput?.value || '').trim();
      const password = passwordInput?.value || '';
      if (!email || !password) {
        this.ui.showAuthError('Please enter both email and password.');
        return;
      }
      await this.login(email, password);
    }

    /**
     * Handle logout button click (for HTML button)
     */
    async handleLogout() {
      await this.logout();
    }

    /**
     * Mark tour data as ready (for integration with boot code)
     */
    markTdReady() {
      this.tourSync.markReady();
    }

    /**
     * Save all pending changes (batched state update, requires authentication)
     */
    async saveAllChanges() {
      if (!this.isAuthenticated()) {
        this.ui.showToast('Please sign in to save availability changes.', 'error');
        this.ui.showLoginModal();
        return;
      }

      const pending = this.state.get('pendingChanges') || {};
      const keys = Object.keys(pending);

      if (keys.length === 0) {
        Utils.log('AvailabilitySystem', 'No pending changes');
        return;
      }

      Utils.log('AvailabilitySystem', 'Saving', keys.length, 'changes');

      const actorEmail = this.state.get('currentUser')?.email || 'unknown';

      // Send to Firebase with lowercase status first so permission denials don't corrupt local state
      const results = await Promise.all(
        keys.map(async (key) => {
          const firebaseData = {
            ...pending[key],
            status: Utils.safeStatus(pending[key].status),
            updatedBy: actorEmail
          };
          const res = await this.firebase.update(key, firebaseData);
          return { key, res };
        })
      );

      const appliedBatch = {};
      const remainingPending = {};
      let successCount = 0;
      let queuedCount = 0;
      let failedCount = 0;

      for (const { key, res } of results) {
        if (res.success || res.queued) {
          appliedBatch[key] = {
            ...pending[key],
            status: Utils.normalizeStatus(pending[key].status),
            updatedAt: Date.now(),
            updatedBy: actorEmail
          };
          if (res.success) successCount++;
          else queuedCount++;
        } else {
          remainingPending[key] = pending[key];
          failedCount++;
        }
      }

      this.state.set('pendingChanges', remainingPending);
      if (Object.keys(appliedBatch).length > 0) {
        this.state.updateUnitsBatch(appliedBatch);
      }

      this.tourSync.sync();

      if (successCount > 0) {
        this.ui.showToast(`Saved ${successCount} unit${successCount > 1 ? 's' : ''}`, 'success');
      }
      if (queuedCount > 0) {
        this.ui.showToast(`${queuedCount} change${queuedCount > 1 ? 's' : ''} queued for sync`, 'info');
      }
      if (failedCount > 0) {
        this.ui.showToast(`${failedCount} update${failedCount > 1 ? 's' : ''} failed (check permissions)`, 'error');
      }
    }

    /**
     * Update single unit availability
     * @param {string} unitKey
     * @param {string} status
     * @param {string} notes
     */
    async updateUnit(unitKey, status, notes = '') {
      if (!this.isAuthenticated()) {
        this.ui.showToast('Please sign in to update availability.', 'error');
        return { success: false, error: 'Not authenticated' };
      }

      const actorEmail = this.state.get('currentUser')?.email || 'unknown';
      const now = Date.now();

      const firebaseData = {
        status: Utils.safeStatus(status),
        notes: String(notes || ''),
        updatedAt: now,
        updatedBy: actorEmail
      };

      const stateData = {
        status: Utils.normalizeStatus(status),
        notes: String(notes || ''),
        updatedAt: now,
        updatedBy: actorEmail
      };

      const result = await this.firebase.update(unitKey, firebaseData);

      if (result.success) {
        this.state.updateUnit(unitKey, stateData);
        this.ui.showToast('Availability updated', 'success');
      } else if (result.queued) {
        this.state.updateUnit(unitKey, stateData);
        this.ui.showToast('Offline - will sync when online', 'info');
      } else {
        this.ui.showToast(result.error || 'Update failed', 'error');
      }

      this.tourSync.sync();
      return result;
    }

    /**
     * Get availability data
     * @returns {object}
     */
    getAvailability() {
      return this.state.get('availability');
    }

    /**
     * Get cached availability for specific unit
     * @param {string} unitKey
     * @returns {object}
     */
    getUnitAvailability(unitKey) {
      return this.state.get('availability')?.[unitKey] || null;
    }

    /**
     * Check if user is authenticated
     * @returns {boolean}
     */
    isAuthenticated() {
      return !!this.state.get('currentUser');
    }

    /**
     * Get current user
     * @returns {object|null}
     */
    getCurrentUser() {
      return this.state.get('currentUser');
    }

    /**
     * Get connection status
     * @returns {boolean}
     */
    isConnected() {
      return this.state.get('isConnected');
    }

    /**
     * Get online status
     * @returns {boolean}
     */
    isOnline() {
      return this.state.get('isOnline');
    }

    /**
     * Get queue status
     * @returns {object}
     */
    getQueueStatus() {
      const queue = this.state.get('offlineQueue');
      return {
        length: queue.length,
        isOnline: this.state.get('isOnline'),
        isConnected: this.state.get('isConnected')
      };
    }

    /**
     * Subscribe to system events
     * @param {function} callback
     * @returns {function} Unsubscribe
     */
    onEvent(callback) {
      return this.firebase.onEvent(callback);
    }

    /**
     * Subscribe to state changes
     * @param {string} key
     * @param {function} callback
     * @returns {function} Unsubscribe
     */
    subscribe(key, callback) {
      return this.state.subscribe(key, callback);
    }
  }

  // ============================================================================
  // EXPORT
  // ============================================================================

  // Create global instance
  const system = new AvailabilitySystem();

  // Auto-initialize on DOM ready
  if (typeof document !== 'undefined') {
    document.addEventListener('DOMContentLoaded', () => {
      system.init();
    });
  }

  // Export to globals
  global.AvailabilitySystem = system;
  global.AvailabilityManager = system; // Backwards compatibility

  // Export classes for advanced usage
  global.AvailabilitySystemClasses = {
    StateManager,
    FirebaseAdapter,
    AuthAdapter,
    TourDataSync,
    UIManager,
    Utils
  };

  // ============================================================================
  // BACKWARDS COMPATIBILITY LAYER
  // For legacy code that directly accesses FirebaseService, AuthManager, etc.
  // ============================================================================

  // Legacy methods on AvailabilityManager (brand-scoped localStorage)
  system.saveCache = function() {
    try {
      localStorage.setItem(Utils.storageKey('availability_cache'), JSON.stringify(this.state.get('availability')));
    } catch (e) {
      Utils.error('AvailabilitySystem', 'Failed to save cache:', e);
    }
  };

  system.loadCachedData = function() {
    try {
      const cached = localStorage.getItem(Utils.storageKey('availability_cache'));
      if (cached) this.state.mergeAvailability(JSON.parse(cached));
    } catch (e) {
      Utils.error('AvailabilitySystem', 'Failed to load cached data:', e);
    }
  };

  system.updateUnitInCache = function(unitKey, data) {
    this.state.updateUnit(unitKey, data);
    this.saveCache();
  };

  system.loadAvailabilityData = function() {
    if (system.firebase.db) {
      system.firebase.db.ref(system.firebase._availabilityPath()).once('value')
        .then((snapshot) => {
          const data = snapshot.val() || {};
          system.state.mergeAvailability(data);
          system.saveCache();
        })
        .catch((err) => Utils.error('AvailabilitySystem', 'loadAvailabilityData failed:', err));
    }
  };

  system.setupFirebaseListeners = function() {
    system.firebase.startSync();
  };

  system.setupAuthListeners = function() {
    system.auth.onChange(() => {});
  };

  // FirebaseService backwards compatibility
  global.FirebaseService = {
    get db() { return system.firebase.db; },
    get auth() { return system.firebase.auth; },
    get config() { return system.firebase.config; },
    get isConnected() { return system.state.get('isConnected'); },
    get isOnline() { return system.state.get('isOnline'); },
    get availabilityCache() { return system.state.get('availability'); },

    init: () => system.init(),
    signIn: (email, password) => system.firebase.signIn(email, password),
    signOut: () => system.firebase.signOut(),
    isAuthenticated: () => system.firebase.isAuthenticated(),
    getCurrentUser: () => system.firebase.getCurrentUser(),
    updateAvailability: (unitKey, data) => system.firebase.update(unitKey, data),
    processOfflineQueue: () => system.firebase.processQueue(),
    processQueue: () => system.firebase.processQueue(),
    getAvailabilityCache: () => system.getAvailability(),
    getQueueStatus: () => system.getQueueStatus(),
    onEvent: (cb) => system.firebase.onEvent(cb),

    saveCache: () => system.saveCache(),
    loadCache: () => system.loadCachedData()
  };

  // AuthManager backwards compatibility (NO fail-open role bypass)
  global.AuthManager = {
    get session() {
      const user = system.state.get('currentUser');
      return {
        isAuthenticated: !!user,
        user: user,
        role: user?.role || 'viewer'
      };
    },

    init: () => system.auth.init(),
    login: (email, password) => system.auth.login(email, password),
    logout: () => system.auth.logout(),
    hasRole: (roles) => system.auth.hasRole(roles),
    getCurrentUser: () => system.getCurrentUser(),
    getToken: () => system.auth.getToken?.() || null,
    getAuthHeaders: () => system.auth.getAuthHeaders?.() || {},
    isOnline: () => system.state.get('isOnline'),
    onAuthChange: (cb) => system.auth.onChange(cb)
  };

  // Add backwards compatibility properties to AvailabilityManager
  Object.defineProperties(system, {
    availabilityData: {
      get: function() { return this.state.get('availability'); },
      set: function(data) { this.state.set('availability', data); }
    },
    pendingChanges: {
      get: function() { return this.state.get('pendingChanges'); },
      set: function(data) { this.state.set('pendingChanges', data); }
    },
    isLoading: {
      get: function() { return this.state.get('isLoading'); },
      set: function(val) { this.state.set('isLoading', val); }
    },
    isTdReady: {
      get: function() { return this.tourSync.isReady; },
      set: function(val) { this.tourSync.isReady = val; }
    },
    syncQueue: {
      get: function() { return this.tourSync.syncQueue; },
      set: function(val) { this.tourSync.syncQueue = val; }
    },
    config: {
      enumerable: true,
      get: function() {
        const brandAuth = (typeof global !== 'undefined' && global.BRAND && global.BRAND.auth) || {};
        return {
          adminEmails: brandAuth.adminEmails || [],
          statusColors: {
            available: 'var(--ok)',
            reserved: 'var(--warn)',
            sold: 'var(--err)',
            unavailable: 'var(--t3)'
          },
          statusLabels: {
            available: 'Available',
            reserved: 'Reserved',
            sold: 'Sold',
            unavailable: 'Unavailable'
          }
        };
      }
    }
  });

  if (typeof module !== 'undefined' && module.exports) {
    module.exports = {
      AvailabilitySystem: system,
      AvailabilitySystemClass: AvailabilitySystem,
      AuthManager: global.AuthManager,
      FirebaseService: global.FirebaseService,
      ...global.AvailabilitySystemClasses
    };
  }

})(typeof window !== 'undefined' ? window : globalThis);
