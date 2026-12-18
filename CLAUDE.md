# EverFlo fjärrkontroll — firmware

Remote control for the flow knob on a Philips EverFlo oxygen concentrator,
built so my mother (limited mobility) can adjust her oxygen flow from her
phone. A camera streams the flow meter; the phone page shows the image and
+/− buttons; an ESP32 drives a stepper that turns the knob via a 3D-printed
friction cup. **The camera image is the source of truth — the human always
verifies visually. Manual override must always work: the motor is
de-energized except during an actual press.**

From late September 2026 she moves to an **Invacare Platinum 9** (1–9 L/min,
a higher maximum than the EverFlo's 5). Same principle — a ball in a tube,
the knob on top — and the same cup fits. Everything tuned for one machine is a
**preset**, chosen when the firmware is built; see "Concentrator presets".
The EverFlo's is kept intact so the unit can go back to it. (It went back to
the EverFlo in October, on 2026-11-02 to an **AirSep VisionAire 5** — see
"The AirSep VisionAire 5 calibration" — and on 2026-11-04 back to the EverFlo,
at a new place, Norrgården: 1.17.0, flashed over USB, recalibrated in 1.18.0;
Hagtorp 11-06..11-20; Norrgården again from 2026-11-20 in a moved camera pose,
1.19.0, recentred as the camera slides (1.19.1-1.19.4) — see
"The EverFlo at Norrgården".
In December 2026 she is on a hospital ward with oxygen from the wall; a
second unit, syrgas-kamera, watches that — see "Two units".)

This is assistive/medical-adjacent equipment intended for real daily use —
not yet deployed (as of Aug 2026). Correctness and predictability beat
cleverness. When in doubt: smaller change, bump version, let the user flash
and verify.

## Hardware

| Part | Details |
|---|---|
| MCU | Seeed XIAO ESP32-S3 **Sense** (OV3660 camera, PID 0x3660; OV2640 also supported by PID check) |
| Driver | TMC2209 clone breakout, standalone/legacy mode (no UART), unmarked — see pin map below |
| Motor | NEMA 17 pancake (17HE08-1004S), 0.9°... driven 1/8 microstep? — see stepsPerPress() in code; default 39°/press, adjustable via /api/steg |
| Motor PSU | MB102 breadboard supply, jumper 5V, barrel input **needs 7–12 V** (1117 regulators, ~1 V dropout) |
| Cup | 3D-printed conical cup on the D-shaft (Ø5.18 bore / flat 4.71), M3 set screw against the flat |
| Light | WS2812D-F5, **one** pixel, colour order **RGB** (not GRB). VCC→XIAO 5V, GND→GND, Din→D3. ~22 mA at the level used. Datasheet WS2812D-F5-1261: VIH 2.7 V, so 3.3 V data into a 5 V pixel is in spec |

### Wifi band (measured on site 2026-08-15)
The ESP32-S3 is **2.4 GHz only**. Put the viewing phone on **5 GHz**: when
both ends sit on 2.4 GHz every byte crosses the congested band twice
(phone → AP, AP → device), and the phone's radio is far worse than the
AP's. Symptom when they share the band: `/bild` trickles in like an old
modem, 6–7 s for a 30 kB frame, while a 5 GHz laptop stays fast at the
same moment. Moving the phone to 5 GHz fixed it outright.

Device-side RSSI is logged with every cloud upload, so the effect of
moving the unit or its antenna can be measured: press a button to force an
upload and compare. Seen so far: −55 to −68 dBm.

### Power architecture (post-mortem law — a XIAO died to teach us this)
- **Logic**: XIAO powered by its own USB-C. XIAO 3V3 → TMC VDD (logic only).
- **Motor power**: MB102 5V rail → TMC VM. **NEVER wire VM from the XIAO 5V pin.**
- **Common ground is mandatory**: XIAO GND + TMC GND + MB102 GND on one rail.
- Breadboard rails are **split in segments** — module, VM jumper and ground
  bridge must share the same segment.

### Pin map
XIAO (USB-C up): left edge top-down D0–D6; right edge top-down 5V, GND, 3V3, D10, D9, D8, D7.

| XIAO | Signal | TMC clone position |
|---|---|---|
| D0 | STEP | red row pos 2 |
| D1 | DIR | red row pos 1 |
| D2 | EN (active LOW) | red row pos 8 |
| 3V3 | VDD | black row pos 2 |
| GND | GND | black row pos 1 or 7 |
| D3 | WS2812 Din (the meter light) — see below | — |
| GPIO21 | onboard LED, **active LOW** (heartbeat 1 s on / 4 s off) | — |

TMC clone rows, position 1 = the "TMC2209 V2.0" text/big-capacitor end,
position 8 = the potentiometer/gold-hole end:
- **Black row (power) 1→8:** GND, VDD, 1B, 1A, 2A, 2B, GND, VM
- **Red row (logic) 1→8:** DIR, STEP, CLK, UART, UART, MS2, MS1, EN
- Motor coils: black+blue = coil A → 1A/1B; green+red = coil B → 2A/2B.
- VREF ≈ 0.6 V (pot center vs GND, measured with VM powered, motor unplugged).

### The meter light (v1.10.0)
One WS2812D-F5 pixel on **D3**, aimed at the flow meter. VCC→XIAO 5V,
GND→GND, Din→D3, ~22 mA at the level used. Dupont jumpers, like everything
else in the rig — nothing here is soldered — and the pixel's three are taped
down, so that end is the least likely in the build to work loose. That 5V pin is USB VBUS and 22 mA
is not what iron rule 1 is about — that rule is the motor rail, which is amps
and still comes from the MB102 alone.

**It replaces the desk lamp.** The unit stands in the kitchen (that is the
point of a remote control), and a small desk lamp has been burning on the
meter around the clock so the night picture is readable. So constant light is
already the accepted state of the room, and `LED_ALWAYS_ON 1` is the default
for the detector's sake, not for convenience: in daylight the ambient
dominates and the pixel is a small fixed addition, whereas a light that comes
and goes would put every frame in one of two lightings on top of an ambient
that already varies. One lighting is the only thing a calibration can be
bound to. Set `LED_ALWAYS_ON 0` if it turns out too bright for a kitchen at
night — the conditional path (lit 3 s after a capture, 60 s after a UI
heartbeat, `LED_SETTLE_MS` before a cold capture) is compiled in and tested.

- **One brightness, `LED_LEVEL 50`** (~20%, neutral white; 153 was the first
  guess, 50 was chosen on the rig 2026-08-22). A dim idle plus a
  bright flash per frame is the obvious design and the wrong one: the control
  panel polls `/bild` at 1 Hz, so it would strobe over the meter, and every
  analysed frame has to be lit identically anyway.
- **Colour order is RGB, not GRB** for this part (`LED_ORDER`). It is only
  observable through `/api/led-test` — the working light is white, where
  R=G=B. If the test shows green where the code says red, switch
  `LED_ORDER` to `LED_COLOR_ORDER_GRB`.
- **No library.** The ESP32 core 3.x ships `rgbLedWriteOrdered()`, which is
  the same RMT driver with the colour order as a parameter. Adafruit_NeoPixel
  would add a dependency the IDE and every build host has to have installed,
  for nothing. (`neopixelWrite()` also exists but is deprecated in core 3.3.11
  and logs a warning per call.)
- **The cloud upload is lit too**, not just `/bild`. `uploadFrame()` takes its
  own frame from `loop()`, with nobody watching. Leaving it dark would mean
  every periodic frame is captured in the wrong light and refused by the
  contrast gate — the archive going dark exactly where it is the only record.
- **The pixel is written from two FreeRTOS tasks** (the port-80 httpd task and
  `loop()`), so every write holds `ledMutex` — including the compare in
  `ledApply()`, which both tasks run. The pixel is also rewritten every
  `LED_REFRESH_MS`: a WS2812 latches what it was last sent with no readback,
  so a frame corrupted by the stepper switching a few centimetres away would
  otherwise stay wrong until a reboot while the firmware believed the meter
  was lit.
- **The colour test advances on loop time, not on the clock.** `loop()` blocks
  for seconds inside `uploadFrame()`'s TLS POST and up to a minute inside
  `checkFirmware()`, so a step derived from `millis() - start` skips colours —
  or finds the test already over on its first pass and logs "done" having
  shown nothing. Tapping the button five seconds after a press, while the
  press upload is going out, is the way to hit it. Running long is harmless;
  a skipped green reads as "the batch is GRB" and costs a reflash and a drive.
- **`LED_ALWAYS_ON 0` does not light the port-81 stream.** `h_stream` captures
  without stamping `lastCaptureAt`, so a direct viewer of `:81/stream` sees a
  dark meter unless something else is lighting it. No shipped UI uses the
  stream, so this is left alone rather than given the LED a third writing
  task — but know it before debugging over that port with the flag flipped.
- **`/api/led-test` does not block.** All port-80 handlers share one task, so
  a four-second colour cycle inside the handler would freeze the +/− buttons
  with it. It sets a flag, answers `{"ok":true}` at once, and `ledTestUpdate()`
  in `loop()` runs the sequence.
- Endpoints, all CORS: `GET /api/ui-pulse` → `{"ok":true}`, no PIN (passive,
  and the cross-origin control panel cannot know a PIN — same reasoning as
  `/api/status`); `GET /api/led-test` → `{"ok":true}`, PIN-checked;
  `GET /api/light` → `{"on":,"level":,"rgb":,"standard":,"always":}`,
  PIN-checked. Both UIs call `/api/ui-pulse` every 20 s while visible.
- **`/api/light` is RAM only, same contract as `/api/steg`** — `?on=0|1`,
  `?level=0..255`, `?rgb=RRGGBB`, and every restart puts `LED_LEVEL` and white
  back. That revert is the whole safety model: a level is picked by watching
  contrast and ambiguity move on the control panel, not by taste, so the
  slider has to be free — but the calibration is bound to one lighting, so a
  unit left in a half-finished experiment reads wrong. Here the way out is a
  power blip rather than a trip. The panel says "AVVIKER från det
  inkompilerade ljuset" in red whenever the values differ, and every change is
  written to `/log`, because a non-default light is what explains a week of
  odd readings. **What a session finds gets baked into `LED_LEVEL` and
  reflashed** — it is not left living in RAM.

**The light invalidates the calibration.** A new labelled sweep is required,
and it must be taken in exactly the lighting the system will then run in — so
if the desk lamp is going away, the sweep happens with the lamp off and the
pixel on. Sweeping with both and running with one bakes in a lamp that is not
there any more.

### Iron rules (never violate, never "optimize away")
1. VM never from the XIAO. 2. Beep-test the EN wire (D2 ↔ red pos 8) after any
   rewiring, before power. 3. Never plug/unplug motor or any wire under power.
4. EN idles HIGH (motor free) — that IS the manual override; never hold the
   motor energized outside an actual movement.

## Firmware architecture (v1.9.0)

Single sketch `everflo_remote_control.ino`. Key pieces:
- **WiFiManager**: portal SSID "Syrgas-setup", 15 s × 3 connect attempts,
  120 s portal timeout, restart on failure. `wifiWatchdog()` in `loop()`
  heals runtime drops (3 × 15 s reconnects → `ESP.restart()`).
- **mDNS**: `syrgas.local`.
- **Device page** (v1.15.2): the reading sits in a box of fixed height,
  centred, so the buttons do not move when it turns into a two-line state —
  "4,75 (max)" over "L/min — högsta läget" jumped them a line under her
  finger. Only "Osäker" (three lines) is taller.
- **Device page** (v1.15.0): + does not turn while the screen shows the Max
  state — `press()` and `pressFlow()` say "Flödet är redan på max – ratten
  vrids inte högre" instead. The operator's call for the VisionAire, whose knob
  takes the ball only a little past 4.75, so pressing on only loads the cup and
  the motor; every machine's Max is the top of what it may be set to, so it
  applies to all of them. It blocks only while the screen shows Max: a
  refused, unsure or stale frame, one asked for before the motor stopped, or a
  turn that went through clears it, so an unknown never locks anything, and minus always turns. It
  trusts that + raises the flow — check DIRECTION on a new machine before she
  relies on it. The firmware does not know the reading, so
  this is the page's rule; the control panel does not have it.
- **Device page** (v1.14.4): after a press that the device accepted, the page
  compares the frame from just before it with the first one requested 2.5 s
  after the motor stopped, and if nothing moved it says "Ingenting rörde sig
  när du tryckte – motorn får kanske inte tag i ratten …". The firmware has no
  motor feedback and logs the turn it asked for, so on 2026-10-19 a knock that
  unseated the unit (and tipped the camera) left every press logged as a turn
  while the cup stood still — her buttons just did nothing. The comparison is
  on PIXELS, not the reading, because the same knock moves the camera and the
  engine then refuses every frame: the largest 16x16-block change of mean gray
  after matching overall brightness, warning under 8. Over the 43 presses of
  2026-10-18/19 (each frame against the upload before it, minutes apart): the
  two after the knock 3.1-4.2, every one that moved the ball 13.4-154 — and a
  third warning, 5.4, a -39 at 05:36 local that moved nothing either, before
  the knock and in the same direction as the press before it (so not slack).
  A hand in the frame counts as movement (no warning: the safe side); a turn
  that moves nothing (knob at its stop, machine off, slack) warns, and the
  text says only what was seen. No check when the frame before the tap is over
  2 s old, when the press failed or timed out (a flow press: unless every part
  went through), or when no frame arrives within 10 s of the motor stopping.
  Information only, like everything on her page: nothing is locked.
- **Device page** (v1.14.3): an AMBIGUITY refusal ("två lika starka
  kandidater") shows "Osäker" with both candidates — the stronger one large,
  "eller <the other>" under it, in amber — instead of only the reason text.
  The operator's call (2026-10-18): the ball is usually one of the two, and
  she can tell which from the picture. `judge()` returns `candidates` for that
  gate only (each through the same Max/bottom states); every other refusal
  still shows no value, since nothing was measured. It stays `ok:false`:
  nothing steps from it, and on the Platinum's 6741-6747 the WEAKER candidate
  was the ball, which is why it is never shown as one number.
- **Device page** (v1.8.4): the only technician link left is "Starta om
  enheten", the documented remote-recovery path. Zeroing the counter moved
  to the control panel: the patient never needs it, it sat behind a confirm
  dialog on the page she uses daily, and the counter it resets is
  informational — the cloud log now carries the actual signed turn of every
  press, which is a better record than a count of presses of unknown size.
- **Device page** (v1.8.0): picture, the reading, then MINDRE and MER side
  by side. The reading is computed **in the phone**: the device serves the
  detection engine at `/motor.js` straight from flash, and the page draws
  `/bild` into a canvas, orients it the same way the control panel does,
  and runs `analyze()`/`judge()` once a second. Nothing to transfer to a
  phone — she just opens `syrgas.local`. The engine is a separate asset on
  purpose: `h_index` copies the page into a String per request, and ~90 kB
  of engine would not fit in heap, and it is requested as
  `/motor.js?v=<FW_VERSION>` so a version bump busts its year-long immutable
  cache. When the engine refuses, the page shows
  its Swedish reason instead of a number, and a stale frame clears the
  number as well as dimming the picture — a number that outlives the frame
  it came from is the one thing this page must never show.
- **Device page** (v1.7.4): picture, then MINDRE and MER side by side
  (minus left, plus right). No position counter — it is informational only,
  drifts as soon as the knob is turned by hand, and a number that looks
  authoritative next to the picture invites trusting it over the picture.
  The page therefore no longer polls `/api/status` at all.
- **Web server port 80**: `/` (UI), `/api/plus`, `/api/minus`,
  `/api/nollstall`, `/api/omstart`, `/api/status`, `/api/steg`,
  `/api/ui-pulse`, `/api/led-test`, `/api/light`, `/api/forget-wifi`, `/log`,
  `/bild`. All JSON APIs and `/bild` send `Access-Control-Allow-Origin: *`
  (since v1.7.1) — the companion `everflo_control_panel.html` runs from a
  different origin and depends on it. See the Web UI section.
- **`/api/steg`**: GET returns `{"steg":N,"min":4,"max":180,"standard":39}`
  (degrees per press); `?v=N` sets it, clamped to compiled 4..180, RAM only
  (reboot = compiled default `DEG_PER_PRESS`). Invalid/negative/empty `v`
  is ignored.
- **Stream server port 81**: `/stream` MJPEG, viewer-kickout via
  `stream_gen` (newest viewer wins), `lru_purge_enable`, 5 s send/recv
  timeouts. The main page does NOT use it — it polls `/bild` (relative URL)
  ~4 Hz, chained via `onload` with 1 s error backoff. Keep it that way:
  Safari+mDNS on port 81 is flaky and a wedged stream must never take down
  the UI.
- **Stale-image warning** (v1.7.1): the device page dims the picture and
  covers it with a red banner after 5 s without a fresh frame. The +/−
  buttons stay enabled on purpose (decided 2026-08-15): locking them would
  remove the remote control exactly when something is wrong, and the
  physical knob is at the patient's home, not the operator's. Warn hard,
  do not lock.
- **Camera**: `CAMERA_GRAB_WHEN_EMPTY`; `KAMERA_VFLIP`/`KAMERA_HMIRROR`
  defines exist; display rotation is done in the page CSS
  (`rotate(90deg) scaleX(-1)`), not in the sensor.
- **Position counter** `position` persisted via Preferences; survives power
  loss (verified). Informational only since v1.7.0 — MIN_LAGE/MAX_LAGE
  removed (manual knob turns / cup slip made them unreliable; the camera
  is the source of truth).
- **`DIRECTION -1`** (verified on-site): flips motor direction for both
  buttons; never "fix" direction by swapping button handlers — that inverts
  counter semantics.
- `FB-OVF` log lines from cam_hal are harmless (frame buffer overflow when
  frames outpace the viewer).

## Conventions

- **Language split** (since 2026-08-15, was all-Swedish before):
  - **English**: identifiers, comments, serial/`/log` messages, commit
    messages (the last of these since 2026-08-17).
  - **Swedish**: every string the operator or patient reads — the device
    page, the control panel UI, the `judge()` reason texts. She does not
    read English. Never translate these.
  - **English**: file names, the sketch directory, and cloud resource
    names (D1 `everflo`, R2 `everflo-images`). Arduino constraint: the
    sketch folder and the `.ino` must share a name, so renaming one means
    renaming both — and IntelliJ then has to reopen the project.
  - **Unchanged, in either language**: wire formats. URL paths
    (`/bild`, `/api/nollstall`, `/api/omstart`, `/api/steg`), JSON field
    names (`lage`, `steg`), the NVS key `"lage"`, and the localStorage
    keys (`ev_logg`, `ev_host`, `ev_rot`, `ev_spegel`). Renaming the NVS
    key loses the stored position; renaming the rest breaks the control
    panel or the user's saved settings.
  - **Still Swedish, deliberately**: the saved calibration image prefix
    `bild_<flow>L_<timestamp>.jpg`. The existing labelled dataset and the
    (external) test suite parse it. Change it only together with a fresh
    labelled sweep, and say so out loud when you do.
- **Bump `FW_VERSION` on every behavioral change, including engine-only
  changes** — the page footer shows it, it is how the user verifies a flash
  actually took, and it is also the cache key for the engine: the page loads
  `/motor.js?v=<FW_VERSION>`, which is served immutable for a year. Forget the
  bump after an engine change and a phone that cached the old engine keeps
  running it after a correct flash. That happened on 2026-08-16 — three
  recalibrations landed while the version stayed 1.8.9.
- **Minor vs patch** (rule adopted 2026-08-22, because there had not been
  one): **minor** when flashing is not the whole job — new hardware, a new
  library, or a recalibration is required. **Patch** when flashing is all
  there is to do. 1.7.0 and 1.8.0 fit it in hindsight (new API contract; the
  page began computing a reading); 1.9.0 did not — it was a bug fix, and the
  only thing pushing it over was habit, since 1.8.10 was available. These
  fields are numbers, not digits, which is also what makes 1.10.0 a step up
  from 1.9.7 rather than a step back. Nothing sorts them anyway: the
  firmware, the Worker and `publish_firmware.mjs` all compare for equality
  only — so the rule is for humans reading the log, and its only real duty is
  to say "this one needs more than a flash".
- One focused change per commit; commit message style for firmware changes:
  `v1.7.x: short description`. No wholesale refactors.
  **Commit messages are English** (since 2026-08-17; earlier history is
  Swedish and stays that way). They sit with the code, not with the patient.
- `loop()` must stay non-blocking (heartbeat + wifiWatchdog + button debounce
  live there). No `delay()` in handlers beyond the existing brief ones.
  Two deliberate exceptions, both updates: `ArduinoOTA.handle()` blocks for the
  whole transfer once one starts, and `checkFirmware()` blocks for the whole
  download. The heartbeat freezes and the watchdog pauses for that minute. It
  is accepted because an update is a bounded, human-initiated act and the
  device has nothing better to do — see the OTA sections. Do not copy the
  pattern for anything periodic.
- Backward compatibility: `/bild`, `/api/plus`, `/api/minus` are consumed
  by the companion `everflo_control_panel.html` (fire-and-forget no-cors)
  — do not rename or change semantics.
- Safety in code: never move the motor without an explicit user action;
  never leave EN low after a movement.

## Build & flash

Arduino IDE (or arduino-cli): board **XIAO_ESP32S3**, **PSRAM: OPI PSRAM**
(camera requires it). Libraries: WiFiManager (tzapu), ESP32 core (camera,
Preferences, Ticker, ESPmDNS bundled).

Post-flash checklist (serial 115200):
`=== EverFlo remote control v1.7.x starting ===` → `Camera OK` (PID logged) →
`Connected! IP: ...` → `Stream server: port 81 OK` → `=== Ready ===`;
LED heartbeat 1 s/4 s; page loads, footer shows the new version; `/bild`
returns a JPEG; +/− move the motor and `Position:` logs tick.

Since v1.10.0 also: `Light: WS2812 on D3, constant` in the boot log and the
pixel actually lit, then the control panel's "Färgtest" (with CONTROL_AUTH 1
a plain browser visit to `/api/led-test` is refused: it must be signed) —
red, green, blue, white, one second each. **Green where the code says red means
the batch is GRB**: switch `LED_ORDER` to `LED_COLOR_ORDER_GRB` and reflash.

