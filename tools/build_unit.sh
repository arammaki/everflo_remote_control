#!/bin/sh
# Builds the firmware for one of the two units, without editing the sketch.
#
#   tools/build_unit.sh syrgas    the original unit: the knob, EverFlo  -> build/<ver>/
#   tools/build_unit.sh kamera    syrgas-kamera: camera only, wall meter -> build/<ver>-kamera/
#
# EVERFLO_UNIT and CONCENTRATOR are passed as numbers on the compiler command line
# (compiler.cpp.extra_flags, which the ESP32 core leaves empty; build.extra_flags
# carries the board's own USB defines and must not be overridden). The sketch's
# own lines are the defaults, used by the IDE. publish_firmware.mjs reads the
# device and the full version back out of the image, so a wrong build is
# refused there rather than trusted.
set -eu
REPO="$(cd "$(dirname "$0")/.." && pwd)"
CLI="/Applications/Arduino IDE.app/Contents/Resources/app/lib/backend/resources/arduino-cli"
VER="$(sed -n 's/^#define FW_VERSION "\([^"]*\)".*/\1/p' "$REPO/everflo_remote_control.ino")"
[ -n "$VER" ] || { echo "could not read FW_VERSION" >&2; exit 2; }
case "${1:-}" in
  # syrgas takes its machine from the sketch's CONCENTRATOR line, which is
  # where that choice lives; only the kamera unit's machine is fixed here.
  syrgas) FLAGS="-DEVERFLO_UNIT=1"; OUT="$REPO/build/$VER" ;;
  kamera) FLAGS="-DEVERFLO_UNIT=2 -DCONCENTRATOR=4"; OUT="$REPO/build/$VER-kamera" ;;
  *) echo "usage: $0 syrgas|kamera" >&2; exit 2 ;;
esac
(cd "$REPO" && node build_webui.mjs --check >/dev/null) || { echo "pages out of date: run node build_webui.mjs" >&2; exit 2; }
"$CLI" --config-file "$HOME/.arduinoIDE/arduino-cli.yaml" compile \
  --fqbn esp32:esp32:XIAO_ESP32S3:PSRAM=opi \
  --build-property "compiler.cpp.extra_flags=$FLAGS" \
  --output-dir "$OUT" "$REPO"
BIN="$OUT/everflo_remote_control.ino.bin"
# syrgas-kamera without its own health check runs unmonitored: allowed (a bench
# unit), but never silently.
if [ "$1" = kamera ] && ! grep -q '^#define[[:space:]]*HEALTHCHECK_URL_KAMERA' "$REPO/secrets.h" 2>/dev/null; then
  echo "WARNING: no HEALTHCHECK_URL_KAMERA in secrets.h - syrgas-kamera will send no health ping." >&2
fi
echo "Built $BIN"
LC_ALL=C grep -ao 'EverFlo remote control v[^ ]* starting\|EverFlo unit: [a-z0-9-]*\|Concentrator preset: [a-z0-9_-]*' "$BIN" | sort -u
