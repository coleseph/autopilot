import type { FieldDef } from './model.js';
import { attrs, esc } from './html.js';

/** Vendor-specific naming and class conventions used by the shared control renderer. */
export interface Dialect {
  nameOf(f: FieldDef): string;
  idOf(f: FieldDef): string;
  wrapperClass: string;
  labelClass: string;
  errorClass: string;
}

function dataAttrs(f: FieldDef): Record<string, string | number | boolean | undefined> {
  return {
    'data-field': f.key,
    'data-kind': f.kind,
    'data-required': f.required || undefined,
    'data-pattern': f.pattern,
    'data-pattern-message': f.patternMessage,
    'data-maxlength': f.maxLength,
    'data-min': f.min,
    'data-max': f.max,
  };
}

function control(d: Dialect, f: FieldDef): string {
  const name = d.nameOf(f);
  const id = d.idOf(f);
  const req = f.required ? { required: true, 'aria-required': 'true' } : {};
  const common = { id, name, ...req };
  switch (f.kind) {
    case 'textarea':
      return `<textarea${attrs({ ...common, rows: 5, maxlength: f.maxLength })}></textarea>`;
    case 'select':
      return `<select${attrs(common)}><option value="">Select...</option>${(f.options ?? [])
        .map((o) => `<option value="${esc(o)}">${esc(o)}</option>`)
        .join('')}</select>`;
    case 'radio':
    case 'multiselect': {
      const type = f.kind === 'radio' ? 'radio' : 'checkbox';
      return `<div role="${f.kind === 'radio' ? 'radiogroup' : 'group'}" id="${esc(id)}">${(
        f.options ?? []
      )
        .map(
          (o, i) =>
            `<label class="option"><input${attrs({ type, name, value: o, id: `${id}_${i}` })}> ${esc(o)}</label>`,
        )
        .join('')}</div>`;
    }
    case 'checkbox':
    case 'consent':
      return `<input${attrs({ type: 'checkbox', ...common, value: 'on' })}>`;
    case 'file':
      return `<input${attrs({ type: 'file', ...common, accept: f.accept?.map((a) => `.${a}`).join(',') })}>`;
    default: {
      const type = {
        text: 'text',
        email: 'email',
        tel: 'tel',
        url: 'url',
        number: 'number',
        date: 'date',
      }[f.kind];
      return `<input${attrs({ type, ...common, maxlength: f.maxLength, min: f.min, max: f.max })}>`;
    }
  }
}

export function renderField(d: Dialect, f: FieldDef, serverError?: string): string {
  const id = d.idOf(f);
  const isInline = f.kind === 'checkbox' || f.kind === 'consent';
  const label = `<label class="${esc(d.labelClass)}" for="${esc(id)}">${esc(f.label)}${f.required ? ' <span aria-hidden="true">*</span>' : ''}</label>`;
  const err = `<span class="field-error ${esc(d.errorClass)}" role="alert" data-error-for="${esc(f.key)}"${serverError ? '' : ' hidden'}>${esc(serverError ?? '')}</span>`;
  const help = f.helpText ? `<small>${esc(f.helpText)}</small>` : '';
  const inner = isInline ? `${control(d, f)} ${label}` : `${label}${control(d, f)}`;
  return `<div class="${esc(d.wrapperClass)}"${attrs(dataAttrs(f))}>${inner}${help}${err}</div>`;
}

export function renderFields(
  d: Dialect,
  fields: FieldDef[],
  errors: Record<string, string> = {},
): string {
  return fields.map((f) => renderField(d, f, errors[f.key])).join('\n');
}
