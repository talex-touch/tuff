use std::io::{self, Read, Write};

#[cfg(unix)]
mod imp {
    use super::*;
    use std::fs;
    use std::net::Shutdown;
    use std::os::unix::fs::{FileTypeExt, PermissionsExt};
    use std::os::unix::io::AsRawFd;
    use std::os::unix::net::{UnixListener, UnixStream};
    use std::path::{Path, PathBuf};
    use std::sync::Mutex;

    static UMASK_LOCK: Mutex<()> = Mutex::new(());

    struct ScopedUmask {
        prev: libc::mode_t,
    }

    impl ScopedUmask {
        fn enter(mask: libc::mode_t) -> Self {
            let prev = unsafe { libc::umask(mask) };
            Self { prev }
        }
    }

    impl Drop for ScopedUmask {
        fn drop(&mut self) {
            unsafe {
                libc::umask(self.prev);
            }
        }
    }

    pub struct IpcServer {
        listener: UnixListener,
        socket_path: PathBuf,
    }

    pub struct IpcReader(UnixStream);
    pub struct IpcWriter(UnixStream);
    pub struct ConnShutdownHandle(UnixStream);

    impl ConnShutdownHandle {
        pub fn close(&self) {
            let _ = self.0.shutdown(Shutdown::Both);
        }
    }

    impl Read for IpcReader {
        fn read(&mut self, buf: &mut [u8]) -> io::Result<usize> {
            self.0.read(buf)
        }
    }

    impl Write for IpcWriter {
        fn write(&mut self, buf: &[u8]) -> io::Result<usize> {
            self.0.write(buf)
        }

        fn flush(&mut self) -> io::Result<()> {
            self.0.flush()
        }
    }

    fn verify_peer_same_uid(stream: &UnixStream) -> io::Result<()> {
        let my_uid = unsafe { libc::geteuid() };
        #[cfg(target_os = "macos")]
        {
            let mut euid: libc::uid_t = 0;
            let mut egid: libc::gid_t = 0;
            let rc = unsafe { libc::getpeereid(stream.as_raw_fd(), &mut euid, &mut egid) };
            if rc != 0 {
                return Err(io::Error::last_os_error());
            }
            if euid != my_uid {
                return Err(io::Error::new(
                    io::ErrorKind::PermissionDenied,
                    "peer UID does not match daemon owner",
                ));
            }
            Ok(())
        }
        #[cfg(target_os = "linux")]
        {
            let mut cred = libc::ucred {
                pid: 0,
                uid: 0,
                gid: 0,
            };
            let mut len = std::mem::size_of::<libc::ucred>() as libc::socklen_t;
            let rc = unsafe {
                libc::getsockopt(
                    stream.as_raw_fd(),
                    libc::SOL_SOCKET,
                    libc::SO_PEERCRED,
                    (&mut cred as *mut libc::ucred).cast(),
                    &mut len,
                )
            };
            if rc != 0 {
                return Err(io::Error::last_os_error());
            }
            if cred.uid != my_uid {
                return Err(io::Error::new(
                    io::ErrorKind::PermissionDenied,
                    "peer UID does not match daemon owner",
                ));
            }
            Ok(())
        }
        #[cfg(not(any(target_os = "macos", target_os = "linux")))]
        {
            let _ = (stream, my_uid);
            Ok(())
        }
    }

    impl IpcServer {
        pub fn bind(address: &str) -> io::Result<Self> {
            let socket_path = PathBuf::from(address);
            if let Some(parent) = socket_path.parent()
                && !parent.as_os_str().is_empty()
                && !parent.exists()
            {
                fs::create_dir_all(parent)?;
                let _ = fs::set_permissions(parent, fs::Permissions::from_mode(0o700));
            }

            if let Ok(meta) = fs::symlink_metadata(&socket_path) {
                if meta.file_type().is_socket() {
                    fs::remove_file(&socket_path)?;
                } else {
                    return Err(io::Error::new(
                        io::ErrorKind::AlreadyExists,
                        format!(
                            "refusing to replace non-socket path at {}",
                            socket_path.display()
                        ),
                    ));
                }
            }

            // Serialize process-global umask (0o077 denies all group/other bits without stripping
            // owner +x from any concurrent mkdir), then narrow the socket explicitly to 0o600.
            let listener = {
                let _umask_lock = UMASK_LOCK.lock().unwrap_or_else(|e| e.into_inner());
                let _scoped = ScopedUmask::enter(0o077);
                UnixListener::bind(&socket_path)?
            };
            fs::set_permissions(&socket_path, fs::Permissions::from_mode(0o600))?;

            Ok(Self {
                listener,
                socket_path,
            })
        }

