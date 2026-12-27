import { useGT } from "gt-react";
import { use, useState } from "react";
import { ModelDrafts, PacModelTarget } from "./controlsContext";
import { harnessState } from "./data.logic";

export function usePacModelEditor() {
  const gt = useGT();
  const target = use(PacModelTarget);
  const drafts = use(ModelDrafts);
  const key =
    target &&
    JSON.stringify([target.environmentId, target.provider.instanceId, target.provider.driver]);
  const [input, setInput] = useState(() => (key ? (drafts?.get(key) ?? "") : ""));
  const [isAdding, setIsAdding] = useState(Boolean(input));
  const [savedId, setSavedId] = useState("");
  const changeInput = (value: string) => {
    setInput(value);
    if (!key || !drafts) return;
    if (value) drafts.set(key, value);
    else drafts.delete(key);
  };
  const state = target && harnessState(target.provider);
  const status =
    state === "checking"
      ? gt`Checking…`
      : state === "signed-out"
        ? gt`Sign-in required`
        : state === "not-installed"
          ? gt`Installation required`
          : state === "error"
            ? gt`Agent unavailable`
            : gt`Unverified`;

  return {
    target,
    input,
    changeInput,
    isAdding,
    setIsAdding,
    status,
    savedId,
    markSaved(id: string) {
      setSavedId(id);
      setInput("");
      if (key && drafts?.get(key) === input) drafts.delete(key);
    },
    clearSaved() {
      setSavedId("");
    },
  };
}
