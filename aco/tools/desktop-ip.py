#!/usr/bin/python3 -I
"""Manage the current ACO user's proxy (home IP). No server or global route changes.

  python3 desktop-ip.py set      # enter a new HTTP proxy privately, verify and enable it
  python3 desktop-ip.py status   # show the observed proxy exit and desktop watcher state
  python3 desktop-ip.py off      # opt out, keep local credentials for later
  python3 desktop-ip.py on       # verify and reuse this computer's saved configuration
  python3 desktop-ip.py api      # one JSON request on stdin, one JSON answer (PAC App settings)

The proxy serves Agent desktops until other targets are chosen in the PAC App. Use a
terminal the proxy does not serve, so management traffic stays separate. The
expected exit is checked at activation and on status, not continuously. Restart
existing desktop apps to close old connections. The route watcher is part of ACO.
"""
import contextlib
import fcntl
import getpass
import io
import ipaddress
import json
import os
from pathlib import Path
import re
import subprocess
import sys
import tempfile
import time
import warnings

BINARY = "/opt/pac/bin/mihomo"
UNIT = "pac-split.service"
WATCH = "pac-desktop-route"
TARGETS = ("desktops", "agents", "terminals")  # aco/image/aco-desktop-route
SERVICE = b"""[Unit]
Description=ACO desktop HTTP proxy

[Service]
WorkingDirectory=%h/.local/share/pac-split
ExecStart=/opt/pac/bin/mihomo -d %h/.local/share/pac-split -f %h/.local/share/pac-split/config.yaml
NoNewPrivileges=yes
UMask=0077
Restart=on-failure
StandardOutput=null
StandardError=null

[Install]
WantedBy=default.target
"""


class Problem(Exception):
    """Only static messages may reach the terminal. The App shows its own text for `code`."""

    def __init__(self, message, code="failed"):
        super().__init__(message)
        self.code = code


def public_ip(value):
    try:
        ip = ipaddress.IPv4Address(value)
        if ip.is_global and not ip.is_multicast:
            return str(ip)
    except ValueError:
        pass
    raise Problem("需要有效的公网 IPv4 地址。", "invalid")


def gateway(value):
    """A public IPv4 address or a host name; providers hand out both."""
    label = r"[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?"
    if len(value) <= 253 and re.fullmatch(rf"(?:{label}\.)+[A-Za-z][A-Za-z0-9-]*[A-Za-z0-9]", value):
        return value.lower()
    return public_ip(value)


def configuration(line):
    fields = line.split(":", 3)
    if len(fields) != 4 or not all(fields) or any(ord(c) < 32 for c in line):
        raise Problem("代理格式应为 IPv4:端口:用户名:密码。", "invalid")
    host, port, username, password = fields
    if not port.isascii() or not port.isdigit() or len(port) > 5:
        raise Problem("代理端口无效。", "invalid")
    return proxy_config("http", public_ip(host), int(port), username, password)


def proxy_config(kind, host, port, username, password):
    if kind not in ("http", "socks5"):
        raise Problem("代理类型无效。", "invalid")
    if type(port) is not int or not 1 <= port <= 65535:
        raise Problem("代理端口无效。", "invalid")
    for value in (username, password):
        if not isinstance(value, str) or len(value) > 1024 or any(ord(c) < 32 for c in value):
            raise Problem("代理用户名或密码无效。", "invalid")
    if password and not username:
        raise Problem("请填写代理用户名。", "invalid")
    login = {"username": username, "password": password} if username else {}
    return json.dumps({
        "mixed-port": 17890, "redir-port": 17891, "bind-address": "127.0.0.1",
        "allow-lan": False, "ipv6": False, "mode": "rule", "log-level": "silent",
        "proxies": [{"name": "Desktop", "type": kind, "server": gateway(host), "port": port, **login}],
        "rules": ["MATCH,Desktop"],
        "dns": {"enable": True, "listen": "127.0.0.1:17892", "ipv6": False,
                "enhanced-mode": "redir-host",
                "nameserver": ["https://1.1.1.1/dns-query#Desktop", "https://8.8.8.8/dns-query#Desktop"],
                # Names above resolve through the proxy, so its own name needs the computer's DNS.
                "proxy-server-nameserver": ["system"]},
    }).encode()


