---
name: pac-remote-computer
description: Use screenshots, windows and keyboard or pointer input on a selected Mac or Windows PC, including the device running PAC and the Local Agent's own desktop.
metadata:
  pac:
    requires: [pac_link_screen_snapshot, pac_link_screen_input]
---

# Control the selected computer

## Choose once

- In a cloud session use the exact device alias from the user's @ mention, even for the computer running PAC. A Local Agent working on its own computer uses `device: "@local"` directly.
- The VNC Agent 电脑 has its own tools and Skill, `pac-agent-computer`. Keep the user's target throughout the task. If it is unavailable, stop and explain why.
- If the device is unclear, use `pac_link_devices({"probe":false})` and ask when multiple devices match. Use `pac_link_screen_info` for permissions, problems or multiple displays. A known device needs no inventory or probe.
- Use authorized commands or an app's structured tools for work they can do directly on that same device. Use the screen when a task requires seeing or interacting with a GUI. Invoke deferred tools via `pac_call`.

## Act and check the result

1. Wait for a full `pac_link_screen_snapshot` of the selected `device` before sending input. Keep `display` and `maxWidth` consistent. Use `region` for small text. All input coordinates refer to the full image.
2. Each call takes several seconds, so put all actions that need no intermediate visual decision into one call. For example, with a search field visible at (412, 86), search with a single `pac_link_screen_input({"device":"office-pc","actions":[{"type":"click","x":412,"y":86},{"type":"type","text":"订单"},{"type":"key","keys":"Return"}],"snapshot":true})`. Substitute the actual alias and coordinates. Prefer direct Unicode text to overwriting the clipboard. For shortcuts, use the selected computer’s keys (for example, `cmd+l` in a Mac browser or `ctrl+l` in a Windows browser).
3. Inspect the returned image and use it for the next step. A device whose result has `settled` gives the screen about 0.7 seconds to react, then waits for it to come to rest, about 1.5 seconds in total, so do not add a `wait` for that there. Still add one for a network request or anything slower. `settled: false` means it was still changing. `unchanged: true` means it has not changed yet, not that the action failed: take a fresh screenshot before you repeat anything. `userActive: true` means every action ran while a person also used the mouse or keyboard: check the image and ask before the next step. If a transition is still in progress, request a fresh screenshot. For `snapshot_required` take a new full image. After changing window focus with `pac_link_windows`, locate the target again.
4. When screenshot approval is required separately, use an individually approved screenshot, then the input tool without the combined option, then a separately approved verification image.

## Show the user a device

When the user asks to see a device, or you built or launched an app there for them to try, call `pac_link_screen_show({"device":"<alias>"})`. This requests a live view beside the conversation. `shown=true` confirms only that the request was accepted. If the panel is missing, explain how to open remote control manually or report the specific blocker.

For a linked computer's system permission dialog or a handoff, first call `pac_link_screen_show` with just the device so a separate system dialog is visible. Check a fresh full screenshot before acting. Click only the exact prompt the user authorized and verify the result. Otherwise let the user take over in the sidebar. Leave authentication to the user. To show one window only, add `window`: `ios-simulator` for the iOS/iPadOS Simulator, `android-emulator` for the Android Emulator, or an app name or `pac_link_windows` id. Open the window on the current desktop first. Use a desktop app's whole screen unless the user asks for its window. This does not give you screenshots; keep using `pac_link_screen_snapshot` for your own checks.

## Unlock a linked Mac with the owner’s approval

- On `desktop_unavailable`, check `pac_link_screen_info` for the selected device. For `locked` or `asleep`, if the owner requested an unlock or authorized automatic unlock in this chat, call `pac_link_screen_show` with that device and `requestUnlock: true` (omit `window`). Do not ask for per-lock confirmation. If `unlockRequested` is false, follow `advice` and stop. Neither `shown` nor `unlockRequested` confirms authentication.
- The owner can enter the password once in the trusted direct viewer and opt in to automatic unlock for this chat and Mac. The viewer handles later requests while that grant is active. Closing the PAC window, revoking access or changing the controller requires a new grant. A heartbeat by itself does not trigger a login.
- Keep the login password out of chat, tools, the clipboard and saved credentials. Do not send login keystrokes. If the Mac does not offer the secure field, leave authentication to the owner in the live view. For `@local`, a signed-out session, another console user, or missing permissions, stop and report the blocker.
- After an accepted request, call `pac_link_screen_info` with `waitForUnlock: true` once. Only `desktopState: "unlocked"` confirms the result. Take a new full screenshot before resuming. If the wait expires, the target changes or the connection drops, stop without repeating the request.

## Respect the person at the computer

- On `user_active`, `screen_busy` or a locked desktop without an unlock request, pause and let the person finish. Never loop on input. For `outcome_unknown`, `partial_input` or `snapshot_after_input_failed`, some or all input may have run. Never replay the batch. If the target changed, stop. Otherwise verify with a fresh screenshot before continuing.
- If `releaseIncomplete` is true, tell the user that a key or mouse button may still be held and pause for them to check the original desktop.
- Tool policy, the device switch and system permissions all apply. Report refusals. Never use other software to work around them. The clipboard is shared. Read or replace it only for a task that requires it and when authorized.
- Ask before sending, paying, deleting or signing in on the user's behalf. Let the user handle authentication challenges.
