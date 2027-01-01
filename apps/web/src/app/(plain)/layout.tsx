/**
 * The signed-in shell without the section's loading screen. That screen makes the server stream the
 * page into a hidden element which a script then shows, so a page that has to work without scripts
 * (T-869 D2) lives here.
 */
export { default } from '../(app)/layout.js';
