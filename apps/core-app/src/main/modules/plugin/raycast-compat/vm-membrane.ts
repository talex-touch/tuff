import type { RaycastApiBridgeContext } from './api-bridge'
import type { RaycastElement, RaycastNode } from './types'
import crypto from 'node:crypto'
import vm from 'node:vm'
import {
  Alert,
  Image,
  Keyboard,
  LaunchType,
  PopToRootType,
  RAYCAST_INTRINSIC,
  Toast
} from './api-bridge'
import { RaycastColor, RaycastIcon } from './icon-and-color'
import { RAYCAST_ELEMENT_SYMBOL, RAYCAST_FRAGMENT_SYMBOL, RaycastSecurityError } from './types'

export const RAYCAST_MAX_SERIALIZED_TREE_BYTES = 2 * 1024 * 1024 // 2 MiB

/**
 * Pure VM-realm bootstrap evaluated inside `vm.createContext(Object.create(null), {
 *   codeGeneration: { strings: false, wasm: false },
 *   microtaskMode: 'afterEvaluate'
 * })`.
 *
 * Security invariants:
 * - ZERO host-realm functions or objects are EVER passed into the VM realm (`initMembrane`
 *   takes ONLY a single primitive JSON string `configJson`).
 * - Because zero host JS frames can ever be on the VM call stack, even JIT-warmed stack-overflow
 *   probes can only ever produce a VM-realm `RangeError` (whose `.constructor.constructor` is
 *   the VM-realm `Function`, blocked by `codeGeneration: { strings: false }`).
 * - Host I/O crosses the boundary exclusively via a pure JSON inbox/outbox protocol returned
 *   as a primitive JSON string from the trampoline.
 * - `globalThis.globalThis` and the random-keyed trampoline binding are locked non-writable
 *   and non-configurable, and the trampoline is invoked by direct identifier (never via
 *   mutable `globalThis[...]` property lookup).
 */
