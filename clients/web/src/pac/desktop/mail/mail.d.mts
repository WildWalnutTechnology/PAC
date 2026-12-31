export interface MailView {
  back(): void;
  open(id: string): Promise<void>;
  setActive(visible: boolean): void;
  setTheme(theme: "light" | "dark"): void;
  refresh(): Promise<void>;
  destroy(): void;
}
export function mountMail(
  host: HTMLElement,
  options: {
    css: string;
    onDetail?: ((active: boolean) => void) | undefined;
    locale: string;
    target?: string | undefined;
    call(body: Record<string, unknown>, signal: AbortSignal): Promise<unknown>;
  },
): MailView;
