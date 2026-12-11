-- ============================================================================
-- ARC 0070 — photos in the Coach thread: `ai_message_images`
--
-- Owner, round 4, C6 (2026-12-11): a camera and library button in the Coach
-- composer; the photo is sent with that message and *kept in the thread on the
-- phone (rides the encrypted backup)*.
--
-- ── WHY IN SQLITE, AND NOT A FILE ──
--
-- The ARCB1 backup (docs/backups-subapp.md) is a sealed copy of the SQLite file
-- and nothing else, and the photo directories are deliberately EXCLUDED from
-- the device backup (an unencrypted copy would break CLAUDE.md §2). A photo
-- stored as a file would therefore ride no backup at all. Stored here it rides
-- the encrypted one, like every other turn of the thread.
--
-- ── WHY base64 TEXT, AND NOT A BLOB ──
--
-- The data export (src/lib/export/serializer.ts) fails loudly on any value that
-- is not a scalar, and a BLOB is not one. base64 text costs a third more bytes
-- and keeps the export whole. Hermes has no portable bytes↔base64 either way,
-- and base64 is what the picker, the manipulator and the API already speak.
--
-- ── KEPT SMALL ──
--
-- The stored image is the one the model was shown: the app's one downscale
-- (src/lib/media/photo-library.ts), long edge 1024 px at JPEG quality 0.6, so
-- about 100–200 KB of text a photo. At most three a message.
--
-- ── APPEND-ONLY, like the message it belongs to ──
--
-- `ai_messages` is append-only (0008); a photo is part of its turn and is never
-- edited, so `created_at` only and no trigger. It goes when its turn goes
-- (CASCADE): a photo has no meaning outside the message it was sent with.
-- ============================================================================

CREATE TABLE ai_message_images (
  id text PRIMARY KEY NOT NULL,
  message_id text NOT NULL REFERENCES ai_messages (id) ON DELETE CASCADE,
  -- Order within the message, from 0.
  position integer NOT NULL CHECK (position >= 0),
  media_type text NOT NULL DEFAULT 'image/jpeg' CHECK (media_type IN ('image/jpeg')),
  -- The JPEG, base64. Never empty.
  data text NOT NULL CHECK (length(data) > 0),
  -- Pixel size as the downscale reported it; NULL when it did not.
  width integer CHECK (width IS NULL OR width > 0),
  height integer CHECK (height IS NULL OR height > 0),
  created_at text NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  UNIQUE (message_id, position)
);

CREATE INDEX ai_message_images_message_idx ON ai_message_images (message_id, position);
