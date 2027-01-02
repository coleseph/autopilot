/**
 * "We fill, you send" (T-754, ADR-0040): the step executor for hiring systems where the person
 * sends. This entry is what the extension's step and watch scripts import. It does not export, and
 * nothing under this folder imports, the form executor that can press a next-step button, the
 * submit step, or a driver with `click(selector)`.
 */
export * from './systems.js';
export * from './never-fill.js';
export * from './page-kind.js';
export * from './is-empty.js';
export * from './press-choice.js';
export * from './layout.js';
export * from './driver.js';
export * from './fill-step.js';
export * from './listener.js';
export * from './watch.js';
export * from './question.js';
