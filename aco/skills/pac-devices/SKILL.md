---
name: pac-devices
description: Pick the right collaborating device (camera, GPU, terminal, files) on the user's PAC and use it through PAC tools. Use before any task that needs hardware or files that live on the user's own machines.
metadata:
  pac:
    requires: [pac_device_list, pac_tools_search, pac_call]
---

# Choosing a device (协同设备)

The cloud computer can borrow hardware from the user's own devices (phone, laptop, GPU box). Every device lends only what the user ticked on that device; everything else is refused there, not here.

For a GUI task, first honor the selected @ computer. A cloud session reaches the computer running PAC and other linked Windows or Mac computers by their device alias. A Local Agent reaches its own computer as `@local`. Both use `pac-remote-computer`. The cloud's visible VNC desktop uses `pac-agent-computer`. Resolve an unknown device with `pac_link_devices({"probe":false})`. Keep the chosen computer if it is busy or unavailable and tell the user.

## Steps

1. Call `pac_device_list` (pass `onlineOnly: true` when the task must run now). Read each device's `caps` (what it lends), `online`, `load.userActive` and `roleNote`.
2. Pick a device:
   - It must list the capability you need in `caps`. Never guess a capability that is not listed.
   - Prefer an online device whose user is not active (`load.userActive: false`) for long jobs (GPU, builds).
   - Prefer the device the user named, or whose `roleNote` matches the task ("家里的显卡机", "手机").
   - If no device offers the capability, stop and tell the user which device and which capability they would need to turn on (on that device, in PAC's 硬件协同 settings).
3. Find the tool: `pac_tools_search` with what you want ("take a photo", "run a command on my laptop", "read a file from my phone"). Device tools are named `pac_device_<cap>_<action>`.
4. Call it with `pac_call` (or directly when it is listed), passing `device` as the name or id from step 1. Fill `purpose` when the tool has it: the device shows it to the user.

## Rules

- One device per call. A device may be busy (camera, GPU, Agent 电脑 input are exclusive): on `resource_busy`, wait or pick another device; do not retry in a loop.
- Results that are files come back as an `artifactPath` on the cloud computer. Register the ones that are deliverables (see the pac-artifacts skill).
- A side-effecting call that timed out returns `outcome_unknown` (待核对). Check the device state before you try again; never repeat blindly.
- If a device is offline and the task can wait, say so and offer to continue later instead of failing.

# Working on a device you can control (`pac_ws_*`, `pac_build_*`, `pac_link_*`)

A device whose 「允许云电脑控制这台设备」 switch is on is fully reachable: `pac_link_devices` lists them with `screen` (what its screen tools can do now) and `node` (its PAC version). Use these tools for development work there, and the `pac_device_*` tools above only for hardware a device lends.

- **Files.** `pac_ws_read` / `pac_ws_read_many` / `pac_ws_edit` / `pac_ws_write` / `pac_ws_search` / `pac_ws_glob`. A path is relative to the project bound to the thread, or an absolute device path (`/…`, `~/…`) for anything else; pass `device` when the thread's project is not bound to one.
- **Commands.** `pac_build_run` runs any command line (build, test, git, installs). It keeps the last directory on macOS and Linux, moves a long command to the background (`pac_build_status`, `pac_build_cancel`) and trims long output. Plain `ssh <device>` is for what it cannot do: interactive input, ssh's own options.
- **Batch and verify.** Check the device alias, OS, control permission and working directory. For consecutive steps, send `commands` (up to 32) in one `pac_build_run`. The device runs them in order in one shell and stops on the first failed step. Check each device’s receipt. If the connection drops or the result is `outcome_unknown`, use `pac_build_status` with the job ID or check the device state before considering another run.
- **Commands before the screen.** Anything a command can do (files, programs, opening an app) goes through `pac_build_run`, not through the screen.
- **Screen.** To see or operate a graphical app on the device (computer use), follow the pac-remote-computer skill. If a required tool is unavailable or disabled, report the missing access. Never bypass the screen switch.
- **Refusals name what is missing** (the device switch, a system permission). Pass that on to the user; only they can change it, on the device.
- **Updates.** `pac_link_app_update` asks PAC on a Mac, Windows or Linux desktop to update itself; `pac_link_node_update` is only for a Linux server running PAC without the App.