def install(path, data):
    if data is None:
        path.unlink(missing_ok=True)
        return
    fd, name = tempfile.mkstemp(dir=path.parent)
    try:
        with os.fdopen(fd, "wb") as writer:
            writer.write(data)
            writer.flush()
            os.fsync(writer.fileno())
        os.replace(name, path)
    finally:
        Path(name).unlink(missing_ok=True)


def run(*args, accepted=(0,)):
    result = subprocess.run(args, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL,
                            stdin=subprocess.DEVNULL, timeout=20)
    if result.returncode not in accepted:
        raise Problem("本机服务或代理检查失败，请核对 ACO 版本及代理配置。")
    return result


class System:
    def control(self, *args):
        run("/usr/bin/systemctl", "--user", *args)

    def active(self, unit, system=False):
        prefix = [] if system else ["--user"]
        return run("/usr/bin/systemctl", *prefix, "is-active", "--quiet", unit,
                   accepted=(0, 3, 4)).returncode == 0

    def enabled(self):
        return run("/usr/bin/systemctl", "--user", "is-enabled", "--quiet", UNIT,
                   accepted=(0, 1, 4)).returncode == 0

    def validate(self, path):
        try:
            run(BINARY, "-t", "-d", str(path.parent), "-f", str(path))
        except Problem as error:
            raise Problem(str(error), "invalid") from None

    def probe(self):
        for _ in range(12):
            try:
                result = run("/usr/bin/curl", "-q", "--fail", "--silent", "--max-time", "10",
                             "--noproxy", "", "--proxy", "http://127.0.0.1:17890",
                             "https://api.ipify.org", accepted=(0, 7))
            except Problem as error:
                raise Problem(str(error), "unreachable") from None
            if result.returncode == 0:
                return public_ip(result.stdout.decode("ascii").strip())
            time.sleep(0.25)
        raise Problem("本机代理尚未就绪。", "unreachable")

    def routed(self, targets, path=Path("/run/pac-desktop-route/status")):
        if not self.active(WATCH + ".service", system=True):
            return False
        try:
            receipt = json.loads(path.read_text())
            return (receipt["ok"] is True and receipt["targets"] == targets
                    and 0 <= time.monotonic() - receipt["at"] < 10)
        except (OSError, ValueError, TypeError, KeyError):
            return False

    def wait_route(self, wanted, targets=None):
        for _ in range(20):
            if (self.routed(targets) if wanted else not self.active(WATCH + ".service", system=True)):
                return
            time.sleep(0.25)
        raise Problem("分流服务未完成切换。", "route")


