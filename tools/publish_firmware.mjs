#!/usr/bin/env node
/* ============================================================
   Publishes a firmware build so the unit can pull it over the air, and arms
   it so it actually will.

       node tools/publish_firmware.mjs publish <build.bin> <version>
       node tools/publish_firmware.mjs arm     <version> [--switch-machine]
       node tools/publish_firmware.mjs disarm  [unit]
       node tools/publish_firmware.mjs status

   Two verbs, not one, on purpose. Publishing is safe — the build sits in R2
   and the device is never told about it. Arming is the act that lets a unit
   at a patient's home replace its own firmware, and it should cost a separate
   deliberate command. A single "deploy" would make the dangerous thing the
   easy thing.

   The device does the rest by itself: it asks once every 15 minutes, installs
   only an armed build whose version differs from its own, verifies the MD5,
   and reboots. When the new firmware boots and reports in, the ingest handler
   disarms. So a build that bricks the unit stays armed — it never landed.

   Recovery has no OTA path. There is no bootloader rollback, so a firmware
   that does not boot is fixed over USB, at her home. Before arming, flash the
   same .bin over the cable or over ArduinoOTA at least once and watch it come
   up. This tool is for the second unit-visit you avoid, not the first.

   Every build is for one concentrator (CONCENTRATOR in the sketch). `arm`
   compares the build's machine with the one the unit last reported and
   refuses a mismatch unless --switch-machine is given: moving the unit to
   another machine over the air is legitimate — switching back to the EverFlo
   is the whole point of keeping its preset — but it must be the act you meant,
   not a rollback that happened to pick the other machine's build.

   Every build is also for one UNIT (EVERFLO_UNIT in the sketch, since 1.20.0): the
   original 'syrgas' or 'syrgas-kamera', which only watches. A unit is offered
   only the build armed for itself, and at most one build is armed per unit.
   The unit is read out of the image ("EverFlo unit: <id>", absent before
   1.20.0 = 'syrgas'), never typed, so it cannot be armed for the wrong one.

   The version MUST equal the version the .bin reports — FW_VERSION plus the
   unit's suffix (1.20.0 for syrgas, 1.20.0-kamera for syrgas-kamera) — because
   that is what the device compares against and what the disarm-on-report
   matches. The mismatch is checked below rather than trusted.
   ============================================================ */

import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { presetOf } from './preset_of.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const CLOUD = join(here, '..', 'cloud');
const SKETCH = join(here, '..', 'everflo_remote_control.ino');
const BUCKET = 'everflo-images';

const wrangler = (args, opts = {}) =>
  execFileSync('npx', ['wrangler', ...args], { cwd: CLOUD, encoding: 'utf8', ...opts });

/** Runs SQL and returns the rows. */
function sql(command) {
  const out = wrangler(['d1', 'execute', 'everflo', '--remote', '--json', '--command', command],
                       { stdio: ['ignore', 'pipe', 'inherit'] });
  return JSON.parse(out.slice(out.indexOf('[')))[0].results;
}

/** Single-quoted SQL literal. Values here are version strings and hex digests,
    but quoting them properly costs one line and removes the question. */
const q = (s) => `'${String(s).replace(/'/g, "''")}'`;

/** The unit a row names; NULL predates 1.20.0 and is the original. */
const DEFAULT_DEVICE = 'syrgas';
const deviceSql = `COALESCE(device, '${DEFAULT_DEVICE}')`;

const [verb, ...rest] = process.argv.slice(2);

if (verb === 'status') {
  const rows = sql(`SELECT version, preset, ${deviceSql} AS device, size, md5, uploaded_at, armed_at
                      FROM firmware ORDER BY uploaded_at DESC`);
  if (!rows.length) { console.log('No firmware published.'); process.exit(0); }
  console.log('version          unit           machine     size      uploaded              armed');
  for (const r of rows) {
    console.log(`${String(r.version).padEnd(16)} ${String(r.device).padEnd(14)} ${String(r.preset ?? '-').padEnd(10)} ` +
                `${String(r.size).padStart(8)}  ` +
                `${r.uploaded_at.slice(0, 19).replace('T', ' ')}   ` +
                (r.armed_at ? `ARMED ${r.armed_at.slice(0, 19).replace('T', ' ')}` : '-'));
  }
  process.exit(0);
}

if (verb === 'disarm') {
  // `disarm` stops every unit; `disarm <unit>` only that one.
  const unit = rest[0];
  if (unit && !/^[a-z0-9-]{1,32}$/.test(unit)) { console.error('Usage: disarm [unit]'); process.exit(2); }
  sql(`UPDATE firmware SET armed_at = NULL WHERE armed_at IS NOT NULL${unit ? ` AND ${deviceSql} = ${q(unit)}` : ''}`);
  console.log(unit ? `Disarmed ${unit}. It will not be offered an update.`
                   : 'Disarmed, for every unit. No unit will be offered an update.');
  process.exit(0);
}