Claude Code can compile-check, but **every change must be flashed and
verified by the user before it reaches the unit at my mother's** — it will
run unattended there. Remote recovery exists (the "Starta om enheten" link on
her page, which signs the request; `/api/omstart` typed into a browser is
refused under CONTROL_AUTH 1), USB power-cycle is the manual fallback.

## Web UI (balldetector.js, build_webui.mjs, two HTML pages)

Architecture: the firmware serves its own minimal control page
(camera picture + buttons) at syrgas.local. The HTML files in this
repo are NOT served by the device — they are companion pages opened
directly in a phone/desktop browser, talking to the device cross-
origin. `everflo_control_panel.html` polls `http://<host>/bild`,
analyzes frames in JS, shows flow, drives the knob motor via
`/api/plus|minus`, logs data, and saves labeled calibration images
(`bild_<flow>L_<timestamp>.jpg`). `everflo_image_diagnostics.html`
analyzes saved images offline with per-gate diagnostics.

Two shell invariants (both are bug fixes — do not "simplify" them away):
`saveImage()` repaints the canvas from the last clean frame before
export, because the green detection marker is drawn inside the ball
band and would otherwise be burned into the calibration images. Any
path that fails to produce a fresh valid reading (lost contact, failed
analysis) must clear the big number and `lastFlow` — a stale value
left on screen reads as current and would also be logged with a fresh
timestamp.

CORS is load-bearing: because the pages run from a different origin,
`/bild` must keep sending CORS headers (Access-Control-Allow-Origin)
or canvas getImageData is blocked and all flow analysis silently
breaks. Any new endpoints the pages read need the same headers —
`/api/steg` already sends them (v1.7.0). Motor calls use no-cors and
are fire-and-forget by design.

### Calibration is baked in — do not regenerate casually
**The numbers in this section and in "Engine invariants" are the EverFlo's
KITCHEN calibration (2026-08-22), history since 1.14.1** — the reasoning
holds, the values do not. The EverFlo's current ones are in its preset and in
"The EverFlo again"; the Platinum's in its own sections.

Both files embed a reference image (median of the 23 labelled frames of the
2026-08-22 sweep, 20:06-20:14, taken under the WS2812 at level 50 in a dark
kitchen, 8-bit grayscale — the engine converts to gray as its
first step, so color would only triple the file for data it discards) and
a quadratic y->flow calibration bound to the exact camera pose and 4:3
aspect ratio at calibration time. A physical camera move, refocus, or
aspect change invalidates it: a new labeled sweep ("Spara bild") and
regenerated constants are required. Rotation/mirror changes are
lossless and compensated by the UI rotation control instead — never
change firmware camera settings (resolution, hmirror, vflip, format).
The camera was moved and everything regenerated on 2026-08-16; the
earlier sweep and its `0.1L` mislabel no longer apply.

**A lighting change invalidates it too.** Done for the WS2812 on 2026-08-22:
new sweep, new reference, new bands, new curve. Take any future sweep in
exactly the lighting the unit will then run in — a reference that averages two
lightings bakes in one that is about to go away.

Measured over that sweep: mean error 0.030 L/min, worst 0.110 — and that worst
is a single frame whose label disagrees with its own neighbours by 0.1
(y=316.8 interpolates to 2.40 between its 2.0 and 2.5 neighbours; the engine
says 2.41 and the label says 2.3), so worst against the rest is 0.059.
Margins: contrast 0.173 (gate 0.10), ambiguity 15.9x (3.0), registration
**0.982** (0.75), spread 38 (75). Registration is the one to note — the
previous calibration's worst frame sat at 0.783 against a 0.75 gate, i.e. on
the edge, and CLAUDE.md said so as "where this will break next". The new
camera pose with its own light is nowhere near it, and every frame reports
zero tilt deviation and under a pixel of dx/dy.

The bands moved with the camera: ball 246..278 -> **253..285**, anchor
222..250 -> **233..261**, window 120..455 -> **125..445** (YBOT was 466 for
one night — see "Daylight is a second lighting regime"), BASE_TILT
-0.0209 -> **+0.066** (3.78 degrees, confirmed against a line drawn along the
tube by hand: 3.7). Each was measured over the sweep, not carried over — see
the comments at each constant for what was tried and what it cost.

### Daylight is a second lighting regime, and the night reference refuses it
Discovered the first morning after the WS2812 calibration (2026-08-23).
As daylight grows, auto-exposure rebalances and the scene stops matching the
night reference two ways, on different schedules:

- **At dawn (~06:15-06:50)** the LED's glow at the tube's foot goes darker
  relative to the reference and reads as a rival blob ramping through
  y 446..465 — through the resting ball's rows. Fixed in v1.10.9: YBOT
  466 -> 445 evicts the ramp, costs nothing measurable (sweep identical down
  to YBOT 440; the clipped resting ball still reads 0.20 -> "Under 0,3"; the
  patient's flows are 1.5+ by decision 2026-08-23). Buys ~45 min at dawn and
  the mirror of it at dusk.
- **In full daylight (from ~07:00)** registration itself collapses, 0.98 ->
  0.60, because the whole scene is lit differently. No peak window fixes
  that, and the reg gate is RIGHT to refuse: at reg 0.6 dy cannot be
  trusted, and a plausible number with an untrustworthy dy is the one output
  this engine must never produce. Do NOT lower the gate — it was chosen by
  the negative suite (occlusions must be refused), not by the sweep.

**The fix for daytime is a second reference, not a lower gate.** Nearly all
of a calibration is geometry — CAL, bands, tilt, window are bound to the
camera pose, which did not move (dx=0.0 all morning). Only REF_PNG is bound
to the lighting. So REF_NIGHT and REF_DAY share every constant; the engine
tries both and keeps the one that registers best. Hypothesis tested
2026-08-23 against the morning's own frames: a pseudo-reference built from
eight bright frames took registration from 0.60 to 0.98-0.996 and dissolved
the rival entirely (it is a night-reference artefact, not a thing in the
scene). The residual failures were contrast 0.08-0.09 — a ghost ball baked
into the pseudo-reference because the bright frames all had the ball at one
position, which is precisely what a real REF_DAY must avoid.

**Done the same day, in v1.10.9** — the 2-3 days of collection turned out
unnecessary because the morning's own press window (06:51-07:16) had the knob
being turned through half the scale: fifteen uploaded frames with the ball at
varied positions, median-erased exactly like a sweep. REF_PNG_DAY sits next
to REF_PNG in `balldetector.js`; analyze() runs both and keeps the better
registration; the result carries `ref:'natt'|'dag'`. Measured on all 57
frames then available: the night sweep picks night 23/23 with readings
unchanged to the last digit, and the morning corpus reads 34/34 with a
seamless handover — night takes pre-dawn, day takes the rest, the known
1.75-span reads 1.72-1.75 across the boundary. `validate_engine.mjs` loads
BOTH references now, so a day reference that out-registered night on night
frames would surface as reading drift rather than hide behind the harness.

**Validation debt, still open:** afternoon and evening sun angles are
untested (the corpus ends 09:00), and the 2026-08-16/17 history says low sun
is exactly when artefacts appear. Frames accumulate every 15 minutes; score
them offline before trusting a full day. Failure looks like refusals, not
wrong numbers — the gates are unchanged. Building a REF_DAY from uploads
needs the ball at VARIED positions in the stack: a cluster at one position
leaves a ghost ball that eats contrast at exactly that row (measured:
0.08-0.09 against the 0.10 gate).

### Evening is a third regime (v1.10.11)
Late afternoon and dusk are neither day nor night: low sun through the window,
and the LED's share of the light rising as it fades. Against REF_DAY the
evening frames read HIGH as registration slid toward 0.8, and the gates began
taking frames by fractions — id 1519 missed registration by 0.014 with a
hidden 4.75 against its neighbour's 4.74, id 1521 missed contrast by 0.008
with a hidden 4.05 against 4.03. Seven of the eight refusals were confirmed
against the pictures by the user before this went in.

It is not only availability: id 1516 put the ball at y=337 where its span
neighbours sat at y=342. A five-pixel POSITION error, not a calibration
offset — that is what a reference from the wrong regime does once
registration is poor enough, and it is why the fix is a reference rather than
a looser gate.

`analyze()` now walks a list of references (`refList()`) instead of a pair, so
a fourth costs one line. Selection is by best registration, and the result
carries `ref:'natt'|'dag'|'kväll'` — with one exception added in v1.10.12,
see "When the best-registering reference refuses, ask the next" below. Cost is one registration search
per reference; the flatfield, which dominates, is computed once and shared.

Measured over 482 frames — the 23-frame night sweep and both upload corpora:
night sweep unchanged (mean 0.029, worst 0.110, 0 refused, night wins 23/23),
23-24 Aug 135 -> 137 of 140 read, 24-26 Aug 313 -> 319 of 321. No frame lost
anywhere, no reading moved.

**A caution about span "truth", learned here.** A claim like "the neighbours
say 2.02" is worthless if the neighbours came from the candidate engine — that
is circular. When a whole span shifts together the span cannot say whether the
shift is right; only the tube can. The user caught exactly this mistake in a
draft of this note.

### When the best-registering reference refuses, ask the next (v1.10.12)
`analyze()` sorts the references by registration and takes the best, exactly as
before. What is new is one branch: if `judge()` refuses that one, the next best
is tried, then the third, and the first that passes EVERY gate on its own
answers instead. The result carries `fallback:true` when that happened.

**Why registration alone is not enough to pick a reference.** It is measured on
the ANCHOR band, the scale ticks at x 233-261. The ball band is at x 253-285,
and the artefact that actually decides these frames sits at the foot of the
tube where the LED is. The two are decoupled: a reference can match the ticks
best by a thousandth and still be wrong about the foot. At dawn on 2026-08-30,
frame 2386 had night 0.901 against day 0.897 and read 1.61; frame 2387,
fifteen minutes later and 1.4% brighter, had night 0.899 against day 0.900 and
was refused. Day refused every frame in that window; night read all of them.
A thousandth decided between a reading and a refusal, and the losing reference
had the answer.

**It cannot change a reading, only produce one that was missing.** The best
registration still answers whenever it can, so no accepted frame is affected —
verified on 1013 frames, largest movement 0.00005 L/min, which is rounding.
The night sweep is unchanged to the last digit and night still wins 23/23.

**What it spends is the protection of being asked once.** A frame that must be
refused now has to be refused by all three references instead of one, so the
false-accept surface is as wide as the reference list (five on the Platinum
since 1.13.0) rather than one.

The 78 wrong-pose frames in `test/negative-old-poses/` DO exercise that, which
is worth stating precisely because an earlier draft of this section claimed the
opposite. Instrumented 2026-09-11: all 78 enter the fallback loop, none is
rescued, and the highest registration any non-top reference reaches is **0.664
against the 0.75 gate** — 0.086 of headroom. Two of the 78 have a top
reference above the reg gate (refused by ambiguity and by spread, as the
per-gate table above says), so for those the other two references are judged
on all five gates and still refuse. What the set cannot speak for is an
occlusion, a garbage frame or a wrong rotation; those are not built yet, and
`--expect-rejected` takes unlabelled images precisely so they can be.

Measured: 2026-08-22..09-05, 40 refusals of 1431 -> 7; 09-05..09-11, 26 of
1053 -> 9. No new refusals in either. The 9 that remain are one hour on
2026-09-07 with a second lamp lit — see the note above about what an
invalidated lighting looks like. Every rescued reading was checked against its
press span or against the signed turn the device logged: 17 of 17 agree, and
the 2026-09-09 evening sequence reproduces nine consecutive logged turns with
the right sign and magnitude.

**Only from a near-tie, since 1.12.4.** A reference that registers more than
`FALLBACK_REG_GAP` (0.05) worse than the best is not asked. At dusk on
2026-09-29, with the Platinum switched off, 'kväll' registered 0.92-0.94 and
refused the resting ball (contrast 0.07-0.10), and 'dag' at 0.84-0.86
answered 1.42-1.65 L/min through the fallback with every gate green — the
dusk-dark lower tube read as a broad ball against a daylight reference. The
eight EverFlo rescues still stored under engine e3a28634 were 0.008-0.037
apart, the dawn case above a thousandth. The older EverFlo rescues (the 40
-> 7 and 26 -> 9 above) were not re-measured; any of them that were farther
apart now refuse again, which is the safe direction. On the Platinum it also
refuses three frames of the evening sweep that 'dag' used to answer 0.2-0.3
off their labels (see the Platinum section). The EverFlo gaps were recomputed
from the eight images, not read from D1: `analyses.quality` keeps only the
chosen reference's registration.

**The rejected alternative, and why.** The other candidate was to measure
ambiguity and spread on the ball rather than on the whole profile — a rival
counts only if it is narrow enough to be a ball. It scored slightly better on
the older corpus (4 refusals against 7) and slightly worse on the newer (11
against 9), and it moves no reading at all, which is its real attraction. It
was not taken because it loosens the ambiguity gate, and measuring each gate
independently over the 78 wrong-pose frames shows ambiguity is never the only
gate refusing any of them: the set cannot say whether loosening it is safe.
Revisit once the occlusion cases exist.

### The engine has one source: `balldetector.js`
Edit the detection engine **only** in `balldetector.js`, then run
`node build_webui.mjs`. The script inlines it verbatim into both HTML
pages between the `ENGINE:BEGIN`/`ENGINE:END` markers, generates
`balldetector_js.h` for the sketch to serve at `/motor.js`, and verifies
the two page copies came out byte-identical. Since 1.14.8 the header holds
one variant of the engine per machine, picked by `CONCENTRATOR` (so the sketch
includes it after that block): the whole source with the OTHER machine's
`REF_PNG_*` constants set to null. A build only ever drives one machine and
the references are the bulk of the engine — the Platinum's five were 0.80 MB of
an EverFlo build at 96% of the OTA slot. `ENGINE_VERSION` stays the hash of the
full source, so the admin page (which, like the pages, keeps every reference)
still recognises the device's readings as its own engine's. A reference
constant must be named `REF_PNG_<MACHINE>_…` with the machine in the script's
`VARIANTS`, or the build stops. The header is generated too,
so an engine change reaches the device page only after a reflash. `node build_webui.mjs --check` exits
non-zero when a page is out of date — run it before committing.

Everything between the markers is generated and will be overwritten
without warning. Do not hand-edit it.

The pages remain self-contained single files on purpose (the engine and
the ~100 kB `REF_PNG` are inlined, not linked): they are opened straight
from the filesystem on a phone, where a relative `<script src>` does not
load reliably. Duplication is therefore deliberate — but generated.

Why this matters: when the engine was hand-maintained in two places, a
partial rename left `judge()` reading `T.kontrast` while `T` defined
`contrast`. The comparison became `value < undefined` — always false —
and that quality gate silently stopped rejecting anything (2026-08-15).

### Concentrator presets (v1.10.13)
Everything bound to ONE machine seen from ONE camera pose is a preset:
`PRESETS` in `balldetector.js` holds the bands, peak window, `BASE_TILT`, the
y→flow curve, the Max and bottom states with their Swedish texts, the device
page's display crop (`VIEW_X/VIEW_W`) and the lighting references. The sketch
holds the rest of it: `DEG_PER_PRESS`, `STEP_MEDIUM`, `STEP_LARGE` (her three
button sizes), `DIRECTION` and `LED_LEVEL`, in one block per machine. The light
level belongs there because the references were built under it: switching back
to the EverFlo must bring back the 50 its references were taken at.

A calibrated preset must be complete. `usePreset()` refuses one with a curve
and any field left null (only the display crop may be null) or no references —
null compares as 0, so a null `LOW_FLOW` would silently stop the bottom state.

**Chosen in the build, and only there**: `#define CONCENTRATOR` in the sketch.
Not on the page, not over the API — she cannot switch it, and neither can a
stray request. A machine swap is a visit anyway (cup, mount, camera, light),
and a build is the one place a wrong choice cannot quietly persist. Switching
back is that line, a `FW_VERSION` bump, and a flash.

How each consumer learns the preset — and none of them has a default:
- **Device page**: the firmware writes it into the page (`%PRESET%`).
- **Control panel**: asks `/api/status`, which carries `"preset"` and her three
  button sizes (`"buttons"`) since 1.10.13; the panel fills its step fields from
  them. Firmware that does not say is older, and every older build drove an
  EverFlo — history, not a guess. The panel asks again whenever contact drops,
  because a reflash onto another machine is exactly when it does.
- **Admin page**: per row, from `readings.preset`, which the device sends with
  every upload. NULL is EverFlo only when the row's `fw` predates 1.10.13 (the
  rule is `tools/preset_of.mjs`, imported by the Worker and both tools); a
  NULL from newer firmware (an ingest Worker deployed out of order) names no
  machine and is refused, like a malformed report, which ingest stores as `?`.
  Not backfilled. The engine's preset is one global, so `analyse()` selects it
  again with nothing awaited before `analyze()` — a sweep and a row click run
  concurrently.
