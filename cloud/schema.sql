-- EverFlo monitor — D1 schema.
--
--   npx wrangler d1 execute everflo --file schema.sql --local     (dev)
--   npx wrangler d1 execute everflo --file schema.sql --remote    (live)
--
-- The timestamp is set by the server on receipt. The device has no clock,
-- and a few seconds of uncertainty does not matter here.

CREATE TABLE IF NOT EXISTS readings (
  id           INTEGER PRIMARY KEY AUTOINCREMENT,
  received_at  TEXT    NOT NULL,   -- ISO8601, server clock
  reason       TEXT    NOT NULL,   -- 'periodic' | 'press' | 'boot'
  image_key    TEXT,               -- R2 object key, NULL when no image was sent

  -- No reading here. A frame does not have one value, it has one value PER
  -- ENGINE — see the analyses table below. Keeping a `flow` column on the
  -- frame would force a choice between "what it read at the time" and "what
  -- it reads now", and both are wanted.
  flow         REAL,               -- unused, kept so old rows still parse
  state        TEXT,               -- unused, ditto

  -- Device-reported context. Informational: the camera image is the truth.
  position      INTEGER,           -- press counter, may drift from reality
  step_degrees  INTEGER,           -- the standing default at the time
  press_degrees INTEGER,           -- signed turn that caused this frame, NULL
                                   -- unless reason='press'
  uptime_s     INTEGER,
  rssi         INTEGER,
  fw           TEXT,

  -- Content hash of the detection engine this firmware served at /motor.js,
  -- reported by the device since v1.9.7. `fw` cannot stand in for it: an
  -- engine is baked into a firmware build, but the two version numbers move
  -- independently, so knowing the firmware never told us which engine was
  -- live. With this, a row in `analyses` whose engine equals this one is
  -- genuinely "what it read at the time" rather than "the first time someone
  -- happened to click it". NULL for every frame uploaded before v1.9.7 —
  -- and that must stay visible rather than be guessed at.
  engine       TEXT,
  -- Which concentrator the device was built for (CONCENTRATOR in the sketch,
  -- a key of PRESETS in balldetector.js), reported since v1.10.13. The admin
  -- page reads each frame with this preset. NULL means the frame predates
  -- presets, and every such frame is an EverFlo frame — that is history, not
  -- a default, which is why NULL is left in place rather than backfilled.
  preset       TEXT,
  -- Which unit sent the frame (DEVICE_ID in the sketch), since 1.20.0: the
  -- original 'syrgas' and 'syrgas-kamera', a second XIAO that only watches.
  -- NULL is 'syrgas' — every build before 1.20.0 was that unit, and the unit
  -- running one of them today still sends nothing. Read it as
  -- COALESCE(device, 'syrgas'); not backfilled, like preset.
  device       TEXT
);

CREATE INDEX IF NOT EXISTS readings_received_at ON readings (received_at);
CREATE INDEX IF NOT EXISTS readings_reason      ON readings (reason, received_at);

-- One reading per frame per engine version.
--
-- The point of the compound key: a frame analysed by the engine that was
-- current when it arrived keeps that reading forever, and re-analysing it
-- later with a recalibrated engine adds a row rather than overwriting one.
-- That makes "what did it say then" and "what would it say now" both
-- answerable, which is the whole reason the table exists.
--
-- `engine` is the content hash of balldetector.js, computed at build time by
-- build_webui.mjs. A hash rather than a version string because it cannot drift
-- from the code the way a constant someone has to remember to bump can.
CREATE TABLE IF NOT EXISTS analyses (
  reading_id   INTEGER NOT NULL REFERENCES readings(id),
  engine       TEXT    NOT NULL,
  flow         REAL,               -- L/min, NULL unless state='ok'
  state        TEXT    NOT NULL,   -- 'ok'|'max'|'below'|'uncertain'|'no-reading'
  quality      TEXT,               -- JSON: reg, peak, margin, dx, dy, spread,
                                   -- and since v1.10.12 ref + fallback —
                                   -- what answers "why did it stop reading"
                                   -- months later without refetching images
  analysed_at  TEXT    NOT NULL,   -- ISO8601
  PRIMARY KEY (reading_id, engine)
);
CREATE INDEX IF NOT EXISTS analyses_engine ON analyses (engine);

