import type { FieldDef, FieldValue, UploadedFile, Variant } from './model.js';

export type Errors = Record<string, string>;

const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

function asArray(v: FieldValue | undefined): string[] {
  if (v === undefined) return [];
  return Array.isArray(v) ? v : [v];
}

/**
 * Validates one field. `value` and `file` come from the canonical (variant key) view of a submission.
 * Returns an error message or undefined.
 */
export function validateField(
  f: FieldDef,
  value: FieldValue | undefined,
  file: UploadedFile | undefined,
): string | undefined {
  if (f.kind === 'file') {
    if (!file || file.size === 0) return f.required ? 'This field is required' : undefined;
    if (f.maxBytes && file.size > f.maxBytes) return `File exceeds ${f.maxBytes} bytes`;
    if (f.accept?.length) {
      const ext = file.filename.toLowerCase().split('.').pop() ?? '';
      if (!f.accept.map((a) => a.replace(/^\./, '').toLowerCase()).includes(ext))
        return 'File type not allowed';
    }
    return undefined;
  }
  const vals = asArray(value).filter((s) => s !== '');
  if (vals.length === 0) return f.required ? 'This field is required' : undefined;
  if (f.kind === 'consent' || f.kind === 'checkbox') return undefined;
  if (['select', 'radio', 'multiselect'].includes(f.kind)) {
    return vals.every((v) => f.options?.includes(v)) ? undefined : 'Invalid choice';
  }
  const first = vals[0] ?? '';
  if (f.kind === 'email' && !EMAIL.test(first)) return 'Enter a valid email address';
  if (f.kind === 'url' && !/^https?:\/\/\S+$/.test(first)) return 'Enter a valid URL';
  if (f.kind === 'number') {
    const n = Number(first);
    if (!Number.isFinite(n)) return 'Enter a number';
    if (f.min !== undefined && n < f.min) return `Must be at least ${f.min}`;
    if (f.max !== undefined && n > f.max) return `Must be at most ${f.max}`;
  }
  if (f.kind === 'date' && !/^\d{4}-\d{2}-\d{2}$/.test(first)) return 'Enter a date as YYYY-MM-DD';
  if (f.maxLength && first.length > f.maxLength)
    return `Must be ${f.maxLength} characters or fewer`;
  if (f.pattern && !new RegExp(f.pattern).test(first)) return f.patternMessage ?? 'Invalid format';
  return undefined;
}

export interface CanonicalInput {
  values: Record<string, FieldValue>;
  files: Record<string, UploadedFile>;
}

/** Returns errors keyed by canonical field key. */
export function validateVariant(variant: Variant, input: CanonicalInput): Errors {
  const errors: Errors = {};
  for (const f of variant.fields) {
    const err = validateField(f, input.values[f.key], input.files[f.key]);
    if (err) errors[f.key] = err;
  }
  return errors;
}
