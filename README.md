# cinémaly

A weekly movie club site laid out like a film diary. Each week a random member hosts, gets a random genre, and picks the film. Everyone watches it, writes a sealed first take, talks it through on Discord, and later adds a second take about what changed after the discussion.

## How a club week works

1. **Draw:** a random member becomes host and is handed a random genre. Whoever has hosted least goes first, last week's host sits out, and recent genres aren't repeated.
2. **Pick:** the host types a title and presses **Look it up**. Claude searches the web for matching films and fills in the year, director, runtime, a spoiler-free synopsis and the film's Letterboxd link. It also says whether each match fits the week's genre. The host sets the Discord meeting time.
3. **First take:** after watching, each member presses **I just watched it** and has 24 hours (or until the meeting starts) to turn in a sealed rating and review. Sealed takes live in each member's private storage, so nobody else can read them early, not even the host or the club owner.
4. **Meet on Discord:** the page links to your server and voice channel and gives copy-ready announcement and recap posts.
5. **First takes go live** when the meeting wraps.
6. **Second take:** 24 hours after the meeting, members rate the film again, tag what changed (for example "Caught things I missed"), say what they now see differently, and credit who opened their eyes. Each person's rating change is shown as a badge.

The page also has a diary of past films with club averages and genre counts, member profiles, and a Club setup page for the Discord links, meeting schedule, time windows and genre pool.

## Running it

`index.html` is a single self-contained page built to run as a **Claude artifact** on claude.ai. It uses these claude.ai page capabilities through `window.claude.use(...)`:

| Capability | Used for |
| --- | --- |
| `db` | Shared club data (members, weeks, first takes, second takes) and each member's private sealed drafts |
| `user` | Member names and who is the owner or an editor |
| `sample` (web search) | The film lookup when the host types a title |

Opened anywhere else, such as GitHub Pages or straight from disk, the page loads but shows a sign-in notice, because those capabilities only exist on claude.ai. To host it somewhere else, swap the `db`, `user` and `sample` calls for your own backend (for example Firebase or Supabase) and a film data API.

### Publishing your own copy as a Claude artifact

Publish `index.html` as an artifact and declare these capabilities:

```json
{
  "db": {
    "rules": [
      { "path": "members", "read": "view", "write": "owner" },
      { "path": "members/{self}", "read": "view", "write": "interact" },
      { "path": "club", "read": "view", "write": "admin" }
    ]
  },
  "user": { "scopes": ["profile"] },
  "sample": { "webSearch": true }
}
```

Share the artifact with your club as **Contributors** so they can join, draw hosts and write reviews.

## Data layout

| Path | What it holds |
| --- | --- |
| `club/settings` | Club name, Discord links, meeting day and time, time windows, genre pool |
| `members/<userId>` | Discord username and favourite film; each member writes only their own |
| `weeks/<monday-date>` | Host, genre, film details, meeting time, wrap status |
| `turnedin/<week>__<userId>` | When a member watched and whether they've turned in (no review content) |
| `data/users/<userId>/review-<week>` | That member's private, sealed first take |
| `reviews/<week>__<userId>` | Published first takes |
| `reflections/<week>__<userId>` | Second takes |

## Notes

- Poster art is generated in the page from the title and genre. The page can't load images from other sites.
- cinémaly links to Letterboxd film pages. It isn't affiliated with Letterboxd and doesn't scrape it.

## License

[MIT](LICENSE)
