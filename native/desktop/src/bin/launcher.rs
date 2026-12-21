//! Double-click entry for the portable Windows test build.
#![cfg_attr(windows, windows_subsystem = "windows")]

use std::io;
use std::process::Command;

fn launch(smoke: bool) -> io::Result<()> {
    let base = std::env::current_exe()?;
    let root = base
        .parent()
        .ok_or_else(|| io::Error::other("Missing preview directory"))?;
    let mut node = Command::new(root.join("runtime/node.exe"));
    node.current_dir(root)
        .arg(root.join("scripts/native-preview.cjs"))
        .arg("--portable")
        .env_remove("NODE_OPTIONS")
        .env_remove("NODE_PATH");
    if smoke {
        node.arg("--smoke");
    }
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        node.creation_flags(0x08000000); // CREATE_NO_WINDOW
    }
    let result = node.output()?;
    if !result.status.success() {
        let detail = String::from_utf8_lossy(&result.stderr);
        return Err(io::Error::other(format!(
            "Preview exited with {}. {}",
            result.status,
            detail.trim()
        )));
    }
    Ok(())
}

#[cfg(windows)]
fn show_error(message: &str) {
    #[link(name = "user32")]
    extern "system" {
        fn MessageBoxW(
            owner: *mut std::ffi::c_void,
            text: *const u16,
            title: *const u16,
            flags: u32,
        ) -> i32;
    }
    let body: Vec<_> = message.encode_utf16().chain([0]).collect();
    let title: Vec<_> = "ChurchKit Preview".encode_utf16().chain([0]).collect();
    // SAFETY: both strings are terminated and remain alive for the synchronous
    // call. This dialog has no owner. No pointer escapes the call.
    unsafe {
        MessageBoxW(std::ptr::null_mut(), body.as_ptr(), title.as_ptr(), 0x10);
    }
}

fn main() {
    let smoke = std::env::args().nth(1).as_deref() == Some("--smoke");
    if let Err(error) = launch(smoke) {
        let message = format!("ChurchKit Preview could not open. Extract the ZIP.\n\n{error}");
        eprintln!("{message}");
        #[cfg(windows)]
        if !smoke {
            show_error(&message);
        }
        std::process::exit(1);
    }
}
