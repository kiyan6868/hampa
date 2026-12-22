CREATE TABLE participants (
  id uuid PRIMARY KEY,
  telegram_id text NOT NULL UNIQUE,
  display_name text NOT NULL,
  level text,
  organizer boolean NOT NULL DEFAULT false
);

CREATE TABLE pilot_config (
  singleton boolean PRIMARY KEY DEFAULT true CHECK (singleton),
  sport text NOT NULL,
  area text NOT NULL,
  neighborhoods text[] NOT NULL CHECK (cardinality(neighborhoods) > 0),
  levels text[] NOT NULL CHECK (cardinality(levels) > 0)
);

CREATE TABLE cohort_members (
  participant_id uuid PRIMARY KEY REFERENCES participants(id),
  first_search_at timestamptz
);

CREATE VIEW report_cohort AS SELECT participant_id, first_search_at FROM cohort_members;