        pub fn address(&self) -> String {
            self.socket_path.to_string_lossy().into_owned()
        }

        pub fn accept(&self) -> io::Result<(IpcReader, IpcWriter, ConnShutdownHandle)> {
            let (stream, _) = self.listener.accept()?;
            verify_peer_same_uid(&stream)?;
            let writer_stream = stream.try_clone()?;
            let shutdown_stream = stream.try_clone()?;
            Ok((
                IpcReader(stream),
                IpcWriter(writer_stream),
                ConnShutdownHandle(shutdown_stream),
            ))
        }

        pub fn wake_handle(&self) -> WakeHandle {
            WakeHandle {
                socket_path: self.socket_path.clone(),
            }
        }
    }

    impl Drop for IpcServer {
        fn drop(&mut self) {
            cleanup_socket_path(&self.socket_path);
        }
    }

    pub fn cleanup_socket_path(path: &Path) {
        if let Ok(meta) = fs::symlink_metadata(path)
            && meta.file_type().is_socket()
        {
            let _ = fs::remove_file(path);
        }
    }

    #[derive(Clone)]
    pub struct WakeHandle {
        socket_path: PathBuf,
    }

    impl WakeHandle {
        pub fn wake(&self) {
            let _ = UnixStream::connect(&self.socket_path);
        }
    }
}

#[cfg(windows)]
mod imp {
    use super::*;
    use std::ffi::OsStr;
    use std::os::windows::ffi::OsStrExt;
    use std::ptr;
    use std::sync::Arc;
    use std::sync::atomic::{AtomicBool, Ordering};

    use windows_sys::Win32::Foundation::{
        CloseHandle, ERROR_BROKEN_PIPE, ERROR_IO_PENDING, ERROR_OPERATION_ABORTED,
        ERROR_PIPE_CONNECTED, ERROR_PIPE_NOT_CONNECTED, GENERIC_READ, GENERIC_WRITE, GetLastError,
        HANDLE, INVALID_HANDLE_VALUE,
    };
    use windows_sys::Win32::Storage::FileSystem::{
        CreateFileW, FILE_FLAG_OVERLAPPED, OPEN_EXISTING, PIPE_ACCESS_DUPLEX, ReadFile, WriteFile,
    };
    use windows_sys::Win32::System::IO::{CancelIoEx, GetOverlappedResult, OVERLAPPED};
    use windows_sys::Win32::System::Pipes::{
        ConnectNamedPipe, CreateNamedPipeW, PIPE_READMODE_BYTE, PIPE_REJECT_REMOTE_CLIENTS,
        PIPE_TYPE_BYTE, PIPE_UNLIMITED_INSTANCES, PIPE_WAIT,
    };
    use windows_sys::Win32::System::Threading::{CreateEventW, ResetEvent};

    const PIPE_BUF_SIZE: u32 = 64 * 1024;

    fn encode_wide(s: &str) -> Vec<u16> {
        OsStr::new(s).encode_wide().chain(Some(0)).collect()
    }

    fn normalize_pipe_address(address: &str) -> String {
        if address.starts_with(r"\\.\pipe\") {
            address.to_string()
        } else {
            let sanitized: String = address
                .chars()
                .map(|c| {
                    if c.is_ascii_alphanumeric() || c == '-' || c == '_' {
                        c
                    } else {
                        '_'
                    }
                })
                .collect();
            format!(r"\\.\pipe\{sanitized}")
        }
    }

    struct EventHandle(HANDLE);
    unsafe impl Send for EventHandle {}
    unsafe impl Sync for EventHandle {}

    impl EventHandle {
        fn new() -> io::Result<Self> {
            let handle = unsafe { CreateEventW(ptr::null(), 1, 0, ptr::null()) };
            if handle.is_null() || handle == INVALID_HANDLE_VALUE {
                return Err(io::Error::last_os_error());
            }
            Ok(Self(handle))
        }
    }

    impl Drop for EventHandle {
        fn drop(&mut self) {
            if !self.0.is_null() && self.0 != INVALID_HANDLE_VALUE {
                unsafe {
                    CloseHandle(self.0);
                }
            }
        }
    }

