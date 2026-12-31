type Paste = { request: string; text: string; expiresAt: number };

// The Bot draft, including manually added files, lives inside the frame. Wait
// for its previous upload to commit before allocating the next available name.
export function createTextPastes(draft: {
  allowed: () => boolean;
  uploading: () => boolean;
  names: () => ReadonlySet<string>;
  attach: (file: File, keep: () => boolean) => Promise<readonly unknown[]>;
  confirm: (request: string, accepted: boolean) => void;
}) {
  const queue: Paste[] = [];
  let running = false;
  const attach = async (text: string, keep: () => boolean) => {
    const names = new Set(Array.from(draft.names(), (name) => name.toLowerCase()));
    let name = "pasted-text.txt";
    for (let n = 2; names.has(name); n++) name = `pasted-text-${n}.txt`;
    const file = new File([text], name, { type: "text/plain;charset=utf-8" });
    return (await draft.attach(file, keep)).length === 1;
  };
  const flush = async () => {
    if (running || !queue.length) return;
    running = true;
    try {
      while (queue.length) {
        const paste = queue[0]!;
        const keep = () =>
          draft.allowed() && performance.timeOrigin + performance.now() < paste.expiresAt;
        const allowed = keep();
        if (allowed && draft.uploading()) break;
        // A failed upload restores just this paste and must not stall later requests.
        const accepted = allowed && (await attach(paste.text, keep).catch(() => false));
        queue.shift();
        draft.confirm(paste.request, accepted);
      }
    } finally {
      running = false;
    }
  };
  return {
    enqueue: (paste: Paste) => queue.push(paste),
    pending: () => queue.length > 0,
    flush,
  };
}
