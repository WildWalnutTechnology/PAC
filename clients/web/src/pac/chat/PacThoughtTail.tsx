/** Bottom-align the latest four visual lines, including when a paragraph wraps. */
export function PacThoughtTail({ text }: { readonly text: string }) {
  const paragraphs = text
    .slice(-1600)
    .trimEnd()
    .split(/\r?\n(?:[^\S\n]*\n)+/);
  const tail: { paragraph: string; offset: number }[] = [];
  let offset = 0;
  let remaining = 4;
  for (let i = paragraphs.length - 1; i >= 0 && remaining > 0; i--) {
    const lines = paragraphs[i]!.split(/\r?\n/).slice(-remaining);
    const paragraph = lines.join("\n");
    tail.unshift({ paragraph, offset });
    offset += paragraph.length + 1;
    remaining -= lines.length;
  }
  return (
    <span data-pac-thought-tail="" className="max-w-full ps-10 pe-2">
      {tail.map(({ paragraph, offset }) => (
        <span key={offset}>{paragraph}</span>
      ))}
    </span>
  );
}
