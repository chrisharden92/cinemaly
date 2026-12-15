// cinémaly film search: looks a title up on TMDB for the host's pick form.
// Deploy as a Supabase Edge Function named "film-search" and set the secret TMDB_TOKEN
// (your TMDB "API Read Access Token"). Only signed-in club members can call it.
import { createClient } from "npm:@supabase/supabase-js@2";

const TMDB = "https://api.themoviedb.org/3";
const cors = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};
const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { ...cors, "Content-Type": "application/json" } });

async function tmdb(path: string, token: string) {
  const r = await fetch(TMDB + path, { headers: { Authorization: `Bearer ${token}`, Accept: "application/json" } });
  if (!r.ok) throw new Error(`TMDB ${r.status}`);
  return r.json();
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: cors });
  if (req.method !== "POST") return json({ error: "Use POST." }, 405);

  const token = Deno.env.get("TMDB_TOKEN");
  if (!token) return json({ error: "Film search isn't set up yet: add the TMDB_TOKEN secret." }, 500);

  const auth = req.headers.get("Authorization") ?? "";
  const supa = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_ANON_KEY")!, {
    global: { headers: { Authorization: auth } },
  });
  const { data: member } = await supa.rpc("is_member");
  if (member !== true) return json({ error: "Join the club to search films." }, 403);

  let q = "";
  try { q = String((await req.json())?.q ?? "").trim(); } catch { /* empty body */ }
  if (q.length < 2 || q.length > 100) return json({ results: [] });

  // "Title 1999" narrows to that year.
  const m = q.match(/^(.*\S)\s+\(?((?:18|19|20)\d{2})\)?$/);
  const query = m ? m[1] : q;
  const year = m ? `&primary_release_year=${m[2]}` : "";

  try {
    const search = await tmdb(`/search/movie?query=${encodeURIComponent(query)}&include_adult=false&language=en-US&page=1${year}`, token);
    const top = (search.results ?? []).slice(0, 5);
    const results = await Promise.all(top.map(async (f: { id: number }) => {
      const d = await tmdb(`/movie/${f.id}?append_to_response=credits&language=en-US`, token);
      const directors = (d.credits?.crew ?? []).filter((c: { job: string }) => c.job === "Director").map((c: { name: string }) => c.name);
      return {
        tmdb_id: d.id,
        title: String(d.title ?? "").slice(0, 200),
        year: d.release_date ? Number(String(d.release_date).slice(0, 4)) : null,
        director: directors.slice(0, 2).join(" & ").slice(0, 120) || null,
        runtime: d.runtime || null,
        synopsis: String(d.overview ?? "").slice(0, 600) || null,
        poster_path: /^\/[A-Za-z0-9_.-]+$/.test(d.poster_path ?? "") ? d.poster_path : null,
        genres: (d.genres ?? []).map((g: { name: string }) => g.name).slice(0, 4),
        letterboxd_url: `https://letterboxd.com/tmdb/${d.id}/`,
      };
    }));
    return json({ results });
  } catch (e) {
    return json({ error: "TMDB didn't answer. Try again in a moment.", detail: String(e) }, 502);
  }
});
