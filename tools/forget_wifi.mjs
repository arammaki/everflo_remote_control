#!/usr/bin/env node
/* ============================================================
   Orders a unit to forget its wifi, through the cloud (1.21.0).

       node tools/forget_wifi.mjs <unit>                 what it would do
       node tools/forget_wifi.mjs <unit> --yes [--hours N]
       node tools/forget_wifi.mjs cancel <unit>
       node tools/forget_wifi.mjs status

   For a network that lets the uploads through but where the unit's own page
   cannot be reached to sign /api/forget-wifi — a guest network that isolates
   its clients (WiFi4EU, 2026-11-04). The unit picks the order up at its next
   firmware question (within 15 minutes; a signed /api/fw-check does it at
   once), erases the saved network and restarts into its setup hotspot
   ("Syrgas-setup" / "Syrgas-kamera-setup").

   **After that the unit is on no network until someone ON SITE picks one in
   the hotspot with a phone.** The portal stays open 2 minutes, then the unit
   restarts and opens it again, over and over. So this is for a visit: order
   it when someone is there to set the new network up, not from afar "to see".
   The concentrator does not depend on the unit; the knob turns by hand.

   An order expires (default 1 hour, --hours up to 48): a unit that was offline
   must not come back days later and leave its network over a stale order. It
   is marked done when the unit, once on a network again, reports the order's
   id back.
   ============================================================ */

import { readFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const CLOUD = join(here, '..', 'cloud');

function sql(command) {
  const out = execFileSync('npx', ['wrangler', 'd1', 'execute', 'everflo', '--remote', '--json', '--command', command],
                           { cwd: CLOUD, encoding: 'utf8', stdio: ['ignore', 'pipe', 'inherit'] });
  return JSON.parse(out.slice(out.indexOf('[')))[0].results;
}
const q = (s) => `'${String(s).replace(/'/g, "''")}'`;
const deviceSql = `COALESCE(device, 'syrgas')`;
const UNIT = /^[a-z0-9-]{1,32}$/;
const ts = (s) => (s ? s.slice(0, 19).replace('T', ' ') : '-');

const args = process.argv.slice(2);
const usage = () => {
  console.error('Usage: forget_wifi.mjs <unit> [--yes] [--hours N] | cancel <unit> | status');
  process.exit(2);
};

if (args[0] === 'status') {
  const rows = sql(`SELECT id, device, command, ordered_at, expires_at, first_fetched_at, fetched_at, done_at, cancelled_at
                      FROM unit_commands ORDER BY id DESC LIMIT 20`);
  if (!rows.length) { console.log('No unit orders.'); process.exit(0); }
  const now = new Date().toISOString();
  console.log('id    unit           order        ordered (UTC)        state');
  for (const r of rows) {
    const state = r.done_at ? `done ${ts(r.done_at)}`
      : r.cancelled_at ? `cancelled ${ts(r.cancelled_at)}`
      : r.fetched_at ? `handed out ${ts(r.first_fetched_at)}${r.fetched_at !== r.first_fetched_at ? ` (again ${ts(r.fetched_at)})` : ''}, not reported back yet`
      : r.expires_at <= now ? `expired ${ts(r.expires_at)}, never picked up`
      : `waiting, expires ${ts(r.expires_at)}`;
    console.log(`${String(r.id).padEnd(5)} ${String(r.device).padEnd(14)} ${r.command.padEnd(12)} ${ts(r.ordered_at)}  ${state}`);
  }
  process.exit(0);
}

if (args[0] === 'cancel') {
  const unit = args[1];
  if (!unit || !UNIT.test(unit) || args.length > 2) usage();
  sql(`UPDATE unit_commands SET cancelled_at = ${q(new Date().toISOString())}
        WHERE device = ${q(unit)} AND done_at IS NULL AND cancelled_at IS NULL`);
  console.log(`No open order for ${unit} any more. One that was already handed out may have run, ` +
              'or still run if the unit got it within the last few seconds.');
  process.exit(0);
}

const unit = args[0];
if (!unit || !UNIT.test(unit)) usage();
const yes = args.includes('--yes');
const hi = args.indexOf('--hours');
const hours = hi >= 0 ? Number(args[hi + 1]) : 1;
if (!(hours > 0 && hours <= 48)) { console.error('--hours must be between 0 and 48.'); process.exit(2); }
const known = new Set([unit, '--yes', '--hours', ...(hi >= 0 ? [args[hi + 1]] : [])]);
if (args.some((a) => !known.has(a))) usage();

// The unit must run firmware that understands orders (1.21.0+), judged by what
// it last reported. Older firmware ignores them, and the order would sit there.
const last = sql(`SELECT fw, received_at FROM readings WHERE ${deviceSql} = ${q(unit)}
                   ORDER BY received_at DESC LIMIT 1`)[0];
if (!last) { console.error(`${unit} has never reported.`); process.exit(2); }
const [maj, min] = String(last.fw ?? '').split(/[.-]/).map(Number);
if (!(maj > 1 || (maj === 1 && min >= 21))) {
  console.error(`${unit} last reported firmware ${last.fw ?? '?'} (${ts(last.received_at)} UTC), which does not ` +
                'take orders from the cloud. Update it to 1.21.0 or later first.');
  process.exit(2);
}

// And the live ingest Worker must hand orders out.
const ingest = readFileSync(join(here, '..', 'secrets.h'), 'utf8').match(/#define\s+INGEST_URL\s+"([^"]+)"/)?.[1];
let served = null;
try { served = (await fetch(new URL('/health', ingest))).headers.get('x-everflo-commands'); } catch (e) { /* below */ }
if (!(served ?? '').split(',').includes('forget-wifi')) {
  console.error(`The live ingest Worker (${ingest ?? 'INGEST_URL not found in secrets.h'}) does not hand out ` +
                'unit orders. Deploy cloud/ first.');
  process.exit(2);
}

/* An order already handed out has run (or is about to): the unit is in its
   hotspot, or about to be. A new one would be handed out as soon as someone
   sets it up on a network, and it would leave that one too. */
const handed = sql(`SELECT id, first_fetched_at FROM unit_commands
                     WHERE device = ${q(unit)} AND done_at IS NULL AND cancelled_at IS NULL
                       AND first_fetched_at IS NOT NULL`)[0];
if (handed) {
  console.error(`Order ${handed.id} was handed out to ${unit} at ${ts(handed.first_fetched_at)} UTC and has ` +
                'not been reported back. Wait for the unit to come back on a network, or run ' +
                `'cancel ${unit}' if you are sure it never ran.`);
  process.exit(2);
}

console.log(`${unit} last reported ${ts(last.received_at)} UTC on firmware ${last.fw}.`);
console.log(`It will forget its wifi at its next firmware question (within 15 minutes) and restart into its`);
console.log(`setup hotspot. It is then OFF THE NETWORK until someone on site sets it up with a phone.`);
console.log(`The order expires in ${hours} h if the unit has not picked it up.`);
if (!yes) { console.log('\nNothing done. Add --yes to give the order.'); process.exit(0); }

const now = new Date();
// Replaces an open order that has NOT been handed out. One handed out in the
// meantime stays, and the INSERT then fails on the one-open index — rather
// than give the unit a second order to run on its next network.
sql(`UPDATE unit_commands SET cancelled_at = ${q(now.toISOString())}
      WHERE device = ${q(unit)} AND done_at IS NULL AND cancelled_at IS NULL AND first_fetched_at IS NULL`);
sql(`INSERT INTO unit_commands (device, command, ordered_at, expires_at)
     VALUES (${q(unit)}, 'forget-wifi', ${q(now.toISOString())},
             ${q(new Date(now.getTime() + hours * 3600e3).toISOString())})`);
console.log(`\nOrdered. 'node tools/forget_wifi.mjs status' shows when it is handed out and done;`);
console.log(`'node tools/forget_wifi.mjs cancel ${unit}' takes it back until then.`);