    struct PipeHandle(HANDLE);
    unsafe impl Send for PipeHandle {}
    unsafe impl Sync for PipeHandle {}

    impl Drop for PipeHandle {
        fn drop(&mut self) {
            if !self.0.is_null() && self.0 != INVALID_HANDLE_VALUE {
                unsafe {
                    CancelIoEx(self.0, ptr::null());
                    CloseHandle(self.0);
                }
            }
        }
    }

    pub struct IpcReader {
        pipe: Arc<PipeHandle>,
        event: EventHandle,
    }

    pub struct IpcWriter {
        pipe: Arc<PipeHandle>,
        event: EventHandle,
    }

    pub struct ConnShutdownHandle(Arc<PipeHandle>);

    impl ConnShutdownHandle {
        pub fn close(&self) {
            if !self.0.0.is_null() && self.0.0 != INVALID_HANDLE_VALUE {
                unsafe {
                    // CancelIoEx unblocks any pending overlapped ReadFile on this pipe across
                    // threads without discarding buffered outbound response frames.
                    CancelIoEx(self.0.0, ptr::null());
                }
            }
        }
    }

    fn is_pipe_eof_error(err_code: u32) -> bool {
        err_code == ERROR_BROKEN_PIPE
            || err_code == ERROR_OPERATION_ABORTED
            || err_code == ERROR_PIPE_NOT_CONNECTED
    }

    impl Read for IpcReader {
        fn read(&mut self, buf: &mut [u8]) -> io::Result<usize> {
            let len = buf.len().min(u32::MAX as usize) as u32;
            unsafe {
                ResetEvent(self.event.0);
            }
            let mut ov: OVERLAPPED = unsafe { std::mem::zeroed() };
            ov.hEvent = self.event.0;
            let ok =
                unsafe { ReadFile(self.pipe.0, buf.as_mut_ptr(), len, ptr::null_mut(), &mut ov) };
            if ok == 0 {
                let err_code = unsafe { GetLastError() };
                if is_pipe_eof_error(err_code) {
                    return Ok(0);
                }
                if err_code != ERROR_IO_PENDING {
                    return Err(io::Error::from_raw_os_error(err_code as i32));
                }
            }
            let mut bytes_read: u32 = 0;
            let got = unsafe { GetOverlappedResult(self.pipe.0, &ov, &mut bytes_read, 1) };
            if got == 0 {
                let err_code = unsafe { GetLastError() };
                if is_pipe_eof_error(err_code) {
                    return Ok(0);
                }
                return Err(io::Error::from_raw_os_error(err_code as i32));
            }
            Ok(bytes_read as usize)
        }
    }

    impl Write for IpcWriter {
        fn write(&mut self, buf: &[u8]) -> io::Result<usize> {
            let len = buf.len().min(u32::MAX as usize) as u32;
            unsafe {
                ResetEvent(self.event.0);
            }
            let mut ov: OVERLAPPED = unsafe { std::mem::zeroed() };
            ov.hEvent = self.event.0;
            let ok = unsafe { WriteFile(self.pipe.0, buf.as_ptr(), len, ptr::null_mut(), &mut ov) };
            if ok == 0 {
                let err_code = unsafe { GetLastError() };
                if err_code != ERROR_IO_PENDING {
                    return Err(io::Error::from_raw_os_error(err_code as i32));
                }
            }
            let mut bytes_written: u32 = 0;
            let got = unsafe { GetOverlappedResult(self.pipe.0, &ov, &mut bytes_written, 1) };
            if got == 0 {
                return Err(io::Error::last_os_error());
            }
            Ok(bytes_written as usize)
        }

        fn flush(&mut self) -> io::Result<()> {
            // Overlapped WriteFile delivers directly to the kernel pipe buffer; FlushFileBuffers
            // on a server named pipe blocks until the client drains every byte, which can stall
            // pipelined RPC worker threads.
            Ok(())
        }
    }

    pub struct IpcServer {
        pipe_name: String,
        wide_name: Vec<u16>,
        first_handle: std::sync::Mutex<Option<HANDLE>>,
        closed: Arc<AtomicBool>,
    }

    unsafe impl Send for IpcServer {}
    unsafe impl Sync for IpcServer {}

