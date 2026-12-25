-- Companies (organisations). Every event, team member and payout belongs to one, so the system
-- can be resold: each company gets its own branding, team, Stripe payouts and event list.
CREATE TABLE IF NOT EXISTS organizations (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  slug TEXT NOT NULL UNIQUE,
  name TEXT NOT NULL,
  brand_name TEXT,                 -- shown to buyers (defaults to name)
  logo_url TEXT,
  accent_color TEXT,               -- buttons and highlights, e.g. #f6a623
  bg_color TEXT,                   -- page background, e.g. #14102a
  panel_color TEXT,                -- cards
  text_color TEXT,
  font_family TEXT,                -- CSS font stack, e.g. "Inter, sans-serif"
  font_css_url TEXT,               -- optional stylesheet for that font (Google Fonts etc)
  support_email TEXT,              -- reply-to on emails, shown to buyers
  website_url TEXT,
  public_url TEXT,                 -- where this company's ticket pages live, e.g. https://tickets.example.com
  footer_text TEXT,
  terms_url TEXT,
  privacy_url TEXT,
  refund_policy TEXT,
  email_from TEXT,                 -- e.g. "Club Night <tickets@clubnight.com>" (domain must be verified in Resend)
  currency TEXT NOT NULL DEFAULT 'gbp',
  hide_powered_by INTEGER NOT NULL DEFAULT 0,
  stripe_account_id TEXT,          -- Stripe Connect account (payouts go straight to the company)
  stripe_charges_enabled INTEGER NOT NULL DEFAULT 0,
  platform_fee_percent REAL NOT NULL DEFAULT 0,   -- your cut, taken from each order when using Connect
  platform_fee_fixed_pence INTEGER NOT NULL DEFAULT 0, -- your cut per paid ticket
  plan TEXT,                       -- free text for your own records
  active INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ','now'))
);
INSERT OR IGNORE INTO organizations (id, slug, name) VALUES (1, 'main', 'Main');

ALTER TABLE events ADD COLUMN org_id INTEGER NOT NULL DEFAULT 1; -- organizations.id
ALTER TABLE events ADD COLUMN currency TEXT NOT NULL DEFAULT 'gbp';
ALTER TABLE events ADD COLUMN booking_fee_percent REAL NOT NULL DEFAULT 0;  -- on top of the fixed per-ticket fee
ALTER TABLE events ADD COLUMN phone_mode TEXT NOT NULL DEFAULT 'optional'; -- hidden | optional | required
ALTER TABLE events ADD COLUMN questions TEXT;       -- JSON list of extra checkout questions
ALTER TABLE events ADD COLUMN terms_text TEXT;      -- event-specific terms shown at checkout
ALTER TABLE events ADD COLUMN require_terms INTEGER NOT NULL DEFAULT 0;
ALTER TABLE events ADD COLUMN show_remaining INTEGER NOT NULL DEFAULT 1; -- "Only 12 left"
ALTER TABLE events ADD COLUMN listed INTEGER NOT NULL DEFAULT 1;         -- show on the public event list
CREATE INDEX IF NOT EXISTS idx_events_org ON events(org_id, starts_at);

ALTER TABLE ticket_types ADD COLUMN min_per_order INTEGER;
ALTER TABLE ticket_types ADD COLUMN access_code TEXT;     -- hidden until the buyer enters this code
ALTER TABLE ticket_types ADD COLUMN sale_starts_at TEXT;
ALTER TABLE ticket_types ADD COLUMN sale_ends_at TEXT;
ALTER TABLE ticket_types ADD COLUMN names_required INTEGER NOT NULL DEFAULT 0; -- a name for every ticket
ALTER TABLE ticket_types ADD COLUMN admits INTEGER NOT NULL DEFAULT 1;          -- people per ticket (e.g. a table for 4)

ALTER TABLE orders ADD COLUMN answers TEXT;            -- JSON answers to checkout questions
ALTER TABLE orders ADD COLUMN platform_fee_pence INTEGER NOT NULL DEFAULT 0;
ALTER TABLE orders ADD COLUMN stripe_account_id TEXT;
ALTER TABLE orders ADD COLUMN holder_names TEXT;       -- JSON {typeId: [names]} until tickets are issued

ALTER TABLE tickets ADD COLUMN holder_name TEXT;

ALTER TABLE staff ADD COLUMN org_id INTEGER REFERENCES organizations(id); -- NULL = platform admin (all companies)
