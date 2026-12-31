---
name: pac-agent-computer
description: Operate the assigned VNC Agent 电脑 on ACO for visible browser and GUI tasks, including tasks the user wants to watch or take over.
metadata:
  pac:
    requires: [pac_computer_use]
---

# Using the Agent 电脑

A Bot has its own desktop and Chrome profile on the cloud computer. The owner can see it by opening the computer in that Bot's conversation. Ordinary workspace threads share a separate workspace desktop. The standalone desktop in PAC is for the owner.

For an explicit @ of a physical device, follow `pac-remote-computer` and keep that target. If it is unavailable, stop.

In a Work thread, use `preview_open` directly for local development servers such as `localhost:5173`. Pass the HTTP(S) URL, `browser: "dev"` and `open: true` to show the headless page in the right panel. Skip the desktop steps below for these pages. If preview access is disabled, tell the user.

## Open an app or page

- In an ordinary Work thread, open the desktop once with `pac_desktop_open({"appId":"pac.computer"})`. Keep the same space for this task. In a Bot thread use the assigned desktop directly.
- When available, call `pac_computer_launch` with `{"program":"browser"}` to open Chrome, or add `"args":["https://example.com/"]` to open a page. The file manager and terminal use `"program":"files"` and `"program":"terminal"`.
- Invoke deferred tools with `pac_call`. Use `pac_tools_describe` only for unfamiliar parameters.
- With direct `pac_computer_snapshot` access, add `"snapshot":true` to the launch call. Use the image it returns for the next action. For `loading` or `snapshot_after_launch_failed`, observe again without relaunching.
- If you did not receive an image, check the visible window title with `pac_computer_window_list` or inspect `pac_computer_use({})` before telling the user it opened. If it failed, report what happened on this desktop. Keep the requested window open for the user.

## Work in the window

1. If you still need a first look, call `pac_computer_use({})`. Group predictable steps in `pac_computer_use({"actions":[...]})` and inspect its returned image. Use that image for the next decision. Stop a batch before any step that depends on the new page, a dialog or a changed layout. On `snapshot_required` or `control_changed` get a fresh view. When you expect a slow repaint, add `"waitForChangeMs":600` alongside `actions` and keep the same view. A visible change can end the wait early. If the result reports `unchanged: true`, check again with `pac_computer_use({})` when you need confirmation. Never replay an uncertain click.
   When only a small area matters, include `region` in the same call for a smaller result. Its `x`, `y`, `width` and `height` are full screen pixels. Actions always use pixels in the previous image, even after a crop. Omit `region` to see the full desktop again.
2. When a login, 2FA challenge, payment or captcha needs the user, tell them which window to open and what to do there. Continue after they confirm. If a person has taken control, wait for them to return it.
3. Use credentials only when provided for this task. Keep secrets out of saved browser credentials. Only run programs from trusted sources.
4. Save requested downloads in `~/Downloads` (下载 in PAC Files), unless the user or project specifies another location. Give the user the full path. Save requested screenshots in the project folder and register deliverables at their saved paths using the pac-artifacts skill.
