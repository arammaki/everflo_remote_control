/* ============================================================
   EverFlo ingest Worker.

   The device POSTs a JPEG with metadata in the query string. This Worker
   stores the image in R2, writes a row to D1, and returns 204.

   Deliberately NOT behind Cloudflare Access: Access challenges every
   request, and an ESP32 cannot complete an interactive login. The device
   authenticates with a bearer token instead. The admin UI is a separate
   Worker and that one can use Access.

   The detection engine does not run here. Running it would need a second
   JPEG decoder whose pixels may differ from the browser's, and the
   calibration and quality gates are tuned on browser-decoded pixels with
   a test suite that is not in this repo. Until that path is validated
   against the labelled set, `flow` stays NULL and the image is the record.
   ============================================================ */

const MAX_IMAGE_BYTES = 200 * 1024;   // a VGA JPEG at quality 12 is ~30 kB
const REASONS = new Set(['periodic', 'press', 'boot']);

/** Timing-safe compare, so a wrong token cannot be guessed byte by byte. */
function tokenMatches(given, expected) {
  if (typeof given !== 'string' || given.length !== expected.length) return false;
  const a = new TextEncoder().encode(given);
  const b = new TextEncoder().encode(expected);
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a[i] ^ b[i];
  return diff === 0;
}

function authorized(request, env) {
  // No token configured means misconfigured, not open. Fail closed.
  if (!env.INGEST_TOKEN) return false;
  const header = request.headers.get('authorization') || '';
  const prefix = 'Bearer ';
  if (!header.startsWith(prefix)) return false;
  return tokenMatches(header.slice(prefix.length), env.INGEST_TOKEN);
}

/** Integer query param, or null when absent or malformed. Signed: the press
    turn arrives as -80 or +39. */
function intParam(url, name) {
  const raw = url.searchParams.get(name);
  if (raw === null || raw.trim() === '') return null;
  const n = Number(raw);
  return Number.isInteger(n) ? n : null;
}

/* Milliseconds are part of the key on purpose: two uploads in the same
   second would otherwise overwrite each other, losing an image silently. */
function imageKey(now, reason) {
  const iso = now.toISOString();                 // 2026-08-15T13:49:35.996Z
  const day = iso.slice(0, 10).replace(/-/g, '/');
  const stamp = iso.slice(0, 23).replace(/[:.]/g, '-');
  return `${day}/${stamp}-${reason}.jpg`;
}

/* The concentrator preset the firmware was built for; the admin page reads the
   frame with it. ABSENT is stored as NULL, which the admin page reads as
   EverFlo only when the row's fw predates 1.10.13 (every such build drove one)
   and refuses otherwise — see presetOf() in tools/preset_of.mjs. PRESENT but
   malformed is stored as "?", which is no preset at all: turning it into NULL
   would hand it to that EverFlo rule. */
function presetParam(url) {
  const p = url.searchParams.get('preset');
  if (p === null) return null;
  return /^[a-z0-9_-]{1,32}$/.test(p) ? p : '?';
}

/* The unit (DEVICE_ID in the sketch), since 1.20.0. ABSENT is 'syrgas': every
   build before 1.20.0 was that unit, and the one in the field still sends
   nothing — readings store NULL for it, the firmware endpoints treat it as
   'syrgas'. PRESENT but malformed is '?', which matches no firmware row and
   names no unit. */
const DEFAULT_DEVICE = 'syrgas';

/* Unit orders (1.21.0, schema.sql: unit_commands), riding on /firmware.
   `cmd=<id>` is the unit saying it executed that order: it is marked done.
   Then the open, unexpired order for this unit, if any, goes back as two
   headers — again within ORDER_RETRY_MS of the first time (a lost reply), never
   after. Firmware before 1.21.0 is neither handed an order nor heard on one.
   The device token is shared by the units, so whoever holds it can mark an
   order done (cancel it) — never give one. */