const VM_MEMBRANE_BOOTSTRAP = `
(function initMembrane(configJson) {
  'use strict';

  const _JSON_parse = JSON.parse;
  const _JSON_stringify = JSON.stringify;
  const _Promise = Promise;
  const _Error = Error;
  const _Object = Object;
  const _Object_freeze = Object.freeze;
  const _Object_keys = Object.keys;
  const _Object_defineProperty = Object.defineProperty;
  const _Object_prototype_toString = Object.prototype.toString;
  const _Array_isArray = Array.isArray;
  const _Map = Map;
  const _Set = Set;
  const _String = String;
  const _Number = Number;
  const _Boolean = Boolean;
  const _Symbol_for = Symbol.for;

  const config = _JSON_parse(configJson);
  const ELEMENT_SYM = _Symbol_for('tuff.raycast.vm.element');
  const FRAGMENT_SYM = _Symbol_for('tuff.raycast.vm.fragment');
  const FORBIDDEN_KEYS = new _Set(['__proto__', 'prototype', 'constructor']);

  const MAX_HOOK_SLOTS = 64;
  const MAX_STATE_UPDATES = 16;
  const MAX_RENDER_PASSES = 8;
  const MAX_RENDER_DEPTH = 32;
  const MAX_RENDER_NODES = 2000;
  const MAX_NAV_DEPTH = 16;
  const MAX_OUTBOX_LOGS = 100;
  const MAX_PENDING_ASYNC_CALLS = 64;

  // Lock globalThis itself so guest code cannot hijack globalThis with a Proxy
  _Object_defineProperty(globalThis, 'globalThis', {
    value: globalThis,
    writable: false,
    configurable: false,
    enumerable: false
  });

  function makeVmError(code, message) {
    const err = new _Error(_String(message || code || 'RAYCAST_ERROR'));
    if (code) err.code = _String(code);
    return err;
  }

  function safeSerializeForLog(value) {
    if (typeof value === 'string') return value;
    if (value === null || value === undefined || typeof value === 'number' || typeof value === 'boolean') {
      return _String(value);
    }
    try {
      const seen = new _Set();
      const json = _JSON_stringify(value, function (_k, v) {
        if (v && typeof v === 'object') {
          if (seen.has(v)) return '[Circular]';
          seen.add(v);
        }
        if (typeof v === 'bigint') return _String(v);
        if (typeof v === 'function') return '[Function]';
        return v;
      });
      return json === undefined ? _String(value) : json;
    } catch (_err) {
      return '[Unserializable]';
    }
  }

  // ---- Pure VM-realm Outboxes (drained strictly as JSON after runInContext) ----
  const logOutbox = [];
  const asyncOutbox = [];
  const settledRunsOutbox = [];
  let asyncCallSeq = 0;
  const pendingAsyncCalls = new _Map();

  function enqueueAsyncCall(op, payload) {
    if (pendingAsyncCalls.size >= MAX_PENDING_ASYNC_CALLS) {
      return _Promise.reject(
        makeVmError('RAYCAST_ASYNC_LIMIT_EXCEEDED', 'Too many concurrent host API calls in sandbox')
      );
    }
    return new _Promise(function (resolve, reject) {
      asyncCallSeq += 1;
      const callId = 'async-' + asyncCallSeq;
      pendingAsyncCalls.set(callId, { resolve: resolve, reject: reject });
      asyncOutbox.push({
        callId: callId,
        op: op,
        payload: payload === undefined ? null : payload
      });
    });
  }

  function buildEnvelope(body) {
    const envelope = {
      ok: _Boolean(body.ok),
      logs: logOutbox.splice(0, logOutbox.length),
      asyncCalls: asyncOutbox.splice(0, asyncOutbox.length),
      settledRuns: settledRunsOutbox.splice(0, settledRunsOutbox.length)
    };
    const keys = _Object_keys(body);
    for (let i = 0; i < keys.length; i += 1) {
      const k = keys[i];
      if (k !== 'ok') envelope[k] = body[k];
    }
    return _JSON_stringify(envelope);
  }

  // ---- Pure VM-realm Element & Hooks Runtime ----
  function createElement(type, rawProps) {
    const propsObj = {};
    let key;
    if (rawProps && typeof rawProps === 'object') {
      const keys = _Object_keys(rawProps);
      for (let i = 0; i < keys.length; i += 1) {
        const k = keys[i];
        if (FORBIDDEN_KEYS.has(k)) continue;
        if (k === 'key') {
          const kv = rawProps[k];
          if (typeof kv === 'string' || typeof kv === 'number' || kv === null) key = kv;
          continue;
        }
        propsObj[k] = rawProps[k];
      }
    }
    const restCount = arguments.length - 2;
    if (restCount === 1) {
      propsObj.children = arguments[2];
    } else if (restCount > 1) {
      const children = [];
      for (let i = 2; i < arguments.length; i += 1) {
        children.push(arguments[i]);
      }
      propsObj.children = children;
    }
    const el = {
      $$typeof: ELEMENT_SYM,
      type: type,
      props: _Object_freeze(propsObj)
    };
    if (key !== undefined) el.key = key;
    return _Object_freeze(el);
  }

  function jsxFactory(type, props, key) {
    if (key !== undefined && props && typeof props === 'object') {
      const merged = {};
      const keys = _Object_keys(props);
      for (let i = 0; i < keys.length; i += 1) {
        const k = keys[i];
        if (!FORBIDDEN_KEYS.has(k)) merged[k] = props[k];
      }
      merged.key = key;
      return createElement(type, merged);
    }
    return createElement(type, props);
  }

  const hookSlots = [];
  const pendingEffects = [];
  const effectCleanups = new _Map();
  let hookCursor = 0;
  let hookDirty = false;
  let stateUpdatesInCycle = 0;

  function nextHookSlot() {
    if (hookCursor >= MAX_HOOK_SLOTS) {
      throw makeVmError('HOOK_LIMIT_EXCEEDED', 'Component exceeded maximum hook slots');
    }
    const idx = hookCursor;
    hookCursor += 1;
    return idx;
  }

  function depsChanged(prev, next) {
    if (!prev || !next) return true;
    if (prev.length !== next.length) return true;
    for (let i = 0; i < prev.length; i += 1) {
      if (!_Object.is(prev[i], next[i])) return true;
    }
    return false;
  }

  function useState(initial) {
    const idx = nextHookSlot();
    if (idx >= hookSlots.length) {
      hookSlots[idx] = typeof initial === 'function' ? initial() : initial;
    }
    function setState(next) {
      stateUpdatesInCycle += 1;
      if (stateUpdatesInCycle > MAX_STATE_UPDATES) {
        throw makeVmError('INFINITE_STATE_LOOP', 'Component exceeded max state updates per render cycle');
      }
      const prev = hookSlots[idx];
      const computed = typeof next === 'function' ? next(prev) : next;
      if (!_Object.is(prev, computed)) {
        hookSlots[idx] = computed;
        hookDirty = true;
      }
    }
    return [hookSlots[idx], setState];
  }

  function useReducer(reducer, initialState) {
    const pair = useState(initialState);
    function dispatch(action) {
      pair[1](function (prev) {
        return reducer(prev, action);
      });
    }
    return [pair[0], dispatch];
  }

  function useMemo(factory, deps) {
    const idx = nextHookSlot();
    const existing = hookSlots[idx];
    if (!existing || depsChanged(existing.deps, deps)) {
      const val = factory();
      hookSlots[idx] = { value: val, deps: deps };
      return val;
    }
    return existing.value;
  }

  function useCallback(fn, deps) {
    return useMemo(function () { return fn; }, deps);
  }

  function useRef(initial) {
    const idx = nextHookSlot();
    if (idx >= hookSlots.length) {
      hookSlots[idx] = { current: initial };
    }
    return hookSlots[idx];
  }

  function useEffect(effect, deps) {
    const idx = nextHookSlot();
    const existing = hookSlots[idx];
    if (!existing || depsChanged(existing.deps, deps)) {
      pendingEffects.push({ slotIndex: idx, effect: effect, deps: deps });
    }
  }

  function flushEffects() {
    const batch = pendingEffects.splice(0, pendingEffects.length);
    for (let i = 0; i < batch.length; i += 1) {
      const entry = batch[i];
      const prevCleanup = effectCleanups.get(entry.slotIndex);
      if (prevCleanup) {
        try { prevCleanup(); } catch (_e) {}
        effectCleanups.delete(entry.slotIndex);
      }
      hookSlots[entry.slotIndex] = { deps: entry.deps };
      const cleanup = entry.effect();
      if (typeof cleanup === 'function') {
        effectCleanups.set(entry.slotIndex, cleanup);
      }
    }
  }

  const reactShim = _Object_freeze({
    createElement: createElement,
    Fragment: FRAGMENT_SYM,
    useState: useState,
    useReducer: useReducer,
    useMemo: useMemo,
    useCallback: useCallback,
    useRef: useRef,
    useEffect: useEffect
  });

  const jsxRuntimeShim = _Object_freeze({
    Fragment: FRAGMENT_SYM,
    jsx: jsxFactory,
    jsxs: jsxFactory
  });

  // ---- Pure VM-realm @raycast/api Components & Runtime ----
  function makeIntrinsic(tag) {
    function Intrinsic(props) {
      return createElement(tag, props || {});
    }
    _Object_defineProperty(Intrinsic, 'displayName', { value: tag });
    _Object_defineProperty(Intrinsic, '__raycastIntrinsic', { value: tag });
    return Intrinsic;
  }

  const I = config.intrinsics;
  const MetadataTagList = _Object.assign(makeIntrinsic(I.DetailMetadataTagList), {
    Item: makeIntrinsic(I.DetailMetadataTagListItem)
  });
  const DetailMetadata = _Object.assign(makeIntrinsic(I.DetailMetadata), {
    Label: makeIntrinsic(I.DetailMetadataLabel),
    Link: makeIntrinsic(I.DetailMetadataLink),
    TagList: MetadataTagList,
    Separator: makeIntrinsic(I.DetailMetadataSeparator)
  });
  const ListItemDetailMetadataTagList = _Object.assign(makeIntrinsic(I.ListItemDetailMetadataTagList), {
    Item: makeIntrinsic(I.ListItemDetailMetadataTagListItem)
  });
  const ListItemDetailMetadata = _Object.assign(makeIntrinsic(I.ListItemDetailMetadata), {
    Label: makeIntrinsic(I.ListItemDetailMetadataLabel),
    Link: makeIntrinsic(I.ListItemDetailMetadataLink),
    TagList: ListItemDetailMetadataTagList,
    Separator: makeIntrinsic(I.ListItemDetailMetadataSeparator)
  });
  const ListItemDetail = _Object.assign(makeIntrinsic(I.ListItemDetail), {
    Metadata: ListItemDetailMetadata
  });
  const ListItem = _Object.assign(makeIntrinsic(I.ListItem), {
    Detail: ListItemDetail
  });
  const ListDropdown = _Object.assign(makeIntrinsic(I.ListDropdown), {
    Section: makeIntrinsic(I.ListDropdownSection),
    Item: makeIntrinsic(I.ListDropdownItem)
  });
  const List = _Object.assign(makeIntrinsic(I.List), {
    Section: makeIntrinsic(I.ListSection),
    Item: ListItem,
    EmptyView: makeIntrinsic(I.ListEmptyView),
    Dropdown: ListDropdown
  });
  const GridDropdown = _Object.assign(makeIntrinsic(I.GridDropdown), {
    Section: makeIntrinsic(I.GridDropdownSection),
    Item: makeIntrinsic(I.GridDropdownItem)
  });
  const Grid = _Object.assign(makeIntrinsic(I.Grid), {
    Section: makeIntrinsic(I.GridSection),
    Item: makeIntrinsic(I.GridItem),
    EmptyView: makeIntrinsic(I.GridEmptyView),
    Dropdown: GridDropdown,
    Inset: _Object_freeze({ Zero: 'zero', Small: 'small', Medium: 'medium', Large: 'large' }),
    Fit: _Object_freeze({ Contain: 'contain', Fill: 'cover' })
  });
  const Detail = _Object.assign(makeIntrinsic(I.Detail), {
    Metadata: DetailMetadata
  });
  const FormDropdown = _Object.assign(makeIntrinsic(I.FormDropdown), {
    Section: makeIntrinsic(I.FormDropdownSection),
    Item: makeIntrinsic(I.FormDropdownItem)
  });
  const Form = _Object.assign(makeIntrinsic(I.Form), {
    TextField: makeIntrinsic(I.FormTextField),
    PasswordField: makeIntrinsic(I.FormPasswordField),
    TextArea: makeIntrinsic(I.FormTextArea),
    Checkbox: makeIntrinsic(I.FormCheckbox),
    Dropdown: FormDropdown,
    DatePicker: makeIntrinsic(I.FormDatePicker),
    Description: makeIntrinsic(I.FormDescription),
    Separator: makeIntrinsic(I.FormSeparator)
  });
  const ActionPanel = _Object.assign(makeIntrinsic(I.ActionPanel), {
    Section: makeIntrinsic(I.ActionPanelSection),
    Submenu: makeIntrinsic(I.ActionPanelSubmenu)
  });
  const Action = _Object.assign(makeIntrinsic(I.Action), {
    Style: _Object_freeze({ Regular: 'regular', Destructive: 'destructive' }),
    CopyToClipboard: makeIntrinsic(I.ActionCopyToClipboard),
    OpenInBrowser: makeIntrinsic(I.ActionOpenInBrowser),
    Paste: makeIntrinsic(I.ActionPaste),
    Push: makeIntrinsic(I.ActionPush),
    SubmitForm: makeIntrinsic(I.ActionSubmitForm),
    Open: makeIntrinsic(I.ActionOpen),
    ShowInFinder: makeIntrinsic(I.ActionShowInFinder),
    Trash: makeIntrinsic(I.ActionTrash)
  });

  const navStack = [];
  function pushNavTarget(node) {
    if (navStack.length >= MAX_NAV_DEPTH) {
      throw makeVmError('NAVIGATION_STACK_OVERFLOW', 'Navigation stack exceeded maximum depth');
    }
    navStack.push(node);
  }
  function popNavTarget() {
    navStack.pop();
  }

  const navigationController = _Object_freeze({
    push: pushNavTarget,
    pop: popNavTarget
  });

  const Clipboard = _Object_freeze({
    copy: function (content) { return enqueueAsyncCall('clipboard.copy', { content: content }); },
    paste: function (content) { return enqueueAsyncCall('clipboard.paste', { content: content }); },
    readText: function () { return enqueueAsyncCall('clipboard.readText', {}); },
    clear: function () { return enqueueAsyncCall('clipboard.clear', {}); }
  });

  const LocalStorage = _Object_freeze({
    getItem: function (key) { return enqueueAsyncCall('storage.getItem', { key: key }); },
    setItem: function (key, value) { return enqueueAsyncCall('storage.setItem', { key: key, value: value }); },
    removeItem: function (key) { return enqueueAsyncCall('storage.removeItem', { key: key }); },
    allItems: function () { return enqueueAsyncCall('storage.allItems', {}); },
    clear: function () { return enqueueAsyncCall('storage.clear', {}); }
  });

  const frozenPreferencesSnapshot = config.preferencesAllowed && config.preferences
    ? _Object_freeze(config.preferences)
    : null;

  function getPreferenceValues() {
    if (!config.preferencesAllowed || !frozenPreferencesSnapshot) {
      throw makeVmError(
        'RAYCAST_CAPABILITY_DENIED',
        'Raycast extension "' + config.environment.extensionName + '" lacks capability "preferences.read": getPreferenceValues'
      );
    }
    return frozenPreferencesSnapshot;
  }

  function showToast(optionsOrStyle, title, message) {
    let payload;
    if (typeof optionsOrStyle === 'string') {
      payload = { style: optionsOrStyle, title: _String(title || ''), message: message };
    } else if (optionsOrStyle && typeof optionsOrStyle === 'object') {
      payload = {
        style: optionsOrStyle.style || config.toast.Style.Success,
        title: _String(optionsOrStyle.title || ''),
        message: optionsOrStyle.message
      };
    } else {
      payload = { style: config.toast.Style.Success, title: '' };
    }
    return enqueueAsyncCall('notifications.showToast', payload).then(function (info) {
      let curStyle = info && info.style ? info.style : payload.style;
      let curTitle = info && info.title ? info.title : payload.title;
      let curMessage = info ? info.message : payload.message;
      return {
        get style() { return curStyle; },
        set style(v) { curStyle = v; },
        get title() { return curTitle; },
        set title(v) { curTitle = _String(v || ''); },
        get message() { return curMessage; },
        set message(v) { curMessage = v === undefined ? undefined : _String(v); },
        hide: function () { return _Promise.resolve(); }
      };
    });
  }

  function showHUD(title, hudOptions) {
    return enqueueAsyncCall('notifications.showHUD', {
      title: _String(title || ''),
      options: hudOptions
    });
  }

  function open(target, application) {
    return enqueueAsyncCall('open.url', {
      target: target,
      application: application
    });
  }

  function confirmAlert(alertOptions) {
    const cleanOpts = alertOptions && typeof alertOptions === 'object'
      ? {
          title: _String(alertOptions.title || ''),
          message: alertOptions.message !== undefined ? _String(alertOptions.message) : undefined,
          primaryAction: alertOptions.primaryAction
            ? { title: _String(alertOptions.primaryAction.title || ''), style: alertOptions.primaryAction.style }
            : undefined,
          dismissAction: alertOptions.dismissAction
            ? { title: _String(alertOptions.dismissAction.title || ''), style: alertOptions.dismissAction.style }
            : undefined
        }
      : { title: '' };
    return enqueueAsyncCall('notifications.confirmAlert', cleanOpts).then(function (accepted) {
      const ok = _Boolean(accepted);
      if (ok && alertOptions && alertOptions.primaryAction && typeof alertOptions.primaryAction.onAction === 'function') {
        return _Promise.resolve(alertOptions.primaryAction.onAction()).then(function () { return true; });
      }
      if (!ok && alertOptions && alertOptions.dismissAction && typeof alertOptions.dismissAction.onAction === 'function') {
        return _Promise.resolve(alertOptions.dismissAction.onAction()).then(function () { return false; });
      }
      return ok;
    });
  }

  const raycastApi = _Object_freeze({
    List: List,
    Grid: Grid,
    Detail: Detail,
    Form: Form,
    ActionPanel: ActionPanel,
    Action: Action,
    Icon: _Object_freeze(config.icon),
    Color: _Object_freeze(config.color),
    Image: _Object_freeze({ Mask: _Object_freeze(config.image.Mask) }),
    Toast: _Object_freeze({ Style: _Object_freeze(config.toast.Style) }),
    Alert: _Object_freeze({ ActionStyle: _Object_freeze(config.alert.ActionStyle) }),
    Keyboard: _Object_freeze({ Shortcut: _Object_freeze({ Common: _Object_freeze(config.keyboard.Shortcut.Common) }) }),
    LaunchType: _Object_freeze(config.launchType),
    PopToRootType: _Object_freeze(config.popToRootType),
    environment: _Object_freeze(config.environment),
    Clipboard: Clipboard,
    LocalStorage: LocalStorage,
    getPreferenceValues: getPreferenceValues,
    showToast: showToast,
    showHUD: showHUD,
    open: open,
    confirmAlert: confirmAlert,
    useNavigation: function () { return navigationController; }
  });

  // ---- Pure VM-realm Module System & Console ----
  function emitLog(level, args) {
    if (logOutbox.length >= MAX_OUTBOX_LOGS) return;
    const parts = [];
    for (let i = 0; i < args.length; i += 1) {
      parts.push(safeSerializeForLog(args[i]));
    }
    logOutbox.push('[' + level + '] ' + parts.join(' ').slice(0, 512));
  }

  const vmConsole = _Object_freeze({
    log: function () { emitLog('log', arguments); },
    info: function () { emitLog('info', arguments); },
    warn: function () { emitLog('warn', arguments); },
    error: function () { emitLog('error', arguments); },
    debug: function () { emitLog('debug', arguments); }
  });

  const vmModule = { exports: {} };

  function vmRequire(moduleId) {
    if (moduleId === '@raycast/api') return raycastApi;
    if (moduleId === 'react') return reactShim;
    if (moduleId === 'react/jsx-runtime' || moduleId === 'react/jsx-dev-runtime') {
      return jsxRuntimeShim;
    }
    throw makeVmError(
      'RAYCAST_SANDBOX_DENIED_MODULE',
      'Module "' + _String(moduleId) + '" is not permitted inside Tuff Raycast sandbox'
    );
  }

  _Object_defineProperty(globalThis, 'module', { value: vmModule, writable: true, enumerable: true, configurable: false });
  _Object_defineProperty(globalThis, 'exports', { value: vmModule.exports, writable: true, enumerable: true, configurable: false });
  _Object_defineProperty(globalThis, 'require', { value: vmRequire, writable: false, enumerable: true, configurable: false });
  _Object_defineProperty(globalThis, 'console', { value: vmConsole, writable: false, enumerable: true, configurable: false });
  _Object_defineProperty(globalThis, '__raycastCreateElement', { value: createElement, writable: false, enumerable: false, configurable: false });
  _Object_defineProperty(globalThis, '__raycastFragment', { value: FRAGMENT_SYM, writable: false, enumerable: false, configurable: false });

  // ---- Pure VM-realm Tree Serializer (Zero guest objects leave the VM) ----
  let cbSeq = 0;
  let pushSeq = 0;
  const callbackMap = new _Map();
  const pushTargetMap = new _Map();

  function registerCallback(fn) {
    cbSeq += 1;
    const id = 'cb-' + cbSeq;
    callbackMap.set(id, fn);
    return { __tuffCbId: id };
  }

  function registerPushTarget(node) {
    pushSeq += 1;
    const id = 'push-' + pushSeq;
    pushTargetMap.set(id, node);
    return { __tuffPushId: id };
  }

  function isElement(v) {
    return _Boolean(v && typeof v === 'object' && !_Array_isArray(v) && v.$$typeof === ELEMENT_SYM);
  }

  function getIntrinsicTag(el) {
    if (typeof el.type === 'string') return el.type;
    if (typeof el.type === 'function' && typeof el.type.__raycastIntrinsic === 'string') {
      return el.type.__raycastIntrinsic;
    }
    return null;
  }

  function serializeValue(val, depth, state) {
    if (val === null || val === undefined || typeof val === 'boolean' || typeof val === 'string') {
      return val;
    }
    if (typeof val === 'number') {
      return _Number.isFinite(val) ? val : undefined;
    }
    if (typeof val === 'function') {
      return registerCallback(val);
    }
    if (depth > MAX_RENDER_DEPTH) return undefined;
    if (isElement(val)) {
      return serializeNode(val, depth + 1, state);
    }
    if (_Array_isArray(val)) {
      const out = [];
      for (let i = 0; i < val.length && i < 512; i += 1) {
        out.push(serializeValue(val[i], depth + 1, state));
      }
      return out;
    }
    if (typeof val === 'object') {
      if (_Object_prototype_toString.call(val) === '[object Date]') {
        const ms = typeof val.getTime === 'function' ? val.getTime() : NaN;
        return _Number.isFinite(ms) ? { __tuffDateMs: ms } : undefined;
      }
      const out = {};
      const keys = _Object_keys(val);
      for (let i = 0; i < keys.length && i < 128; i += 1) {
        const k = keys[i];
        if (FORBIDDEN_KEYS.has(k)) continue;
        const serialized = serializeValue(val[k], depth + 1, state);
        if (serialized !== undefined) out[k] = serialized;
      }
      return out;
    }
    return undefined;
  }

  function serializeNode(node, depth, state) {
    if (node === null || node === undefined || typeof node === 'boolean') return null;
    if (typeof node === 'string' || typeof node === 'number') return null;
    if (depth > MAX_RENDER_DEPTH) return null;

    if (_Array_isArray(node)) {
      const list = [];
      for (let i = 0; i < node.length; i += 1) {
        const item = serializeNode(node[i], depth + 1, state);
        if (item !== null) list.push(item);
        if (state.nodes > MAX_RENDER_NODES) break;
      }
      return list;
    }

    if (!isElement(node)) return null;
    state.nodes += 1;
    if (state.nodes > MAX_RENDER_NODES) return null;

    if (node.type === FRAGMENT_SYM) {
      return serializeNode(node.props.children, depth + 1, state);
    }

    const intrinsic = getIntrinsicTag(node);
    if (!intrinsic && typeof node.type === 'function') {
      const rendered = node.type(node.props);
      return serializeNode(rendered, depth + 1, state);
    }
    if (!intrinsic) return null;

    const outProps = {};
    const propKeys = _Object_keys(node.props);
    for (let i = 0; i < propKeys.length; i += 1) {
      const k = propKeys[i];
      if (FORBIDDEN_KEYS.has(k)) continue;
      if (k === 'children') {
        const ch = serializeNode(node.props.children, depth + 1, state);
        if (ch !== null) outProps.children = ch;
        continue;
      }
      if (intrinsic === I.ActionPush && k === 'target') {
        outProps.target = registerPushTarget(node.props.target);
        continue;
      }
      const sv = serializeValue(node.props[k], depth + 1, state);
      if (sv !== undefined) outProps[k] = sv;
    }

    return {
      __tuffEl: true,
      type: intrinsic,
      props: outProps,
      key: node.key
    };
  }

  function resolveRootExport() {
    const raw = vmModule.exports;
    if (typeof raw === 'function') return raw;
    if (raw && typeof raw === 'object' && typeof raw.default === 'function') {
      return raw.default;
    }
    throw makeVmError('RAYCAST_COMMAND_EXPORT_INVALID', 'Command must export a default function');
  }

  // ---- Non-writable, Non-configurable Direct-Identifier Trampoline ----
  let pendingOpJson = null;

  function runOp(op) {
    if (op.kind === 'drain') {
      return buildEnvelope({ ok: true, navDepth: navStack.length });
    }

    if (op.kind === 'render') {
      callbackMap.clear();
      pushTargetMap.clear();
      let renderedNode = null;
      if (navStack.length > 0) {
        renderedNode = navStack[navStack.length - 1];
      } else {
        const CommandFn = resolveRootExport();
        const launchProps = _Object_freeze({
          arguments: _Object_freeze(op.commandArguments || {}),
          launchType: config.environment.launchType
        });
        for (let pass = 0; pass < MAX_RENDER_PASSES; pass += 1) {
          hookCursor = 0;
          stateUpdatesInCycle = 0;
          renderedNode = CommandFn(launchProps);
          flushEffects();
          if (!hookDirty) break;
          hookDirty = false;
        }
      }
      const tree = serializeNode(renderedNode, 0, { nodes: 0 });
      return buildEnvelope({
        ok: true,
        tree: tree,
        navDepth: navStack.length
      });
    }

    if (op.kind === 'run-no-view') {
      const entry = resolveRootExport();
      const launchProps = _Object_freeze({
        arguments: _Object_freeze(op.commandArguments || {})
      });
      const ret = entry(launchProps);
      if (ret && typeof ret.then === 'function') {
        const runId = op.runId;
        ret.then(
          function () {
            settledRunsOutbox.push({ runId: runId, ok: true });
          },
          function (err) {
            settledRunsOutbox.push({
              runId: runId,
              ok: false,
              code: err && typeof err.code === 'string' ? err.code : 'RAYCAST_NO_VIEW_FAILED',
              message: err && typeof err.message === 'string' ? err.message : _String(err)
            });
          }
        );
        return buildEnvelope({ ok: true, async: true, runId: runId });
      }
      return buildEnvelope({ ok: true, async: false });
    }

    if (op.kind === 'invoke-callback') {
      const fn = callbackMap.get(op.cbId);
      if (typeof fn !== 'function') {
        return buildEnvelope({
          ok: false,
          code: 'RAYCAST_CALLBACK_NOT_FOUND',
          message: 'Callback not found'
        });
      }
      const args = _Array_isArray(op.args) ? op.args : [];
      const ret = fn.apply(undefined, args);
      if (ret && typeof ret.then === 'function') {
        const runId = op.runId;
        ret.then(
          function () {
            const dirty = hookDirty;
            hookDirty = false;
            settledRunsOutbox.push({ runId: runId, ok: true, dirty: dirty, navDepth: navStack.length });
          },
          function (err) {
            settledRunsOutbox.push({
              runId: runId,
              ok: false,
              code: err && typeof err.code === 'string' ? err.code : 'RAYCAST_ACTION_FAILED',
              message: err && typeof err.message === 'string' ? err.message : _String(err)
            });
          }
        );
        return buildEnvelope({ ok: true, async: true, runId: runId });
      }
      const dirty = hookDirty;
      hookDirty = false;
      return buildEnvelope({ ok: true, async: false, dirty: dirty, navDepth: navStack.length });
    }

    if (op.kind === 'push-target') {
      const target = pushTargetMap.get(op.pushId);
      if (target === undefined) {
        return buildEnvelope({
          ok: false,
          code: 'RAYCAST_PUSH_TARGET_MISSING',
          message: 'Push target missing'
        });
      }
      pushNavTarget(target);
      return buildEnvelope({ ok: true, navDepth: navStack.length });
    }

    if (op.kind === 'pop-nav') {
      popNavTarget();
      return buildEnvelope({ ok: true, navDepth: navStack.length });
    }

    if (op.kind === 'settle-async') {
      const pending = pendingAsyncCalls.get(op.callId);
      if (!pending) return buildEnvelope({ ok: true });
      pendingAsyncCalls.delete(op.callId);
      const outcome = _JSON_parse(op.resultJson);
      if (outcome.ok) {
        pending.resolve(outcome.value);
      } else {
        pending.reject(makeVmError(outcome.code, outcome.message));
      }
      return buildEnvelope({ ok: true });
    }

    if (op.kind === 'dispose') {
      effectCleanups.forEach(function (cleanup) {
        try { cleanup(); } catch (_e) {}
      });
      effectCleanups.clear();
      pendingEffects.length = 0;
      hookSlots.length = 0;
      callbackMap.clear();
      pushTargetMap.clear();
      pendingAsyncCalls.clear();
      navStack.length = 0;
      return buildEnvelope({ ok: true });
    }

    return buildEnvelope({ ok: false, code: 'UNKNOWN_VM_OP', message: 'Unknown VM op' });
  }

  _Object_defineProperty(globalThis, config.trampolineKey, {
    value: function tuffVmTrampoline() {
      const raw = pendingOpJson;
      pendingOpJson = null;
      if (!raw) return buildEnvelope({ ok: true });
      try {
        return runOp(_JSON_parse(raw));
      } catch (err) {
        return buildEnvelope({
          ok: false,
          code: err && typeof err.code === 'string' ? err.code : 'RAYCAST_VM_ERROR',
          message: err && typeof err.message === 'string' ? err.message : _String(err)
        });
      }
    },
    enumerable: false,
    writable: false,
    configurable: false
  });

  return _Object_freeze({
    queueOp: function (opJson) {
      pendingOpJson = _String(opJson);
    }
  });
})
`