if (verb === 'arm') {
  const switching = rest.includes('--switch-machine');
  const version = rest.filter((a) => a !== '--switch-machine')[0];
  if (!version || rest.some((a) => a.startsWith('--') && a !== '--switch-machine')) {
    console.error('Usage: arm <version> [--switch-machine]'); process.exit(2);
  }
  const row = sql(`SELECT version, preset, ${deviceSql} AS device FROM firmware WHERE version = ${q(version)}`)[0];
  if (!row) { console.error(`Version ${version} has not been published.`); process.exit(2); }
  // Builds published before presets recorded none, and every one was EverFlo.
  const buildFor = row.preset ?? 'everflo';
  // The machine THIS unit last reported: the other unit's frames say nothing
  // about it. A unit that has never reported is '?', and is refused below.
  const last = sql(`SELECT preset, fw FROM readings WHERE ${deviceSql} = ${q(row.device)}
                     ORDER BY received_at DESC LIMIT 1`)[0];
  if (!last) {
    console.error(`${row.device} has never reported. Flash its first build over USB and let it ` +
                  'upload once; arming is for a unit that is already running.');
    process.exit(2);
  }
  const unitIs = presetOf(last);
  console.log(`Build ${version} is for unit ${row.device}, machine ${buildFor}; ` +
              `${row.device} last reported ${unitIs}.`);
  if (buildFor !== unitIs && !switching) {
    console.error('Refusing: that would move the unit to another machine\'s calibration and ' +
                  'button sizes. If that is what you mean, add --switch-machine.');
    process.exit(2);
  }
  /* Any unit but syrgas: only through an ingest Worker that offers each unit
     its own builds. An older one offers ANY armed row, and syrgas in the field
     (1.19.4) would install this build. Asked, not assumed. */
  /* Asked also when arming syrgas while another unit's build is armed: an old
     Worker would offer either row to syrgas. */
  const otherArmed = sql(`SELECT 1 FROM firmware WHERE armed_at IS NOT NULL AND ${deviceSql} <> ${q(DEFAULT_DEVICE)}`).length > 0;
  if (row.device !== DEFAULT_DEVICE || otherArmed) {
    const ingest = readFileSync(join(here, '..', 'secrets.h'), 'utf8')
      .match(/#define\s+INGEST_URL\s+"([^"]+)"/)?.[1];
    let units = null;
    try {
      const res = await fetch(new URL('/health', ingest));
      units = res.headers.get('x-everflo-units');
    } catch (e) { /* refused below */ }
    if (units !== '1') {
      console.error(`Refusing: the live ingest Worker (${ingest ?? 'INGEST_URL not found in secrets.h'}) ` +
                    'does not say it serves each unit its own builds. Deploy cloud/ first.');
      process.exit(2);
    }
  }
  // One armed row per unit — the schema enforces it, so clear this unit's
  // first rather than collide with the unique index. The other unit's armed
  // build, if any, is left alone.
  sql(`UPDATE firmware SET armed_at = NULL WHERE armed_at IS NOT NULL AND ${deviceSql} = ${q(row.device)}`);
  sql(`UPDATE firmware SET armed_at = ${q(new Date().toISOString())} WHERE version = ${q(version)}`);
  console.log(`Armed ${version} for ${row.device}, built for ${buildFor}.`);
  console.log(`${row.device} will pick it up within 15 minutes and reboot into it.`);
  console.log('It disarms itself once the new firmware reports in. If it never');
  console.log('does, the update did not land and recovery is over USB.');
  process.exit(0);
}

if (verb !== 'publish') {
  console.error('Usage: publish <build.bin> <version> | arm <version> | disarm | status');
  process.exit(2);
}

const [binPath, version] = rest;
if (!binPath || !version) { console.error('Usage: publish <build.bin> <version>'); process.exit(2); }

const bin = readFileSync(binPath);

/* The version the device will compare against is the one compiled into the
   image. Getting these out of step means either an update that installs
   forever or one that never installs, so check rather than trust. */
const compiled = readFileSync(SKETCH, 'utf8').match(/#define\s+FW_VERSION\s+"([^"]+)"/)?.[1];
/* The unit, and the version as the unit will report it, read from the image:
   the boot log prints both. Before 1.20.0 there was no "EverFlo unit:" line, and
   every such build was syrgas. */
const latin = bin.toString('latin1');
const reported = latin.match(/EverFlo remote control v([0-9A-Za-z.+-]{1,32}) starting/)?.[1];
if (!reported) {
  console.error('Refusing: no "EverFlo remote control v… starting" string in the image.');
  process.exit(2);
}
/* No marker is 'syrgas' only for an image older than 1.20.0, which predates
   units. From 1.20.0 every image names its unit, and one that does not is
   refused rather than defaulted — a default here would arm it for syrgas. */
const marked = latin.match(/EverFlo unit: ([a-z0-9-]{1,32})/)?.[1];
const [maj, min] = reported.split(/[.-]/).map(Number);
const beforeUnits = maj < 1 || (maj === 1 && min < 20);
if (!marked && !beforeUnits) {
  console.error(`Refusing: v${reported} names no unit ("EverFlo unit:" missing from the image).`);
  process.exit(2);
}
const device = marked ?? DEFAULT_DEVICE;
/* The suffix is the unit's name without "syrgas-" (FW_SUFFIX in the sketch
   follows this rule): 1.20.0 for syrgas, 1.20.0-kamera for syrgas-kamera. */
const expected = device === DEFAULT_DEVICE ? compiled : `${compiled}-${device.replace(/^syrgas-/, '')}`;
if (reported !== version || reported !== expected) {
  console.error(`Refusing: the image reports v${reported} for ${device}; FW_VERSION in the sketch ` +
                `is ${compiled}, you said ${version}.`);
  console.error('Publish the version that is actually compiled into the .bin.');
  process.exit(2);
}
if (!bin.subarray(0, 64 * 1024).includes(Buffer.from(version, 'ascii'))) {
  console.error(`Refusing: the string "${version}" does not appear in the image header.`);
  console.error('That usually means the .bin is stale — rebuild before publishing.');
  process.exit(2);
}

/* Which concentrator the image was built for, read from the image itself
   rather than the sketch — the sketch may have been edited since the build.
   The firmware logs "Concentrator preset: <id>" at boot, so the string is in
   every build since 1.10.13, and an image without it is refused. */
const preset = bin.toString('latin1').match(/Concentrator preset: ([a-z0-9_-]{1,32})/)?.[1];
if (!preset) {
  console.error('Refusing: no "Concentrator preset:" string in the image — built before 1.10.13?');
  process.exit(2);
}
console.log(`Built for: unit ${device}, machine ${preset}`);
/* One version names one build. The R2 key has no machine in it, so a second
   build of the same version for another machine would silently replace the
   first — possibly the very image kept for rolling back. Bump FW_VERSION. */
const existing = sql(`SELECT preset, ${deviceSql} AS device FROM firmware WHERE version = ${q(version)}`)[0];
if (existing && ((existing.preset ?? 'everflo') !== preset || existing.device !== device)) {
  console.error(`Refusing: ${version} is already published for ${existing.device}/${existing.preset ?? 'everflo'}. ` +
                'Bump FW_VERSION for the other build.');
  process.exit(2);
}

const md5 = createHash('md5').update(bin).digest('hex');
const key = `firmware/everflo-${version}.bin`;

console.log(`Uploading ${bin.length} bytes to ${key} ...`);
// Absolute: wrangler runs with cwd set to cloud/, so a path the user typed
// relative to the repo root would resolve somewhere else entirely.
wrangler(['r2', 'object', 'put', `${BUCKET}/${key}`, '-J', 'eu', '--remote',
          '--file', resolve(binPath), '--content-type', 'application/octet-stream'],
         { stdio: 'inherit' });

sql(`INSERT INTO firmware (version, r2_key, md5, size, uploaded_at, armed_at, preset, device)
     VALUES (${q(version)}, ${q(key)}, ${q(md5)}, ${bin.length}, ${q(new Date().toISOString())}, NULL, ${q(preset)}, ${q(device)})
     ON CONFLICT(version) DO UPDATE SET
       r2_key = excluded.r2_key, md5 = excluded.md5,
       size = excluded.size, uploaded_at = excluded.uploaded_at, preset = excluded.preset,
       device = excluded.device`);

console.log(`Published ${version} for ${device} (${preset}), md5 ${md5}. NOT armed.`);
/* Said this way since 2026-09-12. It used to say "flash it once and watch it
   boot, then arm", which read literally makes the cloud path pointless: next
   to the unit you do not need it, away from it you can never satisfy it. The
   condition that matters is whether you could reach the unit tonight if the
   build does not boot — because that is the one failure this cannot undo. */
console.log(`Arm it only while you could drive over and fix it: a build that`);
console.log(`boots but misbehaves you can undo by arming the previous version,`);
console.log(`but one that does not boot at all needs a USB cable on site.`);
console.log(`  node tools/publish_firmware.mjs arm ${version}`);
