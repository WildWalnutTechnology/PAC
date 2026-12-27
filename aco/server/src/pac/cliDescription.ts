// Keep the lazy help text in sync with the loaded Pac commands. T3 Connect keeps its own name.
export const pacCliDescription = (text: string | undefined) =>
  text
    ?.replaceAll("T3 Code", "Pac")
    .replaceAll("T3 team", "Pac team")
    .replaceAll("T3's browser", "Pac's browser");
