/** T-741 D11: the shell of a screened form renders its fields and no message before a press. */
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { ScreenedForm } from './screened-form.js';

describe('ScreenedForm', () => {
  it('renders its children in a form with a quiet live region', () => {
    const html = renderToStaticMarkup(
      <ScreenedForm action={() => Promise.resolve(undefined)}>
        <textarea name="text" />
      </ScreenedForm>,
    );
    expect(html).toContain('<textarea name="text">');
    expect(html).toContain('aria-live="polite"');
    expect(html).not.toContain('role="alert"');
    expect(html).not.toContain('about my work');
  });
});
