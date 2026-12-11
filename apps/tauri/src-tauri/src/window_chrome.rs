use std::{mem::size_of_val, ptr::addr_of};
use tauri::{webview::Color, WebviewWindow};
use windows_sys::Win32::{
    Foundation::{HWND, LPARAM, LRESULT, POINT, RECT, WPARAM},
    Graphics::{
        Dwm::{
            DwmExtendFrameIntoClientArea, DwmSetWindowAttribute, DWMSBT_MAINWINDOW,
            DWMWA_SYSTEMBACKDROP_TYPE,
        },
        Gdi::ScreenToClient,
    },
    UI::{
        Controls::MARGINS,
        HiDpi::GetDpiForWindow,
        Shell::{DefSubclassProc, RemoveWindowSubclass, SetWindowSubclass},
        WindowsAndMessaging::{GetClientRect, HTCLIENT, HTMAXBUTTON, WM_NCDESTROY, WM_NCHITTEST},
    },
};

const CAPTION_WIDTH: i32 = 46;
const CAPTION_HEIGHT: i32 = 36;

pub fn install(window: &WebviewWindow) -> tauri::Result<()> {
    let hwnd = window.hwnd()?.0;
    let mica = DWMSBT_MAINWINDOW;
    unsafe {
        SetWindowSubclass(hwnd, Some(caption_hit_test), 0, 0);
        let result = DwmSetWindowAttribute(
            hwnd,
            DWMWA_SYSTEMBACKDROP_TYPE as u32,
            addr_of!(mica).cast(),
            size_of_val(&mica) as u32,
        );
        let frame = MARGINS {
            cxLeftWidth: -1,
            ..Default::default()
        };
        if result >= 0 && DwmExtendFrameIntoClientArea(hwnd, &frame) >= 0 {
            window.set_background_color(Some(Color(0, 0, 0, 0)))?;
            window.eval("document.documentElement.dataset.tauriMica = 'true';")?;
        }
    }
    Ok(())
}

pub fn uninstall(window: &WebviewWindow) -> tauri::Result<()> {
    let hwnd = window.hwnd()?.0;
    unsafe {
        RemoveWindowSubclass(hwnd, Some(caption_hit_test), 0);
        DwmExtendFrameIntoClientArea(hwnd, &MARGINS::default());
    }
    window.set_background_color(Some(Color(9, 9, 11, 255)))?;
    window.set_decorations(true)
}

unsafe extern "system" fn caption_hit_test(
    hwnd: HWND,
    message: u32,
    wparam: WPARAM,
    lparam: LPARAM,
    id: usize,
    _: usize,
) -> LRESULT {
    if message == WM_NCDESTROY {
        RemoveWindowSubclass(hwnd, Some(caption_hit_test), id);
    }
    let result = DefSubclassProc(hwnd, message, wparam, lparam);
    if message == WM_NCHITTEST && result == HTCLIENT as isize {
        let mut rect = RECT::default();
        let mut point = POINT {
            x: lparam as i16 as i32,
            y: (lparam >> 16) as i16 as i32,
        };
        let dpi = GetDpiForWindow(hwnd) as i32;
        let width = (CAPTION_WIDTH * dpi + 48) / 96;
        let height = (CAPTION_HEIGHT * dpi + 48) / 96;
        // Windows uses this hit target for its Snap Layouts flyout.
        if ScreenToClient(hwnd, &mut point) != 0
            && GetClientRect(hwnd, &mut rect) != 0
            && (0..height).contains(&point.y)
            && (rect.right - 2 * width..rect.right - width).contains(&point.x)
        {
            return HTMAXBUTTON as isize;
        }
    }
    result
}