const ORDER_RETRY_MS = 30 * 60e3;
async function unitCommand(env, url, device) {
  // Never at the cost of the firmware answer, which is the remote recovery
  // path for every unit: an order that cannot be looked up waits.
  try { return await unitCommandOrThrow(env, url, device); }
  catch (e) { console.log(`unit order lookup failed: ${e.message}`); return {}; }
}
async function unitCommandOrThrow(env, url, device) {
  // Only firmware that understands orders is handed one (or may report one
  // done): an older unit asking as the same device must not mark it fetched.
  const [maj, min] = (url.searchParams.get('fw') || '').split(/[.-]/).map(Number);
  if (!(maj > 1 || (maj === 1 && min >= 21))) return {};
  const nowMs = Date.now();
  const now = new Date(nowMs).toISOString();
  const windowStart = new Date(nowMs - ORDER_RETRY_MS).toISOString();
  const done = url.searchParams.get('cmd');
  if (done && /^[0-9]{1,9}$/.test(done)) {
    await env.DB.prepare(
      `UPDATE unit_commands SET done_at = ? WHERE id = ? AND device = ? AND done_at IS NULL`
    ).bind(now, Number(done), device).run();
  }
  const open = await env.DB.prepare(
    `SELECT id, command FROM unit_commands
      WHERE device = ? AND done_at IS NULL AND cancelled_at IS NULL AND expires_at > ?
        AND (first_fetched_at IS NULL OR first_fetched_at > ?)
      ORDER BY id LIMIT 1`
  ).bind(device, now, windowStart).first();
  if (!open) return {};
  await env.DB.prepare(
    `UPDATE unit_commands SET fetched_at = ?, first_fetched_at = COALESCE(first_fetched_at, ?) WHERE id = ?`
  ).bind(now, now, open.id).run();
  return { 'x-everflo-command': open.command, 'x-everflo-command-id': String(open.id) };
}

