use std::fs;
use std::io::Read;
use std::time::UNIX_EPOCH;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum ChildKind {
    File,
    Dir,
    Symlink,
    Other,
}

#[derive(Debug, Clone, Copy)]
pub(crate) struct ChildMeta {
    pub name_start: u32,
    pub name_end: u32,
    pub kind: ChildKind,
    pub mtime_sec: u32,
    pub size: u64,
    pub ctime_sec: u32,
}

pub(crate) const fn scanner_backend_name() -> &'static str {
    if cfg!(target_os = "macos") {
        "getattrlistbulk"
    } else if cfg!(target_os = "windows") {
        "findfirstfileexw"
    } else {
        "readdir"
    }
}

#[cfg(target_os = "macos")]
const ATTR_BUF_SIZE: usize = 128 * 1024;

pub(crate) struct DirScratch {
    #[cfg(target_os = "macos")]
    pub attr_buf: Vec<u8>,
    #[cfg(target_os = "macos")]
    pub c_path_buf: Vec<u8>,
    pub child_names: String,
    pub children: Vec<ChildMeta>,
    pub lower_buf: String,
    pub child_path_buf: String,
}

impl DirScratch {
    pub(crate) fn new() -> Self {
        Self {
            #[cfg(target_os = "macos")]
            attr_buf: vec![0u8; ATTR_BUF_SIZE],
            #[cfg(target_os = "macos")]
            c_path_buf: Vec::with_capacity(1024),
            child_names: String::with_capacity(4096),
            children: Vec::with_capacity(128),
            lower_buf: String::with_capacity(128),
            child_path_buf: String::with_capacity(1024),
        }
    }
}

#[inline]
pub(crate) fn write_lowercase_into(src: &str, buf: &mut String) {
    buf.clear();
    if src.is_ascii() {
        buf.push_str(src);
        buf.make_ascii_lowercase();
    } else {
        for ch in src.chars() {
            for lc in ch.to_lowercase() {
                buf.push(lc);
            }
        }
    }
}

#[inline]
pub(crate) fn build_child_path(parent: &str, name: &str, out: &mut String) {
    out.clear();
    let sep = if parent.contains('\\') && !parent.contains('/') {
        '\\'
    } else {
        '/'
    };
    out.reserve(parent.len() + 1 + name.len());
    out.push_str(parent);
    if !parent.is_empty() && !parent.ends_with(['/', '\\']) {
        out.push(sep);
    }
    out.push_str(name);
}

pub(crate) fn is_linked_worktree_git_file(git_path: &str) -> bool {
    let Ok(mut file) = fs::File::open(git_path) else {
        return false;
    };
    let mut buf = [0u8; 512];
    let Ok(n) = file.read(&mut buf) else {
        return false;
    };
    let Ok(text) = std::str::from_utf8(&buf[..n]) else {
        return false;
    };
    let trimmed = text.trim();
    if let Some(rest) = trimmed.strip_prefix("gitdir:") {
        let target = rest.trim();
        target.contains("/worktrees/") || target.contains("\\worktrees\\")
    } else {
        false
    }
}

pub(crate) fn list_directory_readdir(dir_path: &str, scratch: &mut DirScratch) -> Result<(), i32> {
    scratch.child_names.clear();
    scratch.children.clear();
    let entries = fs::read_dir(dir_path).map_err(|e| e.raw_os_error().unwrap_or(5))?;
    for entry in entries.flatten() {
        let Ok(ft) = entry.file_type() else {
            continue;
        };
        let kind = if ft.is_symlink() {
            ChildKind::Symlink
        } else if ft.is_dir() {
            ChildKind::Dir
        } else if ft.is_file() {
            ChildKind::File
        } else {
            ChildKind::Other
        };
        let name = entry.file_name();
        let name_lossy = name.to_string_lossy();
        if name_lossy == "." || name_lossy == ".." {
            continue;
        }
        let (mtime_sec, size, ctime_sec) = if matches!(kind, ChildKind::File | ChildKind::Dir) {
            match entry.metadata() {
                Ok(m) => {
                    let mtime = m
                        .modified()
                        .ok()
                        .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
                        .map(|d| d.as_secs().min(u32::MAX as u64) as u32)
                        .unwrap_or(0);
                    let ctime = m
                        .created()
                        .ok()
                        .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
                        .map(|d| d.as_secs().min(u32::MAX as u64) as u32)
                        .unwrap_or(mtime);
                    let len = if kind == ChildKind::File { m.len() } else { 0 };
                    (mtime, len, ctime)
                }
                Err(_) => (0, 0, 0),
            }
        } else {
            (0, 0, 0)
        };
        let name_start = scratch.child_names.len() as u32;
        scratch.child_names.push_str(&name_lossy);
        let name_end = scratch.child_names.len() as u32;
        scratch.children.push(ChildMeta {
            name_start,
            name_end,
            kind,
            mtime_sec,
            size,
            ctime_sec,
        });
    }
    Ok(())
}

