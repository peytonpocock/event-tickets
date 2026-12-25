-- Jam Packed, Sat 6 Feb 2027 at Anella, Penzance. One Standard ticket at £3.
-- Run once after the first deploy (or create the same thing in the admin):
--   npx wrangler d1 execute DB --remote --file seeds/jam-packed.sql
-- It's created as a draft with no capacity limit. Set the capacity and publish it in the admin.
INSERT INTO events (org_id, slug, name, subtitle, description, venue, address, starts_at, ends_at, doors_note, age_note,
  image_url, info_url, capacity, status, currency, max_per_order, booking_fee_pence)
SELECT 1, 'jam-packed', 'Jam Packed', 'A night of Garage + D&B',
  'Trevaylor 6pm to 8pm
Chasm 8pm to 10pm
Chappers 10pm to 12am
Ironside 12am to 2am',
  'Anella', 'Bread St, Penzance', '2027-02-06T18:00:00Z', '2027-02-07T02:00:00Z',
  'Mario Kart from 6pm to 9pm', '18+',
  'https://peyton.media/jampacked/poster.jpg', 'https://peyton.media/jampacked', NULL, 'draft', 'gbp', 6, 0
WHERE NOT EXISTS (SELECT 1 FROM events WHERE slug = 'jam-packed');

INSERT INTO ticket_types (event_id, name, sort)
SELECT id, 'Standard', 0 FROM events WHERE slug = 'jam-packed'
  AND NOT EXISTS (SELECT 1 FROM ticket_types t JOIN events e ON e.id = t.event_id WHERE e.slug = 'jam-packed');

INSERT INTO price_tiers (ticket_type_id, name, price_pence, sort)
SELECT t.id, 'Standard', 300, 0 FROM ticket_types t JOIN events e ON e.id = t.event_id
WHERE e.slug = 'jam-packed' AND t.name = 'Standard'
  AND NOT EXISTS (SELECT 1 FROM price_tiers p WHERE p.ticket_type_id = t.id);