export interface RaycastVmMembraneOptions {
  readonly contextName: string
  readonly bundledCjs: string
  readonly filename: string
  readonly timeoutMs: number
  readonly bridge: RaycastApiBridgeContext
  readonly preferencesAllowed: boolean
  readonly onLog: (entry: string) => void
}

interface SettledRunEntry {
  readonly runId: string
  readonly ok: boolean
  readonly dirty?: boolean
  readonly navDepth?: number
  readonly code?: string
  readonly message?: string
}

interface OutboxAsyncCall {
  readonly callId: string
  readonly op: string
  readonly payload: Record<string, unknown> | null
}

interface MembraneEnvelope extends Record<string, unknown> {
  readonly ok: boolean
  readonly logs?: readonly string[]
  readonly asyncCalls?: readonly OutboxAsyncCall[]
  readonly settledRuns?: readonly SettledRunEntry[]
}

interface PendingAsyncRun {
  readonly resolve: (outcome: {
    readonly ok: boolean
    readonly dirty?: boolean
    readonly navDepth?: number
    readonly code?: string
    readonly message?: string
  }) => void
  readonly timer: ReturnType<typeof setTimeout>
}

interface VmController {
  readonly queueOp: (opJson: string) => void
}

interface SerializedElementNode {
  readonly __tuffEl: true
  readonly type: string
  readonly props: Record<string, unknown>
  readonly key?: string | number | null
}