- **Diagnostics page**: a select, since it reads saved files with no device. It
  opens on the last choice (EverFlo the first time) — the one place with a
  starting value, and it is on screen.
- **Harnesses**: a `PRESET` file in the test directory (`validate_engine.mjs`),
  or the per-row preset in `meta.json` (`score_uploads.mjs`, one machine per run).
- **`publish_firmware.mjs`** reads the preset out of the `.bin` (its boot-log
  string) and records it. `arm` compares it with the machine the unit last
  reported and refuses a mismatch without `--switch-machine`: switching back
  over the air is legitimate, a rollback that happens to pick the other
  machine's build is not. `publish` refuses a second machine under one version
  (the R2 key has no machine in it). `ota_flash.sh` shows both and warns.

**What the Max state says is the preset's** (1.15.0): `MAX_LABEL` and
`MAX_UNIT` — "Max" / "över skalans slut" on the EverFlo and the Platinum,
whose Max is past the printed scale, "4,75 (max)" / "L/min — högsta läget" on
the VisionAire, whose Max is the knob's end. `judge()` returns them as `label`
and `unit`, and every page shows those.

**NOT in a preset**: the algorithm and the quality gates — `T`, `TILTS`,
`SEARCH`, the flatfield. A gate per machine would be a place to lower a
threshold until a new calibration "works".

**An uncalibrated preset refuses, it does not guess.** `platinum9` is empty
(nulls, no references) until its sweep exists. `analyze()` returns
`uncalibrated:true`; `judge()` says "inte kalibrerad för den här
koncentratorn". The device page shows the whole frame with the buttons and no
number, which is what aiming a camera at a new machine needs. The admin page
does not store those refusals — they say nothing about the frames.

**How the move was verified**: the functions that do the work were not touched.
`usePreset()` assigns the same names (`XL`, `CAL`, …) the constants had, so on
413 frames — the sweep, the 78 negatives and 312 uploads covering all three
references and two fallbacks — every field of `analyze()` and `judge()` came
out bit-identical to v1.10.12. The engine hash changed anyway, so the admin
page will offer to re-analyse everything once.

**Deploy order, because the ingest INSERT names the new column**: run both
`ALTER TABLE`s in `cloud/schema.sql` first, then deploy ingest and admin, and
only then flash 1.10.13. Ingest before the ALTER fails every upload; firmware
before the new ingest stores NULL presets, which the admin page then refuses.

### Calibrating a new concentrator
The EverFlo calibration of 2026-08-22 is the template; its notes above say why
each number is what it is. In order:

1. **Firmware.** Set `CONCENTRATOR`, bump the MINOR version (a recalibration is
   part of the job) and flash — the unit has to be on the machine before its
   knob can be measured. Then check that + turns the flow UP, measure the step
   sizes against the ball as was done 2026-08-16, write them into the
   machine's block, bump and reflash. Until then the buttons turn by EverFlo's
   sizes on a knob of another pitch, so watch the picture on every press.
2. **Camera and light.** Aim with the device page, which shows the whole frame
   until a preset has a crop. Settle the LED position and level BEFORE the
   sweep, and write the level into the machine's `LED_LEVEL` — the light is part
   of the calibration.
3. **Sweep.** With the control panel's "Spara bild", in the lighting it will run
   in: the resting stop (`0_min`), every half L/min from the lowest mark to the
   top, the top mark (`<n>_max`) and one past the red line (`over_max`). Put the
   frames in `test/<preset>-sweep-<date>/` with a `PRESET` file.
