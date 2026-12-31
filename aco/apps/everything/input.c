/* Commit UTF-16 text from PAC's input method to the focused Win32 control. */
#define WIN32_LEAN_AND_MEAN
#include <windows.h>
#include <fcntl.h>
#include <io.h>
#include <stdio.h>

int main(void) {
    WCHAR text[64];
    INPUT keys[128] = {0};
    size_t count;
    if (_setmode(_fileno(stdin), _O_BINARY) == -1) return 1;
    while ((count = fread(text, sizeof(*text), 64, stdin)) > 0) {
        for (size_t i = 0; i < count; i++) {
            INPUT *down = &keys[2 * i];
            down->type = INPUT_KEYBOARD;
            down->ki.wScan = text[i];
            down->ki.dwFlags = KEYEVENTF_UNICODE;
            keys[2 * i + 1] = *down;
            keys[2 * i + 1].ki.dwFlags |= KEYEVENTF_KEYUP;
        }
        UINT length = (UINT)(2 * count);
        if (SendInput(length, keys, sizeof(*keys)) != length) return 1;
    }
    return ferror(stdin) ? 1 : 0;
}
