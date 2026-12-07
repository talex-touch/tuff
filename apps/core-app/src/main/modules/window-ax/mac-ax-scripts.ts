import { types as utilTypes } from 'node:util'
import {
  type AxRect,
  type AxSystemSnapshot,
  type AxWindowInfo,
  type DisplayBounds,
  MACOS_ACCESSIBILITY_PERMISSION,
  type MenuBarItemRecord,
  type MenuBarSnapshot,
  WindowAxIdentityChangedError,
  WindowAxPermissionError,
  WindowAxUnsupportedError
} from './types'

export const MAX_AX_SNAPSHOT_STDOUT_BYTES = 512 * 1024
export const MAX_AX_WINDOWS = 128
export const MAX_AX_DISPLAYS = 16
export const MAX_MENUBAR_ITEMS_HARD_CAP = 500

export const MAC_ACCESSIBILITY_ERROR_HELPER = String.raw`function isAccessibilityDeniedError(err) {
  const num = err && typeof err.errorNumber !== 'undefined' ? Number(err.errorNumber) : NaN;
  const text = String((err && (err.message || err.localizedDescription || err)) || '');
  if (num === -25211 || num === -1743) return true;
  if (/assistive|accessibility|not allowed assistive|not authorized|kAXErrorAPIDisabled/i.test(text)) return true;
  return false;
}`

export const MAC_STABLE_WINDOW_ID_HELPER = String.raw`function readStableWindowId(entry) {
  try {
    const attr = entry && entry.attributes && entry.attributes.byName('AXWindowNumber');
    if (attr) {
      const rawAttr = Number(ObjC.unwrap(attr.value()));
      if (Number.isSafeInteger(rawAttr) && rawAttr > 0) return rawAttr;
    }
  } catch (err) {
    if (isAccessibilityDeniedError(err)) throw err;
  }
  try {
    if (entry && typeof entry.id === 'function') {
      const rawId = Number(entry.id());
      if (Number.isSafeInteger(rawId) && rawId > 0) return rawId;
    }
  } catch (err) {
    if (isAccessibilityDeniedError(err)) throw err;
  }
  return null;
}`

export const MAC_FIND_WINDOW_HELPER = String.raw`function findTargetWindow(processTarget, expectedPid, windowNativeId) {
  const idPrefix = String(expectedPid) + ':id:';
  if (typeof windowNativeId !== 'string' || !windowNativeId.startsWith(idPrefix)) {
    throw new Error('window identity invalid');
  }
  const expectedWindowId = Number(windowNativeId.slice(idPrefix.length));
  if (!Number.isSafeInteger(expectedWindowId) || expectedWindowId < 1) {
    throw new Error('window identity invalid');
  }
  const windows = processTarget.windows();
  let matchedWindow = null;
  for (let i = 0; i < windows.length; i += 1) {
    const currentWindowId = readStableWindowId(windows[i]);
    if (currentWindowId === expectedWindowId) {
      if (matchedWindow !== null) {
        throw new Error('window identity ambiguous');
      }
      matchedWindow = windows[i];
    }
  }
  if (matchedWindow === null) {
    throw new Error('window unavailable');
  }
  return matchedWindow;
}`

/**
 * Fixed JXA script: captures all macOS displays (converted to AX top-left coords) and
 * all visible application windows bound strictly to stable `<pid>:id:<windowNumber>` IDs.
 */
