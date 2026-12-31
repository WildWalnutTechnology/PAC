/* Wine can keep the previous work area or reserve space for a hidden title bar
 * when Openbox resizes a maximized window. Fit the client area, keeping its menu. */
#define WIN32_LEAN_AND_MEAN
#include <windows.h>

static BOOL CALLBACK fit_window(HWND window, LPARAM param) {
    const RECT *work = (const RECT *)param;
    WCHAR name[32];
    RECT frame, client;
    if (!IsWindowVisible(window) || !IsZoomed(window) || IsIconic(window) ||
        !GetClassNameW(window, name, 32) || lstrcmpW(name, L"EVERYTHING") ||
        !GetWindowRect(window, &frame) || !GetClientRect(window, &client)) return TRUE;

    MapWindowPoints(window, NULL, (POINT *)&client, 2);
    int dx = work->right - client.right;
    int dy = work->bottom - client.bottom;
    if (!dx && !dy) return TRUE;
    /* Avoid letting the program clamp this correction to its old display size. */
    SetWindowPos(window, NULL, 0, 0, frame.right - frame.left + dx, frame.bottom - frame.top + dy,
                 SWP_NOMOVE | SWP_NOACTIVATE | SWP_NOZORDER | SWP_NOSENDCHANGING | SWP_FRAMECHANGED);
    return TRUE;
}

int main(void) {
    RECT work;
    if (!SystemParametersInfoW(SPI_GETWORKAREA, 0, &work, 0)) return 1;
    return EnumWindows(fit_window, (LPARAM)&work) ? 0 : 1;
}
