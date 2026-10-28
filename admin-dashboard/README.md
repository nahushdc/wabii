# Wabii control panel

A small web app for editing AI prompts and reminder notification text, and for checking Deepgram credit and voice usage. It talks only to the `admin-*` Supabase edge functions, and only accounts listed in `admin_users` can use it.

## Run locally

```bash
npm install
npm run dev
```

It reads `EXPO_PUBLIC_SUPABASE_URL` and `EXPO_PUBLIC_SUPABASE_ANON_KEY` from the repo-root `.env.local`.
Open http://localhost:5173/?mock to click through the screens with sample data (local only).

## One-time setup in Supabase

1. In the SQL editor, run these in order: `admin_foundation.sql`, `voice_sessions.sql`, `admin_stats.sql`, `ai_prompts_versioning.sql`, `notification_templates.sql` (all in `supabase/sql/`).
2. Deploy the functions. Login-check settings are pinned in `supabase/config.toml`:
   `supabase functions deploy admin-prompts admin-notifications admin-deepgram admin-stats chat journal-chat search-entries suggest-pursuits theme-insights weekly-digest monthly-digest send-reminders transcribe-voice-live`
3. For the Deepgram credit panel, set a key that can read billing: `supabase secrets set DEEPGRAM_BILLING_KEY=...`
4. For Google sign-in, add the panel's address (`http://localhost:4300`, and `http://localhost:5173` if you use the dev server) under Authentication → URL Configuration → Redirect URLs.

## Always-on on this Mac

```bash
npm run local:install
```

Builds the panel and serves it at **http://localhost:4300**, starting by itself at login (a macOS login agent, `com.wabii.control-panel`). It only listens on this computer, so other devices on the network can't reach it. The built files live in `~/Library/Application Support/Wabii Control Panel`, and the log in `~/Library/Logs/Wabii Control Panel.log`.

- After changing the panel's code, run `npm run local:install` again to publish the new version.
- To remove it completely: `npm run local:uninstall`.
- For the Google button, add `http://localhost:4300` in Supabase → Authentication → URL Configuration → Redirect URLs.
- `?mock` sample data only works in `npm run dev`, never in this version.

## Roadmap (Google Sheet)

The Roadmap tab reads and writes a Google Sheet through a small Apps Script (`roadmap/Code.gs`). Nothing sends email.

**One-time setup (about 5 minutes):**

1. Create a new Google Sheet (sheets.new) and name it, e.g. "Wabii roadmap".
2. In the sheet: **Extensions → Apps Script**. Delete the sample code, paste all of `roadmap/Code.gs`, and click **Save**.
3. In the function dropdown at the top, pick **setup** and click **Run**. Google asks for permission to see and edit this spreadsheet: choose your account → **Advanced** → **Go to … (unsafe)** → **Allow**. (It says "unsafe" only because it's your own unpublished script.)
4. Open **Execution log** and copy the private key it printed. You can find it again later under **Project Settings → Script Properties → ROADMAP_KEY**.
5. **Deploy → New deployment** → gear icon → **Web app**. Set **Execute as: Me** and **Who has access: Anyone**, then **Deploy** and copy the **Web app URL** (ends in `/exec`).
6. In the control panel's **Roadmap** tab, paste the URL and the key, then **Connect**.

"Anyone" is needed because the browser can't sign in to Google on the script's behalf. The private key is what keeps everyone else out: without it the script answers nothing.

**Tags:** each request can be tagged **Product**, **Marketing** or **Company Ops** (the `tag` column, with a dropdown). Untagged requests only show under **All** in the tab's filter.

**Priorities:** each request can be **P0**, **P1** or **P2** (the `priority` column, with a dropdown). Lanes list P0 first, then P1, P2 and requests with no priority. The priority filter combines with the tag filter. Click the selected priority again in a request to clear it.

**Editing the sheet by hand** works too. In **Features**, type a title and pick a status (and tag) from the dropdowns; the id fills itself in the next time the tab loads. In **People**, the `feature_id` column must match a feature's id. Click **Refresh** in the tab to see sheet edits.

**Changing the script later:** paste the new code and **Save**, run **setup** once (it only adds missing columns and dropdowns; your data and key stay), then **Deploy → Manage deployments → ✎ → Version: New version → Deploy**. The URL and key stay the same.
