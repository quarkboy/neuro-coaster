/** What went wrong, as one line for a log or a reply. */
export function errorText(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}
