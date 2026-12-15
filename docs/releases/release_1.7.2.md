# What's changed [Dec 14, 2026]

## JSON import

- An imported Entity whose id is already in the database, or one picked by its labels, can be appended to the stored Entity: the import adds what it lacks, and differing single values become conflicts to settle (#3400)
- The draft editing is redesigned for easier work with imported drafts. They are listed by class beside Detail, where you can leave drafts out, undo an append, create new drafts from the suggesters, and filter or step through the list
- Validate is renamed Review (#3496)

## Improvements

- The entity suggester shows its 200 best ranked matches, so short prefixes answer faster
- The Backups page shows PostgreSQL or RethinkDB backups, switched above the list, PostgreSQL by default (#3497)

## Fixes

- Restore after a delete, and Reload in the new version toast, keep the open Detail tabs, Territory and Statement

## Development (Technical)

- A search with a limit ranks entities on ids and labels first, then loads only the kept entities
- The slow log names the method, query parameter names, status and requests in flight, and logs cancelled requests
- A warning is logged when a request has to queue for a database connection
- The geocoding settings are requested only on the Geocoding page and in its settings modal
