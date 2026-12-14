# What's changed [Dec 14, 2026]

## JSON import

- An imported Entity whose id is already in the database, or one picked by its labels, can be appended to the stored Entity: the import adds what it lacks, and differing single values become conflicts to settle (#3400)
- The import opens as drafts listed by class beside Detail, to review and edit before anything is written: leave drafts out, undo an append, create new drafts from the suggesters, and filter or step through the list
- Validate is renamed Review (#3496)

## Fixes

- The geocoding settings are requested only on the Geocoding page and in its settings modal
- Restore after a delete, and Reload in the new version toast, keep the open Detail tabs, Territory and Statement
