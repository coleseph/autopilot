/** What a page shows after Submit was pressed (T-957 D6). Shared by the page and the background. */
export const PAGE_STATES = ['confirmed', 'check', 'errors', 'none'] as const;
export type PageState = (typeof PAGE_STATES)[number];
