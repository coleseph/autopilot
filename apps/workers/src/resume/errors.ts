/** A read the import must not retry: the file is not the user's resume as the worker can read it. */
export class ResumeFileRefused extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ResumeFileRefused';
  }
}
