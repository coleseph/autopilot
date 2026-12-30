// Seeded violation: a runner reading a bot check's token (T-954).
export const tokenOf = (doc: Document) =>
  doc.querySelector<HTMLTextAreaElement>('[name="g-recaptcha-response"]')?.value;