export const MAC_AX_SNAPSHOT_SCRIPT = String.raw`ObjC.import('AppKit');
ObjC.import('ApplicationServices');
const TuffWindowAxOperation = 'snapshot';
${MAC_ACCESSIBILITY_ERROR_HELPER}
${MAC_STABLE_WINDOW_ID_HELPER}
function readScreenRect(nsRect, primaryHeight) {
  const x = Math.round(Number(nsRect.origin.x));
  const y = Math.round(primaryHeight - (Number(nsRect.origin.y) + Number(nsRect.size.height)));
  const width = Math.max(1, Math.round(Number(nsRect.size.width)));
  const height = Math.max(1, Math.round(Number(nsRect.size.height)));
  return { x, y, width, height };
}
function readPairNumbers(raw) {
  if (!raw) return null;
  const arr = Array.isArray(raw) ? raw : (typeof ObjC.unwrap === 'function' ? ObjC.unwrap(raw) : null);
  if (!arr || arr.length < 2) return null;
  const a = Number(arr[0]);
  const b = Number(arr[1]);
  if (!Number.isFinite(a) || !Number.isFinite(b)) return null;
  return [Math.round(a), Math.round(b)];
}
if (typeof $.AXIsProcessTrusted === 'function' && !Boolean($.AXIsProcessTrusted())) {
  JSON.stringify({ permissionDenied: true, permission: 'accessibility' });
} else {
  const displays = [];
  const windows = [];
  let permissionDenied = false;
  try {
    const screens = $.NSScreen.screens;
    const screenCount = screens ? Math.min(Number(screens.count), 16) : 0;
    const primaryHeight = screenCount > 0 ? Number(screens.objectAtIndex(0).frame.size.height) : 1080;
    for (let s = 0; s < screenCount; s += 1) {
      try {
        const scr = screens.objectAtIndex(s);
        let displayId = 'display-' + String(s);
        try {
          const desc = scr.deviceDescription;
          const numObj = desc ? desc.objectForKey('NSScreenNumber') : null;
          const numVal = numObj ? Number(ObjC.unwrap(numObj)) : NaN;
          if (Number.isSafeInteger(numVal) && numVal > 0) displayId = 'cg-' + String(numVal);
        } catch {}
        displays.push({
          id: displayId,
          index: s,
          isPrimary: s === 0,
          frame: readScreenRect(scr.frame, primaryHeight),
          visibleFrame: readScreenRect(scr.visibleFrame, primaryHeight)
        });
      } catch {}
    }
    const systemEvents = Application('System Events');
    const processes = systemEvents.applicationProcesses.whose({ backgroundOnly: false })();
    for (let index = 0; index < processes.length && windows.length < 128 && !permissionDenied; index += 1) {
      try {
        const target = processes[index];
        const pid = Number(target.unixId());
        const appName = String(target.name());
        let appPath = '';
        try {
          appPath = String(target.applicationFile().posixPath() || '');
        } catch {}
        const normalizedAppPath =
          appPath.startsWith('/Applications/') || appPath.startsWith('/System/Applications/') ? appPath : '';
        const running = $.NSRunningApplication.runningApplicationWithProcessIdentifier(pid);
        const launchTime = Number(running.launchDate.timeIntervalSince1970);
        if (!Number.isFinite(launchTime)) continue;
        const bundleValue = running.bundleIdentifier;
        const bundleId = bundleValue ? String(ObjC.unwrap(bundleValue)) : '';
        const startTime = String(Math.trunc(launchTime * 1000));
        const isAppFront = Boolean(target.frontmost());
        let axWindows = [];
        try {
          axWindows = target.windows();
        } catch (axErr) {
          if (isAccessibilityDeniedError(axErr)) {
            permissionDenied = true;
            break;
          }
          axWindows = [];
        }
        const seenIds = new Set();
        for (let winIndex = 0; winIndex < axWindows.length && windows.length < 128; winIndex += 1) {
          try {
            const entry = axWindows[winIndex];
            const rawWindowId = readStableWindowId(entry);
            if (!Number.isSafeInteger(rawWindowId) || rawWindowId <= 0) continue;
            const nativeId = String(pid) + ':id:' + String(rawWindowId);
            if (seenIds.has(nativeId)) continue;
            seenIds.add(nativeId);
            let title = '';
            try { title = String(entry.name() || '').trim(); } catch {}
            if (!title) {
              try {
                const titleAttr = entry.attributes && entry.attributes.byName('AXTitle');
                title = titleAttr ? String(ObjC.unwrap(titleAttr.value()) || '').trim() : '';
              } catch {}
            }
            let pos = null;
            let size = null;
            try { pos = readPairNumbers(entry.position()); } catch {}
            try { size = readPairNumbers(entry.size()); } catch {}
            if (!pos || !size || size[0] < 1 || size[1] < 1) continue;
            let isMain = winIndex === 0;
            try {
              const mainAttr = entry.attributes && entry.attributes.byName('AXMain');
              if (mainAttr) isMain = Boolean(ObjC.unwrap(mainAttr.value()));
            } catch {}
            let isMinimized = false;
            try {
              const minAttr = entry.attributes && entry.attributes.byName('AXMinimized');
              if (minAttr) isMinimized = Boolean(ObjC.unwrap(minAttr.value()));
            } catch {}
            let hasUnsavedDocument = false;
            try {
              const modAttr = entry.attributes && entry.attributes.byName('AXModified');
              if (modAttr && Boolean(ObjC.unwrap(modAttr.value()))) hasUnsavedDocument = true;
            } catch {}
            windows.push({
              nativeId,
              pid,
              startTime,
              appName,
              bundleId: bundleId || null,
              appPath: normalizedAppPath || null,
              title: title || appName,
              frame: { x: pos[0], y: pos[1], width: size[0], height: size[1] },
              isFront: isAppFront && isMain,
              isMinimized,
              hasUnsavedDocument
            });
          } catch (winErr) {
            if (isAccessibilityDeniedError(winErr)) {
              permissionDenied = true;
              break;
            }
          }
        }
      } catch (procErr) {
        if (isAccessibilityDeniedError(procErr)) {
          permissionDenied = true;
          break;
        }
      }
    }
  } catch (topErr) {
    if (isAccessibilityDeniedError(topErr)) {
      permissionDenied = true;
    } else {
      throw topErr;
    }
  }
  permissionDenied
    ? JSON.stringify({ permissionDenied: true, permission: 'accessibility' })
    : JSON.stringify({ displays, windows });
}`

/**
 * Fixed JXA script: updates position & size of a specific stable macOS window (`<pid>:id:<windowNumber>`).
 * All inputs are passed strictly via argv (zero interpolation).
 */
