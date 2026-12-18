# Centennial Club · Phase 4

The original workbook remains the authority for history. Existing columns, aliases and audit rows are preserved. The new MenuHistory tab stores immutable listings by month. ClubRecords stores revisioned notes, lists, preferences, visit information and official counts for the two authorized users. Both members can see both profiles. Use the shared app only with people allowed to see the entire log.

## Daily use

- Select a beer name in Menu or use Beer details in History. Untappd opens a search until you save a verified beer URL. No account linking or automatic check-ins.
- Choose a member before editing a list or tasting note. Notes are per beer and member. Ratings are per serving. Blank and Neutral are distinct.
- Use More → Taste profiles to exclude terms and set a price ceiling. Recommendations use ratings, available tags, preference terms and lists. Unknown ingredient data cannot establish allergy safety.
- Review estimates under History → Visits & spending. A new current-night entry captures its listed price. Backdated entries need an explicit price. Check estimates after editing dates or repeated servings. Enter actual discounts, shared charges, tax and tip on the visit. Finish visit is reversible by editing the saved details.
- More → Milestones tracks the official pub count separately from calculated distinct beers. Review missing dates and aliases before relying on historical milestone dates.
- The beer log remains available offline. Sync before saving additional profile, list, menu or visit data. Keep device storage intact while entries are pending.

## Menu and recovery

James can use More → Monthly menus to import CSV exported from the menu sheet. Include Brewery, Beer Name, Section and Style Code. Optional columns are Category / Origin, Menu Listing, ABV (%), Volume (oz), Origin Code, Price ($), New Addition and Notes. Use the existing labels and decimal values. Inspect additions, removals, possible name changes and prices before activation. The most recent approved month is active. Verify matches using Data health. The source sheet is preserved separately. Editing it does not replace an archived month.

The first sync following changes, at most once per Chicago day, creates a full workbook copy. Backups also precede menu activation. The app lists the last 30 restore points. It does not delete old copies. The owner can open a backup in Drive. Before a manual recovery, use Create workbook backup, preserve device queues, compare tabs and restore selected data into the original spreadsheet. Preserve its bound project and deployment URL.

## Verification

Run node tests/backend.cjs, node tests/phase.cjs, node tests/check.cjs and node tests/offline.cjs from the repository with Node 18+, Chrome and playwright-core 1.49.1. Tests use synthetic data. The offline test uses a loopback server, an emulated Pixel and a real service worker. No production credentials belong in tests.

The offline map uses Natural Earth country geometry from world-atlas 2.0.2. See WORLD-ATLAS-LICENSE.txt.
