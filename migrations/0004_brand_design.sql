-- Buyer design system: each company picks a theme (dark or light), a brand colour and up to two fonts.
ALTER TABLE organizations ADD COLUMN theme TEXT;      -- 'dark' (default) or 'light'
ALTER TABLE organizations ADD COLUMN body_font TEXT;  -- Google Font name for body text; font_family is the display (headline) font

-- The old colour pickers always saved their default values. Clear those so the new design's own palette shows.
UPDATE organizations SET bg_color = NULL WHERE lower(bg_color) = '#14102a';
UPDATE organizations SET panel_color = NULL WHERE lower(panel_color) = '#1f1940';
UPDATE organizations SET text_color = NULL WHERE lower(text_color) = '#f4efe2';