export const MAC_AX_SET_FRAME_SCRIPT = String.raw`ObjC.import('AppKit');
ObjC.import('ApplicationServices');
const TuffWindowAxOperation = 'set-frame';
${MAC_ACCESSIBILITY_ERROR_HELPER}
${MAC_STABLE_WINDOW_ID_HELPER}
${MAC_FIND_WINDOW_HELPER}
function run(argv) {
  if (typeof $.AXIsProcessTrusted === 'function' && !Boolean($.AXIsProcessTrusted())) {
    return JSON.stringify({ success: false, permissionDenied: true, permission: 'accessibility' });
  }
  const pid = Number(argv[0]);
  const expectedStartTime = String(argv[1] || '');
  const expectedBundleId = String(argv[2] || '');
  const expectedWindowNativeId = String(argv[3] || '');
  const targetX = Math.round(Number(argv[4]));
  const targetY = Math.round(Number(argv[5]));
  const targetWidth = Math.round(Number(argv[6]));
  const targetHeight = Math.round(Number(argv[7]));
  if (
    !Number.isSafeInteger(pid) || pid < 1 ||
    !Number.isFinite(targetX) || !Number.isFinite(targetY) ||
    !Number.isFinite(targetWidth) || targetWidth < 1 ||
    !Number.isFinite(targetHeight) || targetHeight < 1
  ) {
    throw new Error('invalid geometry arguments');
  }
  const running = $.NSRunningApplication.runningApplicationWithProcessIdentifier(pid);
  const launchTime = Number(running.launchDate.timeIntervalSince1970);
  const bundleValue = running.bundleIdentifier;
  const bundleId = bundleValue ? String(ObjC.unwrap(bundleValue)) : '';
  if (!Number.isFinite(launchTime) || String(Math.trunc(launchTime * 1000)) !== expectedStartTime) {
    return JSON.stringify({ success: false, identityChanged: true });
  }
  if (expectedBundleId && bundleId !== expectedBundleId) {
    return JSON.stringify({ success: false, identityChanged: true });
  }
  try {
    const matches = Application('System Events').applicationProcesses.whose({ unixId: pid })();
    if (matches.length !== 1) return JSON.stringify({ success: false, identityChanged: true });
    const targetProcess = matches[0];
    const targetWindow = findTargetWindow(targetProcess, pid, expectedWindowNativeId);
    // Size -> Position -> Size prevents macOS clamping when moving across displays with different bounds.
    targetWindow.size = [targetWidth, targetHeight];
    targetWindow.position = [targetX, targetY];
    targetWindow.size = [targetWidth, targetHeight];
    return JSON.stringify({ success: true });
  } catch (err) {
    if (isAccessibilityDeniedError(err)) {
      return JSON.stringify({ success: false, permissionDenied: true, permission: 'accessibility' });
    }
    if (String(err && err.message || err).includes('window unavailable')) {
      return JSON.stringify({ success: false, identityChanged: true });
    }
    throw err;
  }
}`

/**
 * Fixed JXA script: switches macOS Space (Mission Control) left/right via Accessibility key event.
 */
export const MAC_AX_SPACE_SWITCH_SCRIPT = String.raw`ObjC.import('ApplicationServices');
const TuffWindowAxOperation = 'switch-space';
${MAC_ACCESSIBILITY_ERROR_HELPER}
function run(argv) {
  if (typeof $.AXIsProcessTrusted === 'function' && !Boolean($.AXIsProcessTrusted())) {
    return JSON.stringify({ success: false, permissionDenied: true, permission: 'accessibility' });
  }
  const direction = String(argv[0] || '');
  if (direction !== 'next' && direction !== 'previous') {
    throw new Error('invalid space direction');
  }
  try {
    const systemEvents = Application('System Events');
    // macOS default Mission Control Space shortcuts: Control+Right (124) / Control+Left (123).
    const keyCode = direction === 'next' ? 124 : 123;
    systemEvents.keyCode(keyCode, { using: ['control down'] });
    return JSON.stringify({ success: true });
  } catch (err) {
    if (isAccessibilityDeniedError(err)) {
      return JSON.stringify({ success: false, permissionDenied: true, permission: 'accessibility' });
    }
    return JSON.stringify({ success: false, unsupported: true });
  }
}`

/**
 * Fixed JXA script: bounded AXMenuBar enumeration of the frontmost application.
 * Enforces strict maxDepth, maxNodes, maxItems, maxChildrenPerMenu, and timeBudgetMs caps
 * so deep apps like Xcode/Photoshop never stall.
 */
