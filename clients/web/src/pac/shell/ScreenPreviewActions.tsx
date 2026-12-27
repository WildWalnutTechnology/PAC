import { MousePointer2Icon, SquareIcon } from "lucide-react";
import { useGT } from "gt-react";
import { Button } from "~/components/ui/button";

export function ScreenPreviewActions({
  onControl,
  onStop,
}: {
  onControl?: (() => void) | undefined;
  onStop?: (() => void) | undefined;
}) {
  const gt = useGT();
  return (
    <div className="flex items-center gap-1">
      {onControl && (
        <Button
          size="icon"
          variant="outline"
          aria-label={gt({ context: "remote screen mode" })`Control`}
          title={gt({ context: "remote screen mode" })`Control`}
          onClick={onControl}
        >
          <MousePointer2Icon aria-hidden="true" className="size-4" />
        </Button>
      )}
      {onStop && (
        <Button
          size="icon"
          variant="outline"
          aria-label={gt`Stop sharing`}
          title={gt`Stop sharing`}
          onClick={onStop}
        >
          <SquareIcon aria-hidden="true" className="size-3 fill-current" />
        </Button>
      )}
    </div>
  );
}
