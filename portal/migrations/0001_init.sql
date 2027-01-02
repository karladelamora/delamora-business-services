-- De La Mora client portal. Times are unix seconds; dates are 'YYYY-MM-DD' in
-- America/Los_Angeles; money is integer cents.

CREATE TABLE users (
  id TEXT PRIMARY KEY,
  role TEXT NOT NULL CHECK (role IN ('admin','client')),
  email TEXT NOT NULL UNIQUE,               -- always stored lower case
  name TEXT NOT NULL,
  business TEXT NOT NULL DEFAULT '',
  phone TEXT NOT NULL DEFAULT '',
  address TEXT NOT NULL DEFAULT '',
  lang TEXT NOT NULL DEFAULT 'en' CHECK (lang IN ('en','es')),
  status TEXT NOT NULL DEFAULT 'invited' CHECK (status IN ('invited','active','disabled')),
  password_salt TEXT,
  password_hash TEXT,
  totp_secret TEXT,                         -- AES-GCM encrypted
  totp_enabled INTEGER NOT NULL DEFAULT 0,
  totp_last_step INTEGER NOT NULL DEFAULT 0,
  monthly_docs TEXT NOT NULL DEFAULT '[]',  -- categories asked for automatically each month
  created_at INTEGER NOT NULL,
  last_login_at INTEGER
);

CREATE TABLE sessions (
  id_hash TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  stage TEXT NOT NULL CHECK (stage IN ('mfa','enroll','full')),
  device TEXT NOT NULL DEFAULT '',
  created_at INTEGER NOT NULL,
  last_seen_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL
);
CREATE INDEX sessions_user ON sessions(user_id);

CREATE TABLE trusted_devices (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  token_hash TEXT NOT NULL UNIQUE,
  device TEXT NOT NULL DEFAULT '',
  created_at INTEGER NOT NULL,
  last_used_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL
);
CREATE INDEX trusted_user ON trusted_devices(user_id);

CREATE TABLE recovery_codes (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  code_hash TEXT NOT NULL,
  used_at INTEGER
);
CREATE INDEX recovery_user ON recovery_codes(user_id);

CREATE TABLE login_links (                  -- invitations and password resets
  token_hash TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  kind TEXT NOT NULL CHECK (kind IN ('invite','reset')),
  expires_at INTEGER NOT NULL,
  used_at INTEGER
);

CREATE TABLE rate_limits (
  key TEXT PRIMARY KEY,
  count INTEGER NOT NULL,
  reset_at INTEGER NOT NULL
);

CREATE TABLE appointments (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  topic TEXT NOT NULL,
  mode TEXT NOT NULL CHECK (mode IN ('video','phone','in_person')),
  option1 TEXT NOT NULL,                    -- 'YYYY-MM-DDTHH:MM' Pacific
  option2 TEXT,
  notes TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL DEFAULT 'requested'
    CHECK (status IN ('requested','confirmed','declined','cancelled')),
  confirmed_at TEXT,                        -- 'YYYY-MM-DDTHH:MM' Pacific
  location TEXT NOT NULL DEFAULT '',
  reply TEXT NOT NULL DEFAULT '',
  reminded INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL
);
CREATE INDEX appointments_user ON appointments(user_id);

CREATE TABLE doc_requests (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  category TEXT NOT NULL,
  period TEXT NOT NULL DEFAULT '',          -- 'YYYY-MM' or ''
  note TEXT NOT NULL DEFAULT '',
  due_date TEXT,
  status TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open','submitted','accepted')),
  last_reminder TEXT,
  created_at INTEGER NOT NULL
);
CREATE INDEX doc_requests_user ON doc_requests(user_id, status);

CREATE TABLE documents (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id),
  request_id TEXT REFERENCES doc_requests(id) ON DELETE SET NULL,
  category TEXT NOT NULL,
  period TEXT NOT NULL DEFAULT '',
  filename TEXT NOT NULL,
  mime TEXT NOT NULL,
  size INTEGER NOT NULL,
  r2_key TEXT NOT NULL UNIQUE,
  uploaded_by TEXT NOT NULL,
  from_admin INTEGER NOT NULL DEFAULT 0,
  status TEXT NOT NULL DEFAULT 'uploading' CHECK (status IN ('uploading','new','reviewed')),
  keep_until TEXT NOT NULL,                 -- retention date; never deleted automatically
  created_at INTEGER NOT NULL
);
CREATE INDEX documents_user ON documents(user_id, created_at);

