-- ClientSphere tables. Every business row carries org_id, and foreign keys use
-- (org_id, id) pairs, so the database itself refuses links between two companies' data.
CREATE TABLE orgs (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  slug text NOT NULL UNIQUE,
  name text NOT NULL
);
CREATE TABLE teams (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id uuid NOT NULL REFERENCES orgs,
  name text NOT NULL,
  UNIQUE (org_id, name), UNIQUE (org_id, id)
);
CREATE TABLE users (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id uuid NOT NULL REFERENCES orgs,
  team_id uuid,
  name text NOT NULL,
  email text NOT NULL UNIQUE CHECK (email = lower(email)),
  password_hash text NOT NULL,
  role text NOT NULL CHECK (role IN ('rep','manager','marketing','support','admin')),
  active boolean NOT NULL DEFAULT true,
  UNIQUE (org_id, id),
  FOREIGN KEY (org_id, team_id) REFERENCES teams (org_id, id)
);
CREATE TABLE refresh_tokens (
  token_hash text PRIMARY KEY,
  user_id uuid NOT NULL REFERENCES users,
  family uuid NOT NULL,
  expires_at timestamptz NOT NULL,
  revoked_at timestamptz
);
CREATE INDEX ON refresh_tokens (family);

CREATE TABLE companies (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id uuid NOT NULL REFERENCES orgs,
  owner_id uuid,
  name text NOT NULL,
  domain text,
  industry text,
  city text,
  custom jsonb NOT NULL DEFAULT '{}',
  version int NOT NULL DEFAULT 1,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  deleted_at timestamptz,
  UNIQUE (org_id, id),
  FOREIGN KEY (org_id, owner_id) REFERENCES users (org_id, id)
);
CREATE UNIQUE INDEX companies_dedupe ON companies (org_id, lower(name)) WHERE deleted_at IS NULL;

CREATE TABLE contacts (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id uuid NOT NULL REFERENCES orgs,
  owner_id uuid,
  name text NOT NULL,
  email text,
  phone text,
  consent boolean NOT NULL DEFAULT false,
  custom jsonb NOT NULL DEFAULT '{}',
  version int NOT NULL DEFAULT 1,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  deleted_at timestamptz,
  UNIQUE (org_id, id),
  FOREIGN KEY (org_id, owner_id) REFERENCES users (org_id, id)
);
CREATE UNIQUE INDEX contacts_dedupe ON contacts (org_id, lower(email)) WHERE deleted_at IS NULL AND email IS NOT NULL;
CREATE INDEX contacts_phone ON contacts (org_id, phone);

-- Many-to-many: one person can work with many companies and the reverse.
CREATE TABLE contact_companies (
  org_id uuid NOT NULL,
  contact_id uuid NOT NULL,
  company_id uuid NOT NULL,
  title text,
  PRIMARY KEY (contact_id, company_id),
  FOREIGN KEY (org_id, contact_id) REFERENCES contacts (org_id, id),
  FOREIGN KEY (org_id, company_id) REFERENCES companies (org_id, id)
);
CREATE INDEX ON contact_companies (company_id);

CREATE TABLE pipelines (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id uuid NOT NULL REFERENCES orgs,
  name text NOT NULL,
  UNIQUE (org_id, name), UNIQUE (org_id, id)
);
CREATE TABLE stages (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id uuid NOT NULL,
  pipeline_id uuid NOT NULL,
  name text NOT NULL,
  position int NOT NULL,
  probability int NOT NULL CHECK (probability BETWEEN 0 AND 100),
  kind text NOT NULL DEFAULT 'open' CHECK (kind IN ('open','won','lost')),
  UNIQUE (pipeline_id, position), UNIQUE (org_id, pipeline_id, id),
  FOREIGN KEY (org_id, pipeline_id) REFERENCES pipelines (org_id, id)
);