-- Firmware builds the device may install over the air, from anywhere.
--
-- `armed_at` is the whole safety model. A build sitting here is inert: the
-- device is told about it only once a human has armed it, with a second
-- deliberate command. That keeps the rule the project had before OTA existed
-- — an update happens because a person pushed one, never because the device
-- went looking. Publishing and arming are separate on purpose; a single
-- "deploy" verb would make the dangerous thing the easy thing.
--
-- The ingest handler clears armed_at as soon as a reading arrives reporting
-- that version, so "armed" means "waiting to land" and never lingers as a
-- standing invitation.
--
-- md5 is what the device verifies the download against, and is the header
-- name HTTPUpdate looks for (x-MD5). Not a signature: it catches a corrupted
-- transfer, not a malicious one. Anyone who can write this table or the R2
-- object owns the device.
CREATE TABLE IF NOT EXISTS firmware (
  version     TEXT PRIMARY KEY,   -- must equal the FW_VERSION compiled in
  r2_key      TEXT NOT NULL,
  md5         TEXT NOT NULL,
  size        INTEGER NOT NULL,
  uploaded_at TEXT NOT NULL,
  armed_at    TEXT,               -- NULL = inert. Exactly one row may be armed.
  preset      TEXT,               -- the concentrator the image was built for, read
                                  -- from the image by publish_firmware.mjs (1.10.13+)
  device      TEXT                -- the unit it was built for (1.20.0+), read from the
                                  -- image the same way; NULL = 'syrgas'
);
-- Its index, one armed build PER UNIT, is at the end of this file.

-- The reader Worker's place in the queue (cloud/reader, 2026-10-22). One row.
-- It reads every frame with id > last_id, in id order, a few per hourly run.
-- trying_id/tries are written BEFORE a frame is read: the Worker runs over the
-- free plan's CPU limit, and a run Cloudflare cuts off leaves no other trace —
-- after three, the frame is skipped and counted in given_up (at once when the
-- decoder or engine throws: that is not transient). The admin page
-- reads this row to warn when the reader has stopped or fallen behind.
CREATE TABLE IF NOT EXISTS reader_state (
  id           INTEGER PRIMARY KEY CHECK (id = 1),
  last_id      INTEGER NOT NULL,   -- highest readings.id handled (read or skipped)
  trying_id    INTEGER,            -- the frame a run started on and did not finish
  tries        INTEGER NOT NULL DEFAULT 0,
  given_up     INTEGER NOT NULL DEFAULT 0,
  last_run_at  TEXT,               -- ISO8601, the end of the last run that completed
  last_read_at TEXT,               -- ISO8601, the last reading it stored
  last_error   TEXT,               -- the latest failure, cleared by the next run without one
  engine       TEXT                -- ENGINE_VERSION the reader was deployed with
);

