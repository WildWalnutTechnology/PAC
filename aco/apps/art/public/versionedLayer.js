// A historical layer can be restored into its existing slot or placed on
// its own. Neither operation should reattach it to an obsolete board.
const links = ["group", "boardOf", "prototypeOf", "prototypePage", "reportOf", "locked", "hidden"];

export function layerContent(layer) {
  const result = { ...layer };
  for (const key of links) delete result[key];
  return result;
}

export function restoredLayer(current, prior) {
  const next = layerContent(prior);
  for (const key of links) if (Object.hasOwn(current, key)) next[key] = current[key];
  return next;
}

export const geometry = ({ x, y, w, h }) => [x, y, w, h].map((n) => Math.round(n));