class DesktopIP:
    def __init__(self, home, system):
        self.system = system
        self.folder = home / ".local/share/pac-split"
        self.unit = home / ".config/systemd/user" / UNIT
        self.config = self.folder / "config.yaml"
        self.policy = self.folder / "expected-ip"
        self.marker = self.folder / "enabled"
        self.choice = self.folder / "targets"

    def expected(self):
        if not self.policy.exists():
            return None
        value = self.policy.read_text().strip()
        return value if value == "rotating" else public_ip(value)

    def targets(self):
        if not self.choice.exists():
            return ["desktops"]
        names = self.choice.read_text().split()
        return [name for name in TARGETS if name in names]

    def saved(self):
        """The saved upstream, or None when the file was not written in this tool's format."""
        try:
            proxy, = json.loads(self.config.read_text())["proxies"]
            if proxy["type"] in ("http", "socks5"):
                return {"type": proxy["type"], "host": str(proxy["server"]), "port": int(proxy["port"]),
                        "username": str(proxy.get("username", "")), "password": str(proxy.get("password", ""))}
        except (ValueError, KeyError, TypeError):
            pass
        return None

    def report(self, check=False):
        """What the PAC App shows. The password never leaves this computer."""
        system = self.system
        configured = self.config.is_file()
        proxy = self.saved() if configured else None
        if proxy:
            proxy["hasPassword"] = bool(proxy.pop("password"))
        running = system.active(UNIT)
        expected = self.expected()
        targets = self.targets()
        answer = {"supported": system.active(WATCH + ".path", system=True), "configured": configured,
                  "enabled": self.marker.exists(), "running": running,
                  "routed": self.marker.exists() and system.routed(targets),
                  "proxy": proxy, "targets": targets, "rotating": expected == "rotating"}
        if expected not in (None, "rotating"):
            answer["exitIp"] = expected
        if check:
            try:
                if not running:
                    raise Problem("本机代理未运行。", "stopped")
                if not answer["routed"]:
                    raise Problem("分流规则未生效。", "route")
                observed = system.probe()
                answer["exit"] = {"ok": True, "ip": observed}
                if expected not in (None, "rotating", observed):
                    answer["exit"] = {"ok": False, "ip": observed, "error": "exit_changed"}
            except Problem as error:
                answer["exit"] = {"ok": False, "error": error.code}
        return answer

    def request(self, body):
        """One change asked for by the PAC App, already under the lock."""
        action = body.get("action")
        if action == "save":
            old = self.saved() if self.config.is_file() else None
            host = body.get("host")
            host = gateway(host if isinstance(host, str) else "")
            identity = (body.get("type"), host, body.get("port"), body.get("username", ""))
            password = body.get("password", "")
            if "password" not in body and old and old["password"]:
                if identity != (old["type"], old["host"], old["port"], old["username"]):
                    raise Problem("代理信息变化后请重新填写密码。", "invalid")
                password = old["password"]
            candidate = proxy_config(*identity, password)
            self.apply("set", candidate, lambda observed: "rotating" if body.get("rotating") else observed)
        elif action in ("on", "off"):
            self.apply(action, None, lambda observed: observed)
        elif action == "targets":
            names = body.get("targets")
            if not isinstance(names, list) or any(name not in TARGETS for name in names):
                raise Problem("代理范围无效。", "invalid")
            previous = self.choice.read_bytes() if self.choice.exists() else None
            targets = [name for name in TARGETS if name in names]
            install(self.choice, " ".join(targets).encode())
            if self.marker.exists():
                try:
                    self.system.wait_route(True, targets)
                except (Problem, OSError, subprocess.SubprocessError):
                    try:
                        install(self.choice, previous)
                        self.system.wait_route(True, self.targets())
                    except (Problem, OSError, subprocess.SubprocessError):
                        raise Problem("未能确认原分流范围。", "rollback_failed") from None
                    raise
        elif action == "remove":
            self.apply("off")
            for path in (self.config, self.policy):
                path.unlink(missing_ok=True)
        else:
            raise Problem("未知操作。", "invalid")

    def status(self):
        active = self.system.active(UNIT)
        routed = self.system.routed(self.targets())
        print("桌面分流请求", "开启" if self.marker.exists() else "关闭")
        print("分流服务", "运行中" if routed else "未运行")
        print("本机代理", "运行中" if active else "未运行")
        if active:
            observed = self.system.probe()
            print("当前代理出口", observed)
            if self.expected() not in (None, "rotating", observed):
                raise Problem("当前出口与保存的预期 IP 不符。")

    def apply(self, action, candidate=None, choose=None):
        system = self.system
        if action != "off" and not system.active(WATCH + ".path", system=True):
            raise Problem("这台 ACO 尚未启用桌面分流组件，请先更新系统。", "unsupported")
        if action == "on" and not self.config.is_file():
            raise Problem("请先运行 set 配置此设备的代理。", "invalid")
        if action == "off" and not self.unit.exists() and not self.marker.exists():
            return
        old_active = system.active(UNIT)
        old_enabled = system.enabled()
        original = {p: p.read_bytes() if p.is_file() else None
                    for p in (self.config, self.policy, self.marker, self.unit)}
        if candidate is not None:
            with tempfile.NamedTemporaryFile(dir=self.folder, suffix=".yaml") as check:
                check.write(candidate)
                check.flush()
                system.validate(Path(check.name))
        elif action == "on":
            system.validate(self.config)
        try:
            if action == "off":
                self.marker.unlink(missing_ok=True)
                system.wait_route(False)
                if self.unit.exists():
                    system.control("disable", "--now", UNIT)
                print("已关闭此设备的桌面分流，保留本机配置。")
                return
            if not self.unit.exists():
                self.unit.parent.mkdir(mode=0o700, parents=True, exist_ok=True)
                install(self.unit, SERVICE)
                system.control("daemon-reload")
            if candidate is not None:
                install(self.config, candidate)
            system.control("restart", UNIT)
            observed = system.probe()
            if not system.active(UNIT):
                raise Problem("代理进程启动失败。")
            print("检测到代理出口", observed)
            expected = None if candidate is not None else self.expected()
            if expected is None:
                expected = (choose or self.ask)(observed)
            if expected != "rotating" and public_ip(expected) != observed:
                raise Problem("出口 IP 与预期不符。", "exit_changed")
            install(self.policy, expected.encode())
            if not old_enabled:
                system.control("enable", UNIT)
            if not self.marker.exists():
                install(self.marker, b"")
            system.wait_route(True, self.targets())
            print("此设备已请求桌面分流。请重新打开桌面应用，核对实际出口。")
        except BaseException:
            try:
                if original[self.marker] is None:
                    self.marker.unlink(missing_ok=True)
                for path in (self.config, self.policy):
                    install(path, original[path])
                if not old_active:
                    system.control("stop", UNIT)
                if not old_enabled and self.unit.exists():
                    system.control("disable", UNIT)
                if original[self.unit] is None:
                    self.unit.unlink(missing_ok=True)
                    system.control("daemon-reload")
                if old_enabled:
                    system.control("enable", UNIT)
                if old_active:
                    system.control("restart", UNIT)
                if original[self.marker] is not None and not self.marker.exists():
                    install(self.marker, original[self.marker])
                system.wait_route(original[self.marker] is not None, self.targets())
            except BaseException:
                raise Problem("自动回退不完整，请检查此设备的服务状态。", "rollback_failed") from None
            print("已恢复此设备的原配置。", file=sys.stderr)
            raise

    @staticmethod
    def ask(observed):
        choice = input("输入预期出口 IPv4，接受当前出口输入 yes，允许轮换输入 rotating，回车取消：").strip()
        if not choice:
            raise Problem("已取消切换。")
        return observed if choice == "yes" else choice

    def manage(self, action, body=None):
        if action == "status":
            return self.status()
        if action == "api" and body.get("action") == "status":
            return self.report(check=body.get("check") is True)
        self.folder.mkdir(mode=0o700, parents=True, exist_ok=True)
        if self.folder.is_symlink() or self.folder.stat().st_uid != os.getuid():
            raise Problem("本机代理目录的所有者或类型不正确。")
        self.folder.chmod(0o700)
        with (self.folder / ".switch.lock").open("a", encoding="utf-8") as lock:
            try:
                fcntl.flock(lock.fileno(), fcntl.LOCK_EX | fcntl.LOCK_NB)
            except BlockingIOError:
                raise Problem("另一项代理设置正在进行。", "busy") from None
            if any(path.is_symlink()
                   for path in (self.config, self.policy, self.marker, self.unit, self.choice)):
                raise Problem("请使用本机普通配置文件。")
            if action == "api":
                self.request(body)
                return self.report()
            candidate = None
            if action == "set":
                with warnings.catch_warnings():
                    warnings.simplefilter("error", getpass.GetPassWarning)
                    candidate = configuration(getpass.getpass("输入 HTTP 代理 IPv4:端口:用户名:密码（不回显）："))
            self.apply(action, candidate)
        return None


