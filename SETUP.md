# Setting up cinémaly on your own .com

About an hour, once. You'll make five accounts' worth of settings; nothing here needs a terminal.

| Piece | What it does | Cost |
| --- | --- | --- |
| Cloudflare | Your .com domain, plus hosting for the site (Cloudflare Pages) | Domain at cost, about $10–12 a year; hosting free |
| Supabase | Database, Discord sign-in, sealed-review rules, scheduled Discord posts, film search | Free tier works; Pro ($25/month) for daily backups and no pausing |
| Discord | Sign-in with Discord, plus a webhook that posts to your club channel | Free |
| TMDB | Film search with posters | Free for non-commercial use |
| GitHub | Holds the code; Cloudflare redeploys on every push | Free |

> On Supabase's free tier a project pauses after a week with no visits. A weekly club visits more often than that, but Pro removes the risk and adds daily backups.

Keep secret values (Discord client secret, TMDB token, Supabase service keys) in the dashboards only. Don't paste them into chat or commit them. The two values in `web/config.js` are meant to be public.

---

## 1. Buy the domain (Cloudflare)

1. Sign up at **dash.cloudflare.com**.
2. **Domain Registration → Register Domains**, search for your name (for example `cinemaly.com`), and buy it.

## 2. Create the database (Supabase)

1. Sign up at **supabase.com** and create a **New project**. Pick the region nearest your club and save the database password somewhere safe.
2. **Database → Extensions**: turn on **pg_cron** and **pg_net**.
3. **SQL Editor → New query**: paste all of [`supabase/schema.sql`](supabase/schema.sql) and press **Run**. It should finish with "Success. No rows returned".
4. **Project Settings → Data API**: copy the **Project URL**. **Project Settings → API Keys**: copy the **anon / publishable** key. These go into `web/config.js` in step 6.

## 3. Discord sign-in

1. Go to **discord.com/developers/applications → New Application**, name it `cinémaly`.
2. **OAuth2**: copy the **Client ID**, then **Reset Secret** and copy the **Client Secret**.
3. Still under OAuth2, **Redirects → Add Redirect**: `https://<your-project-ref>.supabase.co/auth/v1/callback` (the Project URL from step 2 plus `/auth/v1/callback`). Save.
4. In Supabase, **Authentication → Sign In / Providers → Discord**: turn it on and paste the Client ID and Client Secret. Save.
5. **Authentication → URL Configuration**:
   - **Site URL**: `https://yourdomain.com`
   - **Redirect URLs**: add `https://yourdomain.com/**` (and `https://<project>.pages.dev/**` while testing).

## 4. Film search (TMDB)

1. Sign up at **themoviedb.org**, then **Settings → API → Request an API key** (Developer, personal use).
2. Copy the **API Read Access Token** (the long one).
3. In Supabase, **Edge Functions → Secrets**: add `TMDB_TOKEN` with that token.
4. **Edge Functions → Deploy a new function → Via Editor**: name it `film-search`, replace the sample code with all of [`supabase/functions/film-search/index.ts`](supabase/functions/film-search/index.ts), and **Deploy**. Leave **Verify JWT** on.

## 5. Host the site (Cloudflare Pages)

1. In Cloudflare: **Workers & Pages → Create → Pages → Connect to Git**, authorise GitHub, and pick the `cinemaly` repository.
2. Build settings:
   - Framework preset: **None**
   - Build command: *(leave empty)*
   - Build output directory: **`web`**
3. **Save and Deploy**. You get a `https://<name>.pages.dev` address.
4. **Custom domains → Set up a custom domain**: enter `yourdomain.com` (and `www.yourdomain.com` if you want it). Because the domain is already on Cloudflare, DNS and HTTPS are set up for you.

## 6. Connect the site to the database

Edit [`web/config.js`](web/config.js) on GitHub (pencil icon) and fill in the two values from step 2:

```js
window.CINEMALY = {
  supabaseUrl: "https://<your-project-ref>.supabase.co",
  supabaseAnonKey: "<anon / publishable key>"
};
```

Commit. Cloudflare redeploys in about a minute.

## 7. Start the club

1. Open `https://yourdomain.com`, **Sign in with Discord**, and press **Start the club**. The first person in becomes the admin, and the club's time zone is set from that person's device.
2. **Club setup**: set the meeting day and time, the Discord server invite and voice channel link, the time windows and the genre pool.
3. **Discord posts**: in your Discord channel, **Edit Channel → Integrations → Webhooks → New Webhook → Copy Webhook URL**, paste it into Club setup, and save. cinémaly then posts each draw and pick, a reminder an hour before the meeting, when first takes go live, and when second takes open.
4. **Invite link**: copy it from Club setup and post it in Discord. Members sign in with Discord and they're in.

## On phones

The site is built phone-first and can be installed like an app:

- **iPhone (Safari):** Share → **Add to Home Screen**.
- **Android (Chrome):** the site offers **Install**, or use ⋮ → **Add to Home screen**.

## How the rules are kept

The rules don't depend on the page. The database enforces them, so nobody can get round them with browser tools:

- Nobody, admins included, can read another member's first take until the meeting wraps (the host wraps it, or meeting length runs out).
- The first-take clock starts on the server when you press **I just watched it**. Edits are refused after 24 hours or once the meeting starts.
- Second takes are refused until 24 hours after the meeting.
- Only the host or an admin can edit the week's pick; only admins can change club setup or see the invite code and webhook.

The windows (24 h, meeting length) are set in Club setup.

## Updating

Change files in the repository and push. Cloudflare redeploys `web/`. If `supabase/schema.sql` changes in a later version, the change notes will include the SQL to run.
