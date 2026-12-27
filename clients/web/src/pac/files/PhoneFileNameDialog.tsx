import type { FileEntry } from "@t3tools/pac-contracts";
import { useGT } from "gt-react";
import { CheckIcon, CircleXIcon, XIcon } from "lucide-react";
import { useRef, useState } from "react";

import { Dialog, DialogPopup, DialogTitle } from "~/components/ui/dialog";
import { PhoneFileArt } from "./PhoneFileArt";
import { fileDisplayName, isAppShortcut } from "./files.logic";

/** New folders are named before ACO creates them. Cancel leaves the directory unchanged. */
export function PhoneFileNameDialog(props: {
  readonly entry: FileEntry | null;
  readonly onClose: () => void;
  readonly onSubmit: (name: string) => void;
}) {
  const gt = useGT();
  const entry = props.entry;
  const original = entry ? fileDisplayName(entry) : gt`Untitled folder`;
  const [name, setName] = useState(original);
  const input = useRef<HTMLInputElement>(null);
  const value = name.trim();
  const invalid = !value || value === "." || value === ".." || value.includes("/");
  const dot =
    entry && entry.type !== "dir" && !isAppShortcut(entry) ? original.lastIndexOf(".") : -1;
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) props.onClose();
      }}
    >
      <DialogPopup
        data-pac-files-viewer=""
        data-pac-file-name=""
        variant="fullscreen"
        showCloseButton={false}
        initialFocus={input}
      >
        <form
          className="flex min-h-0 flex-1 flex-col"
          onSubmit={(event) => {
            event.preventDefault();
            if (!invalid) props.onSubmit(value);
          }}
        >
          <header data-pac-files-inspector="">
            <button
              type="button"
              aria-label={gt`Cancel`}
              data-pac-phone-circle=""
              onClick={props.onClose}
            >
              <XIcon size={21} />
            </button>
            <DialogTitle className="flex-1 text-center">
              {entry ? gt`Rename` : gt`New folder`}
            </DialogTitle>
            <button type="submit" aria-label={gt`Done`} disabled={invalid} data-pac-phone-circle="">
              <CheckIcon size={22} />
            </button>
          </header>
          <div className="flex min-h-0 flex-1 flex-col items-center overflow-y-auto scrollbar-gutter-both p-5">
            <PhoneFileArt entry={entry ?? { name: "", type: "dir" }} large />
            <div data-pac-file-name-field="">
              <input
                ref={input}
                aria-label={gt`New name`}
                autoComplete="off"
                autoCorrect="off"
                spellCheck={false}
                value={name}
                enterKeyHint="done"
                onFocus={(event) => event.target.setSelectionRange(0, dot > 0 ? dot : name.length)}
                onChange={(event) => setName(event.target.value)}
                onKeyDown={(event) => {
                  if (event.key === "Enter" && event.nativeEvent.isComposing)
                    event.preventDefault();
                }}
              />
              <button
                type="button"
                aria-label={gt`Clear`}
                onClick={() => {
                  setName("");
                  input.current?.focus();
                }}
              >
                <CircleXIcon size={19} />
              </button>
            </div>
            {invalid && value && (
              <p
                role="alert"
                className="mt-4 text-sm text-destructive-foreground"
              >{gt`Invalid file name.`}</p>
            )}
            {dot > 0 && (
              <p className="mt-5 text-sm text-muted-foreground">{gt`File extension: ${{ extension: original.slice(dot) }}`}</p>
            )}
          </div>
        </form>
      </DialogPopup>
    </Dialog>
  );
}
