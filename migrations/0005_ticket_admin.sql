-- Ticket management: a ticket can be passed to someone other than the buyer.
ALTER TABLE tickets ADD COLUMN holder_email TEXT;
ALTER TABLE tickets ADD COLUMN transferred_at TEXT;
