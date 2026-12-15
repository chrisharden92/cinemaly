-- cinémaly database setup for Supabase.
-- Run once, in full, in your project's SQL editor (Dashboard > SQL Editor > New query).
-- It creates the tables, the server-side rules that keep first takes sealed,
-- the host draw, and the scheduled Discord posts.

create extension if not exists pg_net;
create extension if not exists pg_cron;

-------------------------------------------------------------------------------
-- Tables
-------------------------------------------------------------------------------

create table public.settings (
  id int primary key default 1 check (id = 1),
  club_name text not null default 'cinémaly' check (char_length(club_name) between 1 and 60),
  site_url text not null default '' check (site_url = '' or site_url ~ '^https://[^\s]+$'),
  discord_invite text not null default '' check (discord_invite = '' or discord_invite ~ '^https://[^\s]+$'),
  voice_link text not null default '' check (voice_link = '' or voice_link ~ '^https://[^\s]+$'),
  meet_day int not null default 4 check (meet_day between 0 and 6),          -- 0 = Monday ... 6 = Sunday
  meet_time text not null default '20:00' check (meet_time ~ '^([01]\d|2[0-3]):[0-5]\d$'),
  timezone text not null default 'UTC',
  meet_mins int not null default 120 check (meet_mins between 15 and 600),   -- meeting length; first takes publish after it
  first_hrs int not null default 24 check (first_hrs between 1 and 168),     -- hours to write a first take after watching
  reflect_hrs int not null default 24 check (reflect_hrs between 0 and 168), -- hours after the meeting until second takes open
  genres text[] not null default array[
    'Horror','Science fiction','Film noir','Western','Romantic comedy','Musical','Documentary','Animation',
    'Heist','Martial arts','Coming-of-age','Courtroom drama','War','Cult classic','Foreign language',
    'Silent era','Disaster','Sports','Whodunit','Neo-noir','Body horror','Space opera','Period drama',
    'Satire','Mockumentary','Psychological thriller','Road movie','Fantasy','Slasher','Directorial debut',
    'Best Picture winner','Made before 1970','Stop-motion','Spy thriller','Survival','Political thriller',
    'Dark comedy','Monster movie','Time travel','Bollywood'
  ] check (cardinality(genres) between 1 and 80)
);
insert into public.settings default values;

-- Admin-only values: the invite code and the Discord webhook.
create table public.club_secrets (
  id int primary key default 1 check (id = 1),
  invite_code text not null default substr(md5(random()::text || clock_timestamp()::text), 1, 12),
  discord_webhook text not null default '' check (
    discord_webhook = '' or discord_webhook ~ '^https://(discord\.com|discordapp\.com|ptb\.discord\.com|canary\.discord\.com)/api/webhooks/[0-9]+/[A-Za-z0-9_-]+$')
);
insert into public.club_secrets default values;

create table public.profiles (
  id uuid primary key references auth.users on delete cascade,
  name text not null default 'Member',
  avatar_url text not null default '',
  discord_username text not null default '',
  fav_film text not null default '' check (char_length(fav_film) <= 80),
  member boolean not null default false,
  role text not null default 'member' check (role in ('member', 'admin')),
  joined_at timestamptz
);

create table public.weeks (
  id date primary key check (extract(isodow from id) = 1),   -- the Monday the club week starts
  host_id uuid references public.profiles on delete set null,
  genre text not null,
  drawn_at timestamptz not null default now(),
  meeting_at timestamptz not null,
  tmdb_id int,
  title text check (char_length(title) between 1 and 200),
  year int check (year between 1870 and 2100),
  director text check (char_length(director) <= 120),
  runtime int check (runtime between 1 and 1000),
  synopsis text check (char_length(synopsis) <= 600),
  poster_path text check (poster_path ~ '^/[A-Za-z0-9_.-]+$'),
  letterboxd_url text not null default '' check (letterboxd_url = '' or letterboxd_url ~ '^https://(www\.)?letterboxd\.com/[^\s]+$'),
  note text check (char_length(note) <= 600),
  discord_event text not null default '' check (discord_event = '' or discord_event ~ '^https://[^\s]+$'),
  picked_at timestamptz,
  wrapped_at timestamptz
);

