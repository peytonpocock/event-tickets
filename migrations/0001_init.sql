-- Events: one row per event. Times are stored as UTC ISO strings (e.g. 2027-02-06T18:00:00Z).
CREATE TABLE IF NOT EXISTS events (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  slug TEXT NOT NULL UNIQUE,
  name TEXT NOT NULL,
  subtitle TEXT,
  description TEXT,
  venue TEXT,
  address TEXT,
  starts_at TEXT NOT NULL,
  ends_at TEXT,
  doors_note TEXT,
  age_note TEXT,
  image_url TEXT,
  info_url TEXT,
  capacity INTEGER,                         -- overall cap across all ticket types (NULL = no overall cap)
  status TEXT NOT NULL DEFAULT 'draft',     -- draft | published | archived
  on_sale_at TEXT,                          -- NULL = on sale as soon as published
  off_sale_at TEXT,                         -- NULL = until the event starts
  max_per_order INTEGER NOT NULL DEFAULT 6,
  hold_minutes INTEGER NOT NULL DEFAULT 12, -- how long tickets are held while someone pays
  booking_fee_pence INTEGER NOT NULL DEFAULT 0, -- per ticket, added to the buyer's total
  queue_enabled INTEGER NOT NULL DEFAULT 0,
  queue_concurrency INTEGER NOT NULL DEFAULT 50, -- shoppers allowed in at once
  queue_window_minutes INTEGER NOT NULL DEFAULT 10, -- time an admitted shopper has to start checkout
  waitlist_enabled INTEGER NOT NULL DEFAULT 1,
  door_pin_hash TEXT,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ','now')),
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ','now'))
);

CREATE TABLE IF NOT EXISTS ticket_types (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  event_id INTEGER NOT NULL REFERENCES events(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  description TEXT,
  capacity INTEGER,              -- NULL = limited only by the event capacity and its tiers
  max_per_order INTEGER,         -- NULL = event default
  sort INTEGER NOT NULL DEFAULT 0,
  hidden INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS idx_types_event ON ticket_types(event_id);

-- Staggered pricing: each ticket type has one or more release tiers, used in sort order.
-- A tier is live when it is inside its dates and not sold out; the first live one sells.
CREATE TABLE IF NOT EXISTS price_tiers (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  ticket_type_id INTEGER NOT NULL REFERENCES ticket_types(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  price_pence INTEGER NOT NULL DEFAULT 0,
  quantity INTEGER,              -- NULL = unlimited (until a cap above it is hit)
  starts_at TEXT,
  ends_at TEXT,
  sort INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS idx_tiers_type ON price_tiers(ticket_type_id);

CREATE TABLE IF NOT EXISTS promo_codes (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  event_id INTEGER NOT NULL REFERENCES events(id) ON DELETE CASCADE,
  code TEXT NOT NULL,
  percent_off INTEGER,
  amount_off_pence INTEGER,      -- per ticket
  max_uses INTEGER,              -- counted in tickets
  starts_at TEXT,
  ends_at TEXT,
  active INTEGER NOT NULL DEFAULT 1,
  UNIQUE(event_id, code)
);

CREATE TABLE IF NOT EXISTS orders (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  public_id TEXT NOT NULL UNIQUE,
  event_id INTEGER NOT NULL REFERENCES events(id),
  name TEXT NOT NULL,
  email TEXT NOT NULL,
  phone TEXT,
  status TEXT NOT NULL,          -- pending | paid | comp | expired | cancelled | refunded
  source TEXT NOT NULL DEFAULT 'web', -- web | comp | import
  subtotal_pence INTEGER NOT NULL DEFAULT 0,
  discount_pence INTEGER NOT NULL DEFAULT 0,
  fee_pence INTEGER NOT NULL DEFAULT 0,
  total_pence INTEGER NOT NULL DEFAULT 0,
  promo_code_id INTEGER REFERENCES promo_codes(id),
  stripe_session_id TEXT,
  stripe_payment_intent TEXT,
  hold_expires_at TEXT,
  note TEXT,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ','now')),
  paid_at TEXT,
  refunded_at TEXT,
  emailed_at TEXT
);
CREATE INDEX IF NOT EXISTS idx_orders_event ON orders(event_id, status);
CREATE INDEX IF NOT EXISTS idx_orders_email ON orders(email);
CREATE INDEX IF NOT EXISTS idx_orders_session ON orders(stripe_session_id);

CREATE TABLE IF NOT EXISTS order_items (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  order_id INTEGER NOT NULL REFERENCES orders(id) ON DELETE CASCADE,
  ticket_type_id INTEGER NOT NULL REFERENCES ticket_types(id),
  tier_id INTEGER REFERENCES price_tiers(id),
  quantity INTEGER NOT NULL,
  unit_price_pence INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_items_order ON order_items(order_id);
CREATE INDEX IF NOT EXISTS idx_items_tier ON order_items(tier_id);
CREATE INDEX IF NOT EXISTS idx_items_type ON order_items(ticket_type_id);

CREATE TABLE IF NOT EXISTS tickets (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  code TEXT NOT NULL UNIQUE,
  order_id INTEGER NOT NULL REFERENCES orders(id),
  event_id INTEGER NOT NULL REFERENCES events(id),
  ticket_type_id INTEGER NOT NULL REFERENCES ticket_types(id),
  tier_id INTEGER REFERENCES price_tiers(id),
  status TEXT NOT NULL DEFAULT 'valid', -- valid | void
  checked_in_at TEXT,
  checked_in_by TEXT,
  check_in_device TEXT,
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ','now')),
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ','now'))
);
CREATE INDEX IF NOT EXISTS idx_tickets_event ON tickets(event_id, updated_at);
CREATE INDEX IF NOT EXISTS idx_tickets_order ON tickets(order_id);

CREATE TABLE IF NOT EXISTS checkin_log (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  event_id INTEGER NOT NULL,
  ticket_id INTEGER,
  code TEXT,
  action TEXT NOT NULL,          -- in | undo | duplicate | invalid | void
  at TEXT NOT NULL,              -- when it happened on the door (device clock)
  synced_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ','now')),
  device TEXT,
  staff TEXT,
  offline INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS idx_log_event ON checkin_log(event_id, id);

-- Virtual queue for busy on-sales.
CREATE TABLE IF NOT EXISTS queue_entries (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  event_id INTEGER NOT NULL,
  token TEXT NOT NULL UNIQUE,
  rank INTEGER NOT NULL,          -- place in line; people who arrive before the sale opens get a random place
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ','now')),
  last_seen_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ','now')),
  admitted_at TEXT,
  expires_at TEXT,
  done INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS idx_queue_event ON queue_entries(event_id, done, admitted_at, rank);

CREATE TABLE IF NOT EXISTS waitlist (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  event_id INTEGER NOT NULL,
  email TEXT NOT NULL,
  name TEXT,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ','now')),
  notified_at TEXT,
  UNIQUE(event_id, email)
);

CREATE TABLE IF NOT EXISTS staff (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  email TEXT NOT NULL UNIQUE,
  name TEXT NOT NULL,
  role TEXT NOT NULL DEFAULT 'door', -- admin | door
  password_hash TEXT NOT NULL,
  active INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ','now'))
);

CREATE TABLE IF NOT EXISTS email_log (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  order_id INTEGER,
  to_email TEXT NOT NULL,
  subject TEXT NOT NULL,
  status TEXT NOT NULL,          -- sent | skipped | failed
  detail TEXT,
  at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ','now'))
);
