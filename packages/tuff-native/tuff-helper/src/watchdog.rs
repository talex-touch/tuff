use std::io::{self, Read};
use std::sync::Arc;
use std::sync::atomic::{AtomicBool, Ordering};
use std::thread;
use std::time::Duration;

#[cfg(unix)]
static SIGNAL_STOP_REQUESTED: AtomicBool = AtomicBool::new(false);

#[cfg(unix)]
extern "C" fn handle_termination_signal(_sig: libc::c_int) {
    // Async-signal-safe atomic flag only; daemon watchdog thread performs wakeup & cleanup.
    SIGNAL_STOP_REQUESTED.store(true, Ordering::Release);
}

#[cfg(unix)]
pub fn install_signal_handlers() {
    SIGNAL_STOP_REQUESTED.store(false, Ordering::Release);
    unsafe {
        libc::signal(
            libc::SIGTERM,
            handle_termination_signal as *const () as libc::sighandler_t,
        );
        libc::signal(
            libc::SIGINT,
            handle_termination_signal as *const () as libc::sighandler_t,
        );
        libc::signal(libc::SIGPIPE, libc::SIG_IGN);
    }
}

#[cfg(not(unix))]
pub fn install_signal_handlers() {}

pub fn signal_stop_requested() -> bool {
    #[cfg(unix)]
    {
        SIGNAL_STOP_REQUESTED.load(Ordering::Acquire)
    }
    #[cfg(not(unix))]
    {
        false
    }
}

/// Returns `true` if `parent_pid` is still alive.
#[cfg(unix)]
pub fn is_process_alive(parent_pid: u32, initial_ppid: Option<u32>) -> bool {
    if parent_pid <= 1 {
        return true;
    }
    if let Some(orig) = initial_ppid {
        let current_ppid = unsafe { libc::getppid() } as u32;
        if orig == parent_pid && current_ppid != orig {
            // Reparented (e.g. to launchd/init pid 1): original parent is dead even if PID reused.
            return false;
        }
    }
    let rc = unsafe { libc::kill(parent_pid as libc::pid_t, 0) };
    if rc == 0 {
        return true;
    }
    !matches!(io::Error::last_os_error().raw_os_error(), Some(libc::ESRCH))
}

#[cfg(windows)]
pub fn is_process_alive(parent_pid: u32, _initial_ppid: Option<u32>) -> bool {
    use windows_sys::Win32::Foundation::{
        CloseHandle, ERROR_INVALID_PARAMETER, GetLastError, STILL_ACTIVE,
    };
    use windows_sys::Win32::System::Threading::{
        GetExitCodeProcess, OpenProcess, PROCESS_QUERY_LIMITED_INFORMATION,
    };

    if parent_pid == 0 {
        return true;
    }
    unsafe {
        let handle = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, 0, parent_pid);
        if handle.is_null() {
            return GetLastError() != ERROR_INVALID_PARAMETER;
        }
        let mut exit_code: u32 = 0;
        let ok = GetExitCodeProcess(handle, &mut exit_code);
        CloseHandle(handle);
        ok != 0 && exit_code == STILL_ACTIVE as u32
    }
}

pub struct WatchdogConfig {
    pub parent_pid: Option<u32>,
    pub poll_interval: Duration,
    pub watch_stdin: bool,
}

/// Spawns parent-PID + termination-signal (+ optional stdin EOF) watchdogs.
/// Whenever any trigger fires, `shutdown` is set and `wake` is called so the IPC accept loop
/// exits promptly without zombie processes.
pub fn spawn_watchdog<F>(config: WatchdogConfig, shutdown: Arc<AtomicBool>, wake: F)
where
    F: Fn() + Send + Sync + 'static,
{
    let wake = Arc::new(wake);
    let poll_interval = config.poll_interval.max(Duration::from_millis(25));

    #[cfg(unix)]
    let initial_ppid = Some(unsafe { libc::getppid() } as u32);
    #[cfg(not(unix))]
    let initial_ppid: Option<u32> = None;

    if config.watch_stdin {
        let shutdown_stdin = Arc::clone(&shutdown);
        let wake_stdin = Arc::clone(&wake);
        let _ = thread::Builder::new()
            .name("tuff-stdin-watch".into())
            .spawn(move || {
                let mut stdin = io::stdin();
                let mut buf = [0u8; 64];
                loop {
                    if shutdown_stdin.load(Ordering::Acquire) {
                        break;
                    }
                    match stdin.read(&mut buf) {
                        Ok(0) | Err(_) => {
                            if !shutdown_stdin.swap(true, Ordering::AcqRel) {
                                wake_stdin();
                            }
                            break;
                        }
                        Ok(_) => {}
                    }
                }
            });
    }

    let shutdown_poll = Arc::clone(&shutdown);
    let wake_poll = Arc::clone(&wake);
    let _ = thread::Builder::new()
        .name("tuff-pid-watchdog".into())
        .spawn(move || {
            loop {
                if shutdown_poll.load(Ordering::Acquire) {
                    break;
                }
                if signal_stop_requested() {
                    if !shutdown_poll.swap(true, Ordering::AcqRel) {
                        wake_poll();
                    }
                    break;
                }
                if let Some(pid) = config.parent_pid
                    && !is_process_alive(pid, initial_ppid)
                {
                    if !shutdown_poll.swap(true, Ordering::AcqRel) {
                        wake_poll();
                    }
                    break;
                }
                thread::sleep(poll_interval);
            }
        });
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn current_process_is_alive_and_bogus_pid_is_dead() {
        let my_pid = std::process::id();
        assert!(is_process_alive(my_pid, None));
        // PID 999999 is well above macOS PID_MAX (99998) and non-existent.
        #[cfg(target_os = "macos")]
        assert!(!is_process_alive(999_999, None));
    }
}
