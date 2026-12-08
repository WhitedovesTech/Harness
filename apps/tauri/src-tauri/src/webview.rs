use tauri::WebviewWindow;

pub fn disable_default_context_menu(window: &WebviewWindow) -> tauri::Result<()> {
    window.with_webview(|webview| {
        let result = unsafe {
            webview
                .controller()
                .CoreWebView2()
                .and_then(|webview| webview.Settings())
                .and_then(|settings| settings.SetAreDefaultContextMenusEnabled(false))
        };
        if let Err(error) = result {
            eprintln!("Could not disable the WebView2 context menu: {error}");
        }
    })
}
