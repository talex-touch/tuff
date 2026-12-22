import type {
  SandboxUiSpec,
  SandboxUiThemeSnapshot
} from '@talex-touch/utils/intelligence/intelligence-ui'
import { SANDBOX_UI_BRIDGE_CHANNEL } from '@talex-touch/utils/intelligence/intelligence-ui'

export interface SandboxGuestBootstrapOptions {
  nonce: string
  initialTheme: SandboxUiThemeSnapshot
  hasUserScript: boolean
  /** Names of top-level functions declared in `spec.jsFunctions` eligible for safe event delegation. */
  declaredClickFunctions?: readonly string[]
  /** Action IDs declared in `spec.actions` eligible for `window.tuffUI.invokeAction`. */
  declaredActionIds?: readonly string[]
  /** Require transient `navigator.userActivation.isActive` or delegated user gesture on bridge RPCs. */
  enforceUserActivation?: boolean
  /** Retained widget state hydrated into `window.tuffUI` BEFORE user scripts execute on reload. */
  initialState?: Record<string, unknown>
}

const PROMPT_ACTION_TIMEOUT_MS = 15000

/**
 * Generates the self-contained guest runtime JavaScript served exclusively via a host-created
 * `blob:` `<script src="blob:...">` tag (zero inline `<script>`, zero `eval`/`new Function`).
 */
