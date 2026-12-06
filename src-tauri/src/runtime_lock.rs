#[cfg(windows)]
use std::os::windows::io::{FromRawHandle, OwnedHandle};
use std::{io, path::Path};

pub struct StudioLock {
    #[cfg(windows)]
    _pipe: OwnedHandle,
}

#[cfg(windows)]
fn studio_pipe_name(user_data: &Path) -> String {
    use sha1::{Digest, Sha1};

    // Deterministic SHA-1 pipe name derived from the normalized user-data directory path.
    let key = user_data
        .to_string_lossy()
        .replace('/', "\\")
        .trim_end_matches('\\')
        .to_lowercase();
    let hash = Sha1::digest(key.as_bytes());
    format!(r"\\.\pipe\liquid-desktop-studio-{hash:x}")
}

impl StudioLock {
    #[cfg(windows)]
    pub fn acquire(user_data: &Path) -> io::Result<Self> {
        use windows::{
            core::PCWSTR,
            Win32::{
                Storage::FileSystem::{FILE_FLAG_FIRST_PIPE_INSTANCE, PIPE_ACCESS_DUPLEX},
                System::Pipes::{CreateNamedPipeW, PIPE_REJECT_REMOTE_CLIENTS, PIPE_TYPE_BYTE},
            },
        };

        let name: Vec<u16> = studio_pipe_name(user_data)
            .encode_utf16()
            .chain([0])
            .collect();
        // Enforce single-instance ownership via FILE_FLAG_FIRST_PIPE_INSTANCE.
        let pipe = unsafe {
            CreateNamedPipeW(
                PCWSTR(name.as_ptr()),
                PIPE_ACCESS_DUPLEX | FILE_FLAG_FIRST_PIPE_INSTANCE,
                PIPE_TYPE_BYTE | PIPE_REJECT_REMOTE_CLIENTS,
                1,
                0,
                0,
                0,
                None,
            )
        };
        if pipe.is_invalid() {
            return Err(io::Error::last_os_error());
        }
        Ok(Self {
            _pipe: unsafe { OwnedHandle::from_raw_handle(pipe.0) },
        })
    }

    #[cfg(not(windows))]
    pub fn acquire(_user_data: &Path) -> io::Result<Self> {
        Ok(Self {})
    }
}

#[cfg(all(test, windows))]
mod tests {
    use super::*;

    #[test]
    fn only_one_process_can_hold_the_data_lock() {
        let data = std::env::temp_dir().join(format!("liquid-lock-test-{}", std::process::id()));
        let lock = StudioLock::acquire(&data).unwrap();
        assert!(StudioLock::acquire(&data).is_err());
        drop(lock);
        assert!(StudioLock::acquire(&data).is_ok());
    }
}