create table public.first_takes (
  week_id date not null references public.weeks on delete cascade,
  user_id uuid not null default auth.uid() references public.profiles on delete cascade,
  watched_at timestamptz not null default now(),
  rating smallint not null default 0 check (rating between 0 and 10),        -- half stars: 1 = ½ ... 10 = 5
  liked boolean not null default false,
  rewatch boolean not null default false,
  spoiler boolean not null default false,
  body text not null default '' check (char_length(body) <= 6000),
  sealed boolean not null default false,
  sealed_at timestamptz,
  updated_at timestamptz not null default now(),
  primary key (week_id, user_id)
);

create table public.second_takes (
  week_id date not null references public.weeks on delete cascade,
  user_id uuid not null default auth.uid() references public.profiles on delete cascade,
  rating smallint not null default 0 check (rating between 0 and 10),
  body text not null default '' check (char_length(body) <= 6000),
  spoiler boolean not null default false,
  tags text[] not null default '{}' check (cardinality(tags) <= 8),
  thanks uuid[] not null default '{}' check (cardinality(thanks) <= 10),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  primary key (week_id, user_id)
);

-- Discord posts waiting to go out, and which timed posts were already made.
create table public.notify_queue (
  id bigint generated always as identity primary key,
  content text not null,
  created_at timestamptz not null default now(),
  sent_at timestamptz
);
create table public.notify_log (
  week_id date not null references public.weeks on delete cascade,
  kind text not null,
  primary key (week_id, kind)
);

-------------------------------------------------------------------------------
-- Helpers
-------------------------------------------------------------------------------

create function public.is_member() returns boolean
language sql stable security definer set search_path = public as $$
  select exists (select 1 from profiles where id = auth.uid() and member)
$$;

create function public.is_admin() returns boolean
language sql stable security definer set search_path = public as $$
  select exists (select 1 from profiles where id = auth.uid() and member and role = 'admin')
$$;

create function public.club_has_members() returns boolean
language sql stable security definer set search_path = public as $$
  select exists (select 1 from profiles where member)
$$;

-- When a week's first takes go public: the earlier of "host wrapped the meeting" and "meeting end".
create function public.reveal_at(w public.weeks) returns timestamptz
language sql stable security definer set search_path = public as $$
  select least(coalesce(w.wrapped_at, 'infinity'::timestamptz),
               w.meeting_at + make_interval(mins => (select meet_mins from settings where id = 1)))
$$;

create function public.is_revealed(w public.weeks) returns boolean
language sql stable security definer set search_path = public as $$
  select now() >= public.reveal_at(w)
$$;

create function public.reflect_at(w public.weeks) returns timestamptz
language sql stable security definer set search_path = public as $$
  select public.reveal_at(w) + make_interval(hours => (select reflect_hrs from settings where id = 1))
$$;

-- A member's first-take deadline: their window after watching, closing early if the meeting starts or wraps.
create function public.first_deadline(w public.weeks, watched timestamptz) returns timestamptz
language sql stable security definer set search_path = public as $$
  select least(watched + make_interval(hours => (select first_hrs from settings where id = 1)),
               w.meeting_at,
               coalesce(w.wrapped_at, 'infinity'::timestamptz))
$$;

create function public.week_revealed(p_week date) returns boolean
language sql stable security definer set search_path = public as $$
  select coalesce((select public.is_revealed(w) from weeks w where w.id = p_week), false)
$$;

-------------------------------------------------------------------------------
-- Profiles: created on first Discord sign-in, kept in step with Discord
-------------------------------------------------------------------------------

create function public.handle_auth_user() returns trigger
language plpgsql security definer set search_path = public as $$
declare
  m jsonb := coalesce(new.raw_user_meta_data, '{}'::jsonb);
  v_name text := left(coalesce(nullif(m -> 'custom_claims' ->> 'global_name', ''), nullif(m ->> 'full_name', ''),
                               nullif(m ->> 'name', ''), 'Member'), 60);
  v_avatar text := coalesce(m ->> 'avatar_url', '');
  v_user text := left(regexp_replace(coalesce(nullif(m ->> 'full_name', ''), m ->> 'name', ''), '#0$', ''), 40);