#[cfg(target_os = "macos")]
pub(crate) fn list_directory_fast(dir_path: &str, scratch: &mut DirScratch) -> Result<(), i32> {
    use std::ffi::CStr;
    use std::ptr;

    #[repr(C)]
    #[derive(Clone, Copy)]
    struct AttrList {
        bitmapcount: u16,
        reserved: u16,
        commonattr: u32,
        volattr: u32,
        dirattr: u32,
        fileattr: u32,
        forkattr: u32,
    }

    #[repr(C)]
    #[derive(Clone, Copy)]
    struct AttributeSet {
        commonattr: u32,
        volattr: u32,
        dirattr: u32,
        fileattr: u32,
        forkattr: u32,
    }

    #[repr(C)]
    #[derive(Clone, Copy)]
    struct AttrReference {
        attr_dataoffset: i32,
        attr_length: u32,
    }

    const ATTR_BIT_MAP_COUNT: u16 = 5;
    const ATTR_CMN_NAME: u32 = 0x0000_0001;
    const ATTR_CMN_OBJTYPE: u32 = 0x0000_0008;
    const ATTR_CMN_CRTIME: u32 = 0x0000_0200;
    const ATTR_CMN_MODTIME: u32 = 0x0000_0400;
    const ATTR_CMN_RETURNED_ATTRS: u32 = 0x8000_0000;
    const ATTR_FILE_DATALENGTH: u32 = 0x0000_0200;
    const FSOPT_NOFOLLOW: u64 = 0x0000_0001;
    const VREG: u32 = 1;
    const VDIR: u32 = 2;
    const VLNK: u32 = 5;

    unsafe extern "C" {
        fn getattrlistbulk(
            dirfd: libc::c_int,
            attrList: *mut AttrList,
            attrBuf: *mut libc::c_void,
            attrBufSize: libc::size_t,
            options: u64,
        ) -> libc::c_int;
    }

    let path_bytes = dir_path.as_bytes();
    if path_bytes.contains(&0) {
        return Err(libc::EINVAL);
    }
    scratch.c_path_buf.clear();
    scratch.c_path_buf.extend_from_slice(path_bytes);
    scratch.c_path_buf.push(0);

    let fd = unsafe {
        libc::open(
            scratch.c_path_buf.as_ptr().cast::<libc::c_char>(),
            libc::O_RDONLY | libc::O_DIRECTORY | libc::O_NOFOLLOW | libc::O_CLOEXEC,
        )
    };
    if fd < 0 {
        return Err(std::io::Error::last_os_error()
            .raw_os_error()
            .unwrap_or(libc::EIO));
    }

    scratch.child_names.clear();
    scratch.children.clear();

    let mut attr_list = AttrList {
        bitmapcount: ATTR_BIT_MAP_COUNT,
        reserved: 0,
        commonattr: ATTR_CMN_RETURNED_ATTRS
            | ATTR_CMN_NAME
            | ATTR_CMN_OBJTYPE
            | ATTR_CMN_CRTIME
            | ATTR_CMN_MODTIME,
        volattr: 0,
        dirattr: 0,
        fileattr: ATTR_FILE_DATALENGTH,
        forkattr: 0,
    };

    let buf_len = scratch.attr_buf.len();
    loop {
        let ret_count = unsafe {
            getattrlistbulk(
                fd,
                &mut attr_list,
                scratch.attr_buf.as_mut_ptr().cast::<libc::c_void>(),
                buf_len,
                FSOPT_NOFOLLOW,
            )
        };
        if ret_count < 0 {
            let err = std::io::Error::last_os_error()
                .raw_os_error()
                .unwrap_or(libc::EIO);
            unsafe { libc::close(fd) };
            if matches!(err, libc::ENOTSUP | libc::EOPNOTSUPP) {
                return list_directory_readdir(dir_path, scratch);
            }
            return Err(err);
        }
        if ret_count == 0 {
            break;
        }

        let mut offset = 0usize;
        for _ in 0..ret_count {
            if offset + 24 > buf_len {
                break;
            }
            let entry_ptr = unsafe { scratch.attr_buf.as_ptr().add(offset) };
            let entry_len = unsafe { ptr::read_unaligned(entry_ptr.cast::<u32>()) } as usize;
            if entry_len < 24 || offset + entry_len > buf_len {
                break;
            }
            let returned = unsafe { ptr::read_unaligned(entry_ptr.add(4).cast::<AttributeSet>()) };

            let mut field_off = 4 + std::mem::size_of::<AttributeSet>();
            let mut name_range: Option<(u32, u32)> = None;
            let mut kind = ChildKind::Other;
            let mut ctime_sec = 0u32;
            let mut mtime_sec = 0u32;
            let mut size = 0u64;

            if (returned.commonattr & ATTR_CMN_NAME) != 0 && field_off + 8 <= entry_len {
                let name_ref_ptr = unsafe { entry_ptr.add(field_off) };
                let name_ref = unsafe { ptr::read_unaligned(name_ref_ptr.cast::<AttrReference>()) };
                if name_ref.attr_dataoffset >= 0 && name_ref.attr_length > 0 {
                    let str_rel = field_off as isize + name_ref.attr_dataoffset as isize;
                    if str_rel >= 0 && (str_rel as usize) < entry_len {
                        let str_abs = offset + str_rel as usize;
                        let slice_end = (offset + entry_len).min(buf_len);
                        if let Ok(c_str) =
                            CStr::from_bytes_until_nul(&scratch.attr_buf[str_abs..slice_end])
                            && let Ok(s) = c_str.to_str()
                            && s != "."
                            && s != ".."
                        {
                            let start = scratch.child_names.len() as u32;
                            scratch.child_names.push_str(s);
                            let end = scratch.child_names.len() as u32;
                            name_range = Some((start, end));
                        }
                    }
                }
                field_off += 8;
            }

            if (returned.commonattr & ATTR_CMN_OBJTYPE) != 0 && field_off + 4 <= entry_len {
                let objtype =
                    unsafe { ptr::read_unaligned(entry_ptr.add(field_off).cast::<u32>()) };
                kind = match objtype {
                    VREG => ChildKind::File,
                    VDIR => ChildKind::Dir,
                    VLNK => ChildKind::Symlink,
                    _ => ChildKind::Other,
                };
                field_off += 4;
            }

            if (returned.commonattr & ATTR_CMN_CRTIME) != 0
                && field_off + std::mem::size_of::<libc::timespec>() <= entry_len
            {
                let ts = unsafe {
                    ptr::read_unaligned(entry_ptr.add(field_off).cast::<libc::timespec>())
                };
                if ts.tv_sec > 0 {
                    ctime_sec = ts.tv_sec.min(u32::MAX as i64) as u32;
                }
                field_off += std::mem::size_of::<libc::timespec>();
            }

            if (returned.commonattr & ATTR_CMN_MODTIME) != 0
                && field_off + std::mem::size_of::<libc::timespec>() <= entry_len
            {
                let ts = unsafe {
                    ptr::read_unaligned(entry_ptr.add(field_off).cast::<libc::timespec>())
                };
                if ts.tv_sec > 0 {
                    mtime_sec = ts.tv_sec.min(u32::MAX as i64) as u32;
                }
                field_off += std::mem::size_of::<libc::timespec>();
            }

            if (returned.fileattr & ATTR_FILE_DATALENGTH) != 0 && field_off + 8 <= entry_len {
                let raw_size =
                    unsafe { ptr::read_unaligned(entry_ptr.add(field_off).cast::<i64>()) };
                if raw_size > 0 && kind == ChildKind::File {
                    size = raw_size as u64;
                }
            }

            if ctime_sec == 0 {
                ctime_sec = mtime_sec;
            }

            if let Some((name_start, name_end)) = name_range {
                scratch.children.push(ChildMeta {
                    name_start,
                    name_end,
                    kind,
                    mtime_sec,
                    size,
                    ctime_sec,
                });
            }

            offset += entry_len;
        }
    }

    unsafe { libc::close(fd) };
    Ok(())
}

