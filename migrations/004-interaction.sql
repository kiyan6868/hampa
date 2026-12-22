CREATE TABLE drafts (id uuid PRIMARY KEY REFERENCES participants(id), data jsonb NOT NULL);
CREATE TABLE bot_controls (id uuid PRIMARY KEY, data jsonb NOT NULL);
CREATE TABLE searches (
  id uuid PRIMARY KEY, data jsonb NOT NULL,
  player_id uuid GENERATED ALWAYS AS ((data->>'player')::uuid) STORED NOT NULL REFERENCES participants(id)
);
CREATE INDEX searches_player ON searches(player_id);
CREATE TABLE pilot_events (
  event_key text PRIMARY KEY,
  participant_id uuid NOT NULL REFERENCES participants(id),
  session_id uuid REFERENCES sessions(id),
  search_id uuid REFERENCES searches(id),
  request_id uuid REFERENCES requests(id),
  kind text NOT NULL,
  at timestamptz NOT NULL,
  detail text
);