-- Orders for a unit that the cloud hands it at its 15-minute firmware question
-- (1.21.0). One kind so far: 'forget-wifi', for a network that lets the
-- uploads through but where the unit's page cannot be reached to sign the
-- local /api/forget-wifi (WiFi4EU, 2026-11-04). Written only by
-- tools/forget_wifi.mjs, which needs Cloudflare credentials — the device's
-- token can at most mark one done. An order that is not picked up before
-- expires_at is never handed out: a unit that was offline for a day must not
-- come back and leave its network over a stale order.
-- The unit stores the id it executed (NVS "cmd") and executes only a higher
-- one, so an order handed out twice (a lost reply) runs once; it reports the id
-- back on its next firmware question, from whatever network it is then set up
-- on, and the Worker sets done_at.
CREATE TABLE IF NOT EXISTS unit_commands (
  id           INTEGER PRIMARY KEY AUTOINCREMENT,
  device       TEXT NOT NULL,       -- 'syrgas', 'syrgas-kamera'
  command      TEXT NOT NULL CHECK (command IN ('forget-wifi')),
  ordered_at   TEXT NOT NULL,       -- ISO8601
  expires_at   TEXT NOT NULL,       -- ISO8601; never handed out after this
  first_fetched_at TEXT,            -- the first time it was handed out: it is
                                    -- handed out again only within 30 minutes of
                                    -- that (a lost reply), never later — so a unit
                                    -- whose NVS was erased with the order open does
                                    -- not forget its new network too
  fetched_at   TEXT,                -- the last time the Worker handed it out
  done_at      TEXT,                -- the unit reported it executed it
  cancelled_at TEXT
);
-- At most one open order per unit. Created in 1.21.0 with first_fetched_at.
CREATE UNIQUE INDEX IF NOT EXISTS unit_commands_one_open
  ON unit_commands (device) WHERE done_at IS NULL AND cancelled_at IS NULL;

-- The two indexes on the `device` columns (1.20.0) come LAST: on an existing
-- database CREATE TABLE IF NOT EXISTS adds no column, so they fail until the
-- ALTERs below have run — and here that failure stops nothing else.
--
-- At most one armed build PER UNIT. A unit asks for the armed build of its own
-- device only, so a build for one can never be offered to the other. (Until
-- 1.20.0 it was one armed build in all: firmware_one_armed ON ((1)).)
CREATE UNIQUE INDEX IF NOT EXISTS firmware_one_armed_per_device
  ON firmware (COALESCE(device, 'syrgas')) WHERE armed_at IS NOT NULL;
-- "The newest frame from unit X" in one index step (the admin page's banner,
-- publish_firmware.mjs arm). The expression must be written exactly so in a
-- query for SQLite to use it.
CREATE INDEX IF NOT EXISTS readings_device
  ON readings (COALESCE(device, 'syrgas'), received_at);

-- Added 2026-12-13 (1.20.0, two units) for existing databases. Run all five
-- BEFORE deploying the ingest Worker that writes readings.device:
--   ALTER TABLE readings ADD COLUMN device TEXT;
--   ALTER TABLE firmware ADD COLUMN device TEXT;
--   DROP INDEX IF EXISTS firmware_one_armed;
--   CREATE UNIQUE INDEX IF NOT EXISTS firmware_one_armed_per_device
--     ON firmware (COALESCE(device, 'syrgas')) WHERE armed_at IS NOT NULL;
--   CREATE INDEX IF NOT EXISTS readings_device
--     ON readings (COALESCE(device, 'syrgas'), received_at);
-- An ingest Worker older than 1.20.0 offers ANY armed row, and the unit in the
-- field, on 1.19.4, has no suffix check of its own — so a syrgas-kamera build
-- armed while such a Worker is live (not yet deployed, or rolled back) would
-- land on it. publish_firmware.mjs arm therefore asks the live Worker's /health
-- for x-everflo-units before arming any unit but syrgas, and refuses without.
--
-- Added 2026-09-26 for existing databases. Run it BEFORE deploying the
-- ingest Worker that writes the column: the INSERT names it, so a Worker
-- deployed first fails every upload until the column exists.
--   ALTER TABLE readings ADD COLUMN preset TEXT;
--   ALTER TABLE firmware ADD COLUMN preset TEXT;
--
-- Added 2026-08-17 for existing databases:
--   ALTER TABLE readings ADD COLUMN engine TEXT;
--
-- Added 2026-08-16 for existing databases:
--   ALTER TABLE readings ADD COLUMN press_degrees INTEGER;
--   (the analyses table below is created by running this file again)
