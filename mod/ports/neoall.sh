#!/bin/bash
# fabric-<mc> → nombres oficiales → neoforge-<mc>
cd "$(dirname "$0")/.."
declare -A NEO=( [1.20.6]=20.6.144 [1.21.3]=21.3.100 [1.21.4]=21.4.161 [1.21.5]=21.5.101 [1.21.8]=21.8.57 [1.21.10]=21.10.64 [1.21.11]=21.11.48 )
declare -A RNG=( [1.20.6]="[1.20.5,1.21)" [1.21.3]="[1.21.2,1.21.4)" [1.21.4]="[1.21.4]" [1.21.5]="[1.21.5]" [1.21.8]="[1.21.6,1.21.9)" [1.21.10]="[1.21.9,1.21.11)" [1.21.11]="[1.21.11]" )
for mc in "$@"; do
  (cd fabric-$mc && rm -rf remappedSrc && ./gradlew -q migrateMappings --mappings "net.minecraft:mappings:$mc" > /tmp/mig-$mc.log 2>&1)
  if [ -d fabric-$mc/remappedSrc/dev/voxel/connect ]; then
    python3 -c "import sys; sys.path.insert(0,'ports'); import forgelike; print(forgelike.gen('neoforge','$mc','fabric-$mc/remappedSrc/dev/voxel/connect', neo_ver='${NEO[$mc]}', mc_range='${RNG[$mc]}'))"
  else echo "$mc: migrateMappings falló"; tail -5 /tmp/mig-$mc.log; fi
done
