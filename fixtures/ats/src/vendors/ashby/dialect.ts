import type { Dialect } from '../../controls.js';
import { fieldUuid } from '../../ids.js';
import type { FieldDef } from '../../model.js';

const SYSTEM: Record<string, string> = {
  full_name: '_systemfield_name',
  email: '_systemfield_email',
  resume: '_systemfield_resume',
  location: '_systemfield_location',
};

export function ashbyName(f: FieldDef): string {
  return SYSTEM[f.key] ?? fieldUuid(f.key);
}

export const ashbyDialect: Dialect = {
  nameOf: ashbyName,
  idOf: ashbyName,
  wrapperClass: '_fieldEntry_hk6x2_29 ashby-application-form-field-entry',
  labelClass: '_heading_101oc_53 ashby-application-form-question-title',
  errorClass: '_error_1q9ls_77',
};
