import type { EnvironmentId } from "@t3tools/contracts";
import { useGT, useMessages } from "gt-react";
import { MicIcon } from "lucide-react";
import { useEffect, useId } from "react";

import { resolveSpeechPresentation, StopGlyph } from "~/components/chat/ComposerSpeechButton";
import { VoiceInputSetup } from "~/components/chat/VoiceInputSetup";
import { Spinner } from "~/components/ui/spinner";
import { toastManager } from "~/components/ui/toast";
import { useEnvironmentSpeechInput } from "~/speech/useEnvironmentSpeechInput";
import { usePacComputer } from "../usePacApi";

interface PhoneDictationProps {
  readonly onText: (value: string) => void;
  readonly value?: string;
}

export function PhoneDictation(props: PhoneDictationProps) {
  const { computer } = usePacComputer();
  return computer ? (
    <SearchMicrophone
      key={computer.environmentId}
      environmentId={computer.environmentId}
      {...props}
    />
  ) : null;
}

function SearchMicrophone({
  environmentId,
  value = "",
  onText,
}: PhoneDictationProps & { readonly environmentId: EnvironmentId }) {
  const gt = useGT();
  const m = useMessages();
  const id = useId();
  const speech = useEnvironmentSpeechInput({
    environmentId,
    ownerKey: "pac-search-" + id,
    label: gt`Search`,
    readsActivity: false,
    cleanup: false,
    readDraft: () => ({ text: value, selection: { start: 0, end: value.length } }),
    commitDraft: (text) => onText(text.trim()),
  });
  const { state, setup, cancel } = speech;
  const { status } = resolveSpeechPresentation(state, null, m);
  const error = state.phase === "error" ? status : null;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- report a failed recording through the app's toast host, then release the search microphone.
  useEffect(() => {
    if (!error) return;
    toastManager.add({ type: "error", title: error });
    cancel();
  }, [cancel, error]);
  if (!speech.available && state.phase === "idle" && !setup.open) return null;
  const recording = state.phase === "recording";
  const busy = state.phase !== "idle" && !recording;
  return (
    <>
      <button
        type="button"
        data-pac-phone-dictation=""
        className="grid size-11 shrink-0 place-items-center rounded-full outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-pac-focus active:bg-current/5"
        aria-label={recording ? gt`Stop voice input` : (status ?? gt`Start voice input`)}
        aria-busy={busy}
        disabled={busy}
        onPointerDown={(event) => event.preventDefault()}
        onClick={() => void (recording ? speech.stop() : speech.start())}
      >
        {recording ? (
          <StopGlyph />
        ) : busy ? (
          <Spinner size="sm" />
        ) : (
          <MicIcon size={20} strokeWidth={1.7} />
        )}
      </button>
      {setup.open && (
        <VoiceInputSetup
          environmentId={speech.transcriptionEnvironmentId}
          open={setup.open}
          step={setup.step}
          status={speech.status}
          model={setup.model}
          language={setup.language}
          downloading={setup.downloading}
          error={setup.error}
          onOpenChange={setup.setOpen}
          onRetryCatalog={setup.retryCatalog}
          onDownload={() => void setup.download()}
          onCancelDownload={() => void setup.cancelDownload()}
          onStartRecording={() => void setup.startRecording()}
        />
      )}
    </>
  );
}
