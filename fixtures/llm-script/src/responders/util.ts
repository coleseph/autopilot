/** Shared input readers for the scripted responders. Pure; every read tolerates a missing field. */
export type Input = Readonly<Record<string, unknown>>;

export const str = (input: Input, key: string): string => {
  const v = input[key];
  return typeof v === 'string' ? v : '';
};

export const obj = (input: Input, key: string): Record<string, unknown> => {
  const v = input[key];
  return typeof v === 'object' && v !== null && !Array.isArray(v)
    ? (v as Record<string, unknown>)
    : {};
};

export const list = (input: Input, key: string): readonly Record<string, unknown>[] => {
  const v = input[key];
  return Array.isArray(v)
    ? v.filter(
        (x): x is Record<string, unknown> =>
          typeof x === 'object' && x !== null && !Array.isArray(x),
      )
    : [];
};

export const text = (o: Record<string, unknown>, key: string): string => {
  const v = o[key];
  return typeof v === 'string' ? v : '';
};

/** Cut at a word boundary so a sentence never exceeds the schema cap. */
export function clip(s: string, max: number): string {
  const t = s.trim();
  if (t.length <= max) return t;
  const cut = t.slice(0, max);
  const at = cut.lastIndexOf(' ');
  return (at > max / 2 ? cut.slice(0, at) : cut).trim();
}

export const sentence = (s: string): string =>
  /[.!?]$/.test(s.trim()) ? s.trim() : `${s.trim()}.`;
