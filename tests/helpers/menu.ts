/** The numbered choices in a state text shown to Neuro ("3. Add a drop"). */
export function parseOptions(state: string): Array<{ choice: number; text: string }> {
  return state
    .split("\n")
    .map((line) => {
      const m = line.match(/^(\d+)\.\s+(.+)$/);
      return m ? { choice: Number.parseInt(m[1], 10), text: m[2]! } : null;
    })
    .filter((x): x is { choice: number; text: string } => x !== null);
}
