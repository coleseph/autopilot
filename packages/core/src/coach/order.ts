/** Code-unit string order: the same on every machine, unlike localeCompare (T-601 golden packs). */
export const byText = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);