function isPlainHostObj(v: unknown): v is Record<string, unknown> {
  return Boolean(v && typeof v === 'object' && !Array.isArray(v))
}

function extractErrorInfo(error: unknown, fallbackCode: string): { code: string; message: string } {
  const code =
    error && typeof error === 'object' && 'code' in error && typeof error.code === 'string'
      ? error.code
      : fallbackCode
  const message =
    error instanceof Error
      ? error.message
      : error &&
          typeof error === 'object' &&
          'message' in error &&
          typeof error.message === 'string'
        ? error.message
        : String(error)
  return { code, message }
}

/**
 * Hardened VM-realm membrane hosting a compiled Raycast extension command with ZERO host
 * functions or host objects injected into the VM context. All communication uses pure
 * primitive JSON inbox/outbox envelopes with `microtaskMode: 'afterEvaluate'` and locked
 * direct-identifier trampoline invocation under V8 `{ timeout }`.
 */
export class RaycastVmMembrane {
  private readonly context: vm.Context
  private readonly controller: VmController
  private readonly trampolineScript: vm.Script
  private readonly moduleScript: vm.Script
  private readonly timeoutMs: number
  private readonly bridge: RaycastApiBridgeContext
  private readonly onLog: (entry: string) => void
  private readonly pendingRuns = new Map<string, PendingAsyncRun>()
  private runSeq = 0
  private moduleLoaded = false
  private navDepth = 0
  private lastCallbackDirty = false
  private disposed = false

