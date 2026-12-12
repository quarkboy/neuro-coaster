export function formatDollars(tenths: number): string {
  const neg = tenths < 0;
  const abs = Math.abs(tenths);
  const dollars = abs / 10;
  const formatted = Number.isInteger(dollars) ? dollars.toFixed(0) : dollars.toFixed(2);
  return `${neg ? "-" : ""}$${formatted}`;
}