export const MAC_AX_MENUBAR_LIST_SCRIPT = String.raw`ObjC.import('AppKit');
ObjC.import('ApplicationServices');
const TuffWindowAxOperation = 'menubar-list';
${MAC_ACCESSIBILITY_ERROR_HELPER}
function formatMenuShortcut(menuItem) {
  try {
    const attrs = menuItem && menuItem.attributes;
    if (!attrs) return '';
    let cmdChar = '';
    try {
      const charAttr = attrs.byName('AXMenuItemCmdChar');
      const rawChar = charAttr ? ObjC.unwrap(charAttr.value()) : '';
      if (typeof rawChar === 'string' && rawChar.length > 0) cmdChar = rawChar.toUpperCase();
    } catch {}
    if (!cmdChar) return '';
    let modifiers = 0;
    try {
      const modAttr = attrs.byName('AXMenuItemCmdModifiers');
      const rawMod = modAttr ? Number(ObjC.unwrap(modAttr.value())) : 0;
      if (Number.isSafeInteger(rawMod) && rawMod >= 0) modifiers = rawMod;
    } catch {}
    // AXMenuItemCmdModifiers bitmask: 0=Cmd, bit0(1)=Shift, bit1(2)=Option, bit2(4)=Control, bit3(8)=NoCmd
    let prefix = '';
    if ((modifiers & 4) !== 0) prefix += '⌃';
    if ((modifiers & 2) !== 0) prefix += '⌥';
    if ((modifiers & 1) !== 0) prefix += '⇧';
    if ((modifiers & 8) === 0) prefix += '⌘';
    return prefix + cmdChar;
  } catch {
    return '';
  }
}
function run(argv) {
  if (typeof $.AXIsProcessTrusted === 'function' && !Boolean($.AXIsProcessTrusted())) {
    return JSON.stringify({ permissionDenied: true, permission: 'accessibility' });
  }
  const maxDepth = Math.min(Math.max(Number(argv[0]) || 4, 1), 6);
  const maxNodes = Math.min(Math.max(Number(argv[1]) || 400, 10), 800);
  const maxItems = Math.min(Math.max(Number(argv[2]) || 250, 10), 500);
  const maxChildrenPerMenu = Math.min(Math.max(Number(argv[3]) || 60, 5), 120);
  const timeBudgetMs = Math.min(Math.max(Number(argv[4]) || 600, 50), 2500);
  const startedAt = Date.now();
  let visitedNodes = 0;
  let truncated = false;
  let truncateReason = 'none';
  const items = [];
  const seenPaths = new Set();

  function budgetExceeded() {
    if (Date.now() - startedAt >= timeBudgetMs) {
      truncated = true;
      truncateReason = 'time-budget';
      return true;
    }
    if (visitedNodes >= maxNodes) {
      truncated = true;
      truncateReason = 'node-budget';
      return true;
    }
    if (items.length >= maxItems) {
      truncated = true;
      truncateReason = 'item-budget';
      return true;
    }
    return false;
  }

  function readTitle(node) {
    let title = '';
    try { title = String(node.name() || '').trim(); } catch {}
    if (!title) {
      try {
        const attr = node.attributes && node.attributes.byName('AXTitle');
        title = attr ? String(ObjC.unwrap(attr.value()) || '').trim() : '';
      } catch {}
    }
    return title;
  }

  function isEnabled(node) {
    try {
      const attr = node.attributes && node.attributes.byName('AXEnabled');
      if (attr) return Boolean(ObjC.unwrap(attr.value()));
    } catch {}
    try {
      if (typeof node.enabled === 'function') return Boolean(node.enabled());
    } catch {}
    return true;
  }

  function walkMenu(menuNode, prefixPath, depth) {
    if (budgetExceeded()) return;
    let menuItems = [];
    try {
      menuItems = menuNode.menuItems();
    } catch (err) {
      if (isAccessibilityDeniedError(err)) throw err;
      return;
    }
    const childLimit = Math.min(menuItems.length, maxChildrenPerMenu);
    if (menuItems.length > maxChildrenPerMenu) {
      truncated = true;
      if (truncateReason === 'none') truncateReason = 'node-budget';
    }
    for (let i = 0; i < childLimit; i += 1) {
      if (budgetExceeded()) return;
      visitedNodes += 1;
      const item = menuItems[i];
      const title = readTitle(item);
      if (!title) continue;
      if (!isEnabled(item)) continue;
      const nextPath = prefixPath.concat([title]);
      let subMenus = [];
      try {
        subMenus = item.menus ? item.menus() : [];
      } catch (err) {
        if (isAccessibilityDeniedError(err)) throw err;
        subMenus = [];
      }
      if (subMenus && subMenus.length > 0) {
        if (depth >= maxDepth) {
          truncated = true;
          if (truncateReason === 'none') truncateReason = 'depth-limit';
          continue;
        }
        walkMenu(subMenus[0], nextPath, depth + 1);
      } else {
        const key = nextPath.join('\u001f');
        if (seenPaths.has(key)) continue;
        seenPaths.add(key);
        items.push({
          title,
          path: nextPath,
          shortcut: formatMenuShortcut(item),
          enabled: true
        });
      }
    }
  }

  try {
    const systemEvents = Application('System Events');
    const frontProcesses = systemEvents.applicationProcesses.whose({ frontmost: true })();
    if (!frontProcesses || frontProcesses.length < 1) {
      return JSON.stringify({
        appName: '',
        bundleId: null,
        pid: 0,
        startTime: '',
        items: [],
        truncated: false,
        truncateReason: 'none',
        visitedNodes: 0,
        elapsedMs: Date.now() - startedAt
      });
    }
    const front = frontProcesses[0];
    const pid = Number(front.unixId());
    const appName = String(front.name() || '');
    const running = $.NSRunningApplication.runningApplicationWithProcessIdentifier(pid);
    const launchTime = Number(running.launchDate.timeIntervalSince1970);
    const startTime = Number.isFinite(launchTime) ? String(Math.trunc(launchTime * 1000)) : '';
    const bundleValue = running.bundleIdentifier;
    const bundleId = bundleValue ? String(ObjC.unwrap(bundleValue)) : null;

    const bars = front.menuBars();
    if (bars && bars.length > 0) {
      const topItems = bars[0].menuBarItems();
      const topLimit = Math.min(topItems.length, 32);
      for (let t = 0; t < topLimit; t += 1) {
        if (budgetExceeded()) break;
        visitedNodes += 1;
        const barItem = topItems[t];
        const barTitle = readTitle(barItem);
        if (!barTitle || barTitle === 'Apple' || barTitle === '') continue;
        let topMenus = [];
        try {
          topMenus = barItem.menus ? barItem.menus() : [];
        } catch (err) {
          if (isAccessibilityDeniedError(err)) throw err;
          topMenus = [];
        }
        if (topMenus && topMenus.length > 0) {
          walkMenu(topMenus[0], [barTitle], 1);
        }
      }
    }

    return JSON.stringify({
      appName,
      bundleId,
      pid,
      startTime,
      items,
      truncated,
      truncateReason,
      visitedNodes,
      elapsedMs: Math.max(0, Date.now() - startedAt)
    });
  } catch (err) {
    if (isAccessibilityDeniedError(err)) {
      return JSON.stringify({ permissionDenied: true, permission: 'accessibility' });
    }
    throw err;
  }
}`