function deviceParam(url) {
  const d = url.searchParams.get('device');
  if (d === null) return null;
  return /^[a-z0-9-]{1,32}$/.test(d) ? d : '?';
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);

    // Unauthenticated liveness probe. Says nothing about the device.
    if (request.method === 'GET' && url.pathname === '/health') {
      // x-everflo-units: this Worker offers each unit only its own builds
      // (1.20.0). publish_firmware.mjs requires it before arming any unit but
      // syrgas — an older Worker would offer that build to syrgas too.
      // x-everflo-commands: this Worker hands out unit orders (1.21.0);
      // tools/forget_wifi.mjs requires it before writing one.
      return new Response('ok\n', { headers: { 'content-type': 'text/plain', 'x-everflo-units': '1',
                                                'x-everflo-commands': 'forget-wifi' } });
    }

    /* --- Over-the-air update, pull side -------------------------------
       The device asks; the cloud never pushes. And it is told about a build
       only when a human has armed one, which is a separate command from
       publishing it. See the firmware table in schema.sql. */
    if (request.method === 'GET' && url.pathname === '/firmware') {
      if (!authorized(request, env)) return new Response('forbidden', { status: 403 });
      const device = deviceParam(url) ?? DEFAULT_DEVICE;
      const headers = await unitCommand(env, url, device);
      // Only the build armed for THIS unit: two units share the cloud since
      // 1.20.0, and a build for one installed on the other would put the wrong
      // machine, buttons or motor on it.
      const row = await env.DB.prepare(
        `SELECT version, md5, size FROM firmware
          WHERE armed_at IS NOT NULL AND COALESCE(device, '${DEFAULT_DEVICE}') = ? LIMIT 1`
      ).bind(device).first();
      // 204 also covers "the armed build is the one already running", so a
      // device that has just updated is told nothing rather than told to
      // install what it is already running.
      if (!row || row.version === url.searchParams.get('fw')) {
        return new Response(null, { status: 204, headers });
      }
      return new Response(JSON.stringify(row),
        { headers: { ...headers, 'content-type': 'application/json' } });
    }

    if (request.method === 'GET' && url.pathname === '/firmware.bin') {
      if (!authorized(request, env)) return new Response('forbidden', { status: 403 });
      // The version is required and must still be the armed one: disarming
      // between the two requests must stop the download, not serve a build
      // nobody is standing behind any more.
      const row = await env.DB.prepare(
        `SELECT r2_key, md5, size FROM firmware
          WHERE armed_at IS NOT NULL AND version = ? AND COALESCE(device, '${DEFAULT_DEVICE}') = ?`
      ).bind(url.searchParams.get('v') || '', deviceParam(url) ?? DEFAULT_DEVICE).first();
      if (!row) return new Response('not armed', { status: 404 });
      const object = await env.IMAGES.get(row.r2_key);
      if (!object) return new Response('firmware object missing', { status: 404 });
      // The length comes from the object, never from the row: a content-length
      // that disagrees with the body truncates or hangs the transfer before
      // the MD5 is ever checked, turning a bad publish into a mystery. If the
      // two disagree the publish itself is inconsistent — refuse it loudly
      // rather than hand a device something nobody can account for.
      if (object.size !== row.size) {
        return new Response('firmware size does not match the published record',
                            { status: 500 });
      }
      return new Response(object.body, {
        headers: {
          'content-type': 'application/octet-stream',
          'content-length': String(object.size),
          'x-MD5': row.md5,            // the header HTTPUpdate verifies against
        },
      });
    }

    if (url.pathname !== '/ingest') return new Response('not found', { status: 404 });
    if (request.method !== 'POST') {
      return new Response('method not allowed', { status: 405, headers: { allow: 'POST' } });
    }
    if (!authorized(request, env)) return new Response('forbidden', { status: 403 });

    const reason = url.searchParams.get('reason') || 'periodic';
    if (!REASONS.has(reason)) return new Response('bad reason', { status: 400 });

    // Reject on the declared length before reading, so an oversized body is
    // never pulled into memory. The check after the read still stands for
    // clients that send no content-length.
    const declared = Number(request.headers.get('content-length'));
    if (Number.isFinite(declared) && declared > MAX_IMAGE_BYTES) {
      return new Response('image too large', { status: 413 });
    }

    const body = await request.arrayBuffer();
    if (body.byteLength > MAX_IMAGE_BYTES) {
      return new Response('image too large', { status: 413 });
    }

    const now = new Date();
    let key = null;
    if (body.byteLength > 0) {
      key = imageKey(now, reason);
      await env.IMAGES.put(key, body, { httpMetadata: { contentType: 'image/jpeg' } });
    }

    await env.DB.prepare(
      `INSERT INTO readings
         (received_at, reason, image_key, flow, state,
          position, step_degrees, press_degrees, uptime_s, rssi, fw, engine, preset, device)
       VALUES (?, ?, ?, NULL, NULL, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    ).bind(
      now.toISOString(),
      reason,
      key,
      intParam(url, 'position'),
      intParam(url, 'steg'),
      intParam(url, 'tryck'),   // signed, only sent for a press
      intParam(url, 'uptime'),
      intParam(url, 'rssi'),
      (url.searchParams.get('fw') || '').slice(0, 32) || null,
      // Content hash of the engine the device was serving. Validated to the
      // shape build_webui.mjs produces rather than stored as sent: it is
      // joined against analyses.engine, and a junk value there would quietly
      // match nothing forever instead of failing loudly.
      /^[0-9a-f]{1,16}$/.test(url.searchParams.get('motor') || '')
        ? url.searchParams.get('motor') : null,
      presetParam(url),
      deviceParam(url)
    ).run();

    /* An update that has landed is no longer pending. Disarming on the
       device's own report — rather than when the download finished — means
       "armed" ends only once the new firmware has actually booted and phoned
       home, which is the event worth recording. A build that bricks the unit
       therefore stays armed, and that is correct: it never landed. */
    const fw = (url.searchParams.get('fw') || '').slice(0, 32);
    if (fw) {
      await env.DB.prepare(
        `UPDATE firmware SET armed_at = NULL
          WHERE armed_at IS NOT NULL AND version = ? AND COALESCE(device, '${DEFAULT_DEVICE}') = ?`
      ).bind(fw, deviceParam(url) ?? DEFAULT_DEVICE).run();
    }

    return new Response(null, { status: 204 });
  },
};