begin
  if v_avatar !~ '^https://cdn\.discordapp\.com/[^\s]+$' then v_avatar := ''; end if;
  insert into profiles (id, name, avatar_url, discord_username)
  values (new.id, v_name, v_avatar, v_user)
  on conflict (id) do update
    set name = excluded.name, avatar_url = excluded.avatar_url, discord_username = excluded.discord_username;
  return new;
end $$;

create trigger on_auth_user
  after insert or update of raw_user_meta_data on auth.users
  for each row execute function public.handle_auth_user();

-------------------------------------------------------------------------------
-- Joining and admin actions
-------------------------------------------------------------------------------

-- The first person to join starts the club and becomes its admin; everyone after needs the invite code.
create function public.join_club(p_code text, p_timezone text default null) returns void
language plpgsql security definer set search_path = public as $$
declare v_first boolean;
begin
  if auth.uid() is null then raise exception 'Sign in first.'; end if;
  perform pg_advisory_xact_lock(hashtext('cinemaly-join'));
  v_first := not exists (select 1 from profiles where member);
  if not v_first and coalesce(p_code, '') <> (select invite_code from club_secrets where id = 1) then
    raise exception 'That invite link isn''t valid any more. Ask the club for a new one.';
  end if;
  update profiles
     set member = true, joined_at = coalesce(joined_at, now()),
         role = case when v_first then 'admin' else role end
   where id = auth.uid();
  if v_first and p_timezone is not null and exists (select 1 from pg_timezone_names where name = p_timezone) then
    update settings set timezone = p_timezone where id = 1;
  end if;
end $$;

create function public.admin_set_member(p_user uuid, p_member boolean, p_role text default null) returns void
language plpgsql security definer set search_path = public as $$
begin
  if not is_admin() then raise exception 'Only club admins can do that.'; end if;
  if p_user = auth.uid() then raise exception 'You can''t change your own membership here.'; end if;
  if p_role is not null and p_role not in ('member', 'admin') then raise exception 'Unknown role.'; end if;
  update profiles set member = p_member, role = coalesce(p_role, role) where id = p_user;
end $$;

create function public.admin_new_invite() returns text
language plpgsql security definer set search_path = public as $$
declare v text := substr(md5(random()::text || clock_timestamp()::text), 1, 12);
begin
  if not is_admin() then raise exception 'Only club admins can do that.'; end if;
  update club_secrets set invite_code = v where id = 1;
  return v;
end $$;

-------------------------------------------------------------------------------
-- The host and genre draw (runs on the server so it is fair and happens once)
-------------------------------------------------------------------------------

create function public.draw_host(p_week date, p_redraw boolean default false) returns public.weeks
language plpgsql security definer set search_path = public as $$
declare
  s settings;
  w weeks;
  v_today date;
  v_last uuid;
  v_recent text[];
  v_host uuid;
  v_genre text;
  v_meet timestamptz;
begin
  if not is_member() then raise exception 'Join the club first.'; end if;
  select * into s from settings where id = 1;
  v_today := (now() at time zone s.timezone)::date;
  if extract(isodow from p_week) <> 1 or p_week < v_today - 13 or p_week > v_today + 7 then
    raise exception 'You can only draw this week or next week.';
  end if;
  perform pg_advisory_xact_lock(hashtext('cinemaly-draw-' || p_week));

  select * into w from weeks where id = p_week;
  if found then
    if not p_redraw then raise exception 'This week was already drawn.'; end if;
    if w.title is not null then raise exception 'The film is already picked.'; end if;
    if w.host_id is distinct from auth.uid() and not is_admin() then
      raise exception 'Only this week''s host or an admin can redraw.';
    end if;
  elsif p_redraw then
    raise exception 'There''s nothing to redraw yet.';
  end if;

  select host_id into v_last from weeks where id < p_week order by id desc limit 1;

  -- Members who have hosted least go first; last week's host (and, on a redraw, this week's) sit out when possible.
  select p.id into v_host
    from profiles p
   where p.member
   order by (p.id = v_last or (p_redraw and p.id = w.host_id)) is true,
            (select count(*) from weeks x where x.host_id = p.id and x.id <> p_week),
            random()
   limit 1;
  if v_host is null then raise exception 'Nobody is in the club yet.'; end if;

  select coalesce(array_agg(r.genre), '{}') into v_recent
    from (select genre from weeks where id <> p_week order by id desc limit 4) r;
  if p_redraw then v_recent := v_recent || w.genre; end if;
  select g into v_genre from unnest(s.genres) g order by (g = any (v_recent)), random() limit 1;

  v_meet := ((p_week + s.meet_day)::timestamp + s.meet_time::time) at time zone s.timezone;

  insert into weeks (id, host_id, genre, meeting_at, drawn_at)
  values (p_week, v_host, v_genre, v_meet, now())
  on conflict (id) do update
    set host_id = excluded.host_id, genre = excluded.genre, meeting_at = excluded.meeting_at, drawn_at = now()
  returning * into w;

  perform enqueue(format('**%s** is hosting the week of %s. This week''s genre: **%s**.',
                         (select name from profiles where id = v_host), to_char(p_week, 'FMMonth FMDD'), v_genre));
  return w;