/**
 * Fixed JXA script: verifies frontmost app identity (`pid` + `startTime` + `bundleId`)
 * and invokes `AXPress` on the exact menu hierarchy path passed via `argv[3]`.
 */
export const MAC_AX_MENUBAR_PRESS_SCRIPT = String.raw`ObjC.import('AppKit');
ObjC.import('ApplicationServices');
const TuffWindowAxOperation = 'menubar-press';
${MAC_ACCESSIBILITY_ERROR_HELPER}
function readTitle(node) {
  let title = '';
  try { title = String(node.name() || '').trim(); } catch {}
  if (!title) {
    try {
      const attr = node.attributes && node.attributes.byName('AXTitle');
      title = attr ? String(ObjC.unwrap(attr.value()) || '').trim() : '';
    } catch {}
  }
  return title;
}
function isEnabled(node) {
  try {
    const attr = node.attributes && node.attributes.byName('AXEnabled');
    if (attr) return Boolean(ObjC.unwrap(attr.value()));
  } catch {}
  try {
    if (typeof node.enabled === 'function') return Boolean(node.enabled());
  } catch {}
  return true;
}
function run(argv) {
  if (typeof $.AXIsProcessTrusted === 'function' && !Boolean($.AXIsProcessTrusted())) {
    return JSON.stringify({ success: false, permissionDenied: true, permission: 'accessibility' });
  }
  const expectedPid = Number(argv[0]);
  const expectedStartTime = String(argv[1] || '');
  const expectedBundleId = String(argv[2] || '');
  let targetPath;
  try {
    targetPath = JSON.parse(String(argv[3] || '[]'));
  } catch {
    throw new Error('invalid menu path');
  }
  if (!Array.isArray(targetPath) || targetPath.length < 2 || targetPath.length > 7) {
    throw new Error('invalid menu path');
  }
  try {
    const systemEvents = Application('System Events');
    const frontProcesses = systemEvents.applicationProcesses.whose({ frontmost: true })();
    if (!frontProcesses || frontProcesses.length < 1) {
      return JSON.stringify({ success: false, identityChanged: true });
    }
    const front = frontProcesses[0];
    const pid = Number(front.unixId());
    if (pid !== expectedPid) {
      return JSON.stringify({ success: false, identityChanged: true });
    }
    const running = $.NSRunningApplication.runningApplicationWithProcessIdentifier(pid);
    const launchTime = Number(running.launchDate.timeIntervalSince1970);
    const startTime = Number.isFinite(launchTime) ? String(Math.trunc(launchTime * 1000)) : '';
    const bundleValue = running.bundleIdentifier;
    const bundleId = bundleValue ? String(ObjC.unwrap(bundleValue)) : '';
    if (startTime !== expectedStartTime || (expectedBundleId && bundleId !== expectedBundleId)) {
      return JSON.stringify({ success: false, identityChanged: true });
    }
    const bars = front.menuBars();
    if (!bars || bars.length < 1) throw new Error('menubar unavailable');
    const topItems = bars[0].menuBarItems();
    let topMatch = null;
    for (let i = 0; i < topItems.length; i += 1) {
      if (readTitle(topItems[i]) === targetPath[0]) {
        topMatch = topItems[i];
        break;
      }
    }
    if (!topMatch) throw new Error('menu item unavailable');
    let currentMenu = topMatch.menus()[0];
    let targetItem = null;
    for (let depth = 1; depth < targetPath.length; depth += 1) {
      const wanted = String(targetPath[depth]);
      const children = currentMenu.menuItems();
      let matched = null;
      for (let c = 0; c < children.length; c += 1) {
        if (readTitle(children[c]) === wanted) {
          matched = children[c];
          break;
        }
      }
      if (!matched) throw new Error('menu item unavailable');
      if (depth === targetPath.length - 1) {
        targetItem = matched;
      } else {
        const subMenus = matched.menus();
        if (!subMenus || subMenus.length < 1) throw new Error('submenu unavailable');
        currentMenu = subMenus[0];
      }
    }
    if (!targetItem || !isEnabled(targetItem)) throw new Error('menu item disabled');
    const pressAction = targetItem.actions && targetItem.actions.byName('AXPress');
    if (pressAction && typeof pressAction.exists === 'function' && pressAction.exists()) {
      pressAction.perform();
    } else if (typeof targetItem.click === 'function') {
      targetItem.click();
    } else {
      throw new Error('AXPress unavailable');
    }
    return JSON.stringify({ success: true });
  } catch (err) {
    if (isAccessibilityDeniedError(err)) {
      return JSON.stringify({ success: false, permissionDenied: true, permission: 'accessibility' });
    }
    throw err;
  }
}`

