# 🩷 Bibble Board

Do chores. Get snack money. Bee dee bap.

A family chore-economy PWA: kids see a quest-style menu of chores with payouts,
multipliers, limited-time "Plumple Drops," daily streaks, and a Sugar Rush combo
system. Parents get a PIN-protected dashboard to approve/deny work, manage the
chore menu, create condition-based boosts, apply deductions, and cash out balances.

Installs to a phone home screen like a native app and works offline after first load.

---

## Run it locally (first time)

You need [Node.js](https://nodejs.org) 18+ installed.

```bash
npm install
npm run dev
```

Open the printed URL (usually http://localhost:5173). That's it.

## Deploy it (free, ~5 minutes)

### Option A — Vercel via GitHub (recommended)

1. Create a new GitHub repository and push this folder to it:
   ```bash
   git init
   git add .
   git commit -m "Bibble Board v1"
   git branch -M main
   git remote add origin https://github.com/YOUR_USERNAME/bibble-board.git
   git push -u origin main
   ```
2. Go to [vercel.com](https://vercel.com), sign in with GitHub, click **Add New → Project**,
   and import the `bibble-board` repo.
3. Vercel auto-detects Vite. Click **Deploy**. Done — you'll get a URL like
   `bibble-board.vercel.app`.

Every future `git push` redeploys automatically.

### Option B — Vercel CLI (no GitHub)

```bash
npm i -g vercel
vercel
```

Answer the prompts, accept defaults. Same result.

### Option C — Netlify

Drag-and-drop the `dist` folder (after running `npm run build`) onto
[app.netlify.com/drop](https://app.netlify.com/drop).

## Install on a phone

Once deployed, open the URL on the kid's phone:

- **iPhone (Safari):** tap Share → **Add to Home Screen**
- **Android (Chrome):** tap the ⋮ menu → **Install app** (or the install banner)

It opens fullscreen with the fuzzball icon, no browser bar.

---

## Data storage: two modes, auto-detected

The app has a built-in storage layer (`src/storage.js`) with two modes:

### 📱 Local mode (default, zero setup)
If no Supabase credentials are configured, data lives in **localStorage on each
device**. Persists across sessions, works offline, but each device has its own
separate data. Fine for a single shared device.

### ☁️ Cloud sync mode (multi-device, ~10 minutes to set up)
With Supabase configured, all devices share one live board: the kid turns in a
chore on their phone and it appears on yours **in real time**, no refresh. The
profile screen shows which mode you're in (`☁️ synced` vs `📱 this device only`).

**Setup:**

1. Create a free account at [supabase.com](https://supabase.com) and make a new
   project (any name, any region near you, generate a database password and
   save it somewhere).
2. In the dashboard: **SQL Editor → New query**, paste the entire contents of
   `supabase-setup.sql` from this repo, and hit **Run**. This creates the table,
   permissions, and live-sync in one shot.
3. In **Project Settings → API**, copy two values:
   - Project URL
   - `anon` `public` API key
4. Locally: copy `.env.example` to `.env` and paste those two values in.
5. On Vercel: **Project → Settings → Environment Variables**, add the same two
   (`VITE_SUPABASE_URL`, `VITE_SUPABASE_ANON_KEY`), then redeploy.

That's it. Local caching still works, so the app opens instantly and survives
spotty connections — cloud writes catch up when the network does.

**Honest security note:** this setup uses Supabase's anonymous key with open
read/write on the one table. That's the standard simple pattern, and it means
anyone who extracts the key from your deployed site *could* tamper with the
board via the API. For a family chore app containing chore names and allowance
balances, that threat model is basically "my own teenager with DevTools" — and
they could already clear localStorage in local mode. If you ever want real
lockdown, the upgrade is Supabase Auth (email login) + tightened RLS policies;
the storage layer was structured so that's an isolated change.

**Sync mechanics worth knowing:** the whole board saves as one blob,
last-write-wins. Realtime sync keeps devices converged within a second or two,
so conflicts are rare in practice — but if two parents tap Approve on different
things in the *same instant* on stale screens, one write can win over the
other. For a household this is a non-issue; just know it's not a banking ledger.

## Project structure

```
bibble-board/
├── index.html              # entry, mobile meta tags
├── vite.config.js          # Vite + PWA manifest & offline caching
├── package.json
├── supabase-setup.sql      # one-shot cloud database setup (paste into Supabase)
├── .env.example            # template for Supabase credentials
├── public/                 # app icons (all sizes)
└── src/
    ├── main.jsx            # React entry
    ├── storage.js          # storage layer: localStorage ⟷ Supabase auto-switch
    └── App.jsx             # the entire app
```
