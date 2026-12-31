---
name: pac-trash
description: Delete files outside the current project only through the PAC trash (pac_file_trash), so the user can restore them; never rm them.
metadata:
  pac:
    requires: [pac_file_trash, pac_file_restore, pac_file_meta, pac_file_trash_purge]
---

# Deleting files outside the project (回收站)

Inside the project you are working in, normal edits and deletes are fine: git and the user's review cover them. Anything else inside the home directory (`~`, including Documents, Downloads, other projects, and the desktop) belongs to the user.

## Rules

1. Never `rm`, `mv` to /dev/null, overwrite or truncate a user file under `~` outside the current project with shell commands.
2. To remove such a file or folder under `~`, call `pac_file_trash` with its path (relative to `~` or absolute inside `~`). It goes to the PAC trash and shows up in the file page's 回收站, where the user can restore it.
3. Before trashing, check what it is with `pac_file_meta` (size, source, versions). If it is large, recent, or came from the user (source "你上传"), ask first.
4. Tell the user what you moved to the trash, with paths. If they object, put it back with `pac_file_restore`.
5. Replacing a file outside the project: the file service keeps versions, so write the new content in place rather than delete-and-recreate.
6. Moving to the trash does not immediately free disk space. When the user explicitly asks to free space or permanently delete trashed items in a direct chat, move the items with `pac_file_trash` first (or inspect existing trash with `pac_file_restore` `{ list: true }`), then call `pac_file_trash_purge` with `trashId`, `trashIds`, or `all: true`. Never permanently purge trash from an unattended routine, webhook, or group chat, and never bypass the trash with `rm`.
7. System or temporary paths outside `~` (such as `/tmp`, `/var/cache`, `/var/log`, or Docker caches) are outside the PAC trash's scope (`outside_home`). Do not claim the PAC trash is broken for those paths; only clean them when the user explicitly asks, using the appropriate system or cache cleanup command.
