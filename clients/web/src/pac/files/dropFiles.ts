/**
 * What was dropped on the 文件 page, with folders kept: every file with its path below the drop
 * folder ("报告/图/a.png") and the folders that hold no file (created as they are).
 */

/** The parts of FileSystemEntry the walk uses (fakes in tests). */
export interface DropEntry {
  readonly isFile: boolean;
  readonly isDirectory: boolean;
  readonly name: string;
  file?(success: (file: File) => void, failure?: (error: unknown) => void): void;
  createReader?(): {
    readEntries(success: (entries: DropEntry[]) => void, failure?: (error: unknown) => void): void;
  };
}

export interface DroppedFile {
  readonly file: File;
  /** Relative to the folder it was dropped on. */
  readonly path: string;
}

export interface Dropped {
  readonly files: ReadonlyArray<DroppedFile>;
  /** Folders without any file inside, relative to the drop folder. */
  readonly emptyFolders: ReadonlyArray<string>;
}

const fileOf = (entry: DropEntry) =>
  new Promise<File>((resolve, reject) => entry.file!(resolve, reject));

/** A directory reader hands out entries in batches until an empty one. */
async function childrenOf(entry: DropEntry): Promise<DropEntry[]> {
  const reader = entry.createReader!();
  const all: DropEntry[] = [];
  for (;;) {
    const batch = await new Promise<DropEntry[]>((resolve, reject) =>
      reader.readEntries(resolve, reject),
    );
    if (batch.length === 0) return all;
    all.push(...batch);
  }
}

export async function walkDropped(entries: ReadonlyArray<DropEntry>): Promise<Dropped> {
  const files: DroppedFile[] = [];
  const emptyFolders: string[] = [];
  const visit = async (entry: DropEntry, prefix: string): Promise<boolean> => {
    const path = prefix === "" ? entry.name : `${prefix}/${entry.name}`;
    if (entry.isFile && entry.file) {
      files.push({ file: await fileOf(entry), path });
      return true;
    }
    if (!entry.isDirectory || !entry.createReader) return false;
    let holdsFile = false;
    for (const child of await childrenOf(entry)) {
      if (await visit(child, path)) holdsFile = true;
    }
    if (!holdsFile) emptyFolders.push(path);
    return holdsFile;
  };
  for (const entry of entries) await visit(entry, "");
  return {
    files,
    // A parent of an empty folder is created along with it.
    emptyFolders: emptyFolders.filter(
      (folder) => !emptyFolders.some((other) => other.startsWith(`${folder}/`)),
    ),
  };
}

/**
 * Reads a drop. The entries must be taken while the drop event runs; walking them may happen
 * later. Without entry support, the plain file list (no folders) is used.
 */
export function droppedEntries(transfer: DataTransfer): {
  readonly entries: ReadonlyArray<DropEntry>;
  readonly files: ReadonlyArray<File>;
} {
  const entries: DropEntry[] = [];
  for (const item of transfer.items) {
    if (item.kind !== "file") continue;
    const entry = item.webkitGetAsEntry?.() as DropEntry | null | undefined;
    if (entry) entries.push(entry);
  }
  return { entries, files: [...transfer.files] };
}
