// The section list moved to the shared client package (T-912 D1) so web, the phone and their tests
// read one list. This file keeps web's import path.
export { findSection, isActive, NAV_SECTIONS, type NavSection } from '@autopilot/app-client/nav';