end $$;

-------------------------------------------------------------------------------
-- Guards that keep the timing rules on the server
-------------------------------------------------------------------------------

create function public.weeks_guard() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if auth.uid() is null then return new; end if;   -- server jobs
  if new.wrapped_at is distinct from old.wrapped_at then
    new.wrapped_at := case when old.wrapped_at is not null then old.wrapped_at
                           when new.wrapped_at is null then null else now() end;
  end if;
  if new.title is not null and old.title is null then new.picked_at := now(); end if;
  if new.meeting_at is distinct from old.meeting_at and public.is_revealed(old) then
    raise exception 'The meeting already happened; its time can''t change now.';
  end if;
  return new;
end $$;
create trigger weeks_guard before update on public.weeks
  for each row execute function public.weeks_guard();

create function public.weeks_after_pick() returns trigger
language plpgsql security definer set search_path = public as $$
declare v_site text := (select site_url from settings where id = 1);
begin
  if new.title is not null and old.title is null then
    perform enqueue(format(E'This week''s film: **%s**%s%s, picked by %s for %s.\nWe meet <t:%s:F> (<t:%s:R>).\nAfter you watch, press "I just watched it" on %s: you get %s hours to turn in a sealed first take.',
      new.title,
      case when new.year is not null then ' (' || new.year || ')' else '' end,
      case when new.director is not null then ', directed by ' || new.director else '' end,
      coalesce((select name from profiles where id = new.host_id), 'the host'), new.genre,
      extract(epoch from new.meeting_at)::bigint, extract(epoch from new.meeting_at)::bigint,
      coalesce(nullif(v_site, ''), 'the club site'), (select first_hrs from settings where id = 1)));
  end if;
  return new;
end $$;
create trigger weeks_after_pick after update on public.weeks
  for each row execute function public.weeks_after_pick();

create function public.first_takes_guard() returns trigger
language plpgsql security definer set search_path = public as $$
declare w weeks;
begin
  if auth.uid() is null then return new; end if;
  select * into w from weeks where id = new.week_id;
  if tg_op = 'INSERT' then
    new.user_id := auth.uid();
    new.watched_at := now();
    new.sealed := false;
    if w.title is null then raise exception 'The film hasn''t been picked yet.'; end if;
    if now() >= w.meeting_at or public.is_revealed(w) then
      raise exception 'First takes closed when the meeting started.';
    end if;
  else
    if old.user_id <> auth.uid() then raise exception 'That isn''t your take.'; end if;
    new.week_id := old.week_id; new.user_id := old.user_id; new.watched_at := old.watched_at;
    if now() >= public.first_deadline(w, old.watched_at) or public.is_revealed(w) then
      raise exception 'Your first-take window has closed.';
    end if;
    if new.sealed and not old.sealed then new.sealed_at := now(); end if;
  end if;
  new.updated_at := now();
  return new;
end $$;
create trigger first_takes_guard before insert or update on public.first_takes
  for each row execute function public.first_takes_guard();