/**
 * Fixed PowerShell script for Windows display + window geometry snapshot.
 */
export const WIN_WINDOW_SNAPSHOT_SCRIPT = String.raw`$ErrorActionPreference = 'Stop'
$TuffWindowAxOperation = 'snapshot'
Add-Type -AssemblyName System.Windows.Forms
$code = @"
using System;
using System.Runtime.InteropServices;
[StructLayout(LayoutKind.Sequential)]
public struct TuffAxRect { public int Left; public int Top; public int Right; public int Bottom; }
public static class TuffWindowAxWinApi {
  [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();
  [DllImport("user32.dll")] public static extern bool GetWindowRect(IntPtr hWnd, out TuffAxRect rect);
  [DllImport("user32.dll")] public static extern bool IsIconic(IntPtr hWnd);
}
"@
Add-Type -TypeDefinition $code -ErrorAction Stop | Out-Null
$foreground = [TuffWindowAxWinApi]::GetForegroundWindow().ToInt64()
$displays = @()
$screens = [System.Windows.Forms.Screen]::AllScreens
for ($i = 0; $i -lt $screens.Length -and $i -lt 16; $i++) {
  $scr = $screens[$i]
  $displays += [pscustomobject]@{
    id = [string]$scr.DeviceName
    index = [int]$i
    isPrimary = [bool]$scr.Primary
    frame = [pscustomobject]@{ x = [int]$scr.Bounds.X; y = [int]$scr.Bounds.Y; width = [int]$scr.Bounds.Width; height = [int]$scr.Bounds.Height }
    visibleFrame = [pscustomobject]@{ x = [int]$scr.WorkingArea.X; y = [int]$scr.WorkingArea.Y; width = [int]$scr.WorkingArea.Width; height = [int]$scr.WorkingArea.Height }
  }
}
$windows = @()
Get-Process | Where-Object { $_.MainWindowHandle -ne 0 -and $_.MainWindowTitle -ne "" } | Select-Object -First 128 | ForEach-Object {
  try {
    $handle = [Int64]$_.MainWindowHandle
    $rect = New-Object TuffAxRect
    if ([TuffWindowAxWinApi]::GetWindowRect([IntPtr]$handle, [ref]$rect)) {
      $w = [Math]::Max(1, $rect.Right - $rect.Left)
      $h = [Math]::Max(1, $rect.Bottom - $rect.Top)
      $windows += [pscustomobject]@{
        nativeId = [string]$handle
        pid = [int]$_.Id
        startTime = [string]$_.StartTime.ToUniversalTime().Ticks
        appName = [string]$_.ProcessName
        bundleId = $null
        appPath = [string]$_.Path
        title = [string]$_.MainWindowTitle
        frame = [pscustomobject]@{ x = [int]$rect.Left; y = [int]$rect.Top; width = [int]$w; height = [int]$h }
        isFront = ($handle -eq $foreground)
        isMinimized = [bool][TuffWindowAxWinApi]::IsIconic([IntPtr]$handle)
        hasUnsavedDocument = $false
      }
    }
  } catch {}
}
[pscustomobject]@{ displays = $displays; windows = $windows } | ConvertTo-Json -Depth 5 -Compress`

/**
 * Fixed PowerShell script for Windows frame mutation (all params via `$args`, zero interpolation).
 */