CREATE TABLE opportunities (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id uuid NOT NULL REFERENCES orgs,
  owner_id uuid NOT NULL,
  company_id uuid,
  contact_id uuid,
  pipeline_id uuid NOT NULL,
  stage_id uuid NOT NULL,
  name text NOT NULL,
  amount numeric(14,2) NOT NULL CHECK (amount >= 0),
  close_date date NOT NULL,
  lost_reason text,
  closed_at timestamptz,
  custom jsonb NOT NULL DEFAULT '{}',
  version int NOT NULL DEFAULT 1,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  deleted_at timestamptz,
  UNIQUE (org_id, id),
  FOREIGN KEY (org_id, owner_id) REFERENCES users (org_id, id),
  FOREIGN KEY (org_id, company_id) REFERENCES companies (org_id, id),
  FOREIGN KEY (org_id, contact_id) REFERENCES contacts (org_id, id),
  FOREIGN KEY (org_id, pipeline_id, stage_id) REFERENCES stages (org_id, pipeline_id, id)
);
CREATE INDEX opportunities_board ON opportunities (org_id, stage_id) WHERE deleted_at IS NULL;
CREATE INDEX opportunities_owner ON opportunities (org_id, owner_id);
CREATE TABLE opportunity_team (
  org_id uuid NOT NULL,
  opportunity_id uuid NOT NULL,
  user_id uuid NOT NULL,
  PRIMARY KEY (opportunity_id, user_id),
  FOREIGN KEY (org_id, opportunity_id) REFERENCES opportunities (org_id, id),
  FOREIGN KEY (org_id, user_id) REFERENCES users (org_id, id)
);
CREATE TABLE stage_history (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  org_id uuid NOT NULL,
  opportunity_id uuid NOT NULL,
  from_stage uuid REFERENCES stages,
  to_stage uuid NOT NULL REFERENCES stages,
  user_id uuid,
  at timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (org_id, opportunity_id) REFERENCES opportunities (org_id, id)
);
CREATE INDEX ON stage_history (opportunity_id);

CREATE TABLE leads (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id uuid NOT NULL REFERENCES orgs,
  owner_id uuid,
  name text NOT NULL,
  email text NOT NULL,
  phone text,
  company text,
  job_title text,
  source text NOT NULL DEFAULT 'other',
  status text NOT NULL DEFAULT 'new' CHECK (status IN ('new','contacted','qualified','unqualified','converted')),
  score int NOT NULL DEFAULT 0 CHECK (score BETWEEN 0 AND 100),
  score_factors jsonb NOT NULL DEFAULT '[]',
  consent boolean NOT NULL DEFAULT false,
  converted_opportunity_id uuid,
  custom jsonb NOT NULL DEFAULT '{}',
  version int NOT NULL DEFAULT 1,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  deleted_at timestamptz,
  UNIQUE (org_id, id),
  FOREIGN KEY (org_id, owner_id) REFERENCES users (org_id, id),
  FOREIGN KEY (org_id, converted_opportunity_id) REFERENCES opportunities (org_id, id)
);
CREATE UNIQUE INDEX leads_dedupe ON leads (org_id, lower(email)) WHERE deleted_at IS NULL;
CREATE INDEX leads_list ON leads (org_id, score DESC, created_at DESC) WHERE deleted_at IS NULL;

-- Read-only sharing of one lead or deal with one more person.
CREATE TABLE record_shares (
  org_id uuid NOT NULL,
  record_type text NOT NULL CHECK (record_type IN ('lead','opportunity')),
  record_id uuid NOT NULL,
  user_id uuid NOT NULL,
  PRIMARY KEY (record_type, record_id, user_id),
  FOREIGN KEY (org_id, user_id) REFERENCES users (org_id, id)
);

CREATE TABLE activities (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id uuid NOT NULL REFERENCES orgs,
  owner_id uuid,
  type text NOT NULL CHECK (type IN ('task','call','email','meeting','note')),
  subject text NOT NULL,
  body text NOT NULL DEFAULT '',
  due_at timestamptz,
  done_at timestamptz,
  lead_id uuid, contact_id uuid, company_id uuid, opportunity_id uuid,
  created_by text NOT NULL DEFAULT 'user',
  dedupe_key text,
  created_at timestamptz NOT NULL DEFAULT now(),
  CHECK (num_nonnulls(lead_id, contact_id, company_id, opportunity_id) >= 1),
  UNIQUE (org_id, dedupe_key),
  FOREIGN KEY (org_id, owner_id) REFERENCES users (org_id, id),
  FOREIGN KEY (org_id, lead_id) REFERENCES leads (org_id, id),
  FOREIGN KEY (org_id, contact_id) REFERENCES contacts (org_id, id),
  FOREIGN KEY (org_id, company_id) REFERENCES companies (org_id, id),
  FOREIGN KEY (org_id, opportunity_id) REFERENCES opportunities (org_id, id)
);
CREATE INDEX ON activities (lead_id);
CREATE INDEX ON activities (contact_id);
CREATE INDEX ON activities (company_id);
CREATE INDEX ON activities (opportunity_id);
CREATE INDEX activities_todo ON activities (org_id, owner_id, due_at) WHERE type = 'task' AND done_at IS NULL;