def api(source, home, system):
    """Answers with JSON whatever happens; progress lines meant for a terminal are dropped."""
    quiet = io.StringIO()
    try:
        body = json.loads(source.read(65536))
        if not isinstance(body, dict):
            raise ValueError
        with contextlib.redirect_stdout(quiet), contextlib.redirect_stderr(quiet):
            return DesktopIP(home, system).manage("api", body)
    except Problem as error:
        return {"error": error.code}
    except ValueError:
        return {"error": "invalid"}
    except (OSError, subprocess.SubprocessError):
        return {"error": "failed"}


def main(args):
    if len(args) != 1 or args[0] not in ("set", "status", "on", "off", "api"):
        print(__doc__)
        return 0 if args in (["--help"], ["-h"]) else 2
    if os.getuid() == 0:
        print("请使用 ACO 普通用户运行。", file=sys.stderr)
        return 1
    os.umask(0o077)
    if args == ["api"]:
        print(json.dumps(api(sys.stdin, Path.home(), System())))
        return 0
    try:
        DesktopIP(Path.home(), System()).manage(args[0])
        return 0
    except Problem as error:
        print(error, file=sys.stderr)
    except (KeyboardInterrupt, EOFError, getpass.GetPassWarning):
        print("操作已取消或终端不支持隐藏输入。", file=sys.stderr)
    except (OSError, subprocess.SubprocessError, UnicodeError):
        print("操作失败，请检查本机服务和文件权限。", file=sys.stderr)
    return 1


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
