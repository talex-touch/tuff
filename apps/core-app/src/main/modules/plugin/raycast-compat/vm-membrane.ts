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
 * Pure VM-realm bootstrap source evaluated inside `vm.createContext(..., {
 *   codeGeneration: { strings: false, wasm: false },
 *   microtaskMode: 'afterEvaluate'
 * })`.
 *
 * Security invariant:
 * - Zero host-realm objects, functions, Promises, or Errors are ever exposed to guest code.
 * - All guest-visible APIs (`require`, `module`, `exports`, `console`, `@raycast/api`, `react`,
 *   hooks, Promises, Errors) are constructed strictly inside the VM realm.
 * - Host calls cross the membrane solely via primitive JSON strings through closure-private
 *   callbacks that never leak onto `globalThis` or guest objects.
 * - All guest execution (module eval, `Command()` render, `runNoView()`, `onAction()`,
 *   `onSubmit()`, `onSearchTextChange()`, and post-`await` microtask continuations) runs
 *   through a non-enumerable random-keyed VM trampoline invoked via `vm.Script.runInContext`
 *   with a hard V8 `{ timeout }`.
 */
const VM_MEMBRANE_BOOTSTRAP = `
(function initMembrane(configJson, hostCallSync, hostCallAsync) {
  'use strict';

  const _JSON_parse = JSON.parse;
  const _JSON_stringify = JSON.stringify;
  const _Promise = Promise;
  const _Error = Error;
  const _Object = Object;
  const _Object_create = Object.create;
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

  function callSync(op, payload) {
    const raw = hostCallSync(op, _JSON_stringify(payload === undefined ? null : payload));
    const parsed = _JSON_parse(raw);
    if (!parsed.ok) {
      throw makeVmError(parsed.code, parsed.message);
    }
    return parsed.value;
  }

  let asyncCallSeq = 0;
  const pendingAsyncCalls = new _Map();

  function callAsync(op, payload) {
    return new _Promise(function (resolve, reject) {
      asyncCallSeq += 1;
      const callId = 'async-' + asyncCallSeq;
      pendingAsyncCalls.set(callId, { resolve: resolve, reject: reject });
      hostCallAsync(callId, op, _JSON_stringify(payload === undefined ? null : payload));
    });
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
    copy: function (content) { return callAsync('clipboard.copy', { content: content }); },
    paste: function (content) { return callAsync('clipboard.paste', { content: content }); },
    readText: function () { return callAsync('clipboard.readText', {}); },
    clear: function () { return callAsync('clipboard.clear', {}); }
  });

  const LocalStorage = _Object_freeze({
    getItem: function (key) { return callAsync('storage.getItem', { key: key }); },
    setItem: function (key, value) { return callAsync('storage.setItem', { key: key, value: value }); },
    removeItem: function (key) { return callAsync('storage.removeItem', { key: key }); },
    allItems: function () { return callAsync('storage.allItems', {}); },
    clear: function () { return callAsync('storage.clear', {}); }
  });

  function getPreferenceValues() {
    return _Object_freeze(callSync('preferences.get', {}));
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
    return callAsync('notifications.showToast', payload).then(function (info) {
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
    return callAsync('notifications.showHUD', {
      title: _String(title || ''),
      options: hudOptions
    });
  }

  function open(target, application) {
    return callAsync('open.url', {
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
    return callAsync('notifications.confirmAlert', cleanOpts).then(function (accepted) {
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
    const parts = [];
    for (let i = 0; i < args.length; i += 1) {
      parts.push(safeSerializeForLog(args[i]));
    }
    callSync('log', { level: level, message: parts.join(' ').slice(0, 512) });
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

  globalThis.module = vmModule;
  globalThis.exports = vmModule.exports;
  globalThis.require = vmRequire;
  globalThis.console = vmConsole;
  globalThis.__raycastCreateElement = createElement;
  globalThis.__raycastFragment = FRAGMENT_SYM;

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

  // ---- Non-enumerable Trampoline for Bounded Timeout Execution ----
  let pendingOpJson = null;

  function runOp(op) {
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
      return _JSON_stringify({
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
            callSync('run-settled', { runId: runId, ok: true });
          },
          function (err) {
            callSync('run-settled', {
              runId: runId,
              ok: false,
              code: err && typeof err.code === 'string' ? err.code : 'RAYCAST_NO_VIEW_FAILED',
              message: err && typeof err.message === 'string' ? err.message : _String(err)
            });
          }
        );
        return _JSON_stringify({ ok: true, async: true, runId: runId });
      }
      return _JSON_stringify({ ok: true, async: false });
    }

    if (op.kind === 'invoke-callback') {
      const fn = callbackMap.get(op.cbId);
      if (typeof fn !== 'function') {
        return _JSON_stringify({ ok: false, code: 'RAYCAST_CALLBACK_NOT_FOUND', message: 'Callback not found' });
      }
      const args = _Array_isArray(op.args) ? op.args : [];
      const ret = fn.apply(undefined, args);
      if (ret && typeof ret.then === 'function') {
        const runId = op.runId;
        ret.then(
          function () {
            const dirty = hookDirty;
            hookDirty = false;
            callSync('run-settled', { runId: runId, ok: true, dirty: dirty, navDepth: navStack.length });
          },
          function (err) {
            callSync('run-settled', {
              runId: runId,
              ok: false,
              code: err && typeof err.code === 'string' ? err.code : 'RAYCAST_ACTION_FAILED',
              message: err && typeof err.message === 'string' ? err.message : _String(err)
            });
          }
        );
        return _JSON_stringify({ ok: true, async: true, runId: runId });
      }
      const dirty = hookDirty;
      hookDirty = false;
      return _JSON_stringify({ ok: true, async: false, dirty: dirty, navDepth: navStack.length });
    }

    if (op.kind === 'push-target') {
      const target = pushTargetMap.get(op.pushId);
      if (target === undefined) {
        return _JSON_stringify({ ok: false, code: 'RAYCAST_PUSH_TARGET_MISSING', message: 'Push target missing' });
      }
      pushNavTarget(target);
      return _JSON_stringify({ ok: true, navDepth: navStack.length });
    }

    if (op.kind === 'pop-nav') {
      popNavTarget();
      return _JSON_stringify({ ok: true, navDepth: navStack.length });
    }

    if (op.kind === 'settle-async') {
      const pending = pendingAsyncCalls.get(op.callId);
      if (!pending) return _JSON_stringify({ ok: true });
      pendingAsyncCalls.delete(op.callId);
      const outcome = _JSON_parse(op.resultJson);
      if (outcome.ok) {
        pending.resolve(outcome.value);
      } else {
        pending.reject(makeVmError(outcome.code, outcome.message));
      }
      return _JSON_stringify({ ok: true });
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
      return _JSON_stringify({ ok: true });
    }

    return _JSON_stringify({ ok: false, code: 'UNKNOWN_VM_OP', message: 'Unknown VM op' });
  }

  _Object_defineProperty(globalThis, config.trampolineKey, {
    value: function tuffVmTrampoline() {
      const raw = pendingOpJson;
      pendingOpJson = null;
      if (!raw) return '{"ok":true}';
      try {
        return runOp(_JSON_parse(raw));
      } catch (err) {
        return _JSON_stringify({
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
  readonly onLog: (entry: string) => void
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
 * Hardened VM-realm membrane hosting a compiled Raycast extension command.
 * Guarantees zero host-object leakage into the VM realm, zero guest-object leakage into the host,
 * and V8 `{ timeout }` enforcement across module evaluation, renders, callbacks, and async continuations.
 */
export class RaycastVmMembrane {
  private readonly context: vm.Context
  private readonly controller: VmController
  private readonly trampolineScript: vm.Script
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
    }) as (
      configJson: string,
      hostCallSync: (op: string, payloadJson: string) => string,
      hostCallAsync: (callId: string, op: string, payloadJson: string) => void
    ) => VmController

    const configJson = JSON.stringify({
      trampolineKey,
      environment: options.bridge.api.environment,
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

    this.controller = initFn(
      configJson,
      (op, payloadJson) => this.handleHostSync(op, payloadJson),
      (callId, op, payloadJson) => {
        void this.handleHostAsync(callId, op, payloadJson)
      }
    )

    this.trampolineScript = new vm.Script(`globalThis[${JSON.stringify(trampolineKey)}]()`, {
      filename: 'tuff-raycast-trampoline.cjs'
    })

    this.moduleScript = new vm.Script(options.bundledCjs, {
      filename: options.filename
    })
  }

  private readonly moduleScript: vm.Script

  private ensureModuleLoaded(): void {
    if (this.moduleLoaded) return
    this.moduleScript.runInContext(this.context, { timeout: this.timeoutMs })
    this.moduleLoaded = true
  }

  private execOp(op: Record<string, unknown>): Record<string, unknown> {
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
    return JSON.parse(raw) as Record<string, unknown>
  }

  private handleHostSync(op: string, payloadJson: string): string {
    try {
      const payload = JSON.parse(payloadJson) as Record<string, unknown> | null
      if (op === 'log') {
        const level = typeof payload?.level === 'string' ? payload.level : 'log'
        const message = typeof payload?.message === 'string' ? payload.message : ''
        this.onLog(`[${level}] ${message}`)
        return JSON.stringify({ ok: true })
      }
      if (op === 'preferences.get') {
        const prefs = this.bridge.api.getPreferenceValues()
        return JSON.stringify({ ok: true, value: prefs })
      }
      if (op === 'run-settled') {
        const runId = typeof payload?.runId === 'string' ? payload.runId : ''
        const pending = this.pendingRuns.get(runId)
        if (pending) {
          clearTimeout(pending.timer)
          this.pendingRuns.delete(runId)
          if (typeof payload?.navDepth === 'number') this.navDepth = payload.navDepth
          pending.resolve({
            ok: Boolean(payload?.ok),
            dirty: Boolean(payload?.dirty),
            navDepth: typeof payload?.navDepth === 'number' ? payload.navDepth : undefined,
            code: typeof payload?.code === 'string' ? payload.code : undefined,
            message: typeof payload?.message === 'string' ? payload.message : undefined
          })
        }
        return JSON.stringify({ ok: true })
      }
      return JSON.stringify({
        ok: false,
        code: 'UNKNOWN_HOST_SYNC_OP',
        message: `Unknown host sync op: ${op}`
      })
    } catch (error) {
      const info = extractErrorInfo(error, 'RAYCAST_HOST_SYNC_ERROR')
      return JSON.stringify({ ok: false, code: info.code, message: info.message })
    }
  }

  private async handleHostAsync(callId: string, op: string, payloadJson: string): Promise<void> {
    let resultJson: string
    try {
      const payload = (JSON.parse(payloadJson) as Record<string, unknown> | null) ?? {}
      if (op === 'clipboard.copy') {
        await this.bridge.api.Clipboard.copy(payload.content as string)
        resultJson = JSON.stringify({ ok: true })
      } else if (op === 'clipboard.paste') {
        await this.bridge.api.Clipboard.paste(payload.content as string)
        resultJson = JSON.stringify({ ok: true })
      } else if (op === 'clipboard.readText') {
        const text = await this.bridge.api.Clipboard.readText()
        resultJson = JSON.stringify({ ok: true, value: text })
      } else if (op === 'clipboard.clear') {
        await this.bridge.api.Clipboard.clear()
        resultJson = JSON.stringify({ ok: true })
      } else if (op === 'storage.getItem') {
        const value = await this.bridge.api.LocalStorage.getItem(payload.key as string)
        resultJson = JSON.stringify({ ok: true, value })
      } else if (op === 'storage.setItem') {
        await this.bridge.api.LocalStorage.setItem(
          payload.key as string,
          payload.value as string | number | boolean
        )
        resultJson = JSON.stringify({ ok: true })
      } else if (op === 'storage.removeItem') {
        await this.bridge.api.LocalStorage.removeItem(payload.key as string)
        resultJson = JSON.stringify({ ok: true })
      } else if (op === 'storage.allItems') {
        const items = await this.bridge.api.LocalStorage.allItems()
        resultJson = JSON.stringify({ ok: true, value: items })
      } else if (op === 'storage.clear') {
        await this.bridge.api.LocalStorage.clear()
        resultJson = JSON.stringify({ ok: true })
      } else if (op === 'notifications.showToast') {
        const handle = await this.bridge.api.showToast({
          style: payload.style as 'SUCCESS' | 'FAILURE' | 'ANIMATED',
          title: String(payload.title ?? ''),
          ...(payload.message !== undefined ? { message: String(payload.message) } : {})
        })
        resultJson = JSON.stringify({
          ok: true,
          value: { style: handle.style, title: handle.title, message: handle.message }
        })
      } else if (op === 'notifications.showHUD') {
        await this.bridge.api.showHUD(
          String(payload.title ?? ''),
          payload.options as { clearRootSearch?: boolean } | undefined
        )
        resultJson = JSON.stringify({ ok: true })
      } else if (op === 'open.url') {
        await this.bridge.api.open(
          payload.target as string,
          payload.application as string | undefined
        )
        resultJson = JSON.stringify({ ok: true })
      } else if (op === 'notifications.confirmAlert') {
        const accepted = await this.bridge.api.confirmAlert({
          title: String(payload.title ?? ''),
          ...(payload.message !== undefined ? { message: String(payload.message) } : {})
        })
        resultJson = JSON.stringify({ ok: true, value: accepted })
      } else {
        resultJson = JSON.stringify({
          ok: false,
          code: 'UNKNOWN_HOST_ASYNC_OP',
          message: `Unknown host async op: ${op}`
        })
      }
    } catch (error) {
      const info = extractErrorInfo(error, 'RAYCAST_HOST_ASYNC_ERROR')
      resultJson = JSON.stringify({ ok: false, code: info.code, message: info.message })
    }

    if (this.disposed) return

    try {
      this.execOp({ kind: 'settle-async', callId, resultJson })
    } catch (error) {
      // If a post-await continuation timed out or crashed inside the VM, fail any waiting runs cleanly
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
   * Invokes a VM-registered callback (e.g., `onAction`, `onSubmit`, `onSearchTextChange`)
   * inside the VM under `{ timeout }`.
   */
  async invokeCallback(cbId: string, args: unknown[]): Promise<{ dirty: boolean }> {
    this.runSeq += 1
    const runId = `cb-run-${this.runSeq}`
    const settledPromise = this.createPendingRun(runId)
    let res: Record<string, unknown>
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