export function buildSandboxGuestBootstrapScript(options: SandboxGuestBootstrapOptions): string {
  const configLiteral = JSON.stringify({
    channel: SANDBOX_UI_BRIDGE_CHANNEL,
    nonce: options.nonce,
    initialTheme: options.initialTheme,
    hasUserScript: options.hasUserScript,
    declaredClickFunctions: options.declaredClickFunctions ?? [],
    declaredActionIds: options.declaredActionIds ?? [],
    enforceUserActivation: options.enforceUserActivation !== false,
    initialState: options.initialState ?? {},
    promptTimeoutMs: PROMPT_ACTION_TIMEOUT_MS
  })

  return `(function () {
  'use strict';
  var CFG = ${configLiteral};
  var CHANNEL = CFG.channel;
  var NONCE = CFG.nonce;
  var FORBIDDEN_KEYS = { __proto__: 1, constructor: 1, prototype: 1 };
  var CSS_VAR_RE = /^--[a-zA-Z0-9_-]+$/;
  var UNSAFE_CSS_RE = /[{};<>\\r\\n]/;
  var ALLOWED_CLICK_FNS = Object.create(null);
  for (var fi = 0; fi < CFG.declaredClickFunctions.length; fi++) {
    var fnName = CFG.declaredClickFunctions[fi];
    if (typeof fnName === 'string' && fnName && !FORBIDDEN_KEYS[fnName]) {
      ALLOWED_CLICK_FNS[fnName] = true;
    }
  }
  var ALLOWED_ACTIONS = Object.create(null);
  for (var ai0 = 0; ai0 < CFG.declaredActionIds.length; ai0++) {
    var aid = CFG.declaredActionIds[ai0];
    if (typeof aid === 'string' && aid && !FORBIDDEN_KEYS[aid]) {
      ALLOWED_ACTIONS[aid] = true;
    }
  }
  var activeGestureDepth = 0;
  var nativeFnCall = Function.prototype.call;
  var nativeNavActivationDesc = (typeof Navigator !== 'undefined' && Navigator.prototype)
    ? Object.getOwnPropertyDescriptor(Navigator.prototype, 'userActivation')
    : null;
  var nativeNavActivationGetter = nativeNavActivationDesc && typeof nativeNavActivationDesc.get === 'function'
    ? nativeNavActivationDesc.get
    : null;
  var nativeUserActivationDesc = (typeof UserActivation !== 'undefined' && UserActivation.prototype)
    ? Object.getOwnPropertyDescriptor(UserActivation.prototype, 'isActive')
    : null;
  var nativeUserActivationIsActiveGetter = nativeUserActivationDesc && typeof nativeUserActivationDesc.get === 'function'
    ? nativeUserActivationDesc.get
    : null;

  function hasTransientUserActivation() {
    if (activeGestureDepth > 0) return true;
    try {
      if (typeof navigator !== 'undefined' && nativeNavActivationGetter) {
        var ua = nativeFnCall.call(nativeNavActivationGetter, navigator);
        if (ua && nativeUserActivationIsActiveGetter) {
          return nativeFnCall.call(nativeUserActivationIsActiveGetter, ua) === true;
        }
        return Boolean(ua && ua.isActive === true);
      }
    } catch (_) {
      return false;
    }
    return false;
  }

  function requireUserActivation(apiName) {
    if (!CFG.enforceUserActivation) return true;
    if (hasTransientUserActivation()) return true;
    post('activationBlocked', { api: apiName });
    return false;
  }

  var currentTheme = CFG.initialTheme;
  var themeListeners = [];
  var stateStore = Object.create(null);
  if (CFG.initialState && typeof CFG.initialState === 'object') {
    var initStateKeys = Object.keys(CFG.initialState);
    for (var si = 0; si < initStateKeys.length; si++) {
      var initKey = initStateKeys[si];
      if (initKey && !FORBIDDEN_KEYS[initKey]) {
        stateStore[initKey] = CFG.initialState[initKey];
      }
    }
  }
  var pendingActions = Object.create(null);
  var appliedVarKeys = Object.create(null);
  var actionSeq = 0;
  var readySent = false;
  var measureRaf = 0;

  function post(type, payload) {
    try {
      var msg = { channel: CHANNEL, nonce: NONCE, type: type };
      if (payload && typeof payload === 'object') {
        var keys = Object.keys(payload);
        for (var i = 0; i < keys.length; i++) {
          msg[keys[i]] = payload[keys[i]];
        }
      }
      window.parent.postMessage(msg, '*');
    } catch (_) {
      // Parent window unavailable during teardown.
    }
  }

  function isSafeHttpUrl(raw) {
    if (typeof raw !== 'string') return null;
    var trimmed = raw.trim();
    if (!trimmed) return null;
    try {
      var parsed = new URL(trimmed);
      if ((parsed.protocol === 'https:' || parsed.protocol === 'http:') && parsed.hostname.length > 0) {
        return parsed.href;
      }
    } catch (_) {
      return null;
    }
    return null;
  }

  function cloneTheme(theme) {
    var vars = {};
    if (theme && theme.vars && typeof theme.vars === 'object') {
      var keys = Object.keys(theme.vars);
      for (var i = 0; i < keys.length; i++) {
        vars[keys[i]] = theme.vars[keys[i]];
      }
    }
    return {
      appearance: theme && theme.appearance === 'dark' ? 'dark' : 'light',
      reducedMotion: Boolean(theme && theme.reducedMotion),
      vars: vars
    };
  }

  function applyTheme(nextTheme) {
    if (!nextTheme || typeof nextTheme !== 'object') return;
    var appearance = nextTheme.appearance === 'dark' ? 'dark' : 'light';
    var reducedMotion = Boolean(nextTheme.reducedMotion);
    var root = document.documentElement;
    if (root) {
      root.setAttribute('data-theme', appearance);
      root.setAttribute('data-reduced-motion', reducedMotion ? 'true' : 'false');
      root.style.colorScheme = appearance;

      var nextVars = nextTheme.vars && typeof nextTheme.vars === 'object' ? nextTheme.vars : {};
      var nextSeen = Object.create(null);
      var varKeys = Object.keys(nextVars);
      for (var i = 0; i < varKeys.length; i++) {
        var key = varKeys[i];
        var val = nextVars[key];
        if (!CSS_VAR_RE.test(key) || typeof val !== 'string' || UNSAFE_CSS_RE.test(val)) continue;
        root.style.setProperty(key, val);
        appliedVarKeys[key] = true;
        nextSeen[key] = true;
      }
      var oldKeys = Object.keys(appliedVarKeys);
      for (var j = 0; j < oldKeys.length; j++) {
        if (!nextSeen[oldKeys[j]]) {
          root.style.removeProperty(oldKeys[j]);
          delete appliedVarKeys[oldKeys[j]];
        }
      }
    }

    currentTheme = cloneTheme(nextTheme);
    var snapshot = cloneTheme(currentTheme);
    var listeners = themeListeners.slice();
    for (var k = 0; k < listeners.length; k++) {
      try {
        listeners[k](snapshot);
      } catch (err) {
        reportError(err, 'runtime');
      }
    }
  }

  function reportError(err, kind, extra) {
    var message = '';
    if (typeof err === 'string') {
      message = err;
    } else if (err && typeof err.message === 'string' && err.message) {
      message = err.message;
    } else {
      try {
        message = String(err);
      } catch (_) {
        message = 'Unknown sandbox error';
      }
    }
    var info = {
      message: message || 'Unknown sandbox error',
      kind: kind || 'runtime'
    };
    if (extra && typeof extra.source === 'string' && extra.source) info.source = extra.source;
    if (extra && typeof extra.line === 'number' && isFinite(extra.line)) info.line = extra.line;
    if (extra && typeof extra.column === 'number' && isFinite(extra.column)) info.column = extra.column;
    post('error', { error: info });
  }

  function measureHeightNow() {
    measureRaf = 0;
    var docEl = document.documentElement;
    var body = document.body;
    if (!docEl || !body) return;

    var padTop = 0;
    var padBottom = 0;
    try {
      var style = window.getComputedStyle(docEl);
      padTop = parseFloat(style.paddingTop) || 0;
      padBottom = parseFloat(style.paddingBottom) || 0;
    } catch (_) {
      padTop = 0;
      padBottom = 0;
    }

    var bodyRectHeight = 0;
    try {
      bodyRectHeight = body.getBoundingClientRect().height || 0;
    } catch (_) {
      bodyRectHeight = 0;
    }

    var contentHeight = Math.max(body.scrollHeight || 0, Math.ceil(bodyRectHeight));
    var total = Math.ceil(contentHeight + padTop + padBottom);
    if (total > 0 && isFinite(total)) {
      post('height', { height: total });
    }
  }

  function scheduleMeasure() {
    if (measureRaf) return;
    if (typeof window.requestAnimationFrame === 'function') {
      measureRaf = window.requestAnimationFrame(measureHeightNow);
    } else {
      measureHeightNow();
    }
  }

  function signalReadyOnce() {
    if (readySent) return;
    readySent = true;
    measureHeightNow();
    post('ready', {});
  }

  // Diagnostic listeners installed BEFORE any user code runs.
  window.addEventListener('error', function (event) {
    var errObj = event && event.error ? event.error : (event && event.message) || 'Runtime error';
    reportError(errObj, 'runtime', {
      source: event && typeof event.filename === 'string' ? event.filename : undefined,
      line: event && typeof event.lineno === 'number' ? event.lineno : undefined,
      column: event && typeof event.colno === 'number' ? event.colno : undefined
    });
  });

  window.addEventListener('unhandledrejection', function (event) {
    var reason = event && 'reason' in event ? event.reason : 'Unhandled promise rejection';
    reportError(reason, 'rejection');
  });

  window.addEventListener('securitypolicyviolation', function (event) {
    var directive = (event && (event.violatedDirective || event.effectiveDirective)) || 'csp';
    reportError('Blocked by sandbox CSP: ' + directive, 'csp', {
      source: event && typeof event.blockedURI === 'string' ? event.blockedURI : undefined,
      line: event && typeof event.lineNumber === 'number' ? event.lineNumber : undefined,
      column: event && typeof event.columnNumber === 'number' ? event.columnNumber : undefined
    });
  });

  // Host <-> Guest verified message receiver.
  window.addEventListener('message', function (event) {
    if (event.source !== window.parent) return;
    var data = event.data;
    if (!data || typeof data !== 'object') return;
    if (data.channel !== CHANNEL || data.nonce !== NONCE) return;

    if (data.type === 'theme' && data.theme) {
      applyTheme(data.theme);
      return;
    }

    if (data.type === 'actionResult' && typeof data.requestId === 'string') {
      var pending = pendingActions[data.requestId];
      if (pending) {
        delete pendingActions[data.requestId];
        if (pending.timer) clearTimeout(pending.timer);
        var resPayload = {
          ok: Boolean(data.ok),
          error: typeof data.error === 'string' ? data.error : undefined
        };
        if ('data' in data) resPayload.data = data.data;
        if (typeof data.errorCode === 'string') resPayload.errorCode = data.errorCode;
        pending.resolve(resPayload);
      }
      return;
    }

    if (data.type === 'stateRestore' && data.state && typeof data.state === 'object') {
      var keys = Object.keys(data.state);
      for (var i = 0; i < keys.length; i++) {
        var key = keys[i];
        if (!key || FORBIDDEN_KEYS[key]) continue;
        stateStore[key] = data.state[key];
      }
    }
  });

  // T3 Fullscreen interception: emit bridge message instead of triggering macOS native Space.
  var interceptEnterFullscreen = function () {
    post('fullscreen', { requested: true });
    return Promise.resolve();
  };
  var interceptExitFullscreen = function () {
    post('fullscreen', { requested: false });
    return Promise.resolve();
  };
  if (typeof Element !== 'undefined' && Element.prototype) {
    var enterNames = [
      'requestFullscreen',
      'webkitRequestFullscreen',
      'mozRequestFullScreen',
      'msRequestFullscreen'
    ];
    for (var ei = 0; ei < enterNames.length; ei++) {
      try {
        Object.defineProperty(Element.prototype, enterNames[ei], {
          configurable: true,
          writable: true,
          value: interceptEnterFullscreen
        });
      } catch (defineErr) {
        void defineErr;
      }
    }
  }
  if (typeof Document !== 'undefined' && Document.prototype) {
    var exitNames = ['exitFullscreen', 'webkitExitFullscreen'];
    for (var xi = 0; xi < exitNames.length; xi++) {
      try {
        Object.defineProperty(Document.prototype, exitNames[xi], {
          configurable: true,
          writable: true,
          value: interceptExitFullscreen
        });
      } catch (defineErr) {
        void defineErr;
      }
    }
  }

  // Host bridge API (window.tuffUI + OIU-compatible window.Websandbox).
  var tuffUI = Object.freeze({
    sendPrompt: function (input) {
      if (!requireUserActivation('sendPrompt')) {
        return Promise.resolve({ ok: false, error: 'sendPrompt requires explicit user activation.' });
      }
      var text = typeof input === 'string'
        ? input
        : (input && typeof input === 'object' && typeof input.text === 'string' ? input.text : '');
      var attachState = Boolean(input && typeof input === 'object' && input.attachState === true);
      var trimmed = text.trim();
      if (!trimmed) {
        return Promise.resolve({ ok: false, error: 'Prompt text must be non-empty.' });
      }
      var requestId = 'req-' + (++actionSeq);
      return new Promise(function (resolve) {
        var timer = setTimeout(function () {
          if (pendingActions[requestId]) {
            delete pendingActions[requestId];
            resolve({ ok: false, error: 'Prompt request timed out.' });
          }
        }, CFG.promptTimeoutMs);
        pendingActions[requestId] = { resolve: resolve, timer: timer };
        var payload = { text: trimmed, requestId: requestId };
        if (attachState) payload.state = Object.assign({}, stateStore);
        post('sendPrompt', payload);
      });
    },
    invokeAction: function (input, maybeArgs) {
      if (!requireUserActivation('invokeAction')) {
        return Promise.resolve({ ok: false, errorCode: 'NOT_USER_ACTIVATED', error: 'invokeAction requires explicit user activation.' });
      }
      var actionId = typeof input === 'string'
        ? input.trim()
        : (input && typeof input === 'object' && typeof input.actionId === 'string' ? input.actionId.trim() : '');
      var args = typeof input === 'string'
        ? (maybeArgs && typeof maybeArgs === 'object' ? maybeArgs : {})
        : (input && typeof input === 'object' && input.args && typeof input.args === 'object' ? input.args : {});
      if (!actionId || FORBIDDEN_KEYS[actionId] || !ALLOWED_ACTIONS[actionId]) {
        return Promise.resolve({ ok: false, errorCode: 'NOT_DECLARED', error: 'Action is not declared in this card allowlist.' });
      }
      var requestId = 'act-' + (++actionSeq);
      return new Promise(function (resolve) {
        var timer = setTimeout(function () {
          if (pendingActions[requestId]) {
            delete pendingActions[requestId];
            resolve({ ok: false, errorCode: 'TIMED_OUT', error: 'Action request timed out.' });
          }
        }, CFG.promptTimeoutMs);
        pendingActions[requestId] = { resolve: resolve, timer: timer };
        post('invokeAction', { actionId: actionId, args: args, requestId: requestId, userActivated: true });
      });
    },
    openLink: function (input) {
      if (!requireUserActivation('openLink')) {
        return Promise.resolve({ ok: false, error: 'openLink requires explicit user activation.' });
      }
      var raw = typeof input === 'string'
        ? input
        : (input && typeof input === 'object' && typeof input.url === 'string' ? input.url : '');
      var safeUrl = isSafeHttpUrl(raw);
      if (!safeUrl) {
        return Promise.resolve({ ok: false, error: 'Blocked unsafe URL.' });
      }
      post('openLink', { url: safeUrl });
      return Promise.resolve({ ok: true });
    },
    copy: function (text) {
      if (!requireUserActivation('copy')) {
        return Promise.resolve({ ok: false, error: 'copy requires explicit user activation.' });
      }
      var value = typeof text === 'string' ? text : String(text == null ? '' : text);
      post('copy', { text: value });
      return Promise.resolve({ ok: true });
    },
    getTheme: function () {
      return cloneTheme(currentTheme);
    },
    onThemeChange: function (listener) {
      if (typeof listener !== 'function') return function () {};
      themeListeners.push(listener);
      return function () {
        var idx = themeListeners.indexOf(listener);
        if (idx >= 0) themeListeners.splice(idx, 1);
      };
    },
    setState: function (key, value) {
      if (typeof key !== 'string' || value === undefined) return;
      var trimmed = key.trim();
      if (!trimmed || FORBIDDEN_KEYS[trimmed]) return;
      var normalized;
      try {
        var serialized = JSON.stringify(value);
        if (typeof serialized !== 'string') return;
        normalized = JSON.parse(serialized);
      } catch (_) {
        return;
      }
      stateStore[trimmed] = normalized;
      post('state', { key: trimmed, value: normalized });
    },
    getState: function (key) {
      if (typeof key !== 'string') return undefined;
      return Object.prototype.hasOwnProperty.call(stateStore, key) ? stateStore[key] : undefined;
    }
  });

  try {
    Object.defineProperty(window, 'tuffUI', {
      configurable: false,
      enumerable: true,
      writable: false,
      value: tuffUI
    });
  } catch (_) {
    window.tuffUI = tuffUI;
  }

  var websandboxCompat = Object.freeze({
    connection: Object.freeze({
      remote: Object.freeze({
        sendPrompt: function (payload) { return tuffUI.sendPrompt(payload); },
        openLink: function (payload) { return tuffUI.openLink(payload); }
      })
    })
  });
  try {
    Object.defineProperty(window, 'Websandbox', {
      configurable: false,
      enumerable: true,
      writable: false,
      value: websandboxCompat
    });
  } catch (_) {
    window.Websandbox = websandboxCompat;
  }

  function invokeDelegatedHandler(delegateEl, fnAttr, argsAttr, event) {
    var fnName = delegateEl.getAttribute(fnAttr) || '';
    if (!fnName || !ALLOWED_CLICK_FNS[fnName] || FORBIDDEN_KEYS[fnName]) return false;
    var fn = window[fnName];
    if (typeof fn !== 'function') return false;
    var args = [];
    var rawArgs = delegateEl.getAttribute(argsAttr);
    if (rawArgs) {
      try {
        var parsed = JSON.parse(rawArgs);
        if (Array.isArray(parsed)) {
          for (var ai = 0; ai < parsed.length; ai++) {
            var item = parsed[ai];
            if (item && typeof item === 'object' && item.__tuffRef === 'this') {
              args.push(delegateEl);
            } else if (item && typeof item === 'object' && item.__tuffRef === 'event') {
              args.push(event);
            } else {
              args.push(item);
            }
          }
        }
      } catch (parseErr) {
        reportError(parseErr, 'runtime');
      }
    }
    activeGestureDepth += 1;
    try {
      fn.apply(delegateEl, args);
    } catch (err) {
      reportError(err, 'runtime');
    } finally {
      activeGestureDepth -= 1;
    }
    return true;
  }

  // T3 Anchor Interception + safe declared-function event delegation + Image click-to-lightbox.
  document.addEventListener('click', function (event) {
    var target = event && event.target;
    if (!target || typeof target.closest !== 'function') return;

    // 1. Intercept ALL <a> clicks before default navigation can blank the card.
    var anchor = target.closest('a');
    if (anchor) {
      var href = anchor.getAttribute('href') || '';
      if (href.charAt(0) === '#') {
        return;
      }
      event.preventDefault();
      event.stopPropagation();
      var safeUrl = isSafeHttpUrl(href);
      if (safeUrl) {
        post('openLink', { url: safeUrl });
      }
      return;
    }

    // 2. Safe click delegation for rewritten declared jsFunctions handlers (no unsafe-inline).
    var delegateEl = target.closest('[data-tuff-click-fn]');
    if (delegateEl) {
      invokeDelegatedHandler(delegateEl, 'data-tuff-click-fn', 'data-tuff-click-args', event);
      return;
    }

    // 3. Optional T3 image click-to-lightbox when image is not inside an interactive control.
    if (target.tagName === 'IMG' && !target.closest('button, label, [role="button"]')) {
      var src = target.currentSrc || target.getAttribute('src') || '';
      if (src) {
        var alt = target.getAttribute('alt');
        var payload = { src: src };
        if (typeof alt === 'string' && alt.length > 0) payload.alt = alt;
        post('imageClick', payload);
      }
    }
  }, true);

  document.addEventListener('input', function (event) {
    var target = event && event.target;
    if (!target || typeof target.closest !== 'function') return;
    var delegateEl = target.closest('[data-tuff-input-fn]');
    if (delegateEl) {
      invokeDelegatedHandler(delegateEl, 'data-tuff-input-fn', 'data-tuff-input-args', event);
    }
  }, true);

  document.addEventListener('change', function (event) {
    var target = event && event.target;
    if (!target || typeof target.closest !== 'function') return;
    var delegateEl = target.closest('[data-tuff-change-fn]');
    if (delegateEl) {
      invokeDelegatedHandler(delegateEl, 'data-tuff-change-fn', 'data-tuff-change-args', event);
    }
  }, true);

  document.addEventListener('submit', function (event) {
    var target = event && event.target;
    if (!target || typeof target.closest !== 'function') return;
    var delegateEl = target.closest('[data-tuff-submit-fn]');
    if (delegateEl) {
      event.preventDefault();
      invokeDelegatedHandler(delegateEl, 'data-tuff-submit-fn', 'data-tuff-submit-args', event);
    }
  }, true);

  // Forward Escape from focused guest iframe so host expanded modals/lightboxes can dismiss.
  document.addEventListener('keydown', function (event) {
    if (event && event.key === 'Escape' && !event.defaultPrevented) {
      post('fullscreen', { requested: false });
    }
  });

  // Height observers.
  if (typeof ResizeObserver === 'function' && document.body) {
    try {
      new ResizeObserver(scheduleMeasure).observe(document.body);
    } catch (obsErr) {
      void obsErr;
    }
  }
  window.addEventListener('resize', scheduleMeasure);
  window.addEventListener('load', scheduleMeasure);

  // Private hooks consumed by the optional second blob script (userCodeBlobUrl).
  if (CFG.hasUserScript) {
    Object.defineProperty(window, '__tuffUiReportError', {
      configurable: true,
      enumerable: false,
      writable: false,
      value: function (nonceArg, err) {
        if (nonceArg !== NONCE) return;
        reportError(err, 'runtime');
      }
    });
    Object.defineProperty(window, '__tuffUiCompleteUserScript', {
      configurable: true,
      enumerable: false,
      writable: false,
      value: function (nonceArg) {
        if (nonceArg !== NONCE) return;
        try { delete window.__tuffUiCompleteUserScript; } catch (delErr) { void delErr; }
        try { delete window.__tuffUiReportError; } catch (delErr2) { void delErr2; }
        signalReadyOnce();
      }
    });
  } else {
    signalReadyOnce();
  }
})();
`
}

