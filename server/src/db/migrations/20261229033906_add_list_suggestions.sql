-- migrate:up
create table if not exists list_suggestions (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references users(id) on delete cascade,
  slot smallint not null,
  kind text not null check (kind in ('new', 'extend')),
  name text,
  target_list_id uuid references lists(id) on delete cascade,
  channel_ids text[] not null,
  status text not null default 'pending' check (status in ('pending', 'hidden', 'accepted')),
  created_at timestamptz not null default now(),
  constraint list_suggestions_kind_fields_check check (
    (kind = 'new' and name is not null and target_list_id is null)
    or (kind = 'extend' and target_list_id is not null)
  )
);

create index if not exists list_suggestions_user_id_idx on list_suggestions (user_id);

create table if not exists ai_usage_log (
  id bigint generated always as identity primary key,
  user_id uuid not null references users(id) on delete cascade,
  action text not null,
  status text not null check (status in ('ok', 'failed')),
  model text not null,
  input_tokens integer,
  output_tokens integer,
  called_at timestamptz not null default now()
);

create index if not exists ai_usage_log_user_id_called_at_idx on ai_usage_log (user_id, called_at);

-- migrate:down
drop table if exists ai_usage_log;
drop table if exists list_suggestions;
