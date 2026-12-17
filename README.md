# McNellie's Centennial Club (alpha)

A phone-first web app for James and Rachel's run at McNellie's Centennial Club (100, 200 and 300 different beers).
It reads and writes the "McNellies Challenge" Google Sheet through an Apps Script web app.

- `index.html`, `css/`, `js/`: the app (served by GitHub Pages)
- `js/data/data-layer.js`: the only code that talks to storage; swap it to move off Sheets
- `js/lib/challenge.js`: name matching, "not tried yet", Centennial Club counts
- `backend/`: the Apps Script (`Code.gs`, `appsscript.json`) bound to the sheet

Only the two Google accounts listed in the script's `ALLOWED_USERS` property can read or write data.

## Candidate verification
Run from the repository root with Node 18+, Chrome and playwright-core 1.49.1 installed.
Run node tests/backend.cjs and node tests/check.cjs. Browser tests use mocked authentication and a synthetic Sheets service. They block all external network calls and exclude service worker testing.

Before release, verify the bound script and menu ID against the Drive backups. Exercise migration on a private workbook copy, verify row counts and audit entries, then check Android installation, offline reload and sync on an actual device. Preserve device storage. A downgrade to v17 cannot read the new queue, so export pending records before rolling back.