  constructor(options: RaycastVmMembraneOptions) {
    this.timeoutMs = options.timeoutMs
    this.bridge = options.bridge
    this.onLog = options.onLog

    const trampolineKey = `__tuff_vm_${crypto.randomBytes(12).toString('hex')}`
    const emptyGlobal = Object.create(null) as Record<string, unknown>
    this.context = vm.createContext(emptyGlobal, {
      name: options.contextName,
      codeGeneration: { strings: false, wasm: false },
      microtaskMode: 'afterEvaluate'
    })

    const bootstrapScript = new vm.Script(VM_MEMBRANE_BOOTSTRAP, {
      filename: 'tuff-raycast-vm-bootstrap.cjs'
    })
    const initFn = bootstrapScript.runInContext(this.context, {
      timeout: this.timeoutMs
    }) as (configJson: string) => VmController

    let snapshotPrefs: Record<string, unknown> | null = null
    if (options.preferencesAllowed) {
      try {
        snapshotPrefs = { ...options.bridge.api.getPreferenceValues() }
      } catch {
        snapshotPrefs = null
      }
    }

    const configJson = JSON.stringify({
      trampolineKey,
      environment: options.bridge.api.environment,
      preferencesAllowed: options.preferencesAllowed && snapshotPrefs !== null,
      preferences: snapshotPrefs,
      icon: RaycastIcon,
      color: RaycastColor,
      image: Image,
      toast: Toast,
      alert: Alert,
      keyboard: Keyboard,
      launchType: LaunchType,
      popToRootType: PopToRootType,
      intrinsics: RAYCAST_INTRINSIC
    })

    // ZERO host functions passed: `initFn` receives ONLY a primitive JSON string!
    this.controller = initFn(configJson)

    // Direct non-writable/non-configurable global identifier call (immune to globalThis Proxy hijack)
    this.trampolineScript = new vm.Script(`${trampolineKey}()`, {
      filename: 'tuff-raycast-trampoline.cjs'
    })

    // Wrap bundled guest code inside a module function so top-level `let`/`const` cannot shadow global bindings
    const wrappedModuleSource = `(function(exports, require, module) {\n${options.bundledCjs}\n})(exports, require, module);`
    this.moduleScript = new vm.Script(wrappedModuleSource, {
      filename: options.filename
    })
  }

