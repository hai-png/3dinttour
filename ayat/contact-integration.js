/**
 * Contact Integration Module
 *
 * Provides contact modal & actions for the 3D tour application, reading all
 * contact info from window.BRAND (loaded from brand-config.json).
 *
 * Security & correctness:
 *   - All untrusted/config text & URLs are escaped/validated before DOM insertion.
 *   - Event handling uses delegated listeners (no inline onclick string injection).
 *   - Automatically refreshes when brand-config.json finishes loading (`brand-ready`).
 *   - Supports text/email/tel/number (with min/max/step)/textarea/radio/select fields.
 *   - Respects displaySettings and contactForm.enabled flags.
 *   - Never fabricates fake form submission success when no backend endpoint is configured.
 *
 * @version 1.2.0
 */

(function(global) {
  'use strict';

  function getBrand() {
    return (typeof global !== 'undefined' && global.BRAND && typeof global.BRAND === 'object')
      ? global.BRAND
      : {};
  }

  function escapeHtml(value) {
    return String(value == null ? '' : value)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  function safeUrl(raw, allowedProtocols = ['http:', 'https:']) {
    if (typeof raw !== 'string') return '';
    const trimmed = raw.trim();
    if (!trimmed) return '';
    // Allow safe relative paths for local assets like project/logo.png
    if (/^(?:\.\/)?[a-zA-Z0-9_-][a-zA-Z0-9_./%&()+-]*$/.test(trimmed)) {
      return trimmed;
    }
    try {
      const origin = (global.location && global.location.origin && global.location.origin !== 'null')
        ? global.location.origin
        : 'https://example.invalid';
      const parsed = new URL(trimmed, origin);
      if (allowedProtocols.includes(parsed.protocol)) {
        return parsed.href;
      }
    } catch (_) {
      return '';
    }
    return '';
  }

  function sanitizePhone(raw) {
    return String(raw == null ? '' : raw).replace(/[^+\d]/g, '');
  }

  function brandMessage(path, fallback) {
    if (typeof global.getBrandMsg === 'function') {
      return global.getBrandMsg(path, fallback);
    }
    return fallback;
  }

  function isConfiguredEndpoint(endpoint) {
    if (typeof endpoint !== 'string') return false;
    const trimmed = endpoint.trim();
    if (!trimmed) return false;
    if (/your-backend\.com|example\.com|localhost|127\.0\.0\.1/i.test(trimmed)) {
      return false;
    }
    return Boolean(safeUrl(trimmed, ['https:', 'http:']));
  }

  function notify(message, type = 'info') {
    if (typeof global.showToast === 'function') {
      global.showToast(message, type);
      return;
    }
    const statusEl = Contact.modal?.querySelector('.cm-form-status');
    if (statusEl) {
      statusEl.textContent = message;
      statusEl.dataset.type = type;
      statusEl.hidden = false;
      return;
    }
    if (typeof global.alert === 'function') {
      global.alert(message);
    }
  }

  const ContactConfig = {
    get company() {
      const brand = getBrand();
      const b = brand.brand || {};
      const c = brand.contact || {};
      return {
        name: b.companyName || 'Company',
        fullName: b.companyName || 'Company',
        website: b.website || c.website || '',
      };
    },
    get contact() {
      const c = getBrand().contact || {};
      return {
        phones: Array.isArray(c.phones) ? c.phones : [],
        emails: Array.isArray(c.emails) ? c.emails : [],
        whatsapp: (c.whatsapp && typeof c.whatsapp === 'object') ? c.whatsapp : {},
        social: (c.social && typeof c.social === 'object') ? c.social : {},
        address: c.address || '',
        website: c.website || '',
        businessHours: c.businessHours || '',
      };
    },
    get displaySettings() {
      return getBrand().displaySettings || {};
    },
    get ui() {
      return getBrand().ui || {};
    },
    get contactForm() {
      return getBrand().contactForm || { enabled: false, fields: [], submitButton: { label: 'Send Message' } };
    },
  };

  const Contact = {
    modal: null,
    _eventsBound: false,
    _lastRenderedBrandRef: null,

    /**
     * Expose helpers for unit testing / consumers
     */
    _utils: { escapeHtml, safeUrl, sanitizePhone, isConfiguredEndpoint },

    /**
     * Initialize or refresh contact modal
     */
    init() {
      if (typeof document === 'undefined' || !document.body) return;

      if (!this.modal) {
        this.modal = document.createElement('div');
        this.modal.id = 'contact-modal';
        this.modal.className = 'contact-modal';
        this.modal.setAttribute('role', 'dialog');
        this.modal.setAttribute('aria-modal', 'true');
        this.modal.setAttribute('aria-labelledby', 'cm-modal-title');
        document.body.appendChild(this.modal);
        this.bindEvents();
      }

      this.refresh();
    },

    /**
     * Re-render modal HTML from current window.BRAND
     */
    refresh() {
      if (!this.modal) return;
      this.modal.innerHTML = this.renderModal();
      this._lastRenderedBrandRef = getBrand();
    },

    /**
     * Check displaySettings toggle (defaults to true when omitted)
     */
    isVisible(settingKey) {
      const ds = ContactConfig.displaySettings;
      if (Object.prototype.hasOwnProperty.call(ds, settingKey)) {
        return ds[settingKey] !== false;
      }
      return true;
    },

    /**
     * Render a single contact form field safely
     */
    renderField(f, idx) {
      if (!f || typeof f !== 'object') return '';
      const rawType = String(f.type || 'text').toLowerCase();
      const name = escapeHtml(f.name || `field_${idx}`);
      const id = `cm-field-${idx}-${String(f.name || 'f').replace(/[^a-zA-Z0-9_-]/g, '')}`;
      const labelText = f.label ? escapeHtml(f.label) : '';
      const placeholder = escapeHtml(f.placeholder || '');
      const reqAttr = f.required ? 'required' : '';
      const labelHtml = labelText
        ? `<label class="cm-label" for="${escapeHtml(id)}">${labelText}${f.required ? ' *' : ''}</label>`
        : '';

      if (rawType === 'textarea') {
        const rows = Number.isFinite(Number(f.rows)) ? Math.max(2, Math.min(12, Number(f.rows))) : 4;
        return `<div class="cm-form-group">${labelHtml}<textarea id="${escapeHtml(id)}" name="${name}" placeholder="${placeholder}" ${reqAttr} class="cm-textarea" rows="${rows}"></textarea></div>`;
      }

      if (rawType === 'radio' && Array.isArray(f.options) && f.options.length > 0) {
        const optionsHtml = f.options.map((opt, oi) => {
          const optLabel = typeof opt === 'object' ? (opt.label ?? opt.value ?? '') : opt;
          const optValue = typeof opt === 'object' ? (opt.value ?? opt.label ?? '') : opt;
          const optId = `${id}-opt-${oi}`;
          return `
            <label class="cm-radio-opt" for="${escapeHtml(optId)}">
              <input type="radio" id="${escapeHtml(optId)}" name="${name}" value="${escapeHtml(optValue)}" ${f.required && oi === 0 ? 'required' : ''} />
              <span>${escapeHtml(optLabel)}</span>
            </label>`;
        }).join('');
        return `
          <fieldset class="cm-form-group cm-fieldset">
            ${labelText ? `<legend class="cm-label">${labelText}${f.required ? ' *' : ''}</legend>` : ''}
            <div class="cm-radio-group">${optionsHtml}</div>
          </fieldset>`;
      }

      if (rawType === 'select' && Array.isArray(f.options) && f.options.length > 0) {
        const optionsHtml = f.options.map((opt) => {
          const optLabel = typeof opt === 'object' ? (opt.label ?? opt.value ?? '') : opt;
          const optValue = typeof opt === 'object' ? (opt.value ?? opt.label ?? '') : opt;
          return `<option value="${escapeHtml(optValue)}">${escapeHtml(optLabel)}</option>`;
        }).join('');
        return `
          <div class="cm-form-group">
            ${labelHtml}
            <select id="${escapeHtml(id)}" name="${name}" ${reqAttr} class="cm-input">
              ${placeholder ? `<option value="">${placeholder}</option>` : ''}
              ${optionsHtml}
            </select>
          </div>`;
      }

      const allowedTypes = new Set(['text', 'email', 'tel', 'number', 'url', 'date']);
      const safeType = allowedTypes.has(rawType) ? rawType : 'text';
      const extraAttrs = [];
      if (safeType === 'number') {
        if (f.min !== undefined && Number.isFinite(Number(f.min))) extraAttrs.push(`min="${Number(f.min)}"`);
        if (f.max !== undefined && Number.isFinite(Number(f.max))) extraAttrs.push(`max="${Number(f.max)}"`);
        if (f.step !== undefined && Number.isFinite(Number(f.step))) extraAttrs.push(`step="${Number(f.step)}"`);
      }

      return `<div class="cm-form-group">${labelHtml}<input id="${escapeHtml(id)}" type="${safeType}" name="${name}" placeholder="${placeholder}" ${extraAttrs.join(' ')} ${reqAttr} class="cm-input" /></div>`;
    },

    /**
     * Render modal HTML safely
     */
    renderModal() {
      const cfg = ContactConfig;
      const contact = cfg.contact;
      const company = cfg.company;
      const brand = getBrand();
      const ui = cfg.ui;
      const contactLabels = ui.contact || {};
      const formCfg = cfg.contactForm;
      const formFields = Array.isArray(formCfg.fields) ? formCfg.fields : [];
      const submitLabel = escapeHtml(formCfg.submitButton?.label || 'Send Message');

      const showPhones = this.isVisible('showPhones') && contact.phones.length > 0;
      const showEmails = this.isVisible('showEmails') && contact.emails.length > 0;
      const showWhatsApp = this.isVisible('showWhatsApp') && Boolean(contact.whatsapp?.enabled && contact.whatsapp?.number);
      const socialEntries = Object.entries(contact.social || {}).filter(([, s]) => s && s.enabled && safeUrl(s.url));
      const showSocial = this.isVisible('showSocial') && socialEntries.length > 0;
      const showHours = this.isVisible('showBusinessHours') && Boolean(contact.businessHours);
      const safeWebsite = safeUrl(company.website);
      const showForm = this.isVisible('showContactForm') && formCfg.enabled !== false && formFields.length > 0;
      const hasBackend = isConfiguredEndpoint(formCfg.endpoint);

      const safeLogo = safeUrl(brand.brand?.logo || '');
      const primaryPhone = contact.phones.find((p) => p && p.primary) || contact.phones[0];

      return `
        <div class="cm-overlay" data-action="close"></div>
        <div class="cm-content">
          <div class="cm-header">
            <div class="cm-logo">${safeLogo ? `<img src="${escapeHtml(safeLogo)}" alt="${escapeHtml(company.name)}">` : '🏢'}</div>
            <div class="cm-title">
              <h3 id="cm-modal-title">${escapeHtml(company.name)}</h3>
              ${contact.address ? `<p>${escapeHtml(contact.address)}</p>` : ''}
            </div>
            <button type="button" class="cm-close" data-action="close" aria-label="Close contact dialog">✕</button>
          </div>

          <div class="cm-body">
            <!-- Quick Actions -->
            <div class="cm-quick-actions">
              ${showPhones && primaryPhone ? `
                <button type="button" class="cm-action-btn primary" data-action="call" data-phone="${escapeHtml(primaryPhone.value || primaryPhone.display || '')}">
                  📞 ${escapeHtml(contactLabels.callNow || 'Call Now')}
                </button>
              ` : ''}
              ${showWhatsApp ? `
                <button type="button" class="cm-action-btn" data-action="whatsapp">
                  💬 ${escapeHtml(contactLabels.whatsappLabel || 'WhatsApp')}
                </button>
              ` : ''}
              ${showEmails ? `
                <button type="button" class="cm-action-btn" data-action="email" data-email="${escapeHtml(contact.emails[0].value || '')}">
                  📧 ${escapeHtml(contactLabels.emailLabel || 'Email')}
                </button>
              ` : ''}
              <button type="button" class="cm-action-btn" data-action="share">
                📤 ${escapeHtml(contactLabels.shareLabel || 'Share')}
              </button>
            </div>

            <!-- Phone Numbers -->
            ${showPhones ? `
            <div class="cm-section">
              <h4>📞 ${escapeHtml(contactLabels.sectionPhones || 'Phone Numbers')}</h4>
              <div class="cm-phones">
                ${contact.phones.map((p) => `
                  <button type="button" class="cm-phone-item" data-action="call" data-phone="${escapeHtml(p.value || p.display || '')}">
                    <div class="cm-phone-label">${escapeHtml(p.label || 'Phone')}${p.primary ? ' ⭐' : ''}</div>
                    <div class="cm-phone-value">${escapeHtml(p.display || p.value || '')}</div>
                  </button>
                `).join('')}
              </div>
            </div>
            ` : ''}

            <!-- Emails -->
            ${showEmails ? `
            <div class="cm-section">
              <h4>📧 ${escapeHtml(contactLabels.sectionEmail || 'Email')}</h4>
              <div class="cm-phones">
                ${contact.emails.map((em) => `
                  <button type="button" class="cm-email-item" data-action="email" data-email="${escapeHtml(em.value || '')}">
                    <div class="cm-email-label">${escapeHtml(em.label || 'Email')}</div>
                    <div class="cm-email-value">${escapeHtml(em.value || '')}</div>
                  </button>
                `).join('')}
              </div>
            </div>
            ` : ''}

            <!-- WhatsApp -->
            ${showWhatsApp ? `
            <div class="cm-section">
              <h4>💬 ${escapeHtml(contactLabels.sectionWhatsApp || 'WhatsApp')}</h4>
              <button type="button" class="cm-whatsapp-item" data-action="whatsapp">
                <div class="cm-wa-label">${escapeHtml(contactLabels.chatWithUs || 'Chat with us')}</div>
                <div class="cm-wa-value">${escapeHtml(contact.whatsapp.display || contact.whatsapp.number || '')}</div>
              </button>
            </div>
            ` : ''}

            <!-- Business Hours / Website -->
            ${(showHours || safeWebsite) ? `
            <div class="cm-section">
              ${showHours ? `
                <h4>🕒 ${escapeHtml(contactLabels.sectionHours || 'Business Hours')}</h4>
                <div class="cm-info-box">${escapeHtml(contact.businessHours)}</div>
              ` : ''}
              ${safeWebsite ? `
                <a class="cm-website-link" href="${escapeHtml(safeWebsite)}" target="_blank" rel="noopener noreferrer">
                  🌐 ${escapeHtml(company.website.replace(/^https?:\/\//i, '').replace(/\/$/, ''))} ↗
                </a>
              ` : ''}
            </div>
            ` : ''}

            <!-- Social Media -->
            ${showSocial ? `
            <div class="cm-section">
              <h4>🌐 ${escapeHtml(contactLabels.sectionSocial || 'Follow Us')}</h4>
              <div class="cm-social">
                ${socialEntries.map(([key, s]) => {
                  const platform = Contact.getSocialKey(key, s);
                  const href = safeUrl(s.url);
                  return `
                  <a class="cm-social-link" href="${escapeHtml(href)}" target="_blank" rel="noopener noreferrer" data-platform="${escapeHtml(platform)}">
                    <span class="cm-social-icon">${Contact.getSocialIcon(platform)}</span>
                    <span>${escapeHtml(s.handle || platform)}</span>
                  </a>`;
                }).join('')}
              </div>
            </div>
            ` : ''}

            <!-- Contact Form -->
            ${showForm ? `
            <div class="cm-section">
              <h4>📝 ${escapeHtml(contactLabels.sectionForm || 'Send Message')}</h4>
              <form class="cm-form" novalidate>
                ${formFields.map((f, idx) => Contact.renderField(f, idx)).join('')}
                <div class="cm-form-status" role="status" aria-live="polite" hidden></div>
                <button type="submit" class="cm-submit-btn">
                  📤 ${submitLabel}
                </button>
                ${!hasBackend && (showEmails || showWhatsApp) ? `
                  <p class="cm-form-note">Opens your ${showEmails ? 'email client' : 'WhatsApp'} with your pre-filled inquiry.</p>
                ` : ''}
              </form>
            </div>
            ` : ''}
          </div>
        </div>
      `;
    },

    /**
     * Get social media SVG icon
     */
    getSocialIcon(platform) {
      const icons = {
        facebook: `<svg viewBox="0 0 24 24" fill="white" aria-hidden="true"><path d="M24 12.073c0-6.627-5.373-12-12-12s-12 5.373-12 12c0 5.99 4.388 10.954 10.125 11.854v-8.385H7.078v-3.47h3.047V9.43c0-3.007 1.792-4.669 4.533-4.669 1.312 0 2.686.235 2.686.235v2.953H15.83c-1.491 0-1.956.925-1.956 1.874v2.25h3.328l-.532 3.47h-2.796v8.385C19.612 23.027 24 18.062 24 12.073z"/></svg>`,
        instagram: `<svg viewBox="0 0 24 24" fill="white" aria-hidden="true"><path d="M12 2.163c3.204 0 3.584.012 4.85.07 3.252.148 4.771 1.691 4.919 4.919.058 1.265.069 1.645.069 4.849 0 3.205-.012 3.584-.069 4.849-.149 3.225-1.664 4.771-4.919 4.919-1.266.058-1.644.07-4.85.07-3.204 0-3.584-.012-4.849-.07-3.26-.149-4.771-1.699-4.919-4.92-.058-1.265-.07-1.644-.07-4.849 0-3.204.013-3.583.07-4.849.149-3.227 1.664-4.771 4.919-4.919 1.266-.057 1.645-.069 4.849-.069zM12 0C8.741 0 8.333.014 7.053.072 2.695.272.273 2.69.073 7.052.014 8.333 0 8.741 0 12c0 3.259.014 3.668.072 4.948.2 4.358 2.618 6.78 6.98 6.98C8.333 23.986 8.741 24 12 24c3.259 0 3.668-.014 4.948-.072 4.354-.2 6.782-2.618 6.979-6.98.059-1.28.073-1.689.073-4.948 0-3.259-.014-3.667-.072-4.947-.196-4.354-2.617-6.78-6.979-6.98C15.668.014 15.259 0 12 0zm0 5.838a6.162 6.162 0 100 12.324 6.162 6.162 0 000-12.324zM12 16a4 4 0 110-8 4 4 0 010 8zm6.406-11.845a1.44 1.44 0 100 2.881 1.44 1.44 0 000-2.881z"/></svg>`,
        youtube: `<svg viewBox="0 0 24 24" fill="white" aria-hidden="true"><path d="M23.498 6.186a3.016 3.016 0 00-2.122-2.136C19.505 3.545 12 3.545 12 3.545s-7.505 0-9.377.505A3.017 3.017 0 00.502 6.186C0 8.07 0 12 0 12s0 3.93.502 5.814a3.016 3.016 0 002.122 2.136c1.871.505 9.376.505 9.376.505s7.505 0 9.377-.505a3.015 3.015 0 002.122-2.136C24 15.93 24 12 24 12s0-3.93-.502-5.814zM9.545 15.568V8.432L15.818 12l-6.273 3.568z"/></svg>`,
        tiktok: `<svg viewBox="0 0 24 24" fill="white" aria-hidden="true"><path d="M12.525.02c1.31-.02 2.61-.01 3.91-.02.08 1.53.63 3.09 1.75 4.17 1.12 1.11 2.7 1.62 4.24 1.79v4.03c-1.44-.05-2.89-.35-4.2-.97-.57-.26-1.1-.59-1.62-.93-.01 2.92.01 5.84-.02 8.75-.08 1.4-.54 2.79-1.35 3.94-1.31 1.92-3.58 3.17-5.91 3.21-1.43.08-2.86-.31-4.08-1.03-2.02-1.19-3.44-3.37-3.65-5.71-.02-.5-.03-1-.01-1.49.18-1.9 1.12-3.72 2.58-4.96 1.66-1.44 3.98-2.13 6.15-1.72.02 1.48-.04 2.96-.04 4.44-.99-.32-2.15-.23-3.02.37-.63.41-1.11 1.04-1.36 1.75-.21.51-.15 1.07-.14 1.61.24 1.64 1.82 3.02 3.5 2.87 1.12-.01 2.19-.66 2.77-1.61.19-.33.4-.67.41-1.06.1-1.79.06-3.57.07-5.36.01-4.03-.01-8.05.02-12.07z"/></svg>`,
        linkedin: `<svg viewBox="0 0 24 24" fill="white" aria-hidden="true"><path d="M20.447 20.452h-3.554v-5.569c0-1.328-.027-3.037-1.852-3.037-1.853 0-2.136 1.445-2.136 2.939v5.667H9.351V9h3.414v1.561h.046c.477-.9 1.637-1.85 3.37-1.85 3.601 0 4.267 2.37 4.267 5.455v6.286zM5.337 7.433a2.062 2.062 0 01-2.063-2.065 2.064 2.064 0 112.063 2.065zm1.782 13.019H3.555V9h3.564v11.452zM22.225 0H1.771C.792 0 0 .774 0 1.729v20.542C0 23.227.792 24 1.771 24h20.451C23.2 24 24 23.227 24 22.271V1.729C24 .774 23.2 0 22.222 0h.003z"/></svg>`,
        twitter: `<svg viewBox="0 0 24 24" fill="white" aria-hidden="true"><path d="M23.953 4.57a10 10 0 01-2.825.775 4.958 4.958 0 002.163-2.723c-.951.555-2.005.959-3.127 1.184a4.92 4.92 0 00-8.384 4.482C7.69 8.095 4.067 6.13 1.64 3.162a4.822 4.822 0 00-.666 2.475c0 1.71.87 3.213 2.188 4.096a4.904 4.904 0 01-2.228-.616v.06a4.923 4.923 0 003.946 4.827 4.996 4.996 0 01-2.212.085 4.936 4.936 0 004.604 3.417 9.867 9.867 0 01-6.102 2.105c-.39 0-.779-.023-1.17-.067a13.995 13.995 0 007.557 2.209c9.053 0 13.998-7.496 13.998-13.985 0-.21 0-.42-.015-.63A9.935 9.935 0 0024 4.59z"/></svg>`,
        telegram: `<svg viewBox="0 0 24 24" fill="white" aria-hidden="true"><path d="M11.944 0A12 12 0 000 12a12 12 0 0012 12 12 12 0 0012-12A12 12 0 0012 0a12 12 0 00-.056 0zm4.962 7.224c.1-.002.321.023.465.14a.506.506 0 01.171.325c.016.093.036.306.02.472-.18 1.898-.962 6.502-1.36 8.627-.168.9-.499 1.201-.82 1.23-.696.065-1.225-.46-1.9-.902-1.056-.693-1.653-1.124-2.678-1.8-1.185-.78-.417-1.21.258-1.91.177-.184 3.247-2.977 3.307-3.23.007-.032.014-.15-.056-.212s-.174-.041-.249-.024c-.106.024-1.793 1.14-5.061 3.345-.48.33-.913.49-1.302.48-.428-.008-1.252-.241-1.865-.44-.752-.245-1.349-.374-1.297-.789.027-.216.325-.437.893-.663 3.498-1.524 5.83-2.529 6.998-3.014 3.332-1.386 4.025-1.627 4.476-1.635z"/></svg>`,
      };
      return icons[platform] || `<svg viewBox="0 0 24 24" fill="white" aria-hidden="true"><path d="M3.9 12c0-1.71 1.39-3.1 3.1-3.1h4V7H7a5 5 0 000 10h4v-1.9H7c-1.71 0-3.1-1.39-3.1-3.1zM8 13h8v-2H8v2zm9-6h-4v1.9h4c1.71 0 3.1 1.39 3.1 3.1s-1.39 3.1-3.1 3.1h-4V17h4a5 5 0 000-10z"/></svg>`;
    },

    /**
     * Resolve social platform key from config key or URL (supports t.me, x.com, etc.)
     */
    getSocialKey(keyOrSocial, maybeSocial) {
      const known = new Set(['facebook', 'instagram', 'youtube', 'tiktok', 'linkedin', 'twitter', 'telegram']);
      let key = '';
      let social = maybeSocial;

      if (typeof keyOrSocial === 'string') {
        key = keyOrSocial.toLowerCase().trim();
      } else if (keyOrSocial && typeof keyOrSocial === 'object') {
        social = keyOrSocial;
      }

      if (key === 'x') return 'twitter';
      if (known.has(key)) return key;

      const url = String(social?.url || '').toLowerCase();
      if (url.includes('t.me/') || url.includes('telegram.me') || url.includes('telegram.org')) return 'telegram';
      if (url.includes('x.com/') || url.includes('twitter.com')) return 'twitter';
      if (url.includes('youtu.be/') || url.includes('youtube.com')) return 'youtube';
      if (url.includes('fb.com/') || url.includes('facebook.com')) return 'facebook';
      if (url.includes('instagram.com')) return 'instagram';
      if (url.includes('tiktok.com')) return 'tiktok';
      if (url.includes('linkedin.com')) return 'linkedin';

      return 'link';
    },

    /**
     * Bind delegated event listeners once
     */
    bindEvents() {
      if (this._eventsBound || !this.modal) return;
      this._eventsBound = true;

      this.modal.addEventListener('click', (e) => {
        const target = e.target.closest('[data-action]');
        if (!target) return;
        const action = target.dataset.action;
        if (action === 'close') this.close();
        else if (action === 'call') this.call(target.dataset.phone || '');
        else if (action === 'email') this.email(target.dataset.email || '');
        else if (action === 'whatsapp') this.whatsapp();
        else if (action === 'share') this.share();
      });

      this.modal.addEventListener('submit', (e) => {
        if (e.target && e.target.classList.contains('cm-form')) {
          this.submitForm(e);
        }
      });

      document.addEventListener('keydown', (e) => {
        if (e.key === 'Escape' && this.modal?.classList.contains('open')) {
          e.stopPropagation();
          this.close();
        }
      });
    },

    /**
     * Open contact modal (refreshes if brand config loaded after initial init)
     */
    open() {
      if (!this.modal) {
        this.init();
      } else if (this._lastRenderedBrandRef !== getBrand()) {
        this.refresh();
      }
      this.modal.classList.add('open');
      document.body.style.overflow = 'hidden';
      const closeBtn = this.modal.querySelector('.cm-close');
      if (closeBtn) closeBtn.focus();
    },

    /**
     * Close contact modal
     */
    close() {
      if (!this.modal) return;
      this.modal.classList.remove('open');
      document.body.style.overflow = '';
    },

    /**
     * Initiate phone call
     */
    call(number) {
      const cleaned = sanitizePhone(number);
      if (!cleaned) {
        notify('Phone number is unavailable.', 'warning');
        return;
      }
      global.location.href = `tel:${cleaned}`;
    },

    /**
     * Open email client
     */
    email(addressOverride, customBody) {
      const emails = ContactConfig.contact.emails;
      const target = addressOverride
        ? emails.find((e) => e && e.value === addressOverride) || { value: addressOverride }
        : emails[0];

      if (!target || (!target.mailto && !target.value)) {
        notify('No contact email address is configured.', 'warning');
        return;
      }

      const base = target.mailto && String(target.mailto).startsWith('mailto:')
        ? target.mailto
        : `mailto:${String(target.value).trim()}`;
      const subject = encodeURIComponent(`Inquiry about ${ContactConfig.company.name}`);
      const body = encodeURIComponent(
        customBody ||
        `Hello ${ContactConfig.company.name},\n\nI am interested in learning more about your properties.\n\nThank you!`
      );
      global.location.href = `${base}?subject=${subject}&body=${body}`;
    },

    /**
     * Open WhatsApp chat
     */
    whatsapp(customText) {
      const wa = ContactConfig.contact.whatsapp || {};
      const digits = String(wa.number || '').replace(/[^\d]/g, '');
      if (!digits) {
        notify('WhatsApp contact is not configured.', 'warning');
        return;
      }
      const text = customText || wa.message || `Hello ${ContactConfig.company.name}, I would like more information.`;
      const url = `https://wa.me/${digits}?text=${encodeURIComponent(text)}`;
      global.open(url, '_blank', 'noopener,noreferrer');
    },

    /**
     * Share via Web Share API or clipboard fallback
     */
    share() {
      const cfg = ContactConfig;
      const pageUrl = global.location ? global.location.href : '';
      const shareData = {
        title: cfg.company.name,
        text: `Check out ${cfg.company.fullName}`,
        url: pageUrl,
      };

      if (global.navigator?.share) {
        global.navigator.share(shareData).catch(() => {});
        return;
      }

      const copiedMsg = brandMessage('share.linkCopied', 'Link copied to clipboard!');
      if (global.navigator?.clipboard?.writeText) {
        global.navigator.clipboard.writeText(pageUrl)
          .then(() => notify(copiedMsg, 'success'))
          .catch(() => notify(`Copy this link: ${pageUrl}`, 'info'));
      } else {
        notify(`Copy this link: ${pageUrl}`, 'info');
      }
    },

    /**
     * Submit contact form:
     * - Validates required fields using Constraint Validation API.
     * - Collects all configured field names dynamically.
     * - POSTs JSON to contactForm.endpoint when a real endpoint is configured.
     * - Otherwise opens a pre-filled email or WhatsApp inquiry instead of faking success.
     */
    async submitForm(event) {
      event.preventDefault();
      const form = event.target;
      if (typeof form.reportValidity === 'function' && !form.reportValidity()) {
        return;
      }

      const formData = new FormData(form);
      const payload = {};
      for (const [k, v] of formData.entries()) {
        payload[k] = typeof v === 'string' ? v.trim() : v;
      }

      const formCfg = ContactConfig.contactForm;
      const endpoint = formCfg.endpoint;
      const statusEl = form.querySelector('.cm-form-status');
      const btn = form.querySelector('.cm-submit-btn');
      const originalText = btn ? btn.textContent : '';

      const setStatus = (msg, type) => {
        if (statusEl) {
          statusEl.textContent = msg;
          statusEl.dataset.type = type;
          statusEl.hidden = false;
        } else {
          notify(msg, type);
        }
      };

      // If no real backend endpoint is configured, hand off honestly to email or WhatsApp
      if (!isConfiguredEndpoint(endpoint)) {
        const lines = Object.entries(payload)
          .filter(([, v]) => v !== '')
          .map(([k, v]) => `${k.replace(/_/g, ' ')}: ${v}`);
        const summary = `Inquiry for ${ContactConfig.company.name}\n\n${lines.join('\n')}`;

        if (ContactConfig.contact.emails.length > 0) {
          setStatus('Opening your email client with your message…', 'info');
          this.email('', summary);
          return;
        }
        if (ContactConfig.contact.whatsapp?.enabled && ContactConfig.contact.whatsapp?.number) {
          setStatus('Opening WhatsApp with your message…', 'info');
          this.whatsapp(summary);
          return;
        }
        setStatus('Online submission is not configured yet. Please reach us by phone.', 'warning');
        return;
      }

      if (btn) {
        btn.textContent = '⏳ Sending…';
        btn.disabled = true;
      }

      try {
        const resp = await fetch(endpoint, {
          method: String(formCfg.method || 'POST').toUpperCase(),
          headers: { 'Content-Type': 'application/json', 'Accept': 'application/json' },
          body: JSON.stringify(payload),
        });

        if (!resp.ok) {
          throw new Error(`HTTP ${resp.status}`);
        }

        const successMsg = brandMessage('contact.messageSuccess', 'Message sent successfully!');
        setStatus('✅ ' + successMsg, 'success');
        form.reset();
        setTimeout(() => this.close(), 1200);
      } catch (error) {
        console.error('[Contact] Form submission failed:', error);
        const errMsg = brandMessage(
          'contact.messageError',
          'Could not send message. Please try emailing or calling us directly.'
        );
        setStatus('❌ ' + errMsg, 'error');
      } finally {
        if (btn) {
          btn.textContent = originalText;
          btn.disabled = false;
        }
      }
    },
  };

  // Inject styles in browser environment
  if (typeof document !== 'undefined' && document.head) {
    const existing = document.getElementById('contact-integration-styles');
    if (!existing) {
      const contactStyles = document.createElement('style');
      contactStyles.id = 'contact-integration-styles';
      contactStyles.textContent = `
        .contact-modal {
          position: fixed;
          inset: 0;
          z-index: 9999;
          display: none;
          align-items: center;
          justify-content: center;
          padding: 12px;
        }
        .contact-modal.open { display: flex; }
        .cm-overlay {
          position: absolute;
          inset: 0;
          background: rgba(0, 0, 0, 0.6);
          backdrop-filter: blur(4px);
        }
        .cm-content {
          position: relative;
          width: 100%;
          max-width: 480px;
          max-height: calc(100vh - 24px);
          background: var(--card, #fff);
          color: var(--t1, #222);
          border: 1px solid var(--b1, rgba(0,0,0,0.08));
          border-radius: 18px;
          box-shadow: 0 12px 38px rgba(0, 0, 0, 0.28);
          overflow: hidden;
          animation: cmScaleIn 0.25s ease;
        }
        @keyframes cmScaleIn {
          from { opacity: 0; transform: scale(0.95); }
          to { opacity: 1; transform: scale(1); }
        }
        .cm-header {
          display: flex;
          align-items: center;
          gap: 12px;
          padding: 16px;
          background: linear-gradient(135deg, var(--pri, #1a5276), var(--pri-d, #123b56));
          color: #fff;
        }
        .cm-logo {
          width: 42px;
          height: 42px;
          background: rgba(255, 255, 255, 0.95);
          border-radius: 10px;
          display: flex;
          align-items: center;
          justify-content: center;
          overflow: hidden;
          padding: 4px;
          flex-shrink: 0;
        }
        .cm-logo img { width: 100%; height: 100%; object-fit: contain; }
        .cm-title { min-width: 0; }
        .cm-title h3 { margin: 0; font-size: 16px; font-weight: 700; }
        .cm-title p { margin: 2px 0 0; font-size: 11px; opacity: 0.92; line-height: 1.35; }
        .cm-close {
          margin-left: auto;
          width: 30px;
          height: 30px;
          background: rgba(255, 255, 255, 0.2);
          border: none;
          border-radius: 50%;
          color: #fff;
          font-size: 15px;
          cursor: pointer;
          flex-shrink: 0;
          transition: background 0.2s;
        }
        .cm-close:hover { background: rgba(255, 255, 255, 0.34); }
        .cm-body {
          padding: 16px;
          overflow-y: auto;
          max-height: calc(100vh - 130px);
        }
        .cm-quick-actions {
          display: grid;
          grid-template-columns: repeat(2, 1fr);
          gap: 8px;
          margin-bottom: 16px;
        }
        .cm-action-btn {
          padding: 10px 14px;
          border: 1px solid var(--b1, #e5e7eb);
          border-radius: 8px;
          font-size: 12px;
          font-weight: 600;
          cursor: pointer;
          transition: transform 0.18s, box-shadow 0.18s, background 0.18s;
          background: var(--card2, #f4f5f7);
          color: var(--t1, #222);
        }
        .cm-action-btn.primary {
          border-color: transparent;
          background: linear-gradient(135deg, var(--pri, #1a5276), var(--pri-d, #123b56));
          color: #fff;
        }
        .cm-action-btn:hover {
          transform: translateY(-1px);
          box-shadow: 0 4px 12px rgba(0, 0, 0, 0.15);
        }
        .cm-section { margin-bottom: 16px; }
        .cm-section h4 {
          margin: 0 0 8px;
          font-size: 11px;
          font-weight: 700;
          color: var(--t2, #444);
          text-transform: uppercase;
          letter-spacing: 0.5px;
        }
        .cm-phones { display: flex; flex-direction: column; gap: 6px; }
        .cm-phone-item,
        .cm-email-item,
        .cm-whatsapp-item {
          width: 100%;
          text-align: left;
          font-family: inherit;
          padding: 10px 12px;
          background: var(--card2, #f9fafb);
          border: 1px solid var(--b1, #e5e7eb);
          border-radius: 8px;
          cursor: pointer;
          transition: background 0.18s, border-color 0.18s;
        }
        .cm-phone-item:hover,
        .cm-email-item:hover,
        .cm-whatsapp-item:hover {
          background: var(--inp, #f0f1f3);
          border-color: var(--pri-l, var(--pri, #1a5276));
        }
        .cm-phone-label,
        .cm-email-label,
        .cm-wa-label {
          font-size: 10px;
          color: var(--t2, #666);
          text-transform: uppercase;
          letter-spacing: 0.3px;
          margin-bottom: 2px;
        }
        .cm-phone-value,
        .cm-email-value,
        .cm-wa-value {
          font-size: 13px;
          font-weight: 600;
          color: var(--t1, #222);
          word-break: break-word;
        }
        .cm-info-box {
          padding: 10px 12px;
          background: var(--card2, #f9fafb);
          border: 1px solid var(--b1, #e5e7eb);
          border-radius: 8px;
          font-size: 12px;
          color: var(--t1, #222);
          margin-bottom: 8px;
        }
        .cm-website-link {
          display: inline-flex;
          align-items: center;
          gap: 6px;
          font-size: 12px;
          font-weight: 600;
          color: var(--pri-text, var(--pri, #1a5276));
          text-decoration: none;
        }
        .cm-website-link:hover { text-decoration: underline; }
        .cm-social {
          display: grid;
          grid-template-columns: repeat(auto-fill, minmax(140px, 1fr));
          gap: 8px;
        }
        .cm-social-link {
          display: flex;
          align-items: center;
          gap: 8px;
          padding: 9px 11px;
          background: var(--card2, #f9fafb);
          border: 1px solid var(--b1, #e5e7eb);
          border-radius: 8px;
          text-decoration: none;
          color: var(--t1, #222);
          font-size: 12px;
          font-weight: 500;
          transition: transform 0.18s, box-shadow 0.18s;
          overflow: hidden;
        }
        .cm-social-link span:last-child {
          overflow: hidden;
          text-overflow: ellipsis;
          white-space: nowrap;
        }
        .cm-social-link:hover {
          transform: translateY(-1px);
          box-shadow: 0 4px 12px rgba(0, 0, 0, 0.15);
        }
        .cm-social-icon {
          width: 28px;
          height: 28px;
          border-radius: 6px;
          display: flex;
          align-items: center;
          justify-content: center;
          flex-shrink: 0;
          background: var(--pri, #1a5276);
        }
        .cm-social-icon svg { width: 15px; height: 15px; }
        .cm-social-link[data-platform="facebook"] .cm-social-icon { background: #1877f2; }
        .cm-social-link[data-platform="instagram"] .cm-social-icon { background: linear-gradient(45deg, #f09433, #e6683c, #dc2743, #cc2366, #bc1888); }
        .cm-social-link[data-platform="youtube"] .cm-social-icon { background: #ff0000; }
        .cm-social-link[data-platform="tiktok"] .cm-social-icon { background: #111; }
        .cm-social-link[data-platform="linkedin"] .cm-social-icon { background: #0a66c2; }
        .cm-social-link[data-platform="twitter"] .cm-social-icon { background: #1da1f2; }
        .cm-social-link[data-platform="telegram"] .cm-social-icon { background: #26a5e4; }
        .cm-form { display: flex; flex-direction: column; gap: 10px; }
        .cm-form-group { display: flex; flex-direction: column; gap: 4px; }
        .cm-fieldset { border: none; padding: 0; margin: 0; }
        .cm-label { font-size: 11px; font-weight: 600; color: var(--t2, #555); }
        .cm-radio-group { display: flex; flex-wrap: wrap; gap: 8px; padding-top: 2px; }
        .cm-radio-opt {
          display: inline-flex;
          align-items: center;
          gap: 6px;
          padding: 7px 12px;
          border: 1px solid var(--b1, #e5e7eb);
          border-radius: 8px;
          background: var(--card2, #f9fafb);
          color: var(--t1, #222);
          font-size: 12px;
          cursor: pointer;
        }
        .cm-input,
        .cm-textarea {
          width: 100%;
          padding: 10px 12px;
          border: 1px solid var(--b1, #e5e7eb);
          border-radius: 8px;
          font-size: 13px;
          font-family: inherit;
          background: var(--inp, #fff);
          color: var(--t1, #222);
          outline: none;
          transition: border-color 0.2s;
        }
        .cm-input:focus,
        .cm-textarea:focus { border-color: var(--pri-l, var(--pri, #1a5276)); }
        .cm-textarea { resize: vertical; min-height: 80px; }
        .cm-submit-btn {
          padding: 12px 16px;
          background: linear-gradient(135deg, var(--pri, #1a5276), var(--pri-d, #123b56));
          color: #fff;
          border: none;
          border-radius: 8px;
          font-size: 13px;
          font-weight: 600;
          cursor: pointer;
          transition: transform 0.18s, box-shadow 0.18s;
        }
        .cm-submit-btn:hover {
          transform: translateY(-1px);
          box-shadow: 0 4px 14px var(--pri-a, rgba(0, 0, 0, 0.25));
        }
        .cm-submit-btn:disabled { opacity: 0.6; cursor: not-allowed; transform: none; }
        .cm-form-note {
          font-size: 11px;
          color: var(--t2, #666);
          text-align: center;
          margin: 0;
        }
        .cm-form-status {
          padding: 8px 10px;
          border-radius: 6px;
          font-size: 12px;
          background: var(--card2, #f4f5f7);
          border: 1px solid var(--b1, #e5e7eb);
        }
        .cm-form-status[data-type="success"] { border-color: #22c55e; color: #22c55e; }
        .cm-form-status[data-type="error"] { border-color: #ef4444; color: #ef4444; }
        .cm-form-status[data-type="warning"] { border-color: #f59e0b; color: #f59e0b; }
      `;
      document.head.appendChild(contactStyles);
    }

    const bootstrap = () => {
      Contact.init();
      if (global.BRAND_READY && typeof global.BRAND_READY.then === 'function') {
        global.BRAND_READY.then(() => Contact.refresh()).catch(() => {});
      }
    };

    if (document.readyState === 'loading') {
      document.addEventListener('DOMContentLoaded', bootstrap);
    } else {
      bootstrap();
    }

    global.addEventListener?.('brand-ready', () => Contact.refresh());
  }

  global.Contact = Contact;
  global.ContactConfig = ContactConfig;

  if (typeof module !== 'undefined' && module.exports) {
    module.exports = { Contact, ContactConfig };
  }
})(typeof window !== 'undefined' ? window : globalThis);
