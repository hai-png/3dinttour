/**
 * Firebase Configuration
 * Centralized Firebase settings for the 3D Interactive Tour application.
 *
 * This file is the single source of truth for all Firebase configuration.
 * Import this file wherever Firebase is needed instead of hardcoding config.
 *
 * @version 1.1.0
 */

(function(global) {
  'use strict';

  function sanitizeBrandId(raw) {
    const cleaned = String(raw || '')
      .toLowerCase()
      .replace(/[^a-z0-9_-]/g, '');
    return cleaned || 'default';
  }

  function detectBrandId() {
    if (typeof window === 'undefined') return 'default';

    // Prefer explicit brand id in config if set
    const configuredId = window.BRAND?.brand?.id || window.BRAND?.firebase?.brandId;
    if (configuredId) return sanitizeBrandId(configuredId);

    // Derive from the hosting folder path (e.g. /3dinttour/hosea/ -> hosea)
    try {
      const pathParts = (window.location?.pathname || '')
        .split('/')
        .filter(Boolean);
      const last = pathParts[pathParts.length - 1];
      const folder = last && last.includes('.')
        ? pathParts[pathParts.length - 2]
        : last;
      if (folder) return sanitizeBrandId(folder);
    } catch (_) {
      // ignore location errors in sandboxed contexts
    }

    if (window.BRAND?.brand?.shortName) {
      return sanitizeBrandId(window.BRAND.brand.shortName);
    }
    return 'default';
  }

  const FirebaseConfig = {
    // Firebase project configuration
    // NOTE: Firebase Web API keys are public project identifiers by design.
    // Security is enforced through Firebase Security Rules (see firebase/firebase-rules.json).
    firebase: {
      apiKey: "AIzaSyCtjYMbznVZ1-x2Yqu5wQ_zz9PU92UYxRE",
      authDomain: "availability-fe35f.firebaseapp.com",
      databaseURL: "https://availability-fe35f-default-rtdb.firebaseio.com/",
      projectId: "availability-fe35f",
      storageBucket: "availability-fe35f.firebasestorage.app",
      messagingSenderId: "1031392756810",
      appId: "1:1031392756810:web:7c3dfdf4e40307589992b3",
      measurementId: "G-5QSYX7XDM2"
    },

    // Firebase SDK version to load from CDN
    sdkVersion: "9.22.0",

    // Default database paths (legacy root /availability retained unless brand enables namespaceByBrand)
    paths: {
      availability: '/availability',
      brands: '/brands',
      users: '/users',
      settings: '/settings',
      logs: '/logs'
    },

    // Helper: current brand identifier for multi-brand storage/DB isolation
    getBrandId() {
      return detectBrandId();
    },

    // Helper: localStorage key prefix scoped to the active brand
    getStoragePrefix() {
      return `tour_${detectBrandId()}_`;
    },

    // Helper: RTDB path for availability data
    getAvailabilityPath() {
      if (typeof window !== 'undefined' && window.BRAND?.firebase) {
        const fb = window.BRAND.firebase;
        if (typeof fb.availabilityPath === 'string' && fb.availabilityPath.startsWith('/')) {
          return fb.availabilityPath;
        }
        if (fb.namespaceByBrand === true) {
          return `${FirebaseConfig.paths.brands}/${detectBrandId()}/availability`;
        }
      }
      return FirebaseConfig.paths.availability;
    },

    // Connection monitoring
    connection: {
      pingInterval: 10000, // 10 seconds
      reconnectDelay: 5000 // 5 seconds
    }
  };

  // Export to global scope
  global.FirebaseConfig = FirebaseConfig;

  // Also export as CommonJS module when running under Node.js
  if (typeof module !== 'undefined' && module.exports) {
    module.exports = FirebaseConfig;
  }

})(typeof window !== 'undefined' ? window : globalThis);
