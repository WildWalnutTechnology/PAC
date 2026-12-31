import { T3Wordmark } from "~/components/T3Wordmark";
import { isPacProduct } from "../product";
import { ThemeLogo } from "../shell/ThemeLogo";

export function ChatProductMark({ className }: { className: string }) {
  if (!isPacProduct()) return <T3Wordmark aria-hidden className={className} />;
  return <ThemeLogo data-pac-chat-mark="" className={className} />;
}
