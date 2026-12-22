#!/bin/bash
cd "$(dirname "$0")/.."
for mc in "$@"; do
  python3 ports/make.py $mc >/dev/null
  (cd fabric-$mc && rm -rf build/libs && ./gradlew -q build > /tmp/port-$mc.log 2>&1)
  if ls fabric-$mc/build/libs/*.jar >/dev/null 2>&1; then echo "$mc OK"; else echo "$mc FALLO"; fi
done
