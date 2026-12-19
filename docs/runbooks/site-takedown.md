# Portfolio site takedown (T-605, AB-11, TM-SIT-01)

Sites are static pages on a separate registrable domain, built from fixed themes and structured
fields only. They carry a "Report abuse" link. Use this when a site hosts phishing, malware links or
other abuse, or when the owner asks for removal.

## Take a site down

1. Identify the address (the label before the sites domain). Reserved and malformed labels cannot exist.
2. Run `takeDownSite(deps, slug, reason)` from the workers console (reason: `abuse`, `user_request`
   or `policy`). It records the takedown and replaces the site's files with a fixed "removed" page and
   a `robots.txt` that disallows crawling.
3. The address cannot be re-published: `publishSite` refuses a taken-down address. Restoring it needs
   a deliberate registry change reviewed by a second person.
4. Invalidate the CDN cache for the site's path so the notice shows at once.
5. Write an audit event (`support.data.view` for the lookup; takedown reason code only, no content).

## After a takedown

- Add the offending host to the link blocklist feed so other sites cannot link to it.
- If the abuse was a link the scanner missed, note the host and the date in the incident log and check
  the scanner feed for a gap.
- Tell the owner by email with the reason code and how to appeal. Do not quote the offending content.

## Detection

Reports arrive through the footer link. Weekly, rescan every published site's links against the current
blocklist and take down or re-render sites that now fail.
