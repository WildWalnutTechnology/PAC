/** The first prompt seeds the title separately. Later requests use the conversation digest. */
export function shouldRefreshSessionTitle(promptCount: number): boolean {
  return promptCount === 5 || promptCount === 20 || (promptCount >= 50 && promptCount % 50 === 0);
}