create function public.second_takes_guard() returns trigger
language plpgsql security definer set search_path = public as $$
declare w weeks;
begin
  if auth.uid() is null then return new; end if;
  select * into w from weeks where id = new.week_id;
  if tg_op = 'INSERT' then
    new.user_id := auth.uid();
    new.created_at := now();
  else
    if old.user_id <> auth.uid() then raise exception 'That isn''t your take.'; end if;
    new.week_id := old.week_id; new.user_id := old.user_id; new.created_at := old.created_at;
  end if;
  if w.id is null or now() < public.reflect_at(w) then raise exception 'Second takes aren''t open yet.'; end if;
  if exists (select 1 from unnest(new.tags) t where char_length(t) > 40) then raise exception 'Tag too long.'; end if;
  new.thanks := array(select distinct t from unnest(new.thanks) t
                       where t <> new.user_id and exists (select 1 from profiles p where p.id = t and p.member));
  new.updated_at := now();
  return new;
end $$;
create trigger second_takes_guard before insert or update on public.second_takes
  for each row execute function public.second_takes_guard();

-- Who has watched or turned in this week, without revealing anything they wrote.
create function public.week_progress(p_week date)
returns table (user_id uuid, watched_at timestamptz, sealed boolean, has_draft boolean)
language sql stable security definer set search_path = public as $$
  select f.user_id, f.watched_at, f.sealed, (f.rating > 0 or f.body <> '')
    from first_takes f
   where f.week_id = p_week and public.is_member()
$$;

-------------------------------------------------------------------------------
-- Row level security
-------------------------------------------------------------------------------

alter table public.settings enable row level security;
alter table public.club_secrets enable row level security;
alter table public.profiles enable row level security;
alter table public.weeks enable row level security;
alter table public.first_takes enable row level security;
alter table public.second_takes enable row level security;
alter table public.notify_queue enable row level security;
alter table public.notify_log enable row level security;

create policy "signed-in read settings" on public.settings for select to authenticated using (true);
create policy "admins edit settings" on public.settings for update to authenticated using (is_admin()) with check (is_admin());

create policy "admins read secrets" on public.club_secrets for select to authenticated using (is_admin());
create policy "admins edit secrets" on public.club_secrets for update to authenticated using (is_admin()) with check (is_admin());

create policy "members read profiles" on public.profiles for select to authenticated using (is_member() or id = auth.uid());
create policy "edit own profile" on public.profiles for update to authenticated using (id = auth.uid()) with check (id = auth.uid());

create policy "members read weeks" on public.weeks for select to authenticated using (is_member());
create policy "host or admin edit week" on public.weeks for update to authenticated
  using (is_member() and (host_id = auth.uid() or is_admin()))
  with check (is_member() and (host_id = auth.uid() or is_admin()));

-- Your own first take is always yours to read. Everyone else's stays sealed until the meeting wraps.
create policy "read first takes" on public.first_takes for select to authenticated using (
  user_id = auth.uid()
  or (is_member() and week_revealed(week_id) and (rating > 0 or body <> '')));
create policy "write own first take" on public.first_takes for insert to authenticated with check (is_member() and user_id = auth.uid());
create policy "edit own first take" on public.first_takes for update to authenticated using (user_id = auth.uid()) with check (user_id = auth.uid());

create policy "members read second takes" on public.second_takes for select to authenticated using (is_member());
create policy "write own second take" on public.second_takes for insert to authenticated with check (is_member() and user_id = auth.uid());
create policy "edit own second take" on public.second_takes for update to authenticated using (user_id = auth.uid()) with check (user_id = auth.uid());

-- notify_queue and notify_log have no policies: only server jobs touch them.

-------------------------------------------------------------------------------
-- Privileges: only the columns the site needs to change
-------------------------------------------------------------------------------

revoke all on all tables in schema public from anon, authenticated;
grant select on public.settings, public.profiles, public.weeks, public.first_takes, public.second_takes to authenticated;
grant update (club_name, site_url, discord_invite, voice_link, meet_day, meet_time, timezone, meet_mins, first_hrs, reflect_hrs, genres)
  on public.settings to authenticated;
grant select on public.club_secrets to authenticated;
grant update (invite_code, discord_webhook) on public.club_secrets to authenticated;
grant update (fav_film) on public.profiles to authenticated;
grant update (tmdb_id, title, year, director, runtime, synopsis, poster_path, letterboxd_url, note, meeting_at, discord_event, wrapped_at)
  on public.weeks to authenticated;