#[cfg(target_os = "windows")]
pub(crate) fn list_directory_fast(dir_path: &str, scratch: &mut DirScratch) -> Result<(), i32> {
    use std::ffi::OsStr;
    use std::os::windows::ffi::OsStrExt;

    #[repr(C)]
    #[derive(Clone, Copy)]
    struct FileTime {
        dw_low_date_time: u32,
        dw_high_date_time: u32,
    }

    #[repr(C)]
    struct Win32FindDataW {
        dw_file_attributes: u32,
        ft_creation_time: FileTime,
        ft_last_access_time: FileTime,
        ft_last_write_time: FileTime,
        n_file_size_high: u32,
        n_file_size_low: u32,
        dw_reserved0: u32,
        dw_reserved1: u32,
        c_file_name: [u16; 260],
        c_alternate_file_name: [u16; 14],
    }

    const INVALID_HANDLE_VALUE: isize = -1;
    const FIND_EX_INFO_BASIC: i32 = 1;
    const FIND_EX_SEARCH_NAME_MATCH: i32 = 0;
    const FIND_FIRST_EX_LARGE_FETCH: u32 = 0x0000_0002;
    const FILE_ATTRIBUTE_DIRECTORY: u32 = 0x0000_0010;
    const FILE_ATTRIBUTE_REPARSE_POINT: u32 = 0x0000_0400;
    const WINDOWS_EPOCH_DIFF_SECS: u64 = 11_644_473_600;

    #[inline]
    fn filetime_to_unix_sec(ft: FileTime) -> u32 {
        let ticks = ((ft.dw_high_date_time as u64) << 32) | (ft.dw_low_date_time as u64);
        let secs = ticks / 10_000_000;
        secs.saturating_sub(WINDOWS_EPOCH_DIFF_SECS)
            .min(u32::MAX as u64) as u32
    }

    #[link(name = "kernel32")]
    unsafe extern "system" {
        fn FindFirstFileExW(
            lp_file_name: *const u16,
            f_info_level_id: i32,
            lp_find_file_data: *mut Win32FindDataW,
            f_search_op: i32,
            lp_search_filter: *mut std::ffi::c_void,
            dw_additional_flags: u32,
        ) -> isize;
        fn FindNextFileW(h_find_file: isize, lp_find_file_data: *mut Win32FindDataW) -> i32;
        fn FindClose(h_find_file: isize) -> i32;
        fn GetLastError() -> u32;
    }

    scratch.child_names.clear();
    scratch.children.clear();

    let mut pattern = String::with_capacity(dir_path.len() + 3);
    pattern.push_str(dir_path);
    if !pattern.ends_with(['\\', '/']) {
        pattern.push('\\');
    }
    pattern.push('*');

    let wide_pattern: Vec<u16> = OsStr::new(&pattern)
        .encode_wide()
        .chain(std::iter::once(0))
        .collect();

    let mut data: Win32FindDataW = unsafe { std::mem::zeroed() };
    let handle = unsafe {
        FindFirstFileExW(
            wide_pattern.as_ptr(),
            FIND_EX_INFO_BASIC,
            &mut data,
            FIND_EX_SEARCH_NAME_MATCH,
            std::ptr::null_mut(),
            FIND_FIRST_EX_LARGE_FETCH,
        )
    };
    if handle == INVALID_HANDLE_VALUE {
        let err = unsafe { GetLastError() } as i32;
        // ERROR_FILE_NOT_FOUND (2) or ERROR_NO_MORE_FILES (18) for empty directory
        if err == 2 || err == 18 {
            return Ok(());
        }
        return list_directory_readdir(dir_path, scratch);
    }

    loop {
        let name_len = data
            .c_file_name
            .iter()
            .position(|&c| c == 0)
            .unwrap_or(data.c_file_name.len());
        let name = String::from_utf16_lossy(&data.c_file_name[..name_len]);
        if name != "." && name != ".." && !name.is_empty() {
            let attrs = data.dw_file_attributes;
            let kind = if (attrs & FILE_ATTRIBUTE_REPARSE_POINT) != 0 {
                ChildKind::Symlink
            } else if (attrs & FILE_ATTRIBUTE_DIRECTORY) != 0 {
                ChildKind::Dir
            } else {
                ChildKind::File
            };
            let mtime_sec = filetime_to_unix_sec(data.ft_last_write_time);
            let ctime_raw = filetime_to_unix_sec(data.ft_creation_time);
            let ctime_sec = if ctime_raw > 0 { ctime_raw } else { mtime_sec };
            let size = if kind == ChildKind::File {
                ((data.n_file_size_high as u64) << 32) | (data.n_file_size_low as u64)
            } else {
                0
            };
            let name_start = scratch.child_names.len() as u32;
            scratch.child_names.push_str(&name);
            let name_end = scratch.child_names.len() as u32;
            scratch.children.push(ChildMeta {
                name_start,
                name_end,
                kind,
                mtime_sec,
                size,
                ctime_sec,
            });
        }
        if unsafe { FindNextFileW(handle, &mut data) } == 0 {
            break;
        }
    }

    unsafe {
        FindClose(handle);
    }
    Ok(())
}

