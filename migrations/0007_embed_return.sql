-- Where to send the buyer after paying when they bought from an event's own website
-- (for example the Jam Packed landing page) instead of the ticket site.
ALTER TABLE orders ADD COLUMN return_url TEXT;
