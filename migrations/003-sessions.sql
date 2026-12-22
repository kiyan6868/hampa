CREATE TABLE sessions (
  id uuid PRIMARY KEY,
  data jsonb NOT NULL,
  owner_id uuid GENERATED ALWAYS AS ((data->>'owner')::uuid) STORED NOT NULL REFERENCES participants(id),
  free integer GENERATED ALWAYS AS ((data->>'free')::integer) STORED NOT NULL CHECK (free >= 0)
);
CREATE INDEX sessions_owner ON sessions(owner_id);

CREATE TABLE requests (
  id uuid PRIMARY KEY,
  data jsonb NOT NULL,
  player_id uuid GENERATED ALWAYS AS ((data->>'player')::uuid) STORED NOT NULL REFERENCES participants(id),
  session_id uuid GENERATED ALWAYS AS ((data->>'session')::uuid) STORED NOT NULL REFERENCES sessions(id)
);
CREATE INDEX requests_session ON requests(session_id);
CREATE UNIQUE INDEX requests_one_active ON requests(player_id,session_id)
  WHERE (data->>'status') IN ('waiting','confirmed','held');