  private ensureModuleLoaded(): void {
    if (this.moduleLoaded) return
    this.moduleScript.runInContext(this.context, { timeout: this.timeoutMs })
    this.moduleLoaded = true
    // Drain any module-load logs or outbox calls
    this.execOp({ kind: 'drain' })
  }

  private execOp(op: Record<string, unknown>): MembraneEnvelope {
    this.controller.queueOp(JSON.stringify(op))
    const raw = this.trampolineScript.runInContext(this.context, {
      timeout: this.timeoutMs
    }) as string
    if (
      typeof raw !== 'string' ||
      Buffer.byteLength(raw, 'utf8') > RAYCAST_MAX_SERIALIZED_TREE_BYTES
    ) {
      throw new RaycastSecurityError(
        'RAYCAST_MEMBRANE_PAYLOAD_EXCEEDED',
        'VM membrane serialized output exceeded maximum size limit'
      )
    }
    const envelope = JSON.parse(raw) as MembraneEnvelope
    this.processOutboxes(envelope)

    // When `microtaskMode: 'afterEvaluate'` finishes settling a VM Promise synchronously inside
    // `runInContext` (e.g. already-resolved Promise or `settle-async`), its `.then()` pushed
    // `settledRuns`/`asyncCalls`/`logs` AFTER `buildEnvelope` returned; drain once more if needed!
    if (
      (op.kind === 'run-no-view' || op.kind === 'invoke-callback' || op.kind === 'settle-async') &&
      !this.disposed
    ) {
      this.controller.queueOp('{"kind":"drain"}')
      const drainedRaw = this.trampolineScript.runInContext(this.context, {
        timeout: this.timeoutMs
      }) as string
      if (typeof drainedRaw === 'string') {
        this.processOutboxes(JSON.parse(drainedRaw) as MembraneEnvelope)
      }
    }

    return envelope
  }