/**
 * Generates the optional second classic `blob:` script containing `spec.jsFunctions`
 * in classic global scope followed by sequential guarded `spec.jsExpressions` invocations.
 * Returns `null` when the spec has no executable JS.
 */
export function buildSandboxUserCodeScript(
  spec: Pick<SandboxUiSpec, 'jsFunctions' | 'jsExpressions'>,
  nonce: string
): string | null {
  const fnBlock = spec.jsFunctions?.trim() ?? ''
  const exprList = (spec.jsExpressions ?? [])
    .map((expr) => (typeof expr === 'string' ? expr.trim() : ''))
    .filter((expr) => expr.length > 0)

  if (!fnBlock && exprList.length === 0) {
    return null
  }

  const nonceLiteral = JSON.stringify(nonce)
  const parts: string[] = []

  if (fnBlock) {
    parts.push(fnBlock)
  }

  parts.push('try {')
  for (const expr of exprList) {
    parts.push(
      `  try {\n${expr}\n  } catch (__tuffExprErr) {\n    if (typeof window.__tuffUiReportError === 'function') window.__tuffUiReportError(${nonceLiteral}, __tuffExprErr);\n  }`
    )
  }
  parts.push(
    `} finally {\n  if (typeof window.__tuffUiCompleteUserScript === 'function') window.__tuffUiCompleteUserScript(${nonceLiteral});\n}`
  )

  return parts.join('\n\n')
}
