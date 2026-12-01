/** True when `after` is `before` with one run of text inserted: nothing else moved. */
export function onlyInserted(before: string, after: string): boolean {
  let p = 0;
  while (p < before.length && p < after.length && before[p] === after[p]) p++;
  let s = 0;
  while (s < before.length - p && before[before.length - 1 - s] === after[after.length - 1 - s]) s++;
  return p + s >= before.length;
}
