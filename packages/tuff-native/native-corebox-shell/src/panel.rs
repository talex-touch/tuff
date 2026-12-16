//! Safe Rust bindings to the macOS AppKit `NSPanel` thin shell (`macos_panel.m`).

use crate::protocol::ShellItem;
use std::ffi::{CStr, CString, c_char, c_int, c_void};

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct PanelCapabilities {
    pub platform: &'static str,
    pub nspanel: bool,
    pub visual_effect_view: bool,
    pub text_field: bool,
    pub table_view: bool,
}

impl PanelCapabilities {
    pub fn all_available(&self) -> bool {
        self.nspanel && self.visual_effect_view && self.text_field && self.table_view
    }
}

pub trait PanelEventHandler: Send + Sync + 'static {
    fn on_query_change(&self, query: &str);
    fn on_execute(&self, item_id: &str);
    fn on_escape(&self);
    fn on_visibility_change(&self, visible: bool);
}

#[cfg(target_os = "macos")]
mod macos {
    use super::*;
    use std::sync::Arc;

    #[repr(C)]
    struct TuffPanelHighlightC {
        start: usize,
        end: usize,
    }

    #[repr(C)]
    struct TuffPanelItemC {
        id: *const c_char,
        title: *const c_char,
        subtitle: *const c_char,
        badge: *const c_char,
        highlights: *const TuffPanelHighlightC,
        highlight_count: usize,
    }

    #[repr(C)]
    struct TuffPanelCallbacksC {
        user_data: *mut c_void,
        on_query_change: Option<extern "C" fn(*mut c_void, *const c_char)>,
        on_execute: Option<extern "C" fn(*mut c_void, *const c_char)>,
        on_escape: Option<extern "C" fn(*mut c_void)>,
        on_visibility_change: Option<extern "C" fn(*mut c_void, c_int)>,
    }

    unsafe extern "C" {
        fn tuff_panel_probe_capabilities() -> u32;
        fn tuff_panel_create(callbacks: TuffPanelCallbacksC, show_initially: c_int) -> *mut c_void;
        fn tuff_panel_set_items(
            handle: *mut c_void,
            items: *const TuffPanelItemC,
            count: usize,
            status_utf8: *const c_char,
        );
        fn tuff_panel_set_status(handle: *mut c_void, status_utf8: *const c_char);
        fn tuff_panel_set_visible(handle: *mut c_void, visible: c_int);
        fn tuff_panel_run(handle: *mut c_void);
        fn tuff_panel_stop(handle: *mut c_void);
        fn tuff_panel_destroy(handle: *mut c_void);
    }

    struct CallbackBox {
        handler: Arc<dyn PanelEventHandler>,
    }

    extern "C" fn trampoline_query_change(user_data: *mut c_void, query_utf8: *const c_char) {
        if user_data.is_null() || query_utf8.is_null() {
            return;
        }
        let ctx = unsafe { &*(user_data as *const CallbackBox) };
        if let Ok(text) = unsafe { CStr::from_ptr(query_utf8) }.to_str() {
            ctx.handler.on_query_change(text);
        }
    }

    extern "C" fn trampoline_execute(user_data: *mut c_void, item_id_utf8: *const c_char) {
        if user_data.is_null() || item_id_utf8.is_null() {
            return;
        }
        let ctx = unsafe { &*(user_data as *const CallbackBox) };
        if let Ok(item_id) = unsafe { CStr::from_ptr(item_id_utf8) }.to_str() {
            ctx.handler.on_execute(item_id);
        }
    }

    extern "C" fn trampoline_escape(user_data: *mut c_void) {
        if user_data.is_null() {
            return;
        }
        let ctx = unsafe { &*(user_data as *const CallbackBox) };
        ctx.handler.on_escape();
    }

    extern "C" fn trampoline_visibility(user_data: *mut c_void, visible: c_int) {
        if user_data.is_null() {
            return;
        }
        let ctx = unsafe { &*(user_data as *const CallbackBox) };
        ctx.handler.on_visibility_change(visible != 0);
    }

    pub fn probe_capabilities() -> PanelCapabilities {
        let mask = unsafe { tuff_panel_probe_capabilities() };
        PanelCapabilities {
            platform: "macos",
            nspanel: (mask & (1 << 0)) != 0,
            visual_effect_view: (mask & (1 << 1)) != 0,
            text_field: (mask & (1 << 2)) != 0,
            table_view: (mask & (1 << 3)) != 0,
        }
    }

    fn sanitize_cstring(input: &str) -> CString {
        match CString::new(input) {
            Ok(s) => s,
            Err(_) => CString::new(input.replace('\0', " ")).expect("NUL-stripped string"),
        }
    }

    /// Thread-safe handle for pushing item updates, status text, and visibility to the AppKit panel.
    #[derive(Clone, Copy)]
    pub struct PanelHandle {
        raw: *mut c_void,
    }

    unsafe impl Send for PanelHandle {}
    unsafe impl Sync for PanelHandle {}

