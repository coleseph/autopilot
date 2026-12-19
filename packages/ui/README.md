# @autopilot/ui

Design tokens and core components (T-110). Plain CSS custom properties in `styles.css` (import `@autopilot/ui/styles.css` once in the app) and React components built on Radix `Slot`: `Button` (with `asChild`), `Card`, `Badge`, `Skeleton`, `LoadingState`, `EmptyState`, `ErrorState`, `SkipLink`, `VisuallyHidden`.

Nothing sets an inline style, so the app's CSP needs no `'unsafe-inline'`. Colour pairs meet WCAG 2.2 AA contrast; focus is always visible; motion respects `prefers-reduced-motion`; controls are at least 44px tall. `ErrorState` shows a plain-language message and a reference, never the raw exception.
