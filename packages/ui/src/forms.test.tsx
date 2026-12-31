import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import {
  Button,
  Checkbox,
  EmptyState,
  ErrorSummary,
  Field,
  FilterBar,
  FormErrorsContext,
  IconButton,
  InlineStatus,
  Input,
  RadioGroup,
  Select,
  ToastRegion,
  fieldErrorsFrom,
} from './index.js';

const html = (node: React.ReactElement) => renderToStaticMarkup(node);

describe('forms and feedback (T-719 part 3)', () => {
  it('Field wires label, hint and error to its control', () => {
    const out = html(
      <Field name="email" label="Email" hint="Work address" error="Enter an email." required>
        <Input />
      </Field>,
    );
    expect(out).toContain('for="field-email"');
    expect(out).toContain('id="field-email"');
    expect(out).toContain('aria-describedby="field-email-hint field-email-error"');
    expect(out).toContain('aria-invalid="true"');
    expect(out).toContain('required=""');
    expect(out).toContain('(required)');
    expect(out).toContain('id="field-email-error"');
  });
  it('Field takes a control that arrives as a lazy reference, as a server page may send it', () => {
    // On a navigation React streams a page's elements, and a child may come as a reference to one
    // sent before. `Children.only` refuses that, and the whole page fails.
    const lazy = {
      $$typeof: Symbol.for('react.lazy'),
      _payload: <Input />,
      _init: (el: React.ReactElement) => el,
    } as unknown as React.ReactElement;
    const out = html(
      <Field name="email" label="Email" required>
        {lazy}
      </Field>,
    );
    expect(out).toContain('id="field-email"');
    expect(out).toContain('name="email"');
    expect(out).toContain('required=""');
  });
  it('Field refuses two controls', () => {
    const two = [<Input key="a" />, <Input key="b" />] as unknown as React.ReactElement;
    expect(() => html(<Field label="Email">{two}</Field>)).toThrow('exactly one control');
  });
  it('a named Field takes its error from the surrounding form result', () => {
    const out = html(
      <FormErrorsContext value={{ email: 'Bad email' }}>
        <Field name="email" label="Email">
          <Input />
        </Field>
      </FormErrorsContext>,
    );
    expect(out).toContain('Bad email');
    expect(out).toContain('aria-invalid="true"');
  });
  it('Field without errors sets no invalid state', () => {
    const out = html(
      <Field name="a" label="A">
        <Select />
      </Field>,
    );
    expect(out).not.toContain('aria-invalid');
    expect(out).not.toContain('aria-describedby');
  });
  it('fieldErrorsFrom maps issue paths and keeps unknown ones for the summary', () => {
    const r = fieldErrorsFrom(
      [
        { path: ['title'], message: 'Too short' },
        { path: ['title', 'x'], message: 'ignored duplicate' },
        { path: ['other'], message: 'Unknown field problem' },
        { path: [], message: 'General' },
      ],
      ['title', 'email'],
    );
    expect(r.fields).toEqual({ title: 'Too short' });
    expect(r.other).toEqual(['Unknown field problem', 'General']);
  });
  it('ErrorSummary links each named problem to its field', () => {
    const out = html(
      <ErrorSummary
        errors={[{ name: 'email', message: 'Enter an email.' }, { message: 'Later.' }]}
      />,
    );
    expect(out).toContain('role="alert"');
    expect(out).toContain('Fix 2 problems');
    expect(out).toContain('href="#field-email"');
  });
  it('Button pending is disabled and busy but keeps its label', () => {
    const out = html(<Button pending>Save</Button>);
    expect(out).toContain('disabled=""');
    expect(out).toContain('aria-busy="true"');
    expect(out).toContain('>Save<');
    expect(out).toContain('data-pending');
  });
  it('a plain Button keeps its T-110 markup', () => {
    expect(html(<Button>Go</Button>)).toBe(
      '<button class="ap-button" data-variant="primary" type="button">Go</button>',
    );
  });
  it('IconButton names itself with hidden text', () => {
    const out = html(<IconButton label="Close" icon={<i />} />);
    expect(out).toContain('ap-visually-hidden');
    expect(out).toContain('>Close<');
  });
  it('FilterBar is a GET search form with Apply', () => {
    const out = html(
      <FilterBar label="Filter jobs">
        <Input name="q" aria-label="Search" />
      </FilterBar>,
    );
    expect(out).toContain('method="get"');
    expect(out).toContain('role="search"');
    expect(out).toContain('>Apply<');
  });
  it('RadioGroup is a fieldset with a legend; Checkbox wraps its label', () => {
    const out = html(
      <>
        <RadioGroup
          legend="Pick"
          name="p"
          options={[{ value: 'a', label: 'A' }]}
          error="Choose one."
        />
        <Checkbox label="Remote" />
      </>,
    );
    expect(out).toContain('<fieldset');
    expect(out).toContain('<legend>Pick</legend>');
    expect(out).toContain('aria-invalid="true"');
    expect(out).toContain('<label class="ap-check">');
  });
  it('InlineStatus and ToastRegion render their live regions even when empty', () => {
    expect(html(<InlineStatus />)).toContain('role="status"');
    const out = html(<ToastRegion>x</ToastRegion>);
    expect(out).toContain('role="status"');
    expect(out).toContain('role="alert"');
  });
  it('EmptyState ids are unique per instance', () => {
    const out = html(
      <>
        <EmptyState id="a" title="A" description="d" />
        <EmptyState id="b" title="B" description="d" />
      </>,
    );
    expect(out).toContain('aria-labelledby="a"');
    expect(out).toContain('aria-labelledby="b"');
  });
  it('nothing renders an inline style', () => {
    const out = html(
      <ToastRegion>
        <Button pending variant="ghost" size="sm">
          x
        </Button>
        <Field label="x">
          <Input />
        </Field>
      </ToastRegion>,
    );
    expect(out).not.toContain('style=');
  });
});
