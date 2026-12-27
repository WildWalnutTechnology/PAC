# Non-interactive login Bash may have reset PATH in /etc/profile. This file is only
# supplied to an ACO task without its own BASH_ENV. It never edits a user's shell files.
if [[ -n ${PAC_BUILD_PATH:-} && -z ${PAC_BUILD_ACTIVE:-} && ${PAC_BUILD_SCHEDULER:-} != 0 &&
      ":${PATH:-}:" != *":$PAC_BUILD_PATH:"* ]]; then
  export PATH="$PAC_BUILD_PATH:${PATH:-/usr/local/bin:/usr/bin:/bin}"
fi
if [[ -n ${PAC_DESKTOP_TOKEN:-} && -n ${T3CODE_THREAD_ID:-} ]]; then
  _pac_task_cli=${BASH_SOURCE[0]%/*}
  if [[ ${PATH:-} != "$_pac_task_cli/gui:"* ]]; then
    export PATH="$_pac_task_cli/gui:$_pac_task_cli:${PATH:-/usr/local/bin:/usr/bin:/bin}"
  fi
  unset _pac_task_cli DISPLAY WAYLAND_DISPLAY XAUTHORITY CHROME_USER_DATA_DIR
fi