  private processOutboxes(envelope: MembraneEnvelope): void {
    if (Array.isArray(envelope.logs)) {
      for (const entry of envelope.logs) {
        if (typeof entry === 'string') this.onLog(entry)
      }
    }
    if (Array.isArray(envelope.settledRuns)) {
      for (const settled of envelope.settledRuns) {
        const pending = this.pendingRuns.get(settled.runId)
        if (pending) {
          clearTimeout(pending.timer)
          this.pendingRuns.delete(settled.runId)
          if (typeof settled.navDepth === 'number') this.navDepth = settled.navDepth
          pending.resolve({
            ok: Boolean(settled.ok),
            dirty: Boolean(settled.dirty),
            navDepth: settled.navDepth,
            code: settled.code,
            message: settled.message
          })
        }
      }
    }
    if (Array.isArray(envelope.asyncCalls) && envelope.asyncCalls.length > 0) {
      for (const call of envelope.asyncCalls) {
        void this.dispatchHostAsync(call)
      }
    }
  }

  private async dispatchHostAsync(call: OutboxAsyncCall): Promise<void> {
    let resultJson: string
    try {
      const payload = call.payload ?? {}
      if (call.op === 'clipboard.copy') {
        await this.bridge.api.Clipboard.copy(payload.content as string)
        resultJson = JSON.stringify({ ok: true })
      } else if (call.op === 'clipboard.paste') {
        await this.bridge.api.Clipboard.paste(payload.content as string)
        resultJson = JSON.stringify({ ok: true })
      } else if (call.op === 'clipboard.readText') {
        const text = await this.bridge.api.Clipboard.readText()
        resultJson = JSON.stringify({ ok: true, value: text })
      } else if (call.op === 'clipboard.clear') {
        await this.bridge.api.Clipboard.clear()
        resultJson = JSON.stringify({ ok: true })
      } else if (call.op === 'storage.getItem') {
        const value = await this.bridge.api.LocalStorage.getItem(payload.key as string)
        resultJson = JSON.stringify({ ok: true, value })
      } else if (call.op === 'storage.setItem') {
        await this.bridge.api.LocalStorage.setItem(
          payload.key as string,
          payload.value as string | number | boolean
        )
        resultJson = JSON.stringify({ ok: true })
      } else if (call.op === 'storage.removeItem') {
        await this.bridge.api.LocalStorage.removeItem(payload.key as string)
        resultJson = JSON.stringify({ ok: true })
      } else if (call.op === 'storage.allItems') {
        const items = await this.bridge.api.LocalStorage.allItems()
        resultJson = JSON.stringify({ ok: true, value: items })
      } else if (call.op === 'storage.clear') {
        await this.bridge.api.LocalStorage.clear()
        resultJson = JSON.stringify({ ok: true })
      } else if (call.op === 'notifications.showToast') {
        const handle = await this.bridge.api.showToast({
          style: payload.style as 'SUCCESS' | 'FAILURE' | 'ANIMATED',
          title: String(payload.title ?? ''),
          ...(payload.message !== undefined ? { message: String(payload.message) } : {})
        })
        resultJson = JSON.stringify({
          ok: true,
          value: { style: handle.style, title: handle.title, message: handle.message }
        })
      } else if (call.op === 'notifications.showHUD') {
        await this.bridge.api.showHUD(
          String(payload.title ?? ''),
          payload.options as { clearRootSearch?: boolean } | undefined
        )
        resultJson = JSON.stringify({ ok: true })
      } else if (call.op === 'open.url') {
        await this.bridge.api.open(
          payload.target as string,
          payload.application as string | undefined
        )
        resultJson = JSON.stringify({ ok: true })
      } else if (call.op === 'notifications.confirmAlert') {
        const accepted = await this.bridge.api.confirmAlert({
          title: String(payload.title ?? ''),
          ...(payload.message !== undefined ? { message: String(payload.message) } : {})
        })
        resultJson = JSON.stringify({ ok: true, value: accepted })
      } else {
        resultJson = JSON.stringify({
          ok: false,
          code: 'UNKNOWN_HOST_ASYNC_OP',
          message: `Unknown host async op: ${call.op}`
        })
      }
    } catch (error) {
      const info = extractErrorInfo(error, 'RAYCAST_HOST_ASYNC_ERROR')
      resultJson = JSON.stringify({ ok: false, code: info.code, message: info.message })
    }

    if (this.disposed) return

    try {
      this.execOp({ kind: 'settle-async', callId: call.callId, resultJson })
    } catch (error) {
      const info = extractErrorInfo(error, 'RAYCAST_VM_TIMEOUT')
      for (const [runId, pending] of Array.from(this.pendingRuns.entries())) {
        clearTimeout(pending.timer)
        this.pendingRuns.delete(runId)
        pending.resolve({ ok: false, code: info.code, message: info.message })
      }
    }
  }

  private reviveValue(val: unknown): unknown {
    if (val === null || val === undefined || typeof val !== 'object') return val
    if (Array.isArray(val)) return val.map((item) => this.reviveValue(item))
    const rec = val as Record<string, unknown>
    if (rec.__tuffEl === true && typeof rec.type === 'string') {
      return this.reviveElement(rec as unknown as SerializedElementNode)
    }
    if (typeof rec.__tuffCbId === 'string') {
      const cbId = rec.__tuffCbId
      return (...args: unknown[]) => this.invokeCallback(cbId, args)
    }
    if (typeof rec.__tuffPushId === 'string') {
      return { __tuffPushId: rec.__tuffPushId }
    }
    if (typeof rec.__tuffDateMs === 'number' && Number.isFinite(rec.__tuffDateMs)) {
      return new Date(rec.__tuffDateMs)
    }
    const out: Record<string, unknown> = {}
    for (const [k, v] of Object.entries(rec)) {
      if (k === '__proto__' || k === 'prototype' || k === 'constructor') continue
      out[k] = this.reviveValue(v)
    }
    return out
  }

  private reviveElement(node: SerializedElementNode): RaycastElement {
    const props: Record<string, unknown> = {}
    if (isPlainHostObj(node.props)) {
      for (const [k, v] of Object.entries(node.props)) {
        if (k === '__proto__' || k === 'prototype' || k === 'constructor') continue
        if (k === 'children') {
          props.children = this.reviveNode(v)
        } else if (
          k === 'onSearchTextChange' &&
          isPlainHostObj(v) &&
          typeof v.__tuffCbId === 'string'
        ) {
          const cbId = v.__tuffCbId
          props[k] = (text: string) => {
            this.invokeCallbackSync(cbId, [text])
          }
        } else {
          props[k] = this.reviveValue(v)
        }
      }
    }
    return Object.freeze({
      $$typeof: RAYCAST_ELEMENT_SYMBOL,
      type: node.type,
      props: Object.freeze(props),
      ...(node.key !== undefined ? { key: node.key } : {})
    })
  }