CREATE TABLE imports (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id uuid NOT NULL REFERENCES orgs,
  user_id uuid NOT NULL REFERENCES users,
  filename text NOT NULL,
  file_hash text NOT NULL,
  status text NOT NULL DEFAULT 'preview' CHECK (status IN ('preview','committed')),
  rows jsonb NOT NULL,
  summary jsonb NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (org_id, file_hash)
);

CREATE TABLE automation_rules (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id uuid NOT NULL REFERENCES orgs,
  name text NOT NULL,
  trigger text NOT NULL CHECK (trigger IN ('lead.created','lead.updated','opportunity.stage_changed','opportunity.won')),
  conditions jsonb NOT NULL DEFAULT '[]',
  action jsonb NOT NULL,
  delay_minutes int NOT NULL DEFAULT 0 CHECK (delay_minutes BETWEEN 0 AND 43200),
  enabled boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (org_id, id)
);
-- The job queue. A job is written in the same transaction as the change that caused it.
CREATE TABLE automation_runs (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id uuid NOT NULL,
  rule_id uuid NOT NULL,
  record_type text NOT NULL,
  record_id uuid NOT NULL,
  event_key text NOT NULL,
  depth int NOT NULL DEFAULT 0,
  status text NOT NULL DEFAULT 'queued' CHECK (status IN ('queued','done','skipped','failed')),
  attempts int NOT NULL DEFAULT 0,
  run_at timestamptz NOT NULL DEFAULT now(),
  result text,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (rule_id, event_key),
  FOREIGN KEY (org_id, rule_id) REFERENCES automation_rules (org_id, id)
);
CREATE INDEX automation_due ON automation_runs (run_at) WHERE status = 'queued';

CREATE TABLE sandbox_emails (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id uuid NOT NULL REFERENCES orgs,
  to_email text NOT NULL,
  subject text NOT NULL,
  body text NOT NULL,
  dedupe_key text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (org_id, dedupe_key)
);
CREATE TABLE webhook_events (
  org_id uuid NOT NULL REFERENCES orgs,
  source text NOT NULL,
  event_id text NOT NULL,
  result text NOT NULL,
  received_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (org_id, source, event_id)
);

CREATE TABLE ai_requests (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id uuid NOT NULL,
  user_id uuid NOT NULL REFERENCES users,
  request_id text NOT NULL,
  kind text NOT NULL,
  provider text, prompt_version text,
  latency_ms int, tokens int,
  outcome text NOT NULL,
  feedback text CHECK (feedback IN ('good','bad')),
  correction text,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE agent_runs (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id uuid NOT NULL,
  user_id uuid NOT NULL REFERENCES users,
  record_type text NOT NULL CHECK (record_type IN ('lead','opportunity')),
  record_id uuid NOT NULL,
  state text NOT NULL CHECK (state IN ('waiting_approval','completed','rejected')),
  plan jsonb NOT NULL,
  decided_by uuid REFERENCES users,
  created_at timestamptz NOT NULL DEFAULT now(),
  decided_at timestamptz
);

CREATE TABLE audit_log (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  org_id uuid NOT NULL REFERENCES orgs,
  user_id uuid,
  action text NOT NULL,
  record_type text,
  record_id uuid,
  detail jsonb NOT NULL DEFAULT '{}',
  request_id text,
  at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX ON audit_log (org_id, id DESC);
CREATE FUNCTION audit_is_append_only() RETURNS trigger LANGUAGE plpgsql AS
$$ BEGIN RAISE EXCEPTION 'audit_log cannot be changed'; END $$;
CREATE TRIGGER audit_guard BEFORE UPDATE OR DELETE ON audit_log
FOR EACH ROW EXECUTE FUNCTION audit_is_append_only();
