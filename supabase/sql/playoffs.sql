-- Playoff special edition: picks games. Private tables in the `tribune` schema, reached only through the
-- `tribune-playoffs` edge function (RLS on, no policies, same as the rest of the schema).
create table if not exists tribune.po_players (
  season int not null, rid int not null,
  pin_hash text, fails int not null default 0, locked_until timestamptz,
  created_at timestamptz not null default now(), updated_at timestamptz not null default now(),
  primary key (season, rid));
-- One bracket per team: picks = {"2": rid, "3": rid, "4": rid, "5": rid} keyed by winners-bracket match number.
create table if not exists tribune.po_brackets (
  season int not null, rid int not null, picks jsonb not null default '{}', tiebreak int,
  updated_at timestamptz not null default now(), primary key (season, rid));
-- Matchup polls: one pick per game. bracket 'w' (title) or 'l' (consolation), m = Sleeper match number.
create table if not exists tribune.po_game_picks (
  season int not null, bracket text not null check (bracket in ('w','l')), m int not null, rid int not null,
  pick_rid int not null, updated_at timestamptz not null default now(), primary key (season, bracket, m, rid));
-- Survivor: one team per NFL week, never the same team twice.
create table if not exists tribune.po_survivor (
  season int not null, week int not null, rid int not null, pick_rid int not null,
  updated_at timestamptz not null default now(), primary key (season, week, rid));
-- Props. kind: top_scorer | low_scorer | over (yes/no, line) | blowout (game) | manual (editor grades).
create table if not exists tribune.po_props (
  id serial primary key, season int not null, week int not null, question text not null,
  kind text not null default 'manual', line numeric, options jsonb not null default '[]',
  answer text, points int not null default 1, sort int not null default 0, created_at timestamptz not null default now());
create table if not exists tribune.po_prop_picks (
  prop_id int not null references tribune.po_props(id) on delete cascade, rid int not null,
  choice text not null, updated_at timestamptz not null default now(), primary key (prop_id, rid));
alter table tribune.po_players enable row level security;
alter table tribune.po_brackets enable row level security;
alter table tribune.po_game_picks enable row level security;
alter table tribune.po_survivor enable row level security;
alter table tribune.po_props enable row level security;
alter table tribune.po_prop_picks enable row level security;