#[cfg(not(any(target_os = "macos", target_os = "windows")))]
pub(crate) fn list_directory_fast(dir_path: &str, scratch: &mut DirScratch) -> Result<(), i32> {
    list_directory_readdir(dir_path, scratch)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::time::SystemTime;

    #[test]
    fn list_directory_fast_captures_file_size_mtime_and_ctime_matching_fs_metadata() {
        let nanos = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap()
            .as_nanos();
        let root = std::env::temp_dir().join(format!(
            "tuff-scan-io-meta-{}-{nanos}",
            std::process::id()
        ));
        fs::create_dir_all(root.join("sub")).unwrap();
        let payload = b"0123456789abcdefghijklmnopqrstuvwxyz-tuff-native-size-check";
        let file_path = root.join("sample.bin");
        fs::write(&file_path, payload).unwrap();

        let expected_meta = fs::symlink_metadata(&file_path).unwrap();
        let expected_size = expected_meta.len();
        let expected_mtime = expected_meta
            .modified()
            .unwrap()
            .duration_since(UNIX_EPOCH)
            .unwrap()
            .as_secs() as u32;
        let expected_ctime = expected_meta
            .created()
            .ok()
            .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
            .map(|d| d.as_secs() as u32)
            .unwrap_or(expected_mtime);

        let mut scratch = DirScratch::new();
        list_directory_fast(&root.to_string_lossy(), &mut scratch).expect("list_directory_fast");

        let mut found_file = None;
        let mut found_dir = None;
        for meta in &scratch.children {
            let name = &scratch.child_names[meta.name_start as usize..meta.name_end as usize];
            if name == "sample.bin" {
                found_file = Some(*meta);
            } else if name == "sub" {
                found_dir = Some(*meta);
            }
        }

        let f = found_file.expect("sample.bin should be listed");
        assert_eq!(f.kind, ChildKind::File);
        assert_eq!(f.size, expected_size);
        assert_eq!(f.mtime_sec, expected_mtime);
        assert_eq!(f.ctime_sec, expected_ctime);

        let d = found_dir.expect("sub dir should be listed");
        assert_eq!(d.kind, ChildKind::Dir);
        assert_eq!(d.size, 0);
        assert!(d.mtime_sec > 0);
        assert!(d.ctime_sec > 0);

        let _ = fs::remove_dir_all(&root);
    }
}
