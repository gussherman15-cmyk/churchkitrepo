//! Isolated WebView2 preview. The supervisor passes a one-use loopback URL over stdin.
//! No shell, filesystem or Tauri commands are granted to web content.
use std::io::{self, BufRead, Read};
use tauri::webview::NewWindowResponse;
use tauri::{Manager, Url, WebviewUrl, WebviewWindowBuilder, WindowEvent};

fn local(url: &Url) -> bool {
    url.scheme() == "http"
        && url.host_str() == Some("127.0.0.1")
        && url.port() == Some(47824)
        && url.username().is_empty()
        && url.password().is_none()
}

fn entry(text: &str) -> Option<Url> {
    let url: Url = text.trim().parse().ok()?;
    let key = url.path().strip_prefix("/preview/")?;
    if local(&url)
        && key.len() == 64
        && key.bytes().all(|x| x.is_ascii_hexdigit())
        && url.query().is_none()
        && url.fragment().is_none()
    {
        Some(url)
    } else {
        None
    }
}

const PREPARE_CLOSE: &str = r#"
(async () => {
  if (window.__closingPreview) return;
  window.__closingPreview = true;
  try {
    await window.ChurchKitPrepareClose?.();
  } catch (error) {
    if (!confirm('ChurchKit could not finish saving. Close anyway?\n' + error.message)) {
      window.__closingPreview = false;
      return;
    }
  }
  location.replace('/preview-close');
})();
"#;

fn main() -> Result<(), Box<dyn std::error::Error>> {
    let mut line = String::new();
    io::stdin().lock().take(256).read_line(&mut line)?;
    let url = entry(&line).ok_or("Start the preview with scripts/native-preview.cjs.")?;
    tauri::Builder::default()
        .setup(move |app| {
            let handle = app.handle().clone();
            let owner = handle.clone();
            std::thread::spawn(move || {
                let _ = io::stdin().read(&mut [0u8; 1]);
                owner.exit(0);
            });
            let window = WebviewWindowBuilder::new(app, "operator", WebviewUrl::External(url))
                .title("ChurchKit · Rust preview")
                .inner_size(1440.0, 900.0)
                .min_inner_size(1080.0, 700.0)
                .on_navigation(move |url| {
                    if local(url) && url.path() == "/preview-close" {
                        handle.exit(0);
                        return false;
                    }
                    local(url) || url.as_str() == "about:blank"
                })
                .on_new_window(|url, _| {
                    if (local(&url) && url.path() == "/output") || url.as_str() == "about:blank" {
                        NewWindowResponse::Allow
                    } else {
                        NewWindowResponse::Deny
                    }
                })
                .build()?;
            let operator = window.clone();
            window.on_window_event(move |event| {
                if let WindowEvent::CloseRequested { api, .. } = event {
                    if operator.eval(PREPARE_CLOSE).is_ok() {
                        api.prevent_close();
                    } else {
                        operator.app_handle().exit(0);
                    }
                }
            });
            Ok(())
        })
        .run(tauri::generate_context!())?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_accept_a_local_bootstrap() {
        let url = format!("http://127.0.0.1:47824/preview/{}", "a".repeat(64));
        assert!(entry(&url).is_some());
        for bad in [
            "https://example.org",
            "http://localhost:47824",
            "http://127.0.0.1:47821",
        ] {
            assert!(entry(&url.replace("http://127.0.0.1:47824", bad)).is_none());
        }
        assert!(entry(&(url + "?other")).is_none());
    }
}