grant insert (week_id) on public.first_takes to authenticated;
grant update (rating, liked, rewatch, spoiler, body, sealed) on public.first_takes to authenticated;
grant insert (week_id, rating, body, spoiler, tags, thanks), update (rating, body, spoiler, tags, thanks)
  on public.second_takes to authenticated;

revoke execute on all functions in schema public from public, anon, authenticated;
grant execute on function public.is_member(), public.is_admin(), public.club_has_members(),
  public.join_club(text, text), public.admin_set_member(uuid, boolean, text), public.admin_new_invite(),
  public.draw_host(date, boolean), public.week_progress(date), public.week_revealed(date),
  public.reveal_at(public.weeks), public.is_revealed(public.weeks), public.reflect_at(public.weeks),
  public.first_deadline(public.weeks, timestamptz)
  to authenticated;

-------------------------------------------------------------------------------
-- Discord posts
-------------------------------------------------------------------------------

create function public.enqueue(p_content text) returns void
language sql security definer set search_path = public as $$
  insert into notify_queue (content) values (left(p_content, 1900))
$$;

create function public.enqueue_once(p_week date, p_kind text, p_content text) returns void
language plpgsql security definer set search_path = public as $$
begin
  insert into notify_log (week_id, kind) values (p_week, p_kind) on conflict do nothing;
  if found then perform enqueue(p_content); end if;
end $$;

-- Runs every minute: queues timed posts, then sends what's waiting to the Discord webhook.
create function public.run_notifications() returns void
language plpgsql security definer set search_path = public as $$
declare
  s settings;
  v_hook text;
  v_site text;
  w weeks;
  q record;
  v_avg numeric;
  v_n int;
begin
  select * into s from settings where id = 1;
  select discord_webhook into v_hook from club_secrets where id = 1;
  v_site := coalesce(nullif(s.site_url, ''), 'the club site');

  for w in select * from weeks where title is not null and id >= current_date - 21 loop
    if now() >= w.meeting_at - interval '1 hour' and now() < w.meeting_at then
      perform enqueue_once(w.id, 'reminder', format(E'**%s** meeting starts <t:%s:R>.%s\nLast chance to turn in your sealed first take on %s.',
        w.title, extract(epoch from w.meeting_at)::bigint,
        case when s.voice_link <> '' then ' Join the voice chat: ' || s.voice_link else '' end, v_site));
    end if;
    if public.is_revealed(w) then
      select avg(rating) / 2.0, count(*) into v_avg, v_n
        from first_takes where week_id = w.id and (rating > 0 or body <> '') and rating > 0;
      perform enqueue_once(w.id, 'revealed', format(E'First takes are live for **%s**%s. Read them on %s.',
        w.title,
        case when v_n > 0 then format(': club average %s/5 from %s member%s', to_char(v_avg, 'FM0.0'), v_n, case when v_n = 1 then '' else 's' end) else '' end,
        v_site));
    end if;
    if now() >= public.reflect_at(w) then
      perform enqueue_once(w.id, 'reflect', format(E'Second takes are open for **%s**. What changed after the discussion? Add yours on %s.', w.title, v_site));
    end if;
  end loop;

  -- Posts older than 6 hours are dropped rather than sent late (for example when the webhook is added later).
  update notify_queue set sent_at = now() where sent_at is null and created_at < now() - interval '6 hours';

  if v_hook <> '' then
    for q in select * from notify_queue where sent_at is null order by id limit 5 loop
      perform net.http_post(
        url := v_hook,
        body := jsonb_build_object('content', q.content, 'allowed_mentions', jsonb_build_object('parse', '[]'::jsonb)),
        headers := '{"Content-Type": "application/json"}'::jsonb);
      update notify_queue set sent_at = now() where id = q.id;
    end loop;
  end if;
end $$;
revoke execute on function public.enqueue(text), public.enqueue_once(date, text, text), public.run_notifications()
  from public, anon, authenticated;

select cron.schedule('cinemaly-notify', '* * * * *', 'select public.run_notifications()');

-------------------------------------------------------------------------------
-- Live updates for the site
-------------------------------------------------------------------------------

alter publication supabase_realtime add table public.settings, public.profiles, public.weeks, public.first_takes, public.second_takes;
