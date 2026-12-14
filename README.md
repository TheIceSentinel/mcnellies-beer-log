# McNellie's Centennial Club (alpha)

A phone-first web app for James and Rachel's run at McNellie's Centennial Club (100, 200 and 300 different beers).
It reads and writes the "McNellies Challenge" Google Sheet through an Apps Script web app.

- `index.html`, `css/`, `js/`: the app (served by GitHub Pages)
- `js/data/data-layer.js`: the only code that talks to storage; swap it to move off Sheets
- `js/lib/challenge.js`: name matching, "not tried yet", Centennial Club counts
- `backend/`: the Apps Script (`Code.gs`, `appsscript.json`) bound to the sheet

Only the two Google accounts listed in the script's `ALLOWED_USERS` property can read or write data.