export const WIN_WINDOW_SET_FRAME_SCRIPT = String.raw`$ErrorActionPreference = 'Stop'
$TuffWindowAxOperation = 'set-frame'
$code = @"
using System;
using System.Runtime.InteropServices;
public static class TuffWindowAxSetFrameWinApi {
  [DllImport("user32.dll")] public static extern bool ShowWindowAsync(IntPtr hWnd, int nCmdShow);
  [DllImport("user32.dll")] public static extern bool SetWindowPos(IntPtr hWnd, IntPtr hWndInsertAfter, int X, int Y, int cx, int cy, uint uFlags);
}
"@
Add-Type -TypeDefinition $code -ErrorAction Stop | Out-Null
$expectedHandle = [string]$args[0]
$expectedPid = [int]$args[1]
$expectedStartTime = [string]$args[2]
$targetX = [int]$args[3]
$targetY = [int]$args[4]
$targetW = [int]$args[5]
$targetH = [int]$args[6]
$target = Get-Process -Id $expectedPid -ErrorAction Stop
if ([string]$target.StartTime.ToUniversalTime().Ticks -ne $expectedStartTime) {
  [pscustomobject]@{ success = $false; identityChanged = $true } | ConvertTo-Json -Compress
  exit 0
}
if ([string][Int64]$target.MainWindowHandle -ne $expectedHandle) {
  [pscustomobject]@{ success = $false; identityChanged = $true } | ConvertTo-Json -Compress
  exit 0
}
$hWnd = [IntPtr][Int64]::Parse($expectedHandle)
[TuffWindowAxSetFrameWinApi]::ShowWindowAsync($hWnd, 9) | Out-Null
$ok = [TuffWindowAxSetFrameWinApi]::SetWindowPos($hWnd, [IntPtr]::Zero, $targetX, $targetY, $targetW, $targetH, 0x0040)
[pscustomobject]@{ success = [bool]$ok } | ConvertTo-Json -Compress`

function invalidPayload(reason = 'WINDOW_AX_INVALID_PAYLOAD'): never {
  throw new TypeError(reason)
}

function asPlainObject(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value) || utilTypes.isProxy(value)) {
    invalidPayload()
  }
  const proto = Object.getPrototypeOf(value)
  if (proto !== Object.prototype && proto !== null) invalidPayload()
  return value as Record<string, unknown>
}

export function isStableMacWindowNativeId(nativeId: string, pid: number): boolean {
  const match = /^([1-9][0-9]{0,9}):id:([1-9][0-9]{0,15})$/.exec(nativeId)
  return Boolean(match && Number(match[1]) === pid)
}

function isValidWinHandle(nativeId: string): boolean {
  if (!/^[1-9][0-9]{0,19}$/.test(nativeId)) return false
  try {
    return BigInt(nativeId) <= 18_446_744_073_709_551_615n
  } catch {
    return false
  }
}

function parseRect(raw: unknown): AxRect {
  const rec = asPlainObject(raw)
  const x = Number(rec.x)
  const y = Number(rec.y)
  const width = Number(rec.width)
  const height = Number(rec.height)
  if (
    !Number.isFinite(x) ||
    !Number.isFinite(y) ||
    !Number.isFinite(width) ||
    !Number.isFinite(height) ||
    width < 1 ||
    height < 1
  ) {
    invalidPayload()
  }
  return Object.freeze({
    x: Math.round(x),
    y: Math.round(y),
    width: Math.round(width),
    height: Math.round(height)
  })
}

function parseBoundedString(value: unknown, maxChars: number, allowEmpty = false): string {
  if (typeof value !== 'string') invalidPayload()
  if (!allowEmpty && value.length < 1) invalidPayload()
  if (value.length > maxChars || /[\0\r\n]/.test(value)) invalidPayload()
  return value
}

export function parseAxSnapshot(stdout: string, platform: NodeJS.Platform): AxSystemSnapshot {
  if (Buffer.byteLength(stdout, 'utf8') > MAX_AX_SNAPSHOT_STDOUT_BYTES) invalidPayload()
  let parsed: unknown
  try {
    parsed = JSON.parse(stdout)
  } catch {
    invalidPayload()
  }
  const root = asPlainObject(parsed)
  if (
    platform === 'darwin' &&
    root.permissionDenied === true &&
    root.permission === MACOS_ACCESSIBILITY_PERMISSION
  ) {
    throw new WindowAxPermissionError()
  }
  if (!Array.isArray(root.displays) || root.displays.length > MAX_AX_DISPLAYS) invalidPayload()
  if (!Array.isArray(root.windows) || root.windows.length > MAX_AX_WINDOWS) invalidPayload()

  const displays: DisplayBounds[] = root.displays.map((entry, idx) => {
    const rec = asPlainObject(entry)
    return Object.freeze({
      id: parseBoundedString(rec.id, 128),
      index: Number.isSafeInteger(rec.index) ? Number(rec.index) : idx,
      isPrimary: Boolean(rec.isPrimary),
      frame: parseRect(rec.frame),
      visibleFrame: parseRect(rec.visibleFrame)
    })
  })

  const seenIds = new Set<string>()
  const windows: AxWindowInfo[] = []
  for (const entry of root.windows) {
    const rec = asPlainObject(entry)
    const pid = Number(rec.pid)
    if (!Number.isSafeInteger(pid) || pid < 1 || pid > 2_147_483_647) invalidPayload()
    const nativeId = parseBoundedString(rec.nativeId, 128)
    if (platform === 'darwin' && !isStableMacWindowNativeId(nativeId, pid)) invalidPayload()
    if (platform === 'win32' && !isValidWinHandle(nativeId)) invalidPayload()
    const dedupKey = `${pid}:${nativeId}`
    if (seenIds.has(dedupKey)) invalidPayload()
    seenIds.add(dedupKey)

    const bundleId =
      rec.bundleId === null || rec.bundleId === undefined || rec.bundleId === ''
        ? null
        : parseBoundedString(rec.bundleId, 256)
    const appPath =
      rec.appPath === null || rec.appPath === undefined || rec.appPath === ''
        ? null
        : parseBoundedString(rec.appPath, 1024)

    windows.push(
      Object.freeze({
        nativeId,
        pid,
        startTime: parseBoundedString(rec.startTime, 512),
        appName: parseBoundedString(rec.appName, 128),
        bundleId,
        appPath,
        title: parseBoundedString(rec.title, 512),
        frame: parseRect(rec.frame),
        isFront: Boolean(rec.isFront),
        isMinimized: Boolean(rec.isMinimized),
        hasUnsavedDocument: Boolean(rec.hasUnsavedDocument)
      })
    )
  }

  return Object.freeze({
    displays: Object.freeze(displays),
    windows: Object.freeze(windows)
  })
}