CREATE TABLE invoices (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id),
  number TEXT UNIQUE,                       -- given when the invoice is sent
  status TEXT NOT NULL DEFAULT 'draft' CHECK (status IN ('draft','sent','paid','void')),
  lang TEXT NOT NULL DEFAULT 'en',
  issue_date TEXT NOT NULL,
  due_date TEXT NOT NULL,
  items TEXT NOT NULL DEFAULT '[]',         -- [{description, qty (thousandths), unit, amount}]
  discount INTEGER NOT NULL DEFAULT 0,
  tax_rate INTEGER NOT NULL DEFAULT 0,      -- thousandths of a percent
  subtotal INTEGER NOT NULL DEFAULT 0,
  tax INTEGER NOT NULL DEFAULT 0,
  total INTEGER NOT NULL DEFAULT 0,
  paid INTEGER NOT NULL DEFAULT 0,
  notes TEXT NOT NULL DEFAULT '',
  snapshot TEXT,                            -- bill-to and business details as they were when sent
  viewed_at INTEGER,
  sent_at INTEGER,
  last_reminder TEXT,
  recurring_id TEXT,
  created_at INTEGER NOT NULL
);
CREATE INDEX invoices_user ON invoices(user_id, status);

CREATE TABLE payments (
  id TEXT PRIMARY KEY,
  invoice_id TEXT NOT NULL REFERENCES invoices(id) ON DELETE CASCADE,
  amount INTEGER NOT NULL CHECK (amount > 0),
  paid_on TEXT NOT NULL,
  method TEXT NOT NULL DEFAULT '',
  created_at INTEGER NOT NULL
);
CREATE INDEX payments_invoice ON payments(invoice_id);

CREATE TABLE recurring_invoices (           -- each one prepares a draft every month
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  day INTEGER NOT NULL CHECK (day BETWEEN 1 AND 28),
  due_days INTEGER NOT NULL DEFAULT 15,
  items TEXT NOT NULL,
  discount INTEGER NOT NULL DEFAULT 0,
  tax_rate INTEGER NOT NULL DEFAULT 0,
  notes TEXT NOT NULL DEFAULT '',
  next_date TEXT NOT NULL,
  active INTEGER NOT NULL DEFAULT 1,
  created_at INTEGER NOT NULL
);

CREATE TABLE notifications (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  kind TEXT NOT NULL,
  data TEXT NOT NULL DEFAULT '{}',
  link TEXT NOT NULL DEFAULT '',
  read_at INTEGER,
  created_at INTEGER NOT NULL,
  email TEXT NOT NULL DEFAULT 'pending' CHECK (email IN ('pending','sent','failed','none')),
  send_after INTEGER NOT NULL,
  attempts INTEGER NOT NULL DEFAULT 0,
  secret TEXT                               -- encrypted one-time link, cleared after sending
);
CREATE INDEX notifications_user ON notifications(user_id, created_at);
CREATE INDEX notifications_email ON notifications(email, send_after);

CREATE TABLE audit_log (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  at INTEGER NOT NULL,
  actor TEXT,
  action TEXT NOT NULL,
  subject TEXT,
  ip TEXT
);
CREATE INDEX audit_at ON audit_log(at);

CREATE TABLE settings (key TEXT PRIMARY KEY, value TEXT NOT NULL);
INSERT INTO settings (key, value) VALUES
  ('business_name', 'De La Mora Business Services'),
  ('business_email', 'Karla@delamorabusiness.com'),
  ('business_phone', '(619) 800-5102'),
  ('business_address', 'San Diego County, CA'),
  ('payment_info', ''),
  ('invoice_prefix', 'DLM-'),
  ('invoice_next', '1001'),
  ('retention_years', '7'),
  ('last_daily', '');
