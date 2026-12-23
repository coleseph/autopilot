/** The API's validation issue shape (contracts error envelope `field_issues`). */
export interface FieldIssue {
  readonly path: readonly string[];
  readonly message: string;
}

export interface FieldErrors {
  /** Error text per known field name, for `Field error`. First issue wins. */
  readonly fields: Record<string, string>;
  /** Issues whose path is not a known field: shown in the error summary only. */
  readonly other: readonly string[];
}

/**
 * Maps API `field_issues` to per-field messages. A path matches a field by its first segment
 * (`['title']` or `['title', 'x']` both belong to `title`). Unknown paths go to `other`.
 */
export function fieldErrorsFrom(
  issues: readonly FieldIssue[],
  knownFields: readonly string[],
): FieldErrors {
  const fields: Record<string, string> = {};
  const other: string[] = [];
  for (const issue of issues) {
    const head = issue.path[0];
    if (head !== undefined && knownFields.includes(head)) {
      fields[head] ??= issue.message;
    } else {
      other.push(issue.message);
    }
  }
  return { fields, other };
}
