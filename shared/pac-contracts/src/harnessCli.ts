/**
 * Harness CLI · 安装与登录 lists each agent CLI, its provider driver, how
 * `aco/image/bootstrap.sh` installs it and how the app signs it in. The same list powers
 * onboarding, 设置 · Harness CLI and `aco/runtime/src/harness`.
 */

export const HARNESS_CLI = {
  /** POST PacCliLoginStart -> PacCliLoginState: runs the CLI's own login on the computer. */
  login: "/pac/harness/cli/login",
  /** GET -> PacCliLoginState ; DELETE -> PacCliLoginState (cancelled) */
  loginItem: (id: string) => `/pac/harness/cli/login/${id}`,
  /** POST PacCliLoginInput -> PacCliLoginState: types into the login (a code pasted from the browser). */
  loginInput: (id: string) => `/pac/harness/cli/login/${id}/input`,
  /** @deprecated Returns 409 for clients that can't select an instance. Never send a key here. */
  keyLogin: "/pac/harness/cli/key-login",
} as const;

/**
 * With `device`, the CLI finishes after the user follows a link and enters a code.
 * With `paste`, the user types back the code from the page. `app` uses in-app sign-in.
 * `terminal` opens the command in a terminal for interactive menus.
 * Checked against codex 0.170, grok 1.0.89, claude 2.1.328, kiro-cli 3.5.0, fx 0.0.17, muse 1.4.24.
 */
export type PacCliLoginKind = "device" | "paste" | "app" | "terminal";

/** An API key the provider reads from its environment (the server keeps it as a sensitive variable). */
export interface PacCliEnvKey {
  readonly env: string;
  readonly label: string;
}

export interface PacHarnessCli {
  /** Provider driver kind. */
  readonly driver: string;
  readonly name: string;
  /** Executable on PATH (in ~/.local/bin on a PAC computer). */
  readonly bin: string;
  /**
   * What platform/image/bootstrap.sh runs, as user pac; also what the App types into a terminal. Null when
   * The server manages the installation (Antigravity's managed runtime).
   */
  readonly install: string | null;
  readonly login: {
    readonly kind: PacCliLoginKind;
    /** Arguments after `bin` for device / paste / terminal. */
    readonly args: readonly string[];
    /** The CLI asks for Enter (to open a browser) before it starts waiting; the runtime presses it. */
    readonly pressEnter?: boolean;
  };
  /** Keys owned by an instance, separate from any directory login. */
  readonly apiKey?: PacCliEnvKey;
}

export const PAC_HARNESS_CLIS: readonly PacHarnessCli[] = [
  {
    driver: "claudeAgent",
    name: "Claude Code",
    bin: "claude",
    install: "curl -fsSL https://claude.ai/install.sh | bash",
    login: { kind: "paste", args: ["auth", "login"] },
    apiKey: { env: "ANTHROPIC_API_KEY", label: "Anthropic API key" },
  },
  {
    driver: "codex",
    name: "Codex",
    bin: "codex",
    install: "curl -fsSL https://chatgpt.com/codex/install.sh | CODEX_NON_INTERACTIVE=1 sh",
    login: { kind: "device", args: ["login", "--device-auth"] },
    // Codex accepts keys only through the selected instance’s provider auth flow.
  },
  {
    driver: "grok",
    name: "Grok Build",
    bin: "grok",
    install:
      'curl -fsSL https://x.ai/cli/install.sh | bash && mkdir -p "$HOME/.local/bin" && ln -sfn "$HOME/.grok/bin/grok" "$HOME/.local/bin/grok"',
    login: { kind: "device", args: ["login", "--device-auth"] },
    apiKey: { env: "XAI_API_KEY", label: "xAI API key" },
  },
  {
    driver: "cursor",
    name: "Cursor",
    bin: "cursor-agent",
    install: "curl -fsS https://cursor.com/install | bash",
    login: { kind: "app", args: [] },
    apiKey: { env: "CURSOR_API_KEY", label: "Cursor API key" },
  },
  {
    driver: "opencode",
    name: "OpenCode",
    bin: "opencode",
    install:
      'curl -fsSL https://opencode.ai/install | bash && mkdir -p "$HOME/.local/bin" && ln -sfn "$HOME/.opencode/bin/opencode" "$HOME/.local/bin/opencode"',
    login: { kind: "terminal", args: ["auth", "login"] },
  },
  {
    driver: "kiro",
    name: "Kiro",
    bin: "kiro-cli",
    install: "curl -fsSL https://cli.kiro.dev/install | bash",
    // Builder ID's device flow; Google / GitHub / Identity Center need `kiro-cli login` in a terminal.
    login: { kind: "device", args: ["login", "--license", "free", "--use-device-flow"] },
    apiKey: { env: "KIRO_API_KEY", label: "Kiro API key" },
  },
  {
    driver: "pi",
    name: "Pi",
    bin: "pi",
    install:
      'npm install -g --ignore-scripts --prefix "$HOME/.local" @earendil-works/pi-coding-agent',
    // Pi signs in from inside its own session: run `pi`, then `/login`.
    login: { kind: "terminal", args: [] },
  },
  {
    driver: "muse",
    name: "Muse Code",
    bin: "muse",
    install: "curl -fsSL https://dev.meta.ai/install.sh | bash",
    login: { kind: "device", args: ["login"], pressEnter: true },
    apiKey: { env: "META_API_KEY", label: "Meta API key" },
  },
  {
    driver: "fx",
    name: "fx",
    bin: "fx",
    install: "curl -fsSL https://fx.sh/setup.sh | bash",
    login: { kind: "device", args: ["login"] },
  },
  {
    driver: "antigravity",
    name: "Antigravity",
    bin: "agy",
    install: null,
    login: { kind: "app", args: [] },
  },
];

export const harnessCliFor = (driver: string): PacHarnessCli | undefined =>
  PAC_HARNESS_CLIS.find((cli) => cli.driver === driver);

export interface PacCliLoginStart {
  driver: string;
  /** The account to sign in; without it the CLI's default account. Older servers ignore it. */
  instanceId?: string;
  /** The replacement reference returned by login_in_progress, after the user chooses to replace it. */
  replaceAttempt?: string;
}

export interface PacCliLoginInput {
  /** Typed as is; the runtime adds the Enter. */
  text: string;
}

export interface PacCliLoginState {
  id: string;
  driver: string;
  /** running: waiting for the user; succeeded / failed: the CLI exited (0 / not 0). */
  phase: "running" | "succeeded" | "failed" | "cancelled";
  /** The sign-in page the CLI printed (http or https only). */
  url: string | null;
  /** One-time code to enter on that page (device flow). */
  code: string | null;
  /** The CLI is waiting for the code the browser shows (paste flow). */
  waitingForInput: boolean;
  /** The end of what the CLI printed, without terminal escapes. */
  output: string;
  message: string | null;
}
