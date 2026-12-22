CREATE TABLE domain_guard (id integer PRIMARY KEY CHECK (id=1));
INSERT INTO domain_guard VALUES (1);

CREATE TABLE processed_actions (
  action_key text PRIMARY KEY,
  result jsonb NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE notifications (
  dedupe_key text PRIMARY KEY,
  recipient uuid NOT NULL REFERENCES participants(id),
  kind text NOT NULL,
  payload jsonb NOT NULL,
  due_at timestamptz NOT NULL,
  status text NOT NULL DEFAULT 'pending'
    CHECK (status IN ('pending','sending','sent','unknown','skipped','failed')),
  attempts integer NOT NULL DEFAULT 0
);
CREATE INDEX notifications_due ON notifications(due_at) WHERE status='pending';
