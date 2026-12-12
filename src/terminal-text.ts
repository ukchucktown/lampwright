/** Keep names and paths on one line without interpreting terminal escapes. */
export function terminalText(value: string): string {
  return value.replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/gu, " ");
}