export function parseAxActionResult(stdout: string, platform: NodeJS.Platform): void {
  if (Buffer.byteLength(stdout, 'utf8') > MAX_AX_SNAPSHOT_STDOUT_BYTES) invalidPayload()
  let parsed: unknown
  try {
    parsed = JSON.parse(stdout)
  } catch {
    invalidPayload()
  }
  const root = asPlainObject(parsed)
  if (
    platform === 'darwin' &&
    root.permissionDenied === true &&
    root.permission === MACOS_ACCESSIBILITY_PERMISSION
  ) {
    throw new WindowAxPermissionError()
  }
  if (root.identityChanged === true) {
    throw new WindowAxIdentityChangedError()
  }
  if (root.unsupported === true) {
    throw new WindowAxUnsupportedError('space-control-unsupported')
  }
  if (root.success !== true) {
    invalidPayload('WINDOW_AX_ACTION_FAILED')
  }
}

const VALID_TRUNCATE_REASONS = new Set([
  'none',
  'depth-limit',
  'node-budget',
  'item-budget',
  'time-budget'
] as const)

export function parseMacMenuBarSnapshot(stdout: string, capturedAt = Date.now()): MenuBarSnapshot {
  if (Buffer.byteLength(stdout, 'utf8') > MAX_AX_SNAPSHOT_STDOUT_BYTES) invalidPayload()
  let parsed: unknown
  try {
    parsed = JSON.parse(stdout)
  } catch {
    invalidPayload()
  }
  const root = asPlainObject(parsed)
  if (root.permissionDenied === true && root.permission === MACOS_ACCESSIBILITY_PERMISSION) {
    throw new WindowAxPermissionError()
  }
  if (!Array.isArray(root.items) || root.items.length > MAX_MENUBAR_ITEMS_HARD_CAP) {
    invalidPayload()
  }
  const pid = Number(root.pid)
  if (!Number.isSafeInteger(pid) || pid < 0 || pid > 2_147_483_647) invalidPayload()
  const appName = parseBoundedString(root.appName, 128, true)
  const startTime = parseBoundedString(root.startTime, 512, true)
  const bundleId =
    root.bundleId === null || root.bundleId === undefined || root.bundleId === ''
      ? null
      : parseBoundedString(root.bundleId, 256)
  const truncateReasonRaw = typeof root.truncateReason === 'string' ? root.truncateReason : 'none'
  const truncateReason = VALID_TRUNCATE_REASONS.has(
    truncateReasonRaw as MenuBarSnapshot['truncateReason']
  )
    ? (truncateReasonRaw as MenuBarSnapshot['truncateReason'])
    : 'none'

  const items: MenuBarItemRecord[] = root.items.map((rawItem) => {
    const rec = asPlainObject(rawItem)
    const title = parseBoundedString(rec.title, 256)
    if (!Array.isArray(rec.path) || rec.path.length < 2 || rec.path.length > 7) {
      invalidPayload()
    }
    const pathSegments = Object.freeze(rec.path.map((seg) => parseBoundedString(seg, 256)))
    const shortcut = parseBoundedString(rec.shortcut ?? '', 32, true)
    return Object.freeze({
      title,
      path: pathSegments,
      breadcrumb: pathSegments.join(' > '),
      shortcut,
      enabled: rec.enabled !== false
    })
  })

  return Object.freeze({
    appName,
    bundleId,
    pid,
    startTime,
    items: Object.freeze(items),
    truncated: Boolean(root.truncated),
    truncateReason,
    visitedNodes: Math.max(
      0,
      Number.isSafeInteger(root.visitedNodes) ? Number(root.visitedNodes) : 0
    ),
    elapsedMs: Math.max(
      0,
      Number.isFinite(root.elapsedMs) ? Math.round(Number(root.elapsedMs)) : 0
    ),
    capturedAt
  })
}