    impl PanelHandle {
        pub fn set_items(&self, items: &[ShellItem], status: &str) {
            if self.raw.is_null() {
                return;
            }
            let mut owned_strings: Vec<(CString, CString, CString, CString)> =
                Vec::with_capacity(items.len());
            let mut owned_highlights: Vec<Vec<TuffPanelHighlightC>> =
                Vec::with_capacity(items.len());

            for item in items {
                let id_c = sanitize_cstring(&item.id);
                let title_c = sanitize_cstring(&item.title);
                let subtitle_c = sanitize_cstring(item.subtitle.as_deref().unwrap_or(""));
                let badge_c = sanitize_cstring(
                    item.badge
                        .as_deref()
                        .or(item.category.as_deref())
                        .unwrap_or(""),
                );
                owned_strings.push((id_c, title_c, subtitle_c, badge_c));

                let hl: Vec<TuffPanelHighlightC> = item
                    .highlights
                    .iter()
                    .map(|&(start, end)| TuffPanelHighlightC { start, end })
                    .collect();
                owned_highlights.push(hl);
            }

            let c_items: Vec<TuffPanelItemC> = owned_strings
                .iter()
                .zip(owned_highlights.iter())
                .map(|((id_c, title_c, sub_c, badge_c), hl)| TuffPanelItemC {
                    id: id_c.as_ptr(),
                    title: title_c.as_ptr(),
                    subtitle: sub_c.as_ptr(),
                    badge: badge_c.as_ptr(),
                    highlights: if hl.is_empty() {
                        std::ptr::null()
                    } else {
                        hl.as_ptr()
                    },
                    highlight_count: hl.len(),
                })
                .collect();

            let status_c = sanitize_cstring(status);
            unsafe {
                tuff_panel_set_items(
                    self.raw,
                    c_items.as_ptr(),
                    c_items.len(),
                    status_c.as_ptr(),
                );
            }
        }

        pub fn set_status(&self, status: &str) {
            if self.raw.is_null() {
                return;
            }
            let status_c = sanitize_cstring(status);
            unsafe {
                tuff_panel_set_status(self.raw, status_c.as_ptr());
            }
        }

        pub fn set_visible(&self, visible: bool) {
            if self.raw.is_null() {
                return;
            }
            unsafe {
                tuff_panel_set_visible(self.raw, if visible { 1 } else { 0 });
            }
        }

        pub fn stop(&self) {
            if self.raw.is_null() {
                return;
            }
            unsafe {
                tuff_panel_stop(self.raw);
            }
        }
    }

    pub struct NativePanel {
        handle: PanelHandle,
        callback_ptr: *mut CallbackBox,
    }

    impl NativePanel {
        pub fn create(handler: Arc<dyn PanelEventHandler>, show_initially: bool) -> Self {
            let boxed = Box::new(CallbackBox { handler });
            let callback_ptr = Box::into_raw(boxed);
            let callbacks = TuffPanelCallbacksC {
                user_data: callback_ptr as *mut c_void,
                on_query_change: Some(trampoline_query_change),
                on_execute: Some(trampoline_execute),
                on_escape: Some(trampoline_escape),
                on_visibility_change: Some(trampoline_visibility),
            };
            let raw = unsafe { tuff_panel_create(callbacks, if show_initially { 1 } else { 0 }) };
            Self {
                handle: PanelHandle { raw },
                callback_ptr,
            }
        }

        pub fn handle(&self) -> PanelHandle {
            self.handle
        }

        pub fn run(&self) {
            unsafe {
                tuff_panel_run(self.handle.raw);
            }
        }
    }

    impl Drop for NativePanel {
        fn drop(&mut self) {
            if !self.handle.raw.is_null() {
                unsafe {
                    tuff_panel_destroy(self.handle.raw);
                }
                self.handle.raw = std::ptr::null_mut();
            }
            if !self.callback_ptr.is_null() {
                unsafe {
                    drop(Box::from_raw(self.callback_ptr));
                }
                self.callback_ptr = std::ptr::null_mut();
            }
        }
    }
}

#[cfg(not(target_os = "macos"))]
mod stub {
    use super::*;
    use std::sync::Arc;

    pub fn probe_capabilities() -> PanelCapabilities {
        PanelCapabilities {
            platform: std::env::consts::OS,
            nspanel: false,
            visual_effect_view: false,
            text_field: false,
            table_view: false,
        }
    }

    #[derive(Clone, Copy)]
    pub struct PanelHandle;

    impl PanelHandle {
        pub fn set_items(&self, _items: &[ShellItem], _status: &str) {}
        pub fn set_status(&self, _status: &str) {}
        pub fn set_visible(&self, _visible: bool) {}
        pub fn stop(&self) {}
    }

    pub struct NativePanel;

    impl NativePanel {
        pub fn create(_handler: Arc<dyn PanelEventHandler>, _show_initially: bool) -> Self {
            Self
        }
        pub fn handle(&self) -> PanelHandle {
            PanelHandle
        }
        pub fn run(&self) {}
    }
}

#[cfg(target_os = "macos")]
pub use macos::{NativePanel, PanelHandle, probe_capabilities};
#[cfg(not(target_os = "macos"))]
pub use stub::{NativePanel, PanelHandle, probe_capabilities};

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn probe_capabilities_verifies_native_appkit_symbols_headlessly() {
        let caps = probe_capabilities();
        #[cfg(target_os = "macos")]
        {
            assert_eq!(caps.platform, "macos");
            assert!(caps.nspanel, "NSPanel must be linked via AppKit");
            assert!(
                caps.visual_effect_view,
                "NSVisualEffectView must be linked via AppKit"
            );
            assert!(caps.text_field, "NSTextField must be linked via AppKit");
            assert!(caps.table_view, "NSTableView must be linked via AppKit");
            assert!(caps.all_available());
        }
        #[cfg(not(target_os = "macos"))]
        {
            assert!(!caps.all_available());
        }
    }
}