  private reviveNode(raw: unknown): RaycastNode {
    if (raw === null || raw === undefined) return null
    if (Array.isArray(raw)) {
      return raw.map((item) => this.reviveNode(item))
    }
    if (isPlainHostObj(raw) && raw.__tuffEl === true && typeof raw.type === 'string') {
      return this.reviveElement(raw as unknown as SerializedElementNode)
    }
    return null
  }

  /**
   * Renders the active command (or pushed navigation view) inside the VM under `{ timeout }`
   * and returns a pure host-realm `RaycastNode` tree.
   */
  renderTree(commandArguments: Readonly<Record<string, string>>): RaycastNode {
    this.ensureModuleLoaded()
    const res = this.execOp({ kind: 'render', commandArguments })
    if (!res.ok) {
      throw new RaycastSecurityError(
        typeof res.code === 'string' ? res.code : 'RAYCAST_RENDER_FAILED',
        typeof res.message === 'string' ? res.message : 'Raycast render failed'
      )
    }
    if (typeof res.navDepth === 'number') this.navDepth = res.navDepth
    return this.reviveNode(res.tree)
  }

  /**
   * Executes a `no-view` Raycast command inside the VM under `{ timeout }` (including async continuations).
   */
  async runNoView(
    commandArguments: Readonly<Record<string, string>>
  ): Promise<{ readonly ok: boolean; readonly code?: string; readonly message?: string }> {
    try {
      this.ensureModuleLoaded()
      this.runSeq += 1
      const runId = `run-${this.runSeq}`
      const settledPromise = this.createPendingRun(runId)
      const res = this.execOp({ kind: 'run-no-view', runId, commandArguments })
      if (!res.ok) {
        this.cancelPendingRun(runId)
        return {
          ok: false,
          code: typeof res.code === 'string' ? res.code : 'RAYCAST_NO_VIEW_FAILED',
          message: typeof res.message === 'string' ? res.message : 'Command failed'
        }
      }
      if (res.async === true) {
        const outcome = await settledPromise
        return outcome.ok
          ? { ok: true }
          : { ok: false, code: outcome.code, message: outcome.message }
      }
      this.cancelPendingRun(runId)
      return { ok: true }
    } catch (error) {
      const info = extractErrorInfo(error, 'RAYCAST_NO_VIEW_FAILED')
      return { ok: false, code: info.code, message: info.message }
    }
  }

  /**
   * Invokes a VM-registered callback (`onAction`, `onSubmit`, etc.) inside the VM under `{ timeout }`.
   */
  async invokeCallback(cbId: string, args: unknown[]): Promise<{ dirty: boolean }> {
    this.runSeq += 1
    const runId = `cb-run-${this.runSeq}`
    const settledPromise = this.createPendingRun(runId)
    let res: MembraneEnvelope
    try {
      res = this.execOp({ kind: 'invoke-callback', cbId, runId, args })
    } catch (error) {
      this.cancelPendingRun(runId)
      throw error
    }
    if (!res.ok) {
      this.cancelPendingRun(runId)
      throw new RaycastSecurityError(
        typeof res.code === 'string' ? res.code : 'RAYCAST_ACTION_FAILED',
        typeof res.message === 'string' ? res.message : 'Callback failed'
      )
    }
    if (res.async === true) {
      const outcome = await settledPromise
      if (!outcome.ok) {
        throw new RaycastSecurityError(
          outcome.code ?? 'RAYCAST_ACTION_FAILED',
          outcome.message ?? 'Async callback failed'
        )
      }
      if (outcome.dirty) this.lastCallbackDirty = true
      return { dirty: Boolean(outcome.dirty) }
    }
    this.cancelPendingRun(runId)
    if (typeof res.navDepth === 'number') this.navDepth = res.navDepth
    if (res.dirty) this.lastCallbackDirty = true
    return { dirty: Boolean(res.dirty) }
  }

  consumeCallbackDirty(): boolean {
    const dirty = this.lastCallbackDirty
    this.lastCallbackDirty = false
    return dirty
  }

  /**
   * Synchronously invokes a VM callback (used by `onSearchTextChange`) under `{ timeout }`.
   */
  invokeCallbackSync(cbId: string, args: unknown[]): void {
    const res = this.execOp({ kind: 'invoke-callback', cbId, runId: 'sync-cb', args })
    if (!res.ok) {
      throw new RaycastSecurityError(
        typeof res.code === 'string' ? res.code : 'RAYCAST_CALLBACK_FAILED',
        typeof res.message === 'string' ? res.message : 'Callback failed'
      )
    }
  }

  pushTargetById(pushId: string): void {
    const res = this.execOp({ kind: 'push-target', pushId })
    if (!res.ok) {
      throw new RaycastSecurityError(
        typeof res.code === 'string' ? res.code : 'RAYCAST_PUSH_FAILED',
        typeof res.message === 'string' ? res.message : 'Navigation push failed'
      )
    }
    if (typeof res.navDepth === 'number') this.navDepth = res.navDepth
  }

  popNavigation(): void {
    const res = this.execOp({ kind: 'pop-nav' })
    if (typeof res.navDepth === 'number') this.navDepth = res.navDepth
  }

  getNavigationDepth(): number {
    return this.navDepth
  }

  dispose(): void {
    if (this.disposed) return
    this.disposed = true
    for (const [, pending] of this.pendingRuns.entries()) {
      clearTimeout(pending.timer)
    }
    this.pendingRuns.clear()
    try {
      this.execOp({ kind: 'dispose' })
    } catch {
      // Ignore cleanup errors on dispose
    }
  }

  private createPendingRun(runId: string): Promise<{
    readonly ok: boolean
    readonly dirty?: boolean
    readonly navDepth?: number
    readonly code?: string
    readonly message?: string
  }> {
    return new Promise((resolve) => {
      const timer = setTimeout(() => {
        this.pendingRuns.delete(runId)
        resolve({
          ok: false,
          code: 'RAYCAST_EXECUTION_TIMEOUT',
          message: `Raycast command execution timed out after ${this.timeoutMs}ms`
        })
      }, this.timeoutMs)
      this.pendingRuns.set(runId, { resolve, timer })
    })
  }

  private cancelPendingRun(runId: string): void {
    const pending = this.pendingRuns.get(runId)
    if (pending) {
      clearTimeout(pending.timer)
      this.pendingRuns.delete(runId)
    }
  }
}

export { RAYCAST_FRAGMENT_SYMBOL }