    impl IpcServer {
        pub fn bind(address: &str) -> io::Result<Self> {
            let pipe_name = normalize_pipe_address(address);
            let wide_name = encode_wide(&pipe_name);
            let handle = create_pipe_instance(&wide_name)?;
            Ok(Self {
                pipe_name,
                wide_name,
                first_handle: std::sync::Mutex::new(Some(handle)),
                closed: Arc::new(AtomicBool::new(false)),
            })
        }

        pub fn address(&self) -> String {
            self.pipe_name.clone()
        }

        pub fn accept(&self) -> io::Result<(IpcReader, IpcWriter, ConnShutdownHandle)> {
            if self.closed.load(Ordering::Acquire) {
                return Err(io::Error::new(
                    io::ErrorKind::Interrupted,
                    "ipc server closed",
                ));
            }
            let handle = {
                let mut guard = self
                    .first_handle
                    .lock()
                    .map_err(|_| io::Error::other("pipe lock poisoned"))?;
                if let Some(h) = guard.take() {
                    h
                } else {
                    create_pipe_instance(&self.wide_name)?
                }
            };
            let shared = Arc::new(PipeHandle(handle));
            if self.closed.load(Ordering::Acquire) {
                return Err(io::Error::new(
                    io::ErrorKind::Interrupted,
                    "ipc server closed",
                ));
            }

            let connect_event = EventHandle::new()?;
            let mut ov: OVERLAPPED = unsafe { std::mem::zeroed() };
            ov.hEvent = connect_event.0;
            let connected = unsafe { ConnectNamedPipe(shared.0, &mut ov) };
            if connected == 0 {
                let err_code = unsafe { GetLastError() };
                if err_code == ERROR_IO_PENDING {
                    let mut transferred: u32 = 0;
                    let got = unsafe { GetOverlappedResult(shared.0, &ov, &mut transferred, 1) };
                    if got == 0 {
                        return Err(io::Error::last_os_error());
                    }
                } else if err_code != ERROR_PIPE_CONNECTED {
                    return Err(io::Error::from_raw_os_error(err_code as i32));
                }
            }

            let reader_event = EventHandle::new()?;
            let writer_event = EventHandle::new()?;
            Ok((
                IpcReader {
                    pipe: Arc::clone(&shared),
                    event: reader_event,
                },
                IpcWriter {
                    pipe: Arc::clone(&shared),
                    event: writer_event,
                },
                ConnShutdownHandle(shared),
            ))
        }

        pub fn wake_handle(&self) -> WakeHandle {
            WakeHandle {
                wide_name: self.wide_name.clone(),
                closed: Arc::clone(&self.closed),
            }
        }
    }

    impl Drop for IpcServer {
        fn drop(&mut self) {
            self.closed.store(true, Ordering::Release);
            if let Ok(mut guard) = self.first_handle.lock()
                && let Some(h) = guard.take()
            {
                unsafe { CloseHandle(h) };
            }
        }
    }

    fn create_pipe_instance(wide_name: &[u16]) -> io::Result<HANDLE> {
        let handle = unsafe {
            CreateNamedPipeW(
                wide_name.as_ptr(),
                PIPE_ACCESS_DUPLEX | FILE_FLAG_OVERLAPPED,
                PIPE_TYPE_BYTE | PIPE_READMODE_BYTE | PIPE_WAIT | PIPE_REJECT_REMOTE_CLIENTS,
                PIPE_UNLIMITED_INSTANCES,
                PIPE_BUF_SIZE,
                PIPE_BUF_SIZE,
                0,
                ptr::null(),
            )
        };
        if handle == INVALID_HANDLE_VALUE || handle.is_null() {
            return Err(io::Error::last_os_error());
        }
        Ok(handle)
    }

    #[derive(Clone)]
    pub struct WakeHandle {
        wide_name: Vec<u16>,
        closed: Arc<AtomicBool>,
    }

    impl WakeHandle {
        pub fn wake(&self) {
            self.closed.store(true, Ordering::Release);
            unsafe {
                let h = CreateFileW(
                    self.wide_name.as_ptr(),
                    GENERIC_READ | GENERIC_WRITE,
                    0,
                    ptr::null(),
                    OPEN_EXISTING,
                    0,
                    ptr::null_mut(),
                );
                if h != INVALID_HANDLE_VALUE && !h.is_null() {
                    CloseHandle(h);
                }
            }
        }
    }
}

pub use imp::{ConnShutdownHandle, IpcReader, IpcServer, IpcWriter, WakeHandle};