4. **`node tools/calibrate.mjs <dir> --geometry g.json`** builds the reference
   (per-pixel median of the gray frames — it reproduced EverFlo's `REF_PNG`
   bit for bit) and fits the curve (within 0.0005 L/min of EverFlo's). The
   geometry it SUGGESTS is approximate and says so — on EverFlo it put the ball
   band 13 px too narrow on the left and the lean at 0.075 against 0.066 — so
   measure the bands and the tilt the way the EverFlo notes describe.
5. **Fill in the preset**, including what the Platinum's own label implies: it
   alarms below 1.0 L/min and loses concentration above the red line at 9, so
   `LOW_*` and `MAX_REASON` should say that rather than copy EverFlo's texts.
   `MAX_LABEL`/`MAX_UNIT` are what her page shows in the Max state — "Max" past
   a printed scale, "4,75 (max)" where the knob's end is the top (VisionAire).
6. **Validate**: `node tools/validate_engine.mjs test/<dir>`, and the old
   suites still green. (`--expect-rejected` refuses to run against an
   uncalibrated preset: it would pass without a single gate running.)
7. **Ship it**: `node build_webui.mjs`, bump `FW_VERSION`, flash, and deploy the
   admin Worker — until it carries the new engine it reads the machine's frames
   as uncalibrated.
8. **Day and evening references** come afterwards from a day or two of
   uploads, ball positions spread (see "Daylight is a second lighting regime").

### The EverFlo at Norrgården (v1.18.0, 2026-11-04; moved pose since v1.19.0) — in force
The EverFlo went back on the unit on 2026-11-04 at a new place, Norrgården
(1.17.0 over USB, see the WiFi4EU note under Access control). Every earlier
EverFlo reference refused it (registration 0.55); the camera sits much as at
the care home, the LED left of the tube at 2-2.5 L/min, level 50. Recalibrated
in 1.18.0 from `test/everflo-sweep-2026-11-04-tak/` (the ceiling lamp on):
grid over the sweep (band 291..305, lean 0.035, anchor on the digits right of
the ball 310..330, registration 0.985), one aligned reference 'tak', curve
fitted to 0.5..5.5 with 1 L/min weighted 4x because the bottom is compressed
(rest, 0.5 and 1 at y 449/430/410; unweighted, 1 reads 0.90) — mean 0.039,
worst 0.137 (0.5 reads 0.64). The bottom state is "Under 0,5" now (the rest
reads 0.36), Max at y 175 (~6.0; `max` reads 5.82, `over_max` says Max or
refuses at contrast 0.10, allowed). The LED's streak runs down the tube
through the ball's path: contrast is the thin margin. All seven older
references are gone (the build fell to 1.53 MB); the older sweeps stay with
every frame allowed to refuse and any reading held to its label — all refuse.
Other machines' frames refuse as EverFlo, and these sweeps refuse as the
other two. **Three lightings**: `-tak/` (the ceiling lamp, the curve), `-dag/`
(the lamp off, afternoon; reference 'dag' shifted (+2.8, -1.5) onto 'tak' by
its edges and ticks, which the labels confirm: mean 0.035, against 0.049 and
+0.04 high unshifted — with 'tak' alone those frames registered 0.59-0.64 and
refused, as did the live ones), and `-natt/` (curtains drawn), which builds
nothing and reads through the other two at 0.98-0.99, mean 0.047: an
independent check. A 'natt' reference was tried and did not help.
**The vertical gate went 20 -> 15** (`SHIFT_Y`): with 'dag' in, two frames of
the care home's 2026-10-19 dark sweep — an old pose, dy -18 — passed every
other gate and one read 2.29 for 2.5. None of the 2498 readings stored since
2026-09-15 (all machines) had |dy| over 10.3.
**Morning daylight (1.18.1)**: on 2026-11-05 from 09:02 UTC most frames were
"Osäker" — registration against 'tak' 0.90-0.92, ambiguity 1.9-2.6x, the
stronger candidate the ball by the operator's check; the camera had also
crept to dy -7 (from -4.7 overnight). Reference 'morgon' built from the
uploads 12457-12481 (the 1.13.0 recipe: oriented, aligned to 'tak', median,
again against the median; its ticks and edges sit within 0.35 rows and 1.3
columns of 'tak''s, so no shift) — **with the ball masked out of each frame**
before the median: 17 of 25 uploads had the ball at y 255-295, and the plain
median kept a ghost ball there that read the sweeps 0.1 off (review of
1.18.1). The morning light itself stays — brighter than 'tak' at y 295-330,
darker at 340-370: forced onto the non-morning sweeps 'morgon' reads 0.08-0.15
off at 2-3.5, and where the ball is weak or elsewhere the bright band wins the
peak at ~2.85, refused only by ambiguity and spread. So a non-morning frame
that 'morgon' answers (best, or the fallback within 0.05) with the ball hidden
could show ~2.85 — untested. The operator accepted the ~0.1 case; a short
labelled morning sweep (2, 2.5, 3, 3.5) would show how the real mornings read. Held out first (even ids built, odd ids
tested): 5 read / 8 "Osäker" -> 13 of 13 at 20-93x. Over all 52 uploads since
1.18.0: 14 "Osäker" -> 0, three readings moved 0.05-0.07 (frames 'tak' had
read at registration 0.92, now 'morgon' at 0.99, which agree with their spans);
every sweep reads the same; the old care-home poses still refuse, some now by
dy where registration used to — tightest 10-19-ljus's 2/2.5/3 at registration
0.81-0.82 and dy -19.4..-19.6, 4.4 px from the gate (SHIFT_Y is what holds
them out, as the 1.18.0 review warned).
**Back at Hagtorp (1.18.2, 2026-11-06)**: the unit is mounted on the machine,
so moving rooms kept nearly the Norrgården pose (dx -3, dy +5.7 against
'tak') and the curve and geometry are kept; the light did not — the three
references registered 0.77-0.79 and 12 of 14 frames of a day sweep were
"Osäker". Reference 'hagtorp' from `test/everflo-sweep-2026-11-06-hagtorp-dag/`
(daylight, lamps on), aligned and shifted (-3, +4) onto 'tak' — chosen by the
labels (signed error 0.00; the ticks said +6..+7 but at correlation 0.7):
mean 0.041, worst 0.10 (a fit — the shift was chosen on these labels; the
live frames, which agree with the pictures, are the check). Live frames
afterwards read at registration 0.99 and 24-32x. Only daylight with the lamps
on is covered: in the dark a 'dag' artefact (~7, i.e. "Max", which also
blocks + on her page) or a lamp band of 'hagtorp' (0.3-1.2) could take the
peak, held only by ambiguity — take a lamps-off sweep at Hagtorp.
**1.18.3: 'hagmork'**, from `-hagtorp-mork/` (lamps off, blind down, as dark as
the day allows): the four references already read it (mean 0.063) but at
registration 0.81-0.86 and down to 3.0x; with 'hagmork' 0.98-0.99. Shifted
(-3, +4) like 'hagtorp' — one pose, minutes apart — though its own labels
would pick +5..+6 (-0.03 at +4); at +5 its `max` frame crossed into Max.
Mean 0.056, worst 0.12; `max` reads 6.01, right at Y_MAX_STATE, so the top
line can flip between ~6.0 and Max. True night at Hagtorp is still untested.
Forced alone onto the Norrgården dark frames 'hagmork' has a fixed rival low
in the tube (0.5-0.7 L/min, contrast 0.11-0.14) that wins over a weak ball —
the 'morgon' failure mode — but there it registers 0.13-0.50 below the best
reference, so it is never asked; a Hagtorp dusk between the two sweeps is
where it could be. On the care home's 10-19 sweeps it IS within the fallback
gap of the best, and two frames (10-19-ljus 1.5, -natt 3) become refusals by
dy alone (-20.6, -18.8) — SHIFT_Y again (review of 1.18.3). Every other set reads the same. The care home's (October) calibration
refuses this place completely (dy 31) — "the usual place" is not that pose.
**1.18.4: 'hagnatt'**, the night at Hagtorp: both nights went to 'dag' at
registration 0.91-0.94 and 47 frames said "Osäker" (the stronger candidate
the ball, by the operator's check). Built from the 66 night uploads
12701-12754 and 12873-12884 (the 'morgon' recipe, aligned against 'hagmork',
ball masked; no shift: ticks within 0.4 rows of 'hagmork''s). Held out: odd
ids 13 read / 20 "Osäker" -> 33/33; all uploads since 1.18.2 47 "Osäker" -> 8
(the evening's, under 'hagtorp'), the night's readings 0.03-0.04 lower than
'dag' gave and level with what 'tak', 'hagtorp' and 'hagmork' say; no
checked-in set changes a verdict. It carries the LED's night light (brighter
at ~1.9 L/min), so a weak-ball dusk frame it answers could read ~1.9: 12654
(the ball weak at ~5.1) came within 0.015 of that — its stronger candidate
was the band, refused by ambiguity and just outside the fallback gap. It registers the 2026-08-22 kitchen pose up to 0.76: two frames are
held by two gates each, one of them SHIFT_Y.
**1.18.5: 'hagkväll'**, the evening at Hagtorp (dusk onward, lamps on), where
'hagtorp' gave 1.4-3x and on 2026-11-08 27 frames said "Osäker" (the ball by
the operator's check). From the 48 uploads 12990-13037 of that evening, the
same recipe, no shift; the two evenings before went unused and are its
held-out set: 78 of 78 at 4.5x or better (7 "Osäker" before). All 408 uploads
since 1.18.2: 35 "Osäker" -> 1, none moved over 0.03. Forced onto the labelled
day sweep it reads 1..4.5 within 0.11. A median of all three evenings was
worse (3 left at 2.9x): the lighting of 11-08 differs a little low in the
tube. No false band like 'hagnatt''s, and no negative set moves.
**1.19.0: back at Norrgården (2026-11-20), the preset moved into a new pose.**
The camera came back ~30 px to the side and ~14 px up from the 11-04 pose: with
1.18.5 the day sweep read 6 of 12 labels and every frame sat at dy -13..-15,
on SHIFT_Y. Two sweeps, `test/everflo-sweep-2026-11-20-norrgarden-dag/` and
`-natt/` (curtains drawn at midday — the true night is not covered), read on
the 11-04 curve once registration removes that offset (signed error -0.005), so
the pose slid without turning: **every pixel number in the EverFlo preset is
now the 11-04 one moved by (+30, -14)** (band 321..335, anchor 340..360, window
116..446, Max at 161, crop x 258, y 96; CAL re-expressed exactly), the gates
measure from the new pose, and the pixel rows quoted above for 11-04..11-08
are the old coordinates. References 'norrdag' and 'norrnatt' (aligned medians,
vertical shift by the labels): means 0.040 / 0.021, worst 0.132 / 0.081,
ambiguity 6.6x or more. 'tak', 'dag' and 'morgon' are kept, moved by whole
pixels (forced alone they read the new sweeps at 0.047 / 0.044); Hagtorp's
four were dropped. **SHIFT_X 38 -> 20**, because the new pose sits next to
the care home's: its 10-05 and 10-19 sweeps register 0.83-0.91 against the
new references at dy -4..-7, so the vertical gate no longer holds them, and at
38 they read ~2.0 for anything (up to 1.5 off); the nearest is at dx -26.3, so
20 keeps 6.3 px of margin (30 again since 1.19.2, when the preset had moved
far enough that those poses only register at the search edge; the rest of
this paragraph's gate reasoning is superseded there). Costs: the Platinum kitchen set (22-28 px, the old
SHIFT_X evidence) and the 11-04/11-06 sweeps (old poses now) may refuse, and
the camera may slide only ~16 px from this pose — it had already moved ~9 px
an hour after the sweep (15066, dx 9.4). Checked on real frames: of 151
Hagtorp uploads 84 read, all within 0.144 of 1.18.5, the rest refused.
**The epoch of this calibration is 2026-11-20T11:37Z** (the boot at Norrgården,
frame 15062); re-analysing older frames with it shows Hagtorp's as refusals.
**1.19.1: the camera does not stay put, so the coordinates follow it.** Within
three hours of the sweeps it moved with the presses (+6..+15 px, then at 13:15
UTC a jump to dy +7 with ~2 degrees of turn, at 14:55 another ~9 px, where
SHIFT_X 20 refused it), and the operator cannot fasten it better. The preset
moved (+14, +4) more — (+44, -10) from 11-04 in all — so the sweep sits at
dx -16..-10 and that afternoon at -7..+7, and the care home's poses at dx
-38..-40, 18 px outside the gate. Reference 'förråd' from the 24 uploads
15084-15107 (ball masked): held out 8 read / 4 not -> 12 of 12; forced alone
onto the dark sweep, every label within 0.10. Expect it to move again: a
camera that wanders with the knob needs this recentring whenever it settles
somewhere new, and "Kameran har flyttat sig" on her page is the sign.
**1.19.2: it moved again, and SHIFT_X 20 -> 30.** By 11-21 the frames sat at
dx +5..+15, on 11-26 at -1..+23, and the user's new sweeps
(`test/everflo-sweep-2026-11-26-norrgarden-dag/` and `-natt/`, the store room
lit and dark, 18:04-18:09 UTC) at +20..+23, dy +7 — all but three refused.
The user labels the rest 0, the top line 6 and past it 6.5, and will go on
doing so: renamed `0_min`, `max`, `over_max` on import. Through the old
references the sweeps read within 0.06 where they answered, so the curve
holds. The preset moved (+12, +4) more — (+56, -6) from 11-04 — and two
references 'förrådljus' and 'förrådmörk' (aligned medians, shifted (8, 5.5)
and (9, 3.5) by the labels): means 0.029 / 0.025, worst 0.063 / 0.085, both
rests "Under 0,5", `max` 5.91 / 5.95, `over_max` Max. The shift is not exact
(the registration windows are fixed in the picture, so dx comes out up to ~1
px off and a band can round over); on the 164 uploads since 11-20: 155 the
same, 2 "Osäker" now read, 1 reading became "Osäker" (15146), 7 night frames
of 11-20/21 read 0.06-0.07 lower ('förrådmörk' takes them from 'förråd').
**SHIFT_X 30** because the care home's and Hagtorp's old poses now register
only at the -40 edge of the search (true offset 50 px or more), where the
gate refuses them at 20 or 30 alike, and 30 covers everything this camera has
done here: the 11-20 sweeps (dx -28..-22 now) read exactly as in 1.19.0,
uploads since then at -21..+4, today's sweeps at +5..+10. Every negative set
stays refused, and no single reference, asked alone, reads any old-pose
frame: over the 275 frames of the negative sets and the old EverFlo sweeps,
each of the eight references alone reads none, and where dx is inside the
search the best registration is 0.589 (0.16 under the gate). (The repeated edge columns of 'tak', 'dag' and 'morgon' were the limit of
this; 1.19.3 dropped them.) Morning daylight is still thin (11-21 09:24-09:58: ambiguity
2.3-3.7x through 'norrdag').
**1.19.3: the camera slid ~40 px more overnight, without presses, and
stopped.** From dx +17 at 18:17 UTC on 11-26 to the +40 search edge from
20:22; from midnight every frame sits at -1.4..+1.7 against the preset moved
(+40, 0) — (+96, -6) from 11-04. Of the 84 uploads 15226-15309, 10 read before
(dx under 30) and read the same within 0.06 after; 81 of 84 read after, 3
"Osäker"; the spans hold one value for hours and the readings follow the
logged turns. 'tak', 'dag' and 'morgon' were dropped (the user: the old room;
the unit stands in a store room with the door mostly shut) — moved again they
would have carried 96 repeated edge columns, deep into the registration
window. 'norrdag'/'norrnatt' carry 66 (6 into it), won none of the 84, and are
kept only for daylight; drop them at the next move. No labelled EverFlo set
reads in this pose as captured: the 11-20 and 11-26 sweeps are old poses now
(ALLOW_REFUSED; the 11-20 ones refused by registration, ~62 px away by the
preset's arithmetic, past the search). So the 11-26 sweeps translated 40 px
in the picture are in the suite as a SYNTHETIC set,
`test/everflo-sweep-2026-11-26-norrgarden-dag-x40/` and `-natt-x40/`: they
read as the originals did in 1.19.2 (every label within 0.09; the dark rest
becomes "Osäker" at 2.4x, allowed). They pin the preset against a wrong move,
not against what a real slide changes besides translation. Known limit: the
horizontal registration's column window (60..420) is fixed in the picture and
the tube now straddles its right end (see PRESETS.everflo; fixed in 1.19.4). **The epoch of
this calibration was 2026-11-26T18:00Z** (superseded by 1.21.1's, below; under 1.19.3-1.21.0 frames from 15226 read; earlier
Norrgården frames are refusals under it). The tube's right edge stands at ~450 of
the 480-px frame: **another slide this way cannot be followed** — the camera
has to be turned back or fastened. Her crop moved with it and lost 18 px on the left
(x 342..474), on the user's request, so less of the LED's glow shows.
**1.19.4: the horizontal registration window follows the preset** — the known
limit above, which bit the same day: from 12:17 UTC on 11-27 the camera sat
10-20 px further right, and of the 55 frames since the 1.19.3 boot 14 were
refused, the afternoon's 4.5 L/min mostly "Osäker" against the LED streak at
2 (1.5-2.3x). The window (columns 60..420) was fixed in the engine for every
machine; it is a preset field now, `REGX` — picture geometry, like the bands
— [60, 420] for the Platinum and the VisionAire (unchanged) and [80, 440] for
the EverFlo: moved 20 px, and its end plus the ±40 search stays inside the
480-px picture, as 60..420 always did ([100, 460], 40 px with the last move,
ran past it for shifts over +20 and spread the spans more; review of 1.19.4).
Of the 141 uploads since 11-26 18:17 all 141 read (124 before); within each
span between presses the readings spread 0.021 on average (0.014 before), one
span by 0.09; readings moved at most ~0.1. On the synthetic -natt-x40 set
ambiguity went from 2.4-35x to 10-35x, its rest reads "Under 0,5" and its 0.5
is refused at contrast 0.098 (allowed). The window shrinks the dx of the captured 11-26 dark sweep (40 px from
this pose) to -29..-31, so 7 of its frames read again, within 0.11 of their
labels; asked alone over the 331 old-pose and negative frames, the five
references accept only frames of that sweep (1-9 each, all within 0.12),
none of the care home, Hagtorp or the negative sets (review of 1.19.4). A first try at a reference from the
afternoon's uploads came out skewed by ~16 px — the frames' dx against the old
window was not trustworthy — which is how this was found. **Move `REGX` with
the preset** at every recentring, keeping its end at 440 or less. dx and
registration stored before 1.19.4 are measured over the old window and are
not comparable with later ones (a step of 10-20 px in dx at the boundary).
**1.21.1: the picture stretched, and the rows followed it (2026-12-18).** Back
on the EverFlo after the hospital (machine off 12-04..12-18), the operator saw
3.7-3.8 flicker to "Osäker" on the control panel with the lamp off. The
camera had not moved since 11-27 (dx 12..15, dy -5 every day), but the
references were from the 11-20/11-26 poses and left a fixed rival at y ~337
(~2.1 L/min), 3-5x weaker than the ball: 3.7-3.8 sat at 3.1-3.5x against the
3.0 gate, a lit room took 7 of 16 frames, and the resting ball was "Osäker –
Under 0,5 eller 2,1" in every frame while the machine was off. The cause is
geometry: against the old reference the ticks of a median from the uploads sit
+0.5 rows at the top line, -1.9 at 3 L/min and -3.8 at the rest — a vertical
STRETCH, which no shift removes (warping the new median back into the old rows
brought the rival back). So: two references from the unit's own uploads of
11-27..12-03 ('förrådmörk2' and 'förrådljus2', even ids, ball masked, the
recipe in the note at `REF_PNG_EVERFLO_FORRADMORK2`), the preset's rows and
CAL re-expressed through the measured stretch, the columns unchanged, and all
five older EverFlo references dropped (they are in the old rows). Held out
(509 odd ids): 15 "Osäker" -> 0, ambiguity median 4.5 -> 21.8x and p10
3.3 -> 11.3x; the spread within still spans 0.029 -> 0.018; readings +0.005
on average, up to +0.09 at 1.3-1.6 (the old references were off by the stretch:
the 11-26 sweep translated 40 px reads +0.09 at 1.5 through the new ones). The
resting ball says "Under 0,5" again. Both -x40 sets are an old geometry now
(`ALLOW_REFUSED`). **Checked against labels the same day**: the user's sweeps
`test/everflo-sweep-2026-12-18-norrgarden-mork/` and `-ljus/` (taken after the
references were built): dark mean 0.037, worst +0.15 (5 reads 5.15), every
label read, the rest "Under 0,5", `max` 5.94, `over_max` Max — 1.21.0 refused
the rest and 1 there and read 5/5.5 +0.18/+0.16. The lit one (the closet light
on) gave the bottom "Osäker" at 2.5x, so it became a third reference,
'garderob', which moves no upload's reading. A room lit with the door open
(12-18 10:49 UTC) is still "Osäker" at 1.6x, a lighting no reference covers. When the
camera moves again, measure the stretch as well as the shift (`s(y)` in the
note), not the shift alone. **The epoch of this calibration is
2026-11-27T12:00Z** (the first frame the references were built from; the
morning of 11-27 sat in the 1.19.3 pose). **Deploy**: the engine changed, so
deploy the admin and reader Workers (`npx wrangler deploy` in `cloud/admin`
and `cloud/reader`) when 1.21.1 is armed — before, they read the live frames
with the old references, after, the device page and they agree.
Everything below in this section and in "The EverFlo again" is the care home's
calibration — history.

### The EverFlo again (v1.14.0-1.14.1, 2026-10-05)
The EverFlo went back on the unit "for now" on 2026-10-05: 1.14.0 is the
Platinum build with `CONCENTRATOR` switched (armed with `--switch-machine`),
1.14.1 its new calibration. The camera sits much closer to the tube than in
the kitchen; the kitchen calibration refused every frame of the new pose
(registration 0.13-0.54) and its sweep is now `test/negative-everflo-2026-08-22/`,
refused in full like the other old poses.

- **Three lightings: the hall lamp on, dark (lamps off, curtains drawn), and
  the room lamp on with the hall lamp off** — `test/everflo-sweep-2026-10-05-hall/`,
  `-natt/` and `-rum/`, references 'hall', 'natt', 'rum', 13 frames each, 0.5..5
  in halves read straight on, plus rest, the top line and past it. References
  all three are plain medians — the camera barely crept (dx -1.0..+3.2,
  dy -0.6..+3.5 over the three sweeps, each against its own median) — and need no shift: the dark median's own curve differs from
  the hall CAL by at most 0.020 L/min over y 187..428. The curve was fitted to
  the hall sweep only, so the dark sweep is an independent check: it reads
  within 0.041 (mean 0.016). Its past-the-scale frame is REFUSED in the dark
  (ambiguity 2.5x: the ball runs weak there and a glare artefact near 2 L/min
  rivals it) rather than called Max — allowed in its `ALLOW_REFUSED`, which
  since 1.14.1 also covers an `over_max` (a number there still fails). Before
  the dark reference, dark frames registered 0.40-0.46 against 'hall' and were
  refused, not misread. The room lamp puts a glare streak in the tube around
  3-4 L/min; even without 'rum' the other two read that sweep within 0.07
  (ambiguity 4.9-12.1x), with it within 0.049 (9.5-53x; its past-the-scale
  frame says Max at 3.2x, the thinnest margin of the three).
- **Label-fitted, not tick-fitted**: the labels were read straight on and the
  halves sit on the curve as well as the whole marks — mean 0.012, worst
  0.029 (4 L/min). The parallax lessons of the Platinum did not apply here.
- **Geometry from a grid over the sweep** (the tool for it: score each
  candidate's fit and its worst contrast, ambiguity, registration and spread):
  band 285..304, anchor 245..265, tilt 0.035 sit on one plateau, ambiguity
  4.4-4.8x, registration 0.98. Mind that `buildRef()` bakes the CURRENT
  geometry into a reference — a grid that builds the reference once and then
  changes the anchor band measures nonsense (it did, for an hour).
- **Max**: `Y_MAX_STATE` 149 splits the top thick line (y 153, reads 5.83 as a
  number) from past it (145, Max) — 4 px each side, the kitchen's precedent.
- **Display crop** x 205..375, y 90..510.
- 7020-7022 (2026-10-05 15:02-15:15 UTC) were taken while the camera was being
  set up and carry `preset` platinum9 (the firmware still was): ignore them.
- **2026-10-18 (1.14.2): the camera moved, twice, and two new references.**
  Uploads before 13:10 local sat ~12 px to one side of the 10-05 pose and still
  read; 13:10-16:10 (9363-9391) the camera hung crooked and every frame was
  refused (registration 0.32-0.43, dx at the search edge) — correctly; from
  16:19 it sat ~11 px to the OTHER side, and frames read but with rivals near
  the top line ("osäker" on the app). Two sweeps in the new pose (operator on
  site, the user remote): `test/everflo-sweep-2026-10-18-ljus/` and `-natt/`,
  references 'ljus' and 'natt2', ALIGNED into the 10-05 coordinates (the
  1.13.0 recipe with sweeps instead of uploads: align_reference.mjs --base the
  old reference of the same lighting, again against that median). 'natt2'
  stays in 'natt''s coordinates (registers against it at dy -0.03). 'ljus' has
  no old reference of its lighting and was shifted by its tick offset against
  'hall' (0,-0.56). **Do not shift across lightings by registration or ticks
  against a different lighting**: a first natt2 shifted onto 'hall' that way
  (-1.36) read 0.02-0.04 low on every dark frame — registration between 'natt'
  and 'hall' is only 0.43, so the offset was noise. Review caught it.
  CAL and the bands are kept: the 10-05 curve reads both new sweeps within
  0.062 (means 0.026/0.027). Labels corrected with the operator: their "0" is
  0.5 (the knob at its lowest, machine on), "0.5" is 0.75, and "Övre max" is a
  second `max` (the ball touching the top line from below) — `LABELS.md` in
  each directory. Result: ambiguity on the new sweeps 2.6-11x -> 5.4-112x;
  uploads 9393-9402 read 9 of 10 (9396, the ball above the top line, is
  refused rather than called Max); the crooked ones stay refused; the old
  three references stay for lightings the new sweeps do not cover, and the
  10-05 sweeps read the same values. Their MARGINS do not all: in the dark,
  'natt' and 'natt2' tie on registration (0.001-0.008), and on the 10-05 dark
  sweep natt2 wins four frames with ambiguity 3.6-5.5x where 'natt' had
  8-27x; its 5 L/min frame reads only through the fallback. So if the camera
  swings back to the 10-05 pose, expect "osäker" at night more often than
  before — refusals, not wrong values. Two pose-bound references for one
  lighting, aligned into one coordinate system, are not told apart by tick
  registration. (The 10-18 pose did not hold: see 2026-10-19.)
  **Coverage in this pose**: a second light sweep taken after 1.14.3 landed
  (`-10-18-ljus2/`, labels right this time) reads within 0.054 at 9.7-29x (4.4-14.9x through ljus3 since 'ljus' was dropped in 1.14.6)
  without being used for anything, and its resting ball says "Under 0,3"; two
  dark frames sent separately (rest and 0.5) joined `-natt/`, the rest at
  3.5x. Still missing: a ball past the top line (Max untested here; 9396
  shows "Osäker / Max / eller 1.8", the safe side).
- **2026-10-19 (1.14.5): knocked, screwed down, two more references.** A knock
  that morning tipped the camera (and loosened a motor wire — see the device
  page v1.14.4 bullet); screwed down tighter, it sat near the 10-05 pose (dx ~1,
  dy 6-10, growing toward the top: the camera still creeps as the motor turns
  the knob). The old references read the new sweeps right where they read but
  with rivals: light 1.6-7.2x (five refused: four on ambiguity from 3.5 up, past-the-line on contrast), dark 1.5-10.8x.
  `test/everflo-sweep-2026-10-19-ljus/` and `-natt/` (two minutes apart, ticks
  agree within 0.2 px), references 'ljus3' and 'natt3'. ljus3: aligned against
  'ljus', then its own first pass — 0.024 mean, 5.5-88x. natt3: the same
  against 'natt2', then **shifted -1.7 px onto ljus3 by the ticks in the ball
  band**, because natt2 itself sits 1.5 px off 'natt' on those ticks (hall,
  rum and ljus agree within 0.2) and the unshifted natt3 read +0.04 high —
  0.036 mean after, signed error 0.00, 4.4-182x. Within ONE pose, ticks across
  two lightings are trustworthy (frames correlate 0.97-0.99 on them); it is
  registration across lightings that is not (0.43, the 10-18 lesson). Every
  other sweep reads the same values at the same margins, the negatives stay
  refused, the 92 uploads of 10-18/19 read the same, and the knocked frames
  stay refused. Both sweeps also cover the top: `max` (the ball touching the
  line from below) reads 5.84/5.88 extrapolated, `over_max` says Max.
- **2026-10-21 (1.14.6): an evening/night reference, 'ljus' dropped.** In the
  10-19 pose the evening and the night (the room as it is lit then, which no
  sweep covers) went to 'natt2'/'natt' with a rival near the top: 46 of 440
  uploads said "Osäker", the larger candidate always the ball by the
  operator's check. Cause: those references won on a registration OVER 1
  (1.06-1.10 against natt3's ~1.0) — `align()` normalises by the energy of the
  UNSHIFTED window while correlating the shifted one, so a frame sitting 6-10
  px off scores above 1 by an amount that differs per reference, and
  FALLBACK_REG_GAP then never asks the reference that fits. 'kväll3' built
  from uploads (the 1.13.0 recipe; details in git, at REF_PNG_EVERFLO_KVALL3 before 1.18.0): held
  out 21/21 read at 4.0-8.6x, all 440 uploads 46 "Osäker" -> 0 with none
  refused, readings 0.03-0.06 lower than natt2's (natt2 reads high: 1.5 px off
  on the ticks), one dawn frame 0.09 high. Verdicts unchanged on every sweep
  and negative set; the 10-18 light sweeps now read through ljus3, and no
  checked-in sweep is answered by kväll3 — its evidence is the uploads.
  **The normalisation bug, fixed in 1.14.7** (normalise by the correlated
  window, so the score is a true cosine, never above 1). On its own it cut the
  162 evening frames' "Osäker" only 24 -> 20 (natt takes over) — the reference
  was the cure, the fix is the hygiene. With kväll3 in place it moves five of
  the 440 uploads by at most 0.04 (rum and natt3 trading places) and none to
  "Osäker" or a refusal; uploads now register 0.90-0.99. It also decides the
  tilt (TILT_MARGIN compares these scores): the Platinum kitchen set's 14:41
  frame at 4.5 L/min read 4.47 only at a tilt the inflated score preferred by
  just the margin, and is "Osäker" (2.6x) at the calibrated one — allowed in
  that set's ALLOW_REFUSED BY FILE NAME (validate_engine.mjs takes one since
  1.14.7), so the 15:49 frame at 4.5, part of the SHIFT_X evidence, must still
  read; that pose is gone. **It had loosened the
  registration gate**, not only the ranking (review of 1.14.6): on
  `negative-everflo-2026-08-22` (a wrong pose) registration read 0.67-0.78
  where the fixed normalisation gives 0.62-0.69, and frame `1.25` passes
  registration (0.77), ambiguity (8.2x), contrast and spread and is refused
  ONLY by dy, 20.5 against 20 — half a pixel. Fixed, that set peaks at 0.68,
  under the gate again; the other negative sets stay refused (old poses peak
  at 0.64 — up from 0.59: the fix is not one-directional — and the Platinum
  sets at 0.52, 0.86 and 0.80, the last two refused by ambiguity and dy as
  before). Five checked-in frames changed tilt, reference or fallback path;
  none moved its reading by more than 0.01. Registration stored under older
  engines (some above 1) is not comparable with the new values.
  **Headroom** was the constraint: the sketch reached 3.21 MB of the 3.34 MB
  OTA slot (96%), because the engine carried BOTH presets' references while a
  build uses one preset's; 'ljus' was dropped to fit kväll3 (its 10-18 sweeps
  still read, 3.0-15x). Since 1.14.8 the device gets only its own machine's
  references (see "The engine has one source"): the EverFlo build is 2.41 MB
  (72%, motor.js 1.08 MB), a Platinum build 2.19 MB (65%) — room for four or
  five more references. Measured: on the 440 uploads of 2026-10-19..21 and on
  every sweep and negative set, each machine's variant gives output identical
  to the full engine. The old 'hall', 'natt' and 'natt2' won none of those 440
  frames but are what the 10-05 and 10-18 sweeps read with — kept.
- **2026-11-02 (1.14.9): the camera slid, the sideways gate went 30 -> 38.**
  From the 10-19 pose (dx ~1) the camera crept sideways as the motor turned
  the knob — daily mean dx 1.5 on 10-22, 14 on 10-24, 24.5 on 10-28, 25-27 on
  10-29..31 — and nothing was refused until frame 12000 (16:20 UTC), when one
  -39 press JUMPED it from 28.9 to 35.6 px (the operator spotted the jump in
  the pictures). Every other gate stayed green, so the gate alone refused:
  her page said "Kameran har flyttat sig". The operator chose a wider gate
  over a new calibration, knowing the 34 px kitchen slide of 2026-08-16 read
  1.73 for 2.0; the measurements are at `SHIFT_X` in `balldetector.js`. In
  short: every checked-in set identical at 30 and 38, and of 676 uploads at
  24 px or more only 7 change (12000 reads, six go back from 'rum' to 'natt3'
  within 0.03). **Push the camera back towards the middle at the next visit
  and fasten it better** — a wider gate buys days, not a fix, and the
  evidence past 30 px is one afternoon's frames.

### The AirSep VisionAire 5 calibration (v1.15.0, 2026-11-02; recalibrated in v1.16.0)

**In force since 1.16.0** (the night of 2026-11-02): the first calibration's
LED sat right of the tube at 3.5-4, so 1-2.5 was dark at night (the operator
could not read the digits) and its glare put rivals beside the ball. The
operator moved the LED to the left of the tube, aimed along it, and set it to
40 (`LED_LEVEL`); the camera moved ~33 px with it. Three new sweeps, 23:03-23:09
UTC: `test/visionaire5-sweep-2026-11-02b-hall/` (the hall lamp), `-morker/`
and `-hallrum/` (hall and room lamps), references 'hall', 'natt', 'rum'. The
whole preset was redone the same way as below — grid (one plateau at band
220..236, lean 0.12, anchor on the ticks right of the ball, 250..275, nothing
refused), aligned medians, 'rum' shifted (+4.8, -0.45) onto 'hall' (its camera
slid ~6 px mid-sweep), curve fitted to -hall with 4.75 included. Means
0.033 / 0.043 / 0.024 over the nine labels with 4.75's hidden reading
(validate_engine.mjs, which counts it as Max, prints 0.030 / 0.047 / 0.026),
worst 0.063 / 0.096 / 0.035; contrast at least 0.37
and ambiguity 11x everywhere — the ball is clear at every height in the dark
too. Max 300, crop x 140..320. The first calibration's three sweeps stay,
every frame allowed to refuse (`ALLOW_REFUSED`) but a reading held to its
label: its 'rum' sweep still reads 2, 2.5, 3 within 0.09 from 33 px away;
the rest refuse. Still open, as for the first calibration: the knob's
steps are the EverFlo's (39/90/160, direction -1; direction confirmed on
site, steps kept by the operator's choice), and daylight is untested — expect
refusals by day until a day reference is built from uploads. Everything below
is the FIRST calibration (1.15.x) — the method holds, the numbers are
history.
Preset `visionaire5`, `CONC_VISIONAIRE5`; every number is commented in the
preset. A narrow tube with the scale printed beside it, 1..5 L/min, and a knob
that takes the ball only a little past 4.75. The unit went onto it on
2026-11-02 around 20:20 UTC: frames 12019-12023 were taken while mounting
(refused by any preset), and 12019-12028 carry `preset` everflo although they
show the VisionAire — read them as visionaire5 (12024-12026 read 1.81, 1.43,
1.99, matching the pictures). 1.15.0 landed at 21:52 UTC (12029, boot),
fetched at once with a signed /api/fw-check from the same wifi.

- **Two sweeps, one pose, minutes apart** (21:09-21:18 UTC):
  `test/visionaire5-sweep-2026-11-02-ljus/` (the room lit) and `-morker/`
  (dark), 1..4.75 in halves plus the resting ball, references 'ljus' and
  'natt' (and 'rum' since 1.15.1, below). The two renames in `LABELS.md`: `0_min`, and `4.75_top` — a new label
  form in `validate_engine.mjs` that requires the Max state.
- **The camera moves with the knob** (dx -2 .. +5 px, dy +2 .. -4 from 1 L/min
  to the top), so both references are aligned medians:
  `calibrate.mjs <sweep> --geometry g.json --out <dir>` for the plain median,
  then `align_reference.mjs <sweep> <out> --base <dir>/ref.png --geometry g.json`
  and again with `--base` the first pass. `align_reference.mjs` needs a whole
  preset, so while the preset had no curve the geometry file carried dummy
  CAL/Y_*/LOW_*/MAX_* values and `refs()` a dummy entry; with the preset
  calibrated its own geometry is enough.
- **Geometry from a grid over both sweeps** (band centre 164..184, width
  10..20, lean 0.07..0.14, six anchor bands, each scored by its worst
  contrast, ambiguity, registration, spread and its fit): one plateau around
  band 172..182, lean 0.115, anchor on the digits at 120..150. Neighbours
  within 2 px and 0.01 read the same to a few hundredths; the ticks at
  205..230 register as well but sit beside the LED's glare.
- **Curve fitted to the light labels** (mean 0.024, worst 0.069). The dark
  sweep checks it independently: mean 0.066, worst 0.18 at 4 L/min, where its
  ball stands ~10 px higher than the light sweep's 4 — the knob set
  differently in the dark, judged from the pictures. 'natt' is not shifted
  onto 'ljus': a vertical shift cannot fix a pattern that is low at the bottom
  and high at 3.5-4. Margins, light / dark: contrast 0.28 / 0.19, ambiguity
  11x / 4.7x (the dark 2 L/min is the thin one), registration 0.95 / 0.95.
- **Max is the knob's end**: `Y_MAX_STATE` 303 (4.64 on the curve) splits the
  4.75 frames (y 297.5 light, 293.5 dark) from 4.5 (311.4, 307.3), shown as
  "4,75 (max)", and her page does not turn + there (the device page bullet).
  Below the 1 mark nothing was swept, so under 0.5 is one state, "Under 0,5"
  (the resting ball reads 0.19 / 0.05).
- **Cross-checked**: every frame of every other machine's and pose's set (348)
  is refused when read as a VisionAire, and the VisionAire sweeps are refused
  as EverFlo and as Platinum. Every older set reads identically.
- **A second lamp (1.15.1)**: `-rum/`, taken after 1.15.0 landed (21:58-22:03
  UTC), the room lit plus another lamp, labels 1..4.75 including 3.25 and
  3.75. The lamp puts a bright streak beside the ball's path at 3-4 L/min, and
  every frame from 3.25 up was "Osäker" against 'ljus'/'natt'. Reference 'rum'.
  The camera had moved between the sweeps, 16 px sideways and 4-5 px up (the
  operator thought not; scale, LED and bolts all moved together) — absorbed
  per frame as dx/dy, but it meant 'rum' had to be SHIFTED into 'ljus''s
  coordinates. It is not a pure slide: the offset grows down the picture
  (dy -4.8 at the top of the scale, about -8 at the bottom), a scale change of
  ~2% that a shift cannot remove; the shift is the upper scale's, which leaves
  up to ~+0.06 L/min at the low end. 'ljus' and 'natt' have no sweep in this
  pose. The shift: `align_reference.mjs ... --base <first pass> --shift 16.4,-4.4`,
  the offset measured on the references (ticks right of the ball's path,
  vertical edges below the glare), not by registration, which across these
  lightings said dx 16 / dy -6 for 'rum' and dy 11.7 for 'natt'. Unshifted,
  the ball band sat beside the ball. Shifted: mean 0.034, worst 0.15 (its
  3.25 frame, whose ball stands where the 3.5 frame's does), nothing refused;
  the other sweeps read as before ('rum' answers only the light sweep's 4.75,
  still Max). Live at 2.5 L/min with the lamp on (22:11-22:14 UTC), the
  operator saw the panel
  flip between 2.5 and "Osäker": 1.15.0 refused 8 of 9 live frames (1.4x),
  'rum' reads all 9 at 2.52-2.54, 23-27x.
- **Not measured yet**: the knob. The build block carries the EverFlo's
  39/90/160 and direction -1 — what the unit ran when the sweep was taken — so
  check that + turns the flow up, and size the steps against the ball. Daylight
  is untested: the sweeps are a lit room and a dark one at night; expect
  refusals by day until a day reference is built from uploads (the recipe
  under "The Platinum 9 calibration", 1.13.0).

### The Platinum 9 calibration (v1.12.10, 2026-09-30 afternoon, the care home)
Everything is in the `platinum9` preset with a comment per number. The unit is
at the care home since 2026-09-30, on its wifi (RSSI −64..−66, uploads and
`syrgas.local` from a laptop on the same network both work). This is the
FOURTH camera pose: the kitchen (2026-09-26, -29), the care home's morning
(2026-09-30 11:51) and this one (14:21) after the camera was moved again.

Sweep file names carry UTC (`toISOString()`); the times here are local.

- **Two references**, 'dag' (hall lamp on, 14:21-14:26) and 'natt' (lamp
  off, curtains drawn, 14:27-14:30). Day 21/21, night 17/20 (mean 0.094 and
  0.093) — the night sweep's resting ball, 0.5 and 1 L/min are refused at the
  calibrated tilt, listed in its `ALLOW_REFUSED` (see TILT_MARGIN below) —
  since 1.13.0 only the resting ball is (19/20, mean 0.095: 0.5 says "Under 1"
  and 1 reads 0.89, through the new references); the night sweep is never
  fitted to, so it checks the curve independently. The knob table and backlash
  are the machine's and carry over through every pose.
- **The camera moves when the motor turns the knob** — the operator confirms
  it is how the unit is fastened: dx −5.8 -> +7 px from 0 to max in this
  sweep, the same shape in every sweep at the care home. Registration absorbs
  it; the dx gate is 30 px since 1.13.0 (20 before — see below), 38 since 1.14.9, 20 since 1.19.0, 30 again since 1.19.2.
- **Build references aligned** — `tools/align_reference.mjs --base`, twice
  against the median, then for a second lighting `--shift` by its median's
  offset against the first. Exact commands below. In the morning pose the
  aligned reference traded ambiguity margin for contrast; here the chosen
  geometry has both by day (ambiguity 6.0x, contrast 0.197, registration
  0.955). At night it is thinner: 3.6x at 4 L/min, 4.6x at 1.5.
- **Geometry**: band x 306..318, tilt 0.07 (4 degrees — the tube leans in
  this pose; the morning pose was 0), anchor on the ticks at 272..292,
  window 170..420.
- **The parallax grows with height** in both care-home poses: the engine's y
  sits below the tick the ball stands at by 5.7 px at 1, growing to 12 at 7
  (morning pose: 11 -> 20). Fitted as a line over the straight-on whole
  marks; a constant does worse (mean 0.14 against 0.09 on the labels). The
  quadratic through the ticks weights the 1 mark 5x — the alarm boundary —
  so a clean 1 L/min reads 1.01 by day. In the dark the resting ball is
  refused (0.5 and 1 too until 1.13.0); her flows are 1.5 and up. Whole marks 1..7 read within 0.12; the half
  marks, judged by eye between ticks, are off by up to 0.33 (TOLERANCE 0.35).
- **Max at the red line, by extrapolation** (engine y 190; 9.0-9.67 are
  numbers). The `max` frame, "on the red line" judged from the side, reads
  9.43, 5 px under it — closer than in the morning pose. Still no frame with
  the ball clearly past the line; take an `over_max` at the next visit.
- **Negative sets**: the morning pose (`negative-platinum9-2026-09-30/`), the
  first kitchen pose (`-09-26/`) and 17 of the 41 frames of 2026-09-29
  (`-09-29/`) are refused in full. The other 24 of 2026-09-29 are
  `test/platinum9-kitchen-2026-09-29/`, IN the suite since 1.13.0 and required
  to read until 1.19.0: they were the evidence for `SHIFT_X` 30 (below). From
  1.19.0 (`SHIFT_X` 20, see "The EverFlo at Norrgården") every frame may
  refuse — 18 of 24 did; since 1.19.2 (30 again) only the resting ball does,
  and every frame that reads is held to its label. The
  17 are ambiguity and registration refusals of a pose that reads right where
  it reads, so they guard the ambiguity gate conservatively. The EverFlo's
  34 px slide that read 1.73 for 2.0 is not in any set.
- **Rebuilding the references**: plain medians with `calibrate.mjs --out`
  (any geometry — the median does not depend on it), then 'dag' =
  `align_reference.mjs test/platinum9-sweep-2026-09-30b <out> --base <plain
  median> --geometry test/platinum9-sweep-2026-09-30b/ALIGN_GEOMETRY.json`,
  and again with `--base` the first pass's PNG; 'natt' = the same on
  `-30b-natt` with its own ALIGN_GEOMETRY.json, the second pass with
  `--shift -0.19,-1.28`.
- **Open risks**: the Max boundary above; **a lighting between the two
  references** — on the dark frames 'dag' passes every gate and reads 1-2
  L/min about 0.3 low (a true 2 as 1.66), kept out only by 'natt'
  registering 0.07-0.09 better; dusk or the hall lamp at night could let it
  answer, and her flow buttons size their turn from that number (the
  reverse, 'natt' 0.13-0.17 high on the top day frames, is within 0.03-0.04
  of 'dag'); the engine's pixel constants (60-row ambiguity exclusion, spread
  75, ±35 centroid window) are EverFlo-sized — at ~22 rows per L/min the
  exclusion spans ~2.7 L/min.
- **The tilt search keeps the calibrated tilt unless another registers 0.03
  better** (`TILT_MARGIN`, 1.12.14). On the unit at 16:10 a steady 3.8 L/min
  flickered to "Osäker": the search stepped 2 degrees off for a registration
  gain of 0.001-0.022, and the sheared band ran onto the ticks near the top —
  the third time in two days (the kitchen evening and night sweeps before).
  Only the READING moves to the base tilt: `reg` stays the best over all
  tilts, since it also ranks the references and gates the fallback — the
  first version of this took the base tilt's lower value there, and a review
  found night frames turned 1.25 degrees read 1.64 for a true 2 through 'dag'.
  Measured over every set: 12/12 live frames at 3.8 read (10/12 before, and
  3.77-3.84 became 3.83-3.87); no negative frame leaks; the day sweep moves
  one frame by 0.02, the EverFlo sweep one by 0.01, 39 of 312 EverFlo uploads
  by at most 0.05; sweep frames turned −2..+2 degrees give no reading outside
  tolerance on either machine (the old engine had one, day sweep at −1..−2).
  The cost: a real 1-degree tip is no longer compensated (2 degrees still
  is) — at night that shows as refusals; and the night sweep's bottom (rest,
  0.5, 1) was only readable because the free search happened to step off
  there, and is now refused. Clear the panel's band fields; they are no
  longer needed for this.

**The camera moved again, and the unit was taught the new pose from its own
uploads (v1.13.0, 2026-10-01).** Between the presses of 2026-09-30 18:02 and
18:23 the camera settled 18-19 px to the side, and at about 20:00 a little
further (the engine measures 22-27 px against the 1.13.0 references); top and
bottom of the scale measured separately show a few tenths of a degree of
turn and the lower tube ~2 px further down than the upper. Every frame after
it was refused — 131 of 142 — while the ball sat where the engine had found
it; the operator confirmed that frame by frame in the admin overlay. Two
causes, two fixes:
- **The sideways gate was too strict.** `SHIFT_X` 30 (dy stays 20). The
  kitchen frames of 2026-09-29, 24-28 px to the side and 8 px down, read the
  whole marks within 0.14 once allowed (`test/platinum9-kitchen-2026-09-29/`,
  24 frames, mean 0.088); every negative set was re-run with the gate at 40
  and stays refused. The evidence reaches 27.8 px and stops — and the
  EverFlo's 34 px slide (2026-08-16) passed every other gate and read 1.73 for
  2.0, so a slide CAN bend the curve. A first draft had 35; review caught that
  the EverFlo case sits under it and is in no test set. The gate is shared by
  both machines, like every gate. Current frames sit at 22-27, so the
  headroom is small: a further creep of a few px refuses again, and says so.
  (30 since 1.19.2, 20 in 1.19.0-1.19.1; 38 from 1.14.9, knowingly above that 34 px case: see 2026-11-02 under
  "The EverFlo again".)
- **The references no longer matched** — reflections in the glass and the
  fitting at the foot look different from the new angle, and read as rivals
  at y 385/415 (the "rival under the 0 tick"). Three new references,
  'natt2', 'hall2', 'dag2' (dark, hall lamp, daylight), built from UPLOADED
  frames rather than a sweep: ball at varied positions, each frame aligned to
  a first median, then the median shifted onto the printed scale of 'dag' —
  the tick rows inside the ball band (where the curve was fitted) and the
  tube's column profile. Residual after the shift: ticks -0.9 px at the top,
  +0.9 at the bottom (the pose's own stretch), about 0.04 L/min. 'dag' and
  'natt' stay, so the sweeps the curve rests on still test it.
- **Held out**: only even ids went into the references. On the odd ids after
  the move, 0 of 62 read before and 62 of 62 after; all 146 frames of
  6630-6775 read. Ambiguity on the dark frames went from 1.3-2.5x to 6-40x.
  Spans agree across references: 2.42 ('natt2', 06:47) -> 2.35 ('dag2',
  07:02) with no press between, 2.35-2.42 overnight as 'natt2' and 'hall2'
  alternate. A first 'dag2' that was aligned only by registration against the
  lamp-lit 'dag' (0.62-0.72) read 0.24 low there — the scale shift is what
  fixed it, so do not skip it.
- **The recipe, for the next move**: pick frames from one lighting with the
  ball spread over at least ~80 rows (no row covered by the ball in more than
  half of them), align against the preset's first reference, again against
  that median, measure the median's offset against 'dag' on the ticks in the
  ball band, shift, and score the held-out half. The scratch scripts were not
  promoted to tools — `align_reference.mjs` does the alignment for sweep
  frames, which are already oriented; uploads need the panel's orientation
  (rotate 90°, mirror) first.
- **Not solved**: a camera that keeps moving needs this again. The step after
  this one is a per-frame check that the scale's top and bottom still agree
  with the curve, so a pure slide can pass while a turn or zoom refuses.
- `judge()` now tests the shift BEFORE contrast/ambiguity/spread (after
  registration), so a moved camera says "Kameran har flyttat sig" instead of
  "två lika starka kandidater". Accept/refuse is unchanged by the order; the
  admin page's uncertain/no-reading split for such frames is.
- The engine grew by three references: `motor.js` is 1.2 MB, the sketch 2.55
  MB of 3.34.

**What the care home's morning pose taught (2026-09-30, v1.12.6-1.12.9):**
- The parallax can grow with height — check the ball-to-tick offset on every
  whole mark before assuming it constant. Weight the 1 mark in the fit.
- A reference from a camera that moves during the sweep: align it. Record the
  geometry it was aligned with, or it cannot be rebuilt.
- The reason written down for a choice must be the one measured at the
  geometry committed — a first-guess run once put "three frames refused" into
  a comment that the final geometry did not reproduce.

**What the kitchen poses taught (2026-09-26/29), still worth knowing:**
- **Tick-fitting beats label-fitting** when labels above some height are read
  from the side (parallax reads high). Find the ticks as dark rows in the
  reference INSIDE THE BALL BAND (a band 20 px to the left put them 1-4 px
  off under a 3.7 degree tilt), number them against the printed digits, fit
  the ball-to-tick offset against straight-on WHOLE marks — half marks are a
  midpoint judged by eye and drifted 5-14 px — and fit the quadratic through
  the ticks. In the kitchen the offset was constant (~10 px); at the care home
  it is not, so check. calibrate.mjs does not do this, and warns.
- **Lock the tilt at 0 when calibrating the knob** — kitchen only; since
  1.12.14 TILT_MARGIN keeps the calibrated tilt by itself — in a lighting whose
  reference was built from a creeping camera: the 1-degree tilt search
  stepped off and the ticks near the top became rivals (the 2026-09-29
  evening reference). And keep the panel visible — a hidden Safari tab stalls.
- **The fallback only from a near-tie** (1.12.4): at dusk a clearly worse
  reference read the resting ball as 1.4-1.65 with every gate green.
- **A hand-drawn line along the tube** sat ~1.7 degrees steeper than the
  engine's optimum twice — it follows the tube's edge. Trust the search.
- **The ball in daylight** was a dark ring with a bright highlight on one side;
  a band that takes in the highlight cancels against it. Band on the dark part.

### Engine invariants
(Pixel values below — bands, YTOP/YBOT, Y_MAX_STATE, the rows quoted — are the
kitchen calibration's; see the note under "Calibration is baked in".)

Grayscale -> flatfield (3-pass box blur ~ sigma 41) -> horizontal
registration (column profile of rows 100-460, over the preset's `REGX` columns
since 1.19.4 — 60..420 for every machine before) -> vertical registration
against scale ticks (anchor band x 296-320, sampled at the shifted x) -> clipped
difference vs reference in ball band (x 252-292) -> smoothed profile ->
peak + centroid -> quadratic calibration. Never remove the quality
gates (registration >=0.75, contrast >=0.10, ambiguity >=3.0x,
|dx| <=30 since 1.19.2 (20 in 1.19.0-1.19.1, 38 from 1.14.9, 30 from 1.13.0) and |dy| <=15 px since 1.18.0 (20 before), extent <=75 rows): the engine must say "no reading"
rather than output a plausible wrong number — it reads oxygen flow for
a patient. Two states besides a number, and both are measured against the
checked-in sweep rather than asserted (2026-09-05):

- `y < Y_MAX_STATE` (150) -> **"Max"**, a sanity guard only. The frame taken
  deliberately past the printed scale sits at y=146.7 and returns Max; the top
  mark sits at y=154.4 and returns 5.76 as a number. The boundary is about
  5.86 L/min, so nothing the knob can reach is extrapolated — but only just:
  the top mark is 4 px above the Max boundary and 2 px above `Y_CAL_MIN-2`,
  where `judge()` would start calling a reading extrapolated. A camera nudge
  of a few pixels moves the sweep's top frame across one of those lines, and
  `validate_engine.mjs` prints `ok (extrapolated)` or fails on `Max` when it
  does. That is the intended alarm, not a spurious failure.
- `flow < 0.3` -> **"Under 0,3"**. The test is on the FLOW, not on y, so it
  follows the calibration instead of needing a second constant kept in step by
  hand. With today's `CAL` it lands at y=434.7, and the resting stop measures
  y=440.7 reading 0.20 — comfortably inside it.

**The peak search window is the ball's physical range, not the picture's.**
`YTOP=125, YBOT=445` (reference rows; dy is already removed when the difference
profile is built, so the window does not move with the camera). The ball cannot
leave y 154 (5.8 L/min, the top mark) .. 441 (its resting stop) and its blob
is about 20 rows
wide, so everything outside is by construction not the ball. Letting it compete
cost two whole afternoons: from 2026-08-16 13:09 and 2026-08-17 12:51 UTC low
sun put a bright edge just under the old `YTOP=60`, and its clipped tail beat
the real ball. 40 of 164 uploaded frames were refused as "two equally strong
candidates" while the ball sat in plain sight, correctly found, at the right y.
The mirror image of that is the chrome nut below the tube (y 465-495), whose
specular highlight is blown out in the reference and dull in flat light — it was
`min`'s nearest rival in the sweep all along (ambiguity 17.2x -> 36.6x once
excluded). Measured: YTOP 100..125 and YBOT 445..460 are one flat plateau, all
164 uploads read, worst ambiguity 4.1x. Outside it the failure is immediate —
YBOT 470 loses 8 frames, YTOP 90 loses 3, YTOP 130 clips the 6 L/min frame.
YTOP must stay under Y_MAX_STATE (150) and YBOT below the row where the
calibration crosses 0.3 L/min (y=434.7 today) or
those two states become unreachable.

**Registration is where this will break next.** Once the window stopped
manufacturing false ambiguity, `reg` became the tightest gate: 0.783 on the
worst afternoon frame against a 0.75 threshold. All ten frames at the bottom of
that list are glare frames, and on ten of them the tilt search sits pinned at
the -3 degree edge of its range — it is absorbing a lighting gradient, not
measuring a camera tip. The readings there are still right (1.91-1.96 where the
same knob position reads 1.965), so nothing is broken; but a brighter afternoon
takes `reg` under the gate and the frames go back to being refused, this time
for a different reason. Widening `TILTS` is NOT the obvious fix — see the
warning above about what a wider tilt search buys. Re-measure before touching.

**`BASE_TILT` is negative, and the sign is the whole trap.** The tube leans
about 1.2 degrees anticlockwise in the upright picture, but analysis runs on
a MIRRORED canvas — the control panel applies `scale(-1,1)` before handing
pixels over — and a mirror flips the sign of a tilt. So the constant carries
the opposite sign to the angle anyone measures on screen. Entering the
measured sign directly tilts the bands the wrong way and doubles the
misalignment: that was done on 2026-08-16, and the mistake read as "tilt does
not help" because a sweep that only tried the positive side saw the whole
range fall away from the optimum.

Measured with the real engine over the labelled sweep at 0.1-degree steps,
-1.2 degrees against 0: worst error 0.082 -> 0.078, lowest contrast
0.193 -> 0.198, lowest ambiguity 9.7x -> 14.1x. Accuracy hardly moves; the
margin to the quality gates is what improves, which is the point.

**The optimum is narrow — do not nudge this constant by eye.** Past it the
ambiguity margin falls off a cliff: 14.1x at -1.2, 6.5x at -1.5, 3.9x at -1.8,
against a gate that rejects below 3.0. Re-measure across the sweep instead.
The apparent lean also varies across the tube (0.6 degrees at its left, 1.7 at
its right — perspective on a round glass cylinder), so no single number is
"correct" by measurement alone; the sweep picks it.

Tilt is still searched per frame over roughly +/-3 degrees AROUND that base,
so the search finds how far the camera has tipped SINCE calibration — but
since 1.12.14 it only moves off the base when another tilt registers
`TILT_MARGIN` (0.03) better, so a 1-degree tip usually reads at the base tilt
now (2 degrees is still compensated), and the example below is history. `analyze()`
reports that deviation, not the absolute angle, and `opts.tilt` overrides the
deviation too — 0 means "as calibrated" everywhere a tilt is shown or entered.
The objective is
registration quality — not peak cleanliness. An objective the ball detector
influences could be optimised into a confident wrong answer. Measured
2026-08-16: with the camera tipped 1 degree, compensating raised ambiguity
from 2.2x to 3.6x and dropped extent from 73 to 33.

**The magnitude gates stay even when every quality gate passes.** After a
34 px slide the engine finds the ball confidently — all gates green — and
still reads 1.73 where the truth is 2.0. The gates measure how well the
ball is *found*; the y->flow curve is bound to the camera pose and degrades
with it in a way no gate can see. Confidence is not accuracy.

**Order matters**: dx is computed first, because the camera slides sideways
and every band below is at a fixed x — measured 34 px on 2026-08-16. Sample
the anchor band at its old x after a sideways slip and dy is meaningless.
The search runs to +/-40 px while the gate rejects beyond 30 (15 for dy): a big shift
should be measured and named in the Swedish reason, not silently saturate
at the edge of the search and look like noise.

`buildRef()` is the one place that knows what REF contains — `loadRef()`
uses it in the browser, `validate_engine.mjs` in Node. Add a field there,
never in the callers.

All of those numbers come from the sweep, not from taste: the bands were
measured as the columns where the ball actually moves and where the
printed scale actually is, and each threshold sits well below the worst
value the 27 labelled frames produced.

### Testing
Validated headless (Playwright) against the FIRST sweep: 20 labeled
images (LOO MAE 0.05), a negative suite (garbage frames, occlusions,
large shifts, wrong rotation must be REJECTED), and a tolerance suite
(15 px shift, blur, thin occluder must still read ~correctly). That
suite has NOT been rerun against the 2026-08-16 calibration — the
negative and tolerance cases are the part `validate_engine.mjs` does not
cover, and `reg >= 0.75` in particular was chosen by that negative
suite, not by the sweep.

**In this repo, with its images** (added 2026-09-05; since 1.14.1 the directory
is `test/negative-everflo-2026-08-22/`, refused as an old pose — the EverFlo's
calibration in force is `test/everflo-sweep-2026-10-05-hall/`): `test/sweep-2026-08-22/`
held the 23 labelled frames the kitchen calibration was built from, and
`node tools/validate_engine.mjs test/sweep-2026-08-22` (now
`test/negative-everflo-2026-08-22 --expect-rejected`) ran the real
`balldetector.js` against them, failing (non-zero) on any rejection or a
reading more than 0.2 L/min off its label. The repo had contained everything
DERIVED from that sweep — `REF_PNG`, the bands, `BASE_TILT`, `CAL` — and
nothing to derive it from, so the harness had no data and a recalibration had
nothing to be compared against.

`test/negative-old-poses/` is the same harness pointed the other way:
`--expect-rejected` fails when any frame produces a reading. It holds the 78
frames of the 2026-08-13/15/16 sweeps, from three camera poses that no longer
exist. Their labels are worthless now, which is what makes them useful — a
frame from the wrong pose must be REFUSED. All 78 are. Registration runs
0.224 to 0.785 across the set, median 0.589, and two frames clear the 0.75
gate — but they are caught by dy saturating at -40 and by spread at 159 rows,
so nothing gets through.

**Measure each gate separately; `judge()`'s text cannot tell you which one
matters.** It returns on the first gate that fires — and until 1.13.0 it
tested margin before dx/dy, so a frame that failed BOTH printed "två lika
starka kandidater" and read as an ambiguity catch (since 1.13.0 the shift is
tested right after registration). Evaluating all five gates independently over the
78 (2026-09-05):

| gate | refuses | is the ONLY gate refusing |
|---|---|---|
| registration | 76 | **8** |
| ambiguity | 49 | 0 |
| shift | 24 | 0 |
| spread | 24 | 0 |
| contrast | 0 | 0 |

So this set constrains registration, and nothing else: remove the ambiguity
gate entirely and it still leaks none of the 78. Which means it is NOT
evidence about a change to ambiguity — the two candidates of 2026-09-05, a
ball-shaped-rival criterion and a next-reference fallback, both leak zero
here, and that says almost nothing about the first of them. The occlusion and
garbage cases are what would.

That covers ONE case of the Playwright negative suite below; garbage,
occlusions, shifts, rotation and the whole tolerance suite are still
uncovered, and are now constructible from the sweep.

**A filter that silently drops what it does not recognise.** Until 2026-09-05
the file filter was `bild_([0-9.]+|min)(max)?L_`, which matched neither
`bild_0_minL_`, `bild_5.7_maxL_` nor `bild_over_maxL_` — the three frames of
the 2026-08-22 sweep that carry a STATE rather than a value. So the two
states this engine can reach besides a number, `Max` and "Under 0,3", were the
only two nothing tested, on a harness whose summary said "20 read" without
saying that 3 were skipped. They pass: the resting stop reads 0.20 -> "Under
0,3", the top mark 5.76 against a 5.7 label, and the past-the-end frame `Max`
at y=146.7. Mean over the 21 frames with a numeric label is 0.030, worst
0.110 — the same numbers as before plus `5.7_max`'s +0.06.

No npm packages, no browser — it decodes with macOS `sips`. Run it after every
engine change. The 2026-08-16 figures this paragraph used to quote (mean
0.031, worst 0.078, 24 read) were the SECOND sweep against the calibration of
its day; that sweep now lives in `test/negative-old-poses/` and is refused in
full, which is correct — it is a different camera pose.

The sips decoder and the browser's now have a much stronger result behind
them than "lands on the labels": run over the same 124 uploaded frames the
admin page had already analysed in Chrome, the offline harness reproduced
every reading to 0.000 L/min with no state disagreement. So an engine change
can be scored offline against real traffic and the answer is what the phone
will show. That is not proof the decoders agree on every possible JPEG, but
it does mean a server-side reading is a decoding question already answered
for this camera. (Answered since 2026-10-22, with a decoder that is close but
not identical: see "The reader Worker".)

**The uploaded frames are a second, unlabelled test set — and the device
labels them for free.** Between two `press` rows the knob has not moved, so
every frame in that span shows the same flow (the user's observation,
2026-08-17). That gives three checks no sweep can give: a rejected frame
whose neighbours in the same span DID read has a known truth; every accepted
frame in a span must agree with the others; and a span where the value jumps
without a press means someone turned the knob by hand. All three were used to
choose YTOP/YBOT. Tolerance is about 0.05 L/min, not zero — the ball floats
and genuinely bobs that much (seen as 4.95 / 5.00 / 4.97 in one still span).

Two "Osäker" rows on the first REF_DAY afternoon (ids 1323/1324, 15:26-27
local) taught a lesson about jumping to stories. The obvious explanations —
a float still bobbing 5 s after its -90 step, or the photo catching the NEXT
press (nothing blocks the motor during capture, deliberately, and the 6 s row
gap proves a press landed ~1 s after 1324's photo) — are both plausible and
both WRONG here: the blob's half-width is 27-30 rows, identical to sharp
frames, so nothing was moving. Measured instead: a standing artefact at
y=309 that exists only in afternoon light (absent 10:00, present 0.050 from
~13:30, 0.065 by 15:30 local), which bites only when the ball's own peak
runs weak (0.13-0.16 around y 230-250, against 0.21-0.30 elsewhere). Same
family as the historic 12:51-13:09 UTC artefacts. Id 1325 passed at 6.6x
only because its ball stood close enough to the artefact to fall inside the
ambiguity metric's 60-row exclusion zone.

That watch item fired the same evening: by 17:31 the artefact reached 0.100
and refused two more frames (1338/1339, ball at 4.8 where its peak runs
weak — engine's hidden readings 4.83/4.80 against the span's known 4.80, so
availability lost, accuracy not). REF_DAY was rebuilt that night as v1.10.10
with the whole daylit day in the stack, 25 frames 06:52-19:52: the artefact
dissolves, 117 of the day's 118 uploads read, no reading moved more than
0.052, night sweep still picks night 23/23. The one remaining refusal
(1339, 17:31, 1.9x) is the day's worst-lit frame refusing honestly.

Still true and worth keeping: a frame can go dark for one frame (1324: tube
149 -> 131 while the LED glare held still — a shadow or cloud, not
exposure), and a ball at 4+ sits where the LED's reflection band washes its
contrast down to 0.13-0.17. Both make thin margins in poor light; both fail
as refusals. The dusk handover measured 2026-08-23: day reference carries to
19:52, night takes over at 20:07, no gap.

**A second lamp invalidates the lighting, and the archive keeps the evidence.**
On 2026-09-07 between 16:51 and 17:53 local, nine uploaded frames are refused
with every reference at once: registration falls from 0.95-0.98 to 0.53-0.81
for night, day AND evening, then recovers completely by 18:04. Nothing else in
1053 frames over that week comes close — the best reference clears 0.85 on all
but those nine. The cause was the old floor lamp that used to light the meter
before the WS2812 went in: someone switched it on for an hour. The lamp has
since been removed, so this does not recur, and no detection for it was built.

Worth keeping for two reasons. It is what a genuinely invalidated lighting
looks like in the log — not a wrong number, not one reference disagreeing with
another, but ALL of them refusing together while the readings they would give
still agree with each other to 0.01. And brightness is not a signature: those
frames average 128-143 while frames that read fine either side of them average
108-137. The gate that caught it was registration, on the scale ticks.

**A span can also end without a press: the machine gets switched off.** She
turns the concentrator off when she goes out, so the float drops to its stop
and comes back up when she returns — 4.65, then 0.26, then 3.50 across two
periodic frames on 2026-08-26 (ids 1829-1831), no press between them and
nothing wrong. In the log that looks exactly like a knob turned by hand, and
both are real. So a span that straddles an outing is not one knob position:
check the picture before treating a jump as an engine fault, and do not use
such a span as an anchor.

Beware the third check when using the second: id 218 (2026-08-16 13:09 UTC)
looks like a confidently wrong reading of 4.37 against a "truth" of 2.63 from
its span, and is nothing of the sort — the ball really had moved to 4.3 and
the picture shows it. An anchor from a span is a hypothesis. Look at the
frame before believing it over the engine.

The labelled images are in the repo since 2026-09-05 (see above); the
Playwright suite that does leave-one-out still lives outside it. The repo is
public, and the images went in with that said out loud and agreed — they show
a flow meter, a 3D-printed cup and an LED on a worktop, and a sweep walks the
whole scale deliberately, so it carries no information about what flow the
patient actually uses. The uploaded archive in R2 would; that stays out.

### An engine's calibration has an epoch, and it is a time
A detection engine is calibrated against one camera pose and one lighting, so
running it over frames from before that calibration produces rows that are
noise. The admin page can therefore restrict a re-analysis to frames from a
given time onward (`<details id="epok">`), with the firmware table as a way to
fill that time in.

**The boundary is a timestamp, not a firmware version**, and 2026-08-22 is why:
the WS2812 went in mid-`v1.10.0` and the camera was still being nudged for
another quarter of an hour after that. Measured against engine `79d22250`,
frame 1161 (19:52) registers 0.745 and is refused, frame 1162 (20:06:18)
registers 0.982 and reads. No version number expresses that. Version strings
also do not compare as text — `1.10.0` sorts before `1.9.7` — while ISO8601
sorts chronologically by construction, which is what the filter relies on.

Worth knowing before worrying about it: the engine **refuses** pre-epoch
frames rather than misreading them — registration catches the wrong camera
pose, as it is meant to. The filter keeps the table readable; it is not what
keeps the numbers honest. And `analyses` is keyed `(reading_id, engine)`, so
re-analysing never overwrites what an older engine said about a frame.

### D1 bills rows READ, and the page has to be able to say how many
On 2026-09-11 the admin Worker started throwing 1101 on every request. The
exception was `D1_ERROR: exceeded D1's free tier daily row read limit` — on
the FIRST statement of the handler, before any of that day's changes ran, so
the deploy was innocent and a rollback would not have helped. The quota resets
at midnight UTC and the page came back on its own.

**What consumed it is not known**, and that is the actual finding. Adding up
the day's harvesting — a dozen full sweeps over `readings` joined to
`analyses`, 1361 upserts, a handful of `COUNT`/`GROUP BY` — lands around fifty
thousand rows, not five million. Nothing recorded the one number that would
have answered it: D1 returns `meta.rows_read` on every statement and this
Worker threw it away.

So every statement now goes through `meter()`, which sums `rows_read` and
`rows_written` for the request and logs one line. Observability is enabled, so
it shows in `wrangler tail` and in the dashboard. `.first()` is no longer used
anywhere in the Worker — it returns the row WITHOUT the meta, so a query run
that way is invisible to the meter, and the test harness throws if anything
calls it.

**The firmware list moved to its own endpoint** (`GET /epoker`). It is a
`GROUP BY` over every reading — measured as `SCAN readings` plus two temp
b-trees — and it was running on every page load to fill a `<details>` panel
that is collapsed by default. It is now fetched when the panel is first
opened. Page load went from four statements to three (four again since
2026-10-22: the reader Worker's one-row status, a primary-key range).

Measured plans on the checked-in schema, worth knowing before optimising the
wrong thing: the main rows query is cheap (`SCAN r USING COVERING INDEX
readings_received_at`, stopping at LIMIT, with index seeks for both joins and
the correlated subquery). The `?id=` rank query uses the covering index in
both its old OR form and its current two-term form — a review claim that the
OR defeated the index was wrong.

**Analysing often costs less than analysing seldom.** A re-analysis is charged
per row touched, so a sweep over a fortnight of frames costs what a hundred
daily sweeps cost — except the daily ones spread across a hundred quota
windows and the fortnight lands in one. And harvest metadata ONCE per
investigation: re-querying the same rows for each sub-step is where this
session's reads actually went.

### The reader Worker: frames read on the server (2026-10-22)
`cloud/reader` (Worker `everflo-reader`) reads every new upload once an hour
on a cron and stores the reading in `analyses` under the same engine hash as
the admin page, with `"src":"server"` in `quality` — so the admin page opens
with the readings there instead of waiting for someone to press "Analysera".
Information only: nothing reaches her page, the motor or the device.

**It runs over the free plan's CPU limit, knowingly** (the operator's call,
2026-10-22). Workers Free gives 10 ms of CPU per invocation, cron included;
one frame cost 85-226 ms on Cloudflare in a test Worker (with jpeg-js; 24 of
24 requests let through, none stopped). The docs say a Worker that
"consistently" exceeds it may be stopped. No optimisation gets one frame
under 10 ms — Cloudflare's CPU measured ~3.5x slower than a Mac, and the
flatfield alone is more than that. Paid Workers ($5/month) lift it to 30 s.
If Cloudflare stops it, the readings simply go missing and the page reads
them in the browser as before; the page says so (below). Hence:
- **Its own Worker**, never the ingest one, which also serves firmware.
- **`reader_state`** (one row, `cloud/schema.sql`) is its place in the
  queue: frames with id > `last_id` that have an image and no row from this
  engine yet, in id order, `PER_RUN` (12) a run. The
  frame about to be read is written down first (`trying_id`, `tries`), so a
  run cut off mid-frame is counted; after three such runs the frame is
  skipped and counted in `given_up`, rather than block everything behind it.
  A frame the decoder or the engine throws on is given up at once (the same
  bytes throw again) — but only one a run, so a decoder broken as a whole
  cannot empty the queue in one go; an R2 error is retried like a cut-off
  run. Each reading is committed as soon as it exists, and each run logs its
  D1 rows read and written. On its first run it starts at the newest frame, not the
  archive (old poses and engines are the epoch-filtered sweep's job).
- **The admin page's health line** reads that row: the queue, frames given
  up and the last error (cleared by the next run without one). Red only for
  what a working reader cannot look like: no COMPLETED run for three hours
  (`last_run_at` is written only when a run ends without an error, so runs
  Cloudflare cuts off, and a reader failing on every frame, count as missing;
  a queue after a burst of presses is shown, not warned about — a completed
  run always moves it on; the count stops at 1000), or the reader and the page on
  different engines — `reader_state.engine` is written every run, so the one
  not redeployed after an engine change shows.
- **The same rules as the admin's `clean()`** on what is stored —
  `storableFlow()` and `cleanQuality()` in `tools/verdict.mjs`, used by both
  Workers (a new reference name goes into its `REFS` whitelist there).
- `INSERT … ON CONFLICT DO NOTHING`: a frame the browser already read with
  this engine keeps the browser's row. A row click or "Analysera om alla" on
  the admin page replaces a server row with the browser's own (its upsert).

**The engine and references it uses** are generated by `build_webui.mjs`:
`cloud/reader/src/engine.js` is the engine with every `REF_PNG_*` set to null,
and `profiles.js` the three profiles per reference that `analyze()` actually
uses (`buildRef()` without the flatfield), computed by
`tools/reader_profiles.mjs` with the engine's own code from the PNGs —
decoded with node:zlib, identical pixel for pixel to sips on all twelve. So
**redeploy the reader whenever the engine changes**, together with the admin
Worker, or it keeps writing readings under the engine it was deployed with
(honestly labelled, but not the current one). `tools/verdict.mjs` is the one
copy of how an analysis becomes a stored row (state, flow, quality), inlined
into the admin page's script and imported by the reader.

**The decoder is not the browser's, and was chosen by measurement.** The
browser's decode (which sips reproduces exactly, 150 of 150) is not available
on Cloudflare. Over the 150 frames the admin page had read in the browser in
10-18..22, each re-read with the engine that read it (from git, by hash):
mozjpeg (`@jsquash/jpeg`, libjpeg-turbo in WASM) gives the same state and
reference on all 150, flows within 0.0032 L/min, 143 to the thousandth;
jpeg-js (pure JS, what the CPU test used) turned two readings into "Osäker",
changed the reference on five and moved flows up to 0.026. Over the 440
uploads of 10-19..21 with today's engine, mozjpeg against sips: the same state
on all 440, 389 to the thousandth, three on another reference (up to 0.016).
So a server reading can sit a hundredth off what the page would say for the
same frame — never across a gate on anything measured so far. mozjpeg is also
four times faster than jpeg-js (2.5 against 9.7 ms a frame in Node).

Deploy: `cd cloud/reader && npm ci && npx wrangler deploy`, after running
`schema.sql` (it creates `reader_state`). No public URL (`workers_dev`
false); only the cron (minute 17 of every hour) calls it. Logs one line per
run (`wrangler tail everflo-reader`).

### Deleting frames from the admin page (2026-12-13)
"Radera bilder…" on the admin page turns on a delete mode: a checkbox per row,
"Markera alla synliga", and "Radera N markerade" behind a confirm that says it
cannot be undone. `POST /delete` with `{"ids":[…]}` (at most 200; same Origin
check as `/analys`, plus JSON content type) deletes the frames' `analyses` and
`readings` rows in one D1 batch, THEN their R2 objects — so no row ever points
at a missing image; an R2 failure leaves invisible orphans and is logged. This
is the one place the admin Worker deletes anything. The reader Worker skips a
frame deleted under it ("image missing in R2"); the admin's own `/analys`
upsert skips a frame deleted while its batch was in flight. Deleted is gone:
the R2 archive has no other copy. **Do not delete a unit's newest frames
casually**: `publish_firmware.mjs arm`, `forget_wifi.mjs` and the banner all
take a unit's latest reading as what it last reported. "Markera alla synliga"
ticks at most 200 (one delete's cap), and the confirm names the ids, times and
units. The Worker trusts the presence of Access's JWT header, not its
signature, so it must never be reachable outside Access (`preview_urls` is
off for that reason).

### The control panel is two columns on a laptop
`#cols` wraps `#view` (rotation/mirror, the picture, the reading, the quality
line) and `#panel` (everything else). One column below 920 px — the phone
layout is untouched — and side by side above it, with `#view` sticky so the
picture stays put while the controls scroll. Anything added to the page now
goes inside one of those two wrappers.

The breakpoint is deliberately high: two columns narrower than what the phone
layout gives would make the desktop worse than the phone. And `canvas` is
capped at `calc(100vh - 290px)` in the wide layout rather than left free —
the reading and the quality line still sit under the picture, and a picture
free to fill the viewport pushes the number this page exists to show below
the fold.

### Knob calibration on the control panel (2026-09-27)
**Switched off on the Platinum since 1.12.11 (2026-09-30)**: the operator
judged the flow-step buttons too uncertain — the camera moves with the knob,
and each pose change costs a recalibration they lean on. `KNOB`/`BACKLASH`
are null in the preset (the measured table is kept in a comment there), so
her page shows only the fixed-degree buttons + ++ +++. Everything below
still describes the code, which stays in place.

"Kalibrera ratten" measures how many degrees the knob needs per L/min along
the scale — the data for the flow-step buttons on her page (v1.11.3), which
stay hidden until its KNOB/BACKLASH line is in the preset. With a table and a
settled number read within 3 s she gets "+1 / +2" and the same down (a
+0,2 pair until 1.12.9, dropped as too unreliable),
clamped to the table and to 1..9 L/min; otherwise the fixed-degree buttons
with a line saying why — never locked (August's rule). knobPlan() in the
engine sizes the turn; the page comments say what each guard is for. The routine turns under 1, back up to 1 (approaching from
below), climbs in small steps to just under the preset's top, measures the
backlash on reversing where the scale can be read, and returns to the start
closed on the reading. Aborts rather than turns on: Max, the flow going the
wrong way or not moving once it has, 15 s without a frame, a refused or
unanswered press, 15 turns. An abort never turns anything back — it says
what it last saw. The whole page is locked during a run except Stopp.
First real run 2026-09-29 on the Platinum (KNOB/BACKLASH in the preset since
1.12.3): three runs joined. The routine printed a backlash of 35; 1.12.4 took
it to 21, because a fall of 0.08 L/min is also ball movement (about 14° at the
top of the scale) — the routine now subtracts that itself. Her page keeps
the direction logic, with two guards added in 1.12.4 after review: the slack
is left out of any turn that would carry the flow past 1 or the top if the
slack were already taken (a hand turn the device cannot see), and the flow
buttons lock before the status request, so a double tap cannot turn twice. What it took, worth knowing before the next run:
- **Lock the tilt at 0** (see the Platinum section) — under the free search
  the late-afternoon light alternated references and nothing settled.
- **Keep the panel visible.** A hidden Safari tab has its timers slowed, the
  frames stop coming close together, and the run used to end in "no still
  reading". It now aborts at once and says why.
- **"Fortsätt förra"** continues an aborted run: the climb is saved per
  machine after every step (or pasted into the result box), approached again
  from below a little under where it ended, and anchored in the saved table.
- The reading sticks for 20-40 degrees at each whole mark and catches up —
  the ball crossing a printed tick in the band. It moves no table row by more
  than about 10 degrees, so the table is taken as printed.

The band fields (forced shift/tilt) are remembered per machine
(`ev_<preset>_bDx`): a value set on the EverFlo made the Platinum refuse.

### The control panel's light section (v1.10.0)
`<details id="light">` on `everflo_control_panel.html` only — never on the
device page. On/off, a 0-255 brightness slider and a colour swatch, all
talking to `/api/light`, plus a "Färgtest" button for `/api/led-test`. It
loads the current state on "Starta" with a plain GET, which changes nothing.
Purpose: the light level for a detector is chosen by watching entydighet and
kontrast respond, and those numbers are already on this page.

### Access control (v1.12.0)
For a shared or public wifi at the care home. `#define CONTROL_AUTH 1` (the
default) means everything that turns the knob or changes the device —
plus/minus, step size, light, colour test, restart, firmware check, forgetting
the wifi (1.17.0), counter reset — needs `CONTROL_KEY` from secrets.h; watching (picture, reading,
/api/status, /log) stays open. 0 is the old behaviour. A build switch, not an
app switch: a toggle that turns the lock off would itself need the lock. A
build with 1 and no key of 16+ characters does not compile (the example
file's key is empty for exactly that reason). A MINOR version: turning it on
needs more than a flash — pair her phone at the same time, or her buttons
stay hidden until someone does.

**Challenge-response, not a password in the request.** On an open network
everyone can read the traffic, so a key sent along would be captured and
replayed. The client fetches a one-time nonce (`/api/nonce`) and sends
`h = HMAC-SHA256(key, "<path>?<query up to &h=>")` with the nonce in that
query. The key never crosses the network. Nonces are STATELESS — issue time,
a counter and a tag under a key drawn at boot — so asking for them in a loop
starves nobody (a table of issued nonces could be flushed). Valid 60 s, and
accepted only with a counter above the last one used; the counter moves only
on a correctly signed request, so junk sent with a newer nonce cannot void
hers. Two controllers racing can lose one press; a retry fixes it. The browser side is plain JS (an http page has no
crypto.subtle), identical in her page and the control panel, and
`node tools/test_hmac.mjs` checks both copies against node:crypto.

**Her phone is paired once**: the panel's "Kopplingslänk" shows
`http://syrgas.local/#k=<key>`; opened on her phone, the page stores the key
in that browser and strips it from the address (behind #, never sent). Without
it her page shows the picture and the flow but no buttons, and a line asking
for the link. A refused press says so. The panel keeps a key per device
address. **A link never replaces a key on trust** (1.12.5): the page first
makes a signed read of /api/steg with the new key, and keeps it only if the
device accepts it — otherwise any link to `syrgas.local/#k=junk`, from anyone
(the device name is public), would unpair her silently. A first pairing is
kept when the device cannot be asked (a wrong one shows at the first press);
a second one is not. Under CONTROL_AUTH 0 the link is stored as before, so a
phone can be paired ahead of the lock-on build. The outcome stays on its own
line (`#pair`); an unconfirmed first pairing says it is unconfirmed, and a
key refusal clears that line. A link opened again in a tab already showing
the page is a hash change, not a reload, and is handled too. **A pairing
field on the page** (1.12.13): a home-screen web app on iPhone has its own
storage and no address bar, so a link opened in Safari never reaches it —
while the phone is unpaired, or after the device refused its key, the page
shows a field to paste the link (or the bare key) into, checked by the device
exactly like a link. The page declares itself a web app
(`apple-mobile-web-app-capable`, title "Syrgas"). A timed-out
press says "osäkert om ratten vreds" rather than "Ingen kontakt": the device
may have turned the knob before the reply was lost. **What happened to her
last tap holds `#msg` for 12 s** (`note()`) — the frame loop rewrites that
line every second (`frameMsg()`), which used to wipe "tryck igen", "be om en
ny kopplingslänk" and "osäkert" before she could read them. No lockout on failures: a 128-bit key is not guessed, and a lockout
would let anyone on the network take her buttons away.

**What it does not solve**: a guest network with client isolation (her phone
cannot reach the unit at all — test on site before moving it; on 2026-11-04 an
open WiFi4EU did exactly this while letting the uploads through, and the unit
kept rejoining it — `/api/forget-wifi` cannot be reached there either, so the
way off it was a USB flash with "Erase All Flash"), and one with a
login page in the browser (the unit cannot click through it). Both need the
cloud path instead, which is a larger change. Whoever holds her unlocked phone
can control the flow; that is how she uses it.

**The limit, stated plainly: this stops a listener, not an impostor.** Over
plain http nothing proves the page came from the unit. Someone on the same
network who answers for syrgas.local (mDNS) or poses as its address (ARP)
can serve a page from that origin, read the key out of her browser's
storage and control the knob from then on. Only a transport the phone can
verify — https with a certificate it trusts, or the cloud path — closes that.
On a network with a password that only the care home's residents have, the
risk is small; on an open one it is real.

**Old copies of the control panel stop turning the knob** under CONTROL_AUTH
1: unsigned /api/plus and /api/minus get a 403 — a deliberate change of their
semantics, against the backward-compatibility rule above. Replace any copy on
a phone with the current file.

A refusal says why (`"why":"nonce"` or `"key"`): both pages retry once on a
nonce refusal (a race with another controller, or a restart), and only a key
refusal tells her to ask for a new pairing link — a second lost race says
"tryck igen" (fixed in 1.12.5; it used to say "ask for a new link"). Her
presses time out after 6 s, the fixed-degree buttons too (they had no timeout
and could keep every button disabled for a minute). The nonce counter is open
to anyone, so on the (months-away) wrap to 0 the device draws a new secret
and starts the count over rather than refuse everything until a reboot. The control panel's "Kolla
firmware nu" is the signed way to /api/fw-check.

### Two units: syrgas and syrgas-kamera (v1.20.0, 2026-12-13)
In December 2026 she moved to a hospital ward with oxygen from the wall, while
the original unit stayed on at Norrgården filming a switched-off EverFlo. A
second XIAO (with the camera module that survived the dead XIAO; bench-tested
2026-12-13: OV3660, 1 failed frame in ~2900, ~50 °C) is to watch the ward's
wall flowmeter — camera only at first, the motor later if the ward allows it.
Both run on the same cloud, so a unit is now an explicit build choice:

- **`EVERFLO_UNIT`** in the sketch (`UNIT_SYRGAS` / `UNIT_KAMERA`) sets `DEVICE_ID`
  (hostname, `<id>.local`, OTA name, and `device=` on every upload and
  firmware request), `FW_SUFFIX`, `CAMERA_ONLY` and the setup hotspot's name.
  `tools/build_unit.sh syrgas|kamera` builds either one without editing the
  sketch (EVERFLO_UNIT and CONCENTRATOR as numbers in `compiler.cpp.extra_flags`;
  `build.extra_flags` carries the board's USB defines and must not be
  overridden), into `build/<ver>/` or `build/<ver>-kamera/`.
- **The original is untouched.** Firmware before 1.20.0 sends no device, and
  the cloud reads that as `syrgas`: `readings.device` NULL, and the firmware
  endpoints answer it with syrgas's builds. Always read the column as
  `COALESCE(device, 'syrgas')`.
- **The version a unit reports is `FW_VERSION` + `FW_SUFFIX`** (`1.20.0`,
  `1.20.0-kamera`), because the firmware table is keyed by version.
  `publish_firmware.mjs` reads the unit and the full version out of the image
  and records the unit (the boot line "EverFlo unit: <id>"; an image from
  1.20.0 on without it is refused, not defaulted); `arm` clears and arms
  only that unit's build, checks the machine against what THAT unit last
  reported, and refuses a unit that has never reported (its first build goes
  over USB); `disarm` clears every unit. The schema allows one armed build
  per unit (`firmware_one_armed_per_device`), and disarm-on-report matches
  the reporting unit. **The danger this closes**: with one global armed
  build, each unit would have installed the other's. Since 1.20.0 the
  firmware also refuses a version without its own suffix (or, on syrgas,
  with any) — but the unit in the field runs 1.19.4 and has no such check,
  so **never arm a syrgas-kamera build while an ingest Worker older than
  1.20.0 could be live**, and never roll ingest back below 1.20.0 while one
  is armed: the old `/firmware` offers any armed row. `arm` asks the live
  Worker's `/health` for `x-everflo-units` before arming any unit but syrgas
  (or syrgas while another unit is armed), and refuses without it; `disarm
  <unit>` clears one unit only.
- **`tools/ota_flash.sh`** builds the sketch's defaults (syrgas) and refuses
  a target whose `/api/status` names another unit, or whose unit it cannot
  establish. `build_unit.sh syrgas` takes the machine from the sketch's
  `CONCENTRATOR` line; `kamera` is always the wall meter, and a motor build
  for the wall meter does not compile.
- **Her page on syrgas-kamera** keeps the pairing field: the signed "Starta
  om enheten" is the remote recovery there as well.
- **Health checks**: each unit pings its own (`HEALTHCHECK_URL` for syrgas,
  `HEALTHCHECK_URL_KAMERA` for syrgas-kamera, off when absent — the 5-minute
  slot then grabs no frame either). 1.20.0 sent both to syrgas's, which would
  have kept it green while that unit was quiet; the two being equal no longer
  compiles. To monitor syrgas-kamera: create a separate check on
  healthchecks.io (period 5 min, grace 15 min), put its URL in `secrets.h` as
  `HEALTHCHECK_URL_KAMERA`, rebuild and flash — `build_unit.sh kamera` warns
  while it is missing.
- **`CAMERA_ONLY 1`**: `move()` refuses every press (logged), her page hides
  every button and the pairing field and says "Den här enheten visar bara
  mätaren – den vrider inte ratten." `/api/status` carries `device` and
  `motor` (0/1).
- **Preset `wallmeter`** (`CONC_WALLMETER`): uncalibrated — every field null,
  no references — so the engine refuses ("inte kalibrerad") and her page shows
  the whole frame, which is what aiming the camera needs. Its sweep, curve and
  references come later, as for every machine.
- **The admin page** marks a frame from any unit other than syrgas with a
  small badge in the reason column and in the meta line, and its banner
  says when each unit last uploaded (one unit's frames must not hide the
  other going quiet; `readings_device` makes that one index step each). There
  is no unit filter yet: the two units' frames interleave in one table.
- **The control panel** reads `motor` from `/api/status` and refuses its
  motor buttons on a unit without one.
- **Deploy order**: the five statements in the 1.20.0 migration comment of
  `cloud/schema.sql` (two `ALTER TABLE`, the index swap, the new index) first, then ingest,
  admin and reader (the engine changed), then flash. Ingest before the ALTER
  fails every upload.

### Forgetting the wifi from the cloud (v1.21.0)
For a network that lets the uploads through but where the unit's page cannot
be reached to sign `/api/forget-wifi` (WiFi4EU, 2026-11-04, took a USB flash
with the flash erased). `node tools/forget_wifi.mjs <unit> --yes` writes an
order into `unit_commands`; the ingest Worker hands it out as two headers
(`x-everflo-command`, `x-everflo-command-id`) on the unit's next `/firmware`
question, over the pinned-TLS connection; the unit erases the saved network
and restarts into its setup hotspot. Without `--yes` the tool only says what
it would do. `status` and `cancel <unit>` as you would expect.

- **It takes the unit off the network until someone on site sets it up**
  (the portal stays open 2 min, the unit restarts and reopens it). Order it
  for a visit, not from afar. The knob turns by hand regardless.
- **Expires** (default 1 h, `--hours` up to 48): an order is never handed out
  after that, so a unit that was offline does not come back days later and
  leave its network over a stale order.
- **Runs once**: the unit stores the id in NVS (`"cmd"`) BEFORE erasing — and
  reads it back, refusing the order if NVS will not keep it — and executes
  only a higher id. The Worker hands an order out again only within 30 minutes
  of the first time (a lost reply), so a unit whose NVS was erased with an
  order open does not leave its next network too, and the tool refuses a new
  order while one handed out is unreported. A press in progress postpones the
  order to the next question; it sends that id back as `cmd=` on every firmware
  question, and the Worker marks the order done — from whatever network the
  unit is on by then. So "handed out, not reported back" in `status` is the
  normal state while the unit sits in its hotspot.
- **An order wins over an armed update** in the same answer: the unit restarts
  anyway, and the update is still armed at the next question.
- **Who can give one**: only someone with Cloudflare credentials (the tool
  writes D1). The device token, shared by the units, can at most mark an order
  done, i.e. cancel it. Firmware before 1.21.0 is neither handed orders nor
  heard on them. A failing order lookup never breaks the firmware answer.
- The tool refuses a unit whose last report is older firmware than 1.21.0
  (it would ignore the headers) and a live Worker without
  `x-everflo-commands: forget-wifi` on `/health`.
- **Deploy order**: `unit_commands` from `cloud/schema.sql` first, then
  ingest, then the firmware. Firmware before the Worker is harmless (it sends
  `cmd=` only after executing an order).

### Deployment safety
The system will run live at a patient's home (not yet deployed).
**Never automatic.** An update happens only because a human pushed one; the
device must never look for a build and install it on its own. That rule is
older than OTA and survives it — see "Over-the-air update" below for how each
mechanism keeps it. Keep the previous firmware as a fallback: there is no
bootloader rollback, so a bad image is recovered over USB. Current UI needs
only `/bild` +
`/api/plus|minus` (stable since v1.6.6). `/api/steg?v=N` (implemented
in v1.7.0) adds adjustable step size: clamped in firmware to compiled
4–180°/press, RAM only, reverts to default 39°/press on reboot. The
control panel exposes it as a free number field and shows the value the
firmware actually applied after clamping.

### Over-the-air update (v1.9.2)
ArduinoOTA on port 3232, hostname `syrgas`, so the unit shows up as a network
port in the Arduino IDE. Password-required: `OTA_PASSWORD` in `secrets.h`, and
with no password compiled in OTA stays **off** rather than open. This port can
replace the firmware driving a motor bolted to an oxygen concentrator, so
"whoever is on her wifi" is not an access policy. Same caveat as the other
secrets — esptool can read the password back out of the image, so it defends
against the network, not against someone holding the device.

Two interlocks, and both halves are needed because `move()` runs on the web
server's task while `ArduinoOTA.handle()` runs in `loop()`: `loop()` withholds
`handle()` while `busy`, and `move()` refuses while `otaActive`. Without the
second, a button pressed mid-update turns the knob while the app partition is
being rewritten.

`ArduinoOTA.setMdnsEnabled(false)` is deliberate. mDNS is already up from
`setup()`, and `ArduinoOTA.begin()` would call `MDNS.begin()` a second time,
which fails with "already initialized" and logs what looks like a fault. The
`_arduino._tcp` record is registered by hand instead — that record is what puts
the device in the IDE's port list.

**The update gets the whole machine** (v1.9.6). Both paths stop the camera and
both HTTP servers before anything touches flash, and the receive timeout is
raised from the library's 1000 ms to 5000 ms. The first real attempt died at 9%
with "receive failed": a flash write on an ESP32 disables the cache and stalls
every other task, and this device also grabs frames without ever idling and
answers on two ports, so nothing was left to service the incoming stream.
Order inside `otaQuiesce()` is load-bearing — servers first, camera last,
because `httpd_stop()` blocks until a running handler returns and the reverse
would free frame buffers under a request still being served. `otaResume()`
tears down before bringing up so a double call is harmless, which matters
because ArduinoOTA's connect-failure branch calls the error callback twice; and
if the camera will not come back it restarts the device rather than sit blind.

**LAN only.** espota talks to the device directly, so this removes the cable
from a visit, not the visit. No bootloader rollback either: the Arduino core
does not enable it, so a firmware that boots badly still needs USB. What makes
that acceptable is that the concentrator does not depend on the ESP32 at all —
the driver idles disabled, the knob turns by hand, and a bricked unit costs the
remote control, not the oxygen.

### Cloud-pull OTA (v1.9.3, certificate pinned in v1.9.4) — update from anywhere
The device asks the ingest Worker every 15 minutes whether a human has left a
build waiting. It never pushes, and the device never chooses. Two verbs keep
the old rule intact:

```sh
node tools/publish_firmware.mjs publish build/…/everflo_remote_control.ino.bin 1.9.3
node tools/publish_firmware.mjs arm 1.9.3        # the separate, deliberate act
node tools/publish_firmware.mjs status | disarm
```

Publishing is inert — the build sits in R2 and the device is told nothing.
Arming is what lets a unit at a patient's home replace its own firmware, so it
costs its own command. A single `deploy` verb would make the dangerous thing
the easy thing. `firmware.armed_at` carries this, and a partial unique index
(`firmware_one_armed`) makes "at most one armed build" a property of the
database rather than of the tool that writes it.

`arm` **is a production action**: the unit installs within 15 minutes and
reboots.

**The rule is: do not arm unless you are close enough to drive over and fix it**
(the operator's own words, 2026-09-12). Not "only arm a build you have seen
boot" — that is what this said until then, and read literally it makes the
whole cloud path pointless: standing next to the unit you do not need it, and
away from it you can never satisfy the condition. Arming a fresh build forward
is a leap no rule removes without a second device to try it on first. If you
have a spare XIAO on the bench, that is the order that buys something: flash
the bench, watch it boot, then arm for hers.

**What the old wording was reaching for is the rollback direction, and there
it is exactly right.** There is no bootloader rollback, so the only way out of
a bad build from a distance is to arm a DIFFERENT one — and that one has to be
a build you know boots. Every previous version stays in R2 for this. The
asymmetry to have clear before arming:

- **Boots but behaves wrong** — the unit reports in, `armed_at` clears, you arm
  the previous version and it is back within 15 minutes. No trip.
- **Does not boot at all** — it never reports, the bad build stays armed
  (correctly — it never landed), and recovery is a trip with a USB cable.

So the question before arming is not "has this image booted somewhere" but
"if it lands in the second case tonight, can I get there". What a bricked unit
costs is the remote control, not the oxygen: the driver idles disabled and the
knob turns by hand.

The loop closes on the device's own report: the ingest handler clears
`armed_at` when a reading arrives carrying that version. So "armed" means
"waiting to land", and a build that bricks the unit stays armed — correctly,
because it never landed. `lastFwCheck` is seeded to `millis()` rather than 0 so
a unit in a boot loop cannot ask for the build that is crashing it seconds
after every boot.

Endpoints (both bearer-token, same token as ingest): `GET /firmware?fw=<current>`
answers 204 for "nothing armed" *and* for "what is armed is what you already
run"; `GET /firmware.bin?v=<version>` streams it with `x-MD5`, which is the
header HTTPUpdate verifies against, and 404s if that version is no longer the
armed one. Content-length comes from the R2 object, never the D1 row — a
disagreement between them would truncate the transfer before the MD5 was ever
checked, so the Worker refuses with 500 instead.

MD5 catches a corrupted download, not a hostile one. Whoever can write the R2
object or the D1 row owns this device. Note the asymmetry that limits the
damage from the device's own credential: the token can only *read* firmware —
arming needs Cloudflare credentials, so a leaked device token cannot install
anything.

**The firmware endpoints are the one place TLS is verified** (`cloud_roots.h`,
added v1.9.4). Everywhere else in the sketch uses `setInsecure()`, which was a
fair trade when a man-in-the-middle could at worst read a picture of a flow
meter or collect a write-only token. It stops being fair when the same
connection can hand the device its next firmware: unverified TLS plus OTA is
remote code execution with extra steps, on hardware bolted to an oxygen
concentrator. Both firmware requests therefore pin the roots the Worker's
certificate actually chains to — GTS Root R4 (what Cloudflare issues from
today) and ISRG Root X1 (because they rotate CAs and a rotation must not brick
the update path). Verified against the live chain 2026-08-17. A move to a third
CA makes verification fail and the update simply not happen, which is the safe
direction, and ArduinoOTA over the LAN is still there to fix it.
`cloud_roots.h` is generated from the macOS system trust store; the roots
expire 2035 and 2036.

Verified end to end 2026-08-17 without the device: publish-does-not-offer,
arm-offers, never-offer-what-it-runs, 1.37 MB downloaded byte-identical to the
local build with a matching `x-MD5`, 403 without a token, 404 on a stale
version, and disarm-on-report. The synthetic reading used for the last one was
deleted afterwards.

## Wishlist / backlog
- Share one frame between simultaneous `/bild` viewers. Today every request
  calls `esp_camera_fb_get()`, so N viewers cost N captures and each sees a
  different frame. The port 80 httpd runs in a single task and handles
  requests sequentially, so a cache touched only by `h_snapshot` needs no
  mutex: a PSRAM buffer plus a timestamp, serving the stored JPEG when it
  is younger than ~200 ms. Do NOT share that cache with `loop()` or the
  port 81 stream server — that would need synchronisation across three
  tasks. Saves capture and JPEG encoding, not bandwidth. Deferred from
  2026-08-15: nothing is broken, it could not be tested before the visit,
  and a cache is a deliberately stale frame in a system whose whole point
  is that the image is current.
- **Rename the Swedish URL paths to English** (`/bild`, `/api/nollstall`,
  `/api/omstart`, `/api/steg`). Agreed 2026-08-22: they are wire format, none
  of it is text the patient reads, and the language split says English there.
  New paths are already being named in English (`/api/ui-pulse`,
  `/api/led-test`). Its own commit, not folded into a feature, and the hazard
  to design around is that **the control panel is deployed by copying a file
  to a phone** — there is no guarantee the copy on her phone matches the repo,
  so a rename can silently kill a panel that has been sitting there since
  summer. Serve both names for a release, then drop the old ones once the
  copies in the wild have been replaced. The NVS key `"lage"` and the
  `localStorage` keys are NOT part of this: renaming those loses stored state.
- ~~`/api/glomwifi`~~ done as `/api/forget-wifi` in 1.17.0 (signed; the
  control panel's "Glöm wifi"), and through the cloud in 1.21.0 — see
  "Forgetting the wifi from the cloud".
- ArduinoOTA and cloud-pull OTA both done (v1.9.2, v1.9.3) — see above
