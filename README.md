# MHSCS League Manager

Zero-dependency Node app for the Montana High School Championship Series: school accounts, teams & rosters, round-robin brackets, screenshot score reporting, standings, exports, embeds and social share images.

## Run
```

ADMIN_PIN=choose-a-pin node server.js      # http://localhost:3000
npm test                                    # end-to-end tests
DATA_DIR=./data node seed-demo.js           # optional fake demo data (logins demo0..demo7 / demo1234)
```
Pages: `/` public standings · `/school` school portal · `/admin` league admin (PIN) · `/embed-help` embed codes.

## Getting started as the league admin
1. `/admin` → log in with `ADMIN_PIN`. **Add schools** by uploading a spreadsheet / pasting names. Download the credentials CSV (passwords are shown once; use *Reset password* if lost).
2. Set season start date, weeks (6–7) and match day per title. 
3. Schools log in at `/school`, set advisor/contacts, choose titles, add teams, upload roster spreadsheets (Name, Gamertag, Grade, Email, Role).
4. When registration closes, **Generate** a bracket per title. Teams are split into pods of ≤8, round-robin, one match a week; small pods repeat pairings to fill the season.
5. Schools upload screenshots and submit scores; the opponent confirms/disputes; unanswered reports auto-confirm after N hours; admin can override.

## Teams and results by title
| Title | Starters | Result entry |
|---|---|---|
| Valorant | 6 | Win/loss, optional score |
| Chess | 2 | Win / draw / loss only |
| Rocket League | 3 | Score required |
| Overwatch 2 | 5 | Win/loss, optional score |
| Smash | 3 | Win/loss, optional score |

Each team sets its starting lineup first, then adds up to 8 subs and can swap a sub into the lineup at any time. Sizes and scoring styles live in `TITLES` at the top of `server.js`.

## Data storage (SQLite)
Everything is stored in one SQLite file, `DATA_DIR/league.sqlite` (tables: schools, teams, players, matches, screenshots, sessions, seeding, settings), plus uploaded screenshots in `DATA_DIR/uploads/`. It uses Node's built-in `node:sqlite`, so **Node 22.13+** is required and there are still no npm dependencies. Writes happen in a transaction right after each change.
- An old `db.json` from earlier versions is imported automatically on first start (and renamed `db.json.imported`).
- **Backups:** Admin page → *Download database backup* (a consistent copy of the database; screenshots in `uploads/` are separate). If you copy files by hand, copy `league.sqlite*` (including the `-wal` file) together.
- Run **one** server instance per database file.

## Logo
Drop the official logo at `public/logo.png` (falls back to the placeholder `public/logo.svg`; also replace `logo.svg` for the share image).

## Deploy (Render)
Needs a persistent disk for `DATA_DIR` (`db.json` + uploaded screenshots). See `render.yaml`; set `ADMIN_PIN`, `TRUST_PROXY=1` behind HTTPS.

## Notes
- Public API (`/api/public/*`, CORS open) exposes only team/school names and scores — never rosters, contacts, or screenshots.
- Rosters include student names (minors): keep the admin PIN private and follow your student-data policy.
- Chess uses roster order as board order; the match score is board points.
- Excel (.xlsx) upload loads SheetJS from cdnjs in the browser; CSV works offline.
