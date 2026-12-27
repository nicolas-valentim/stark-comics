/**
 * Migrações do banco, aplicadas em ordem e uma única vez na partida do servidor.
 * Nunca edite uma migração já publicada: acrescente outra no fim.
 * Datas são milissegundos desde 1970.
 */
export const MIGRATIONS: { id: string; sql: string }[] = [
  {
    id: '001-contas',
    sql: `
create table users (
  id text primary key,
  username text not null unique,
  display_name text not null,
  email text not null unique,
  password_hash text not null,
  bio text not null default '',
  avatar text not null default 'p0',
  created_at bigint not null,
  tz text not null default 'America/Sao_Paulo',
  privacy jsonb not null default '{}',
  settings jsonb,
  settings_at bigint not null default 0,
  history_cleared_at bigint not null default 0,
  quota_bytes bigint,
  rev bigint not null default 0
);
create table avatars (
  user_id text primary key references users(id) on delete cascade,
  mime text not null,
  data bytea not null
);
create table auth_sessions (
  token_hash text primary key,
  id text not null unique,
  user_id text not null references users(id) on delete cascade,
  device text not null,
  created_at bigint not null,
  seen_at bigint not null,
  expires_at bigint not null
);
create index auth_sessions_user on auth_sessions(user_id);
create table reset_tokens (
  token_hash text primary key,
  user_id text not null references users(id) on delete cascade,
  expires_at bigint not null
);`,
  },
  {
    id: '002-biblioteca',
    sql: `
create table comics (
  user_id text not null references users(id) on delete cascade,
  id text not null,
  data jsonb not null,
  deleted boolean not null default false,
  file_hash text,
  file_bytes bigint,
  file_format text,
  has_cover boolean not null default false,
  rev bigint not null,
  primary key (user_id, id)
);
create index comics_rev on comics(user_id, rev);
create index comics_file on comics(user_id, file_hash);
create table reading_sessions (
  user_id text not null references users(id) on delete cascade,
  id text not null,
  comic_id text not null,
  started_at bigint not null,
  ended_at bigint not null,
  data jsonb not null,
  rev bigint not null,
  primary key (user_id, id)
);
create index reading_sessions_rev on reading_sessions(user_id, rev);
create table uploads (
  id text primary key,
  user_id text not null references users(id) on delete cascade,
  hash text not null,
  bytes bigint not null,
  format text not null,
  storage_id text not null,
  created_at bigint not null,
  unique (user_id, hash)
);
create table upload_parts (
  upload_id text not null references uploads(id) on delete cascade,
  n integer not null,
  hash text not null,
  etag text not null,
  primary key (upload_id, n)
);`,
  },
  {
    id: '003-social',
    sql: `
create table friendships (
  a text not null references users(id) on delete cascade,
  b text not null references users(id) on delete cascade,
  requested_by text not null,
  accepted_at bigint,
  created_at bigint not null,
  primary key (a, b),
  check (a < b)
);
create index friendships_b on friendships(b);
create table blocks (
  blocker text not null references users(id) on delete cascade,
  blocked text not null references users(id) on delete cascade,
  created_at bigint not null,
  primary key (blocker, blocked)
);
create table reports (
  id text primary key,
  reporter text references users(id) on delete set null,
  reported text references users(id) on delete cascade,
  reason text not null,
  details text not null default '',
  created_at bigint not null
);
create table achievements (
  user_id text not null references users(id) on delete cascade,
  id text not null,
  unlocked_at bigint not null,
  primary key (user_id, id)
);
create table recaps (
  user_id text not null references users(id) on delete cascade,
  week text not null,
  fields jsonb not null,
  published_at bigint not null,
  primary key (user_id, week)
);
create table activities (
  id text primary key,
  user_id text not null references users(id) on delete cascade,
  kind text not null,
  ref text not null,
  title text,
  at bigint not null,
  unique (user_id, kind, ref)
);
create index activities_at on activities(at desc);
create table reactions (
  activity_id text not null references activities(id) on delete cascade,
  user_id text not null references users(id) on delete cascade,
  kind text not null,
  primary key (activity_id, user_id)
);
create table notifications (
  id text primary key,
  user_id text not null references users(id) on delete cascade,
  actor_id text references users(id) on delete cascade,
  kind text not null,
  ref text not null default '',
  at bigint not null,
  read_at bigint
);
create index notifications_user on notifications(user_id, at desc);`,
  },
];
