# Recorded pages for the source finders (T-971)

- `cdx-greenhouse-page-0.ndjson`: one page of Common Crawl's URL index in the form the index server
  returns for `fl=url&output=json` (one JSON object a line). The addresses are made up; the shapes
  are the ones a real page holds: one board under several address forms, two Ashby boards that
  differ only in case, addresses on sites we never use, and lines that are not records. It was
  written by hand because the build sandbox cannot reach the index; replace it with a real page when
  one is recorded.
- `home.html`, `careers.html`: a company homepage and its careers page.

Tests read these files and make no live request.
