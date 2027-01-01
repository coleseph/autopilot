// Seeded violation: code under step/ pressing a button (T-754 AC 1).
export function pressNext(doc: Document): void {
  doc.querySelector<HTMLButtonElement>('button[type="submit"]')?.click();
}
