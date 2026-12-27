/** Another avatar from the shown choices, never the current one when there is a choice. */
export function shuffleSpec(choices: readonly string[], current?: string, random = Math.random) {
  const others = choices.length > 1 ? choices.filter((spec) => spec !== current) : choices;
  return others[Math.floor(random() * others.length) % others.length]!;
}
