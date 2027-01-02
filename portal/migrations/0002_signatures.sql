-- Documents a client is asked to sign: in the portal, or through Zoho Sign for the
-- ones Karla marks as high importance (she sends those from Zoho and files the
-- signed copy here). The signed PDF isn't stored for portal signatures: it is drawn
-- from the original file plus the record below, and neither ever changes.
CREATE TABLE signatures (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id),
  document_id TEXT REFERENCES documents(id) ON DELETE SET NULL,
  signed_document_id TEXT REFERENCES documents(id) ON DELETE SET NULL, -- only from Zoho Sign
  method TEXT NOT NULL CHECK (method IN ('portal','zoho')),
  status TEXT NOT NULL DEFAULT 'waiting' CHECK (status IN ('waiting','signed','declined','cancelled')),
  title TEXT NOT NULL,
  message TEXT NOT NULL DEFAULT '',
  filename TEXT NOT NULL,
  sha256 TEXT NOT NULL,                     -- of the original file, calculated by R2
  places TEXT NOT NULL DEFAULT '[]',        -- where the signature goes: [{p, x, y, r}] in PDF points
  due_date TEXT,
  last_reminder TEXT,
  created_at INTEGER NOT NULL,
  viewed_at INTEGER,
  decided_at INTEGER,
  signer TEXT,                              -- JSON: who signed, how, and what they agreed to
  reason TEXT NOT NULL DEFAULT ''           -- why it was declined
);
CREATE INDEX signatures_user ON signatures(user_id, status);
