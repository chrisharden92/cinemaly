# cinémaly

A weekly movie club site laid out like a film diary. Each week a random member hosts, gets a random genre, and picks the film. Everyone watches it, writes a sealed first take, talks it through on Discord, and later adds a second take about what changed after the discussion.

Phone-first, installable on a home screen, with Discord sign-in.

## How a club week works

1. **Draw:** a random member becomes host and is handed a random genre. Whoever has hosted least goes first, last week's host sits out, and recent genres aren't repeated.
2. **Pick:** the host starts typing a title; matching films from TMDB appear with posters. Picking one fills in the year, director, runtime, synopsis and the film's Letterboxd link. The host sets the Discord meeting time.
3. **First take:** after watching, each member presses **I just watched it** and has 24 hours (or until the meeting starts) to turn in a sealed rating and review. The database keeps everyone's take hidden from everyone else, host and admins included.
4. **Meet on Discord:** the site links to your server and voice channel, and posts a reminder to your channel an hour before.
5. **First takes go live** when the meeting wraps.
6. **Second take:** 24 hours after the meeting, members rate the film again, tag what changed (for example "Caught things I missed"), say what they now see differently, and credit who opened their eyes. Each person's rating change is shown as a badge.

There's also a diary of past films with club averages and genre counts, member profiles, and a Club setup page for admins.

## What it runs on

| Part | Where |
| --- | --- |
| `web/` | The site: plain HTML, CSS and JavaScript with no build step. Hosted on Cloudflare Pages. |
| `supabase/schema.sql` | Database tables, the rules that keep first takes sealed, the host draw, and scheduled Discord posts (Postgres row-level security, triggers, pg_cron, pg_net). |
| `supabase/functions/film-search/` | Edge Function that searches TMDB for the pick form. |
| `claude-artifact/` | The original single-page version that runs as a Claude artifact on claude.ai. |

To run your own club, follow **[SETUP.md](SETUP.md)**.

## Notes

- Film data and posters come from [TMDB](https://www.themoviedb.org/). This product uses the TMDB API but is not endorsed or certified by TMDB.
- cinémaly links to Letterboxd film pages. It isn't affiliated with Letterboxd or Discord and doesn't scrape either.

## License

[MIT](LICENSE)
