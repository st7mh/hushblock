# The fixed and the published program under load: the processor is busy, so threads change places more often.
D="$HOME/Library/Application Support/Hushblock"; A=/Applications/Hushblock.app; mkdir -p out/starts /tmp/p /tmp/used
say() { echo "$(date +%T) $*" | tee -a out/starts.txt; }
gone() { for _ in $(seq 40); do pgrep -x Hushblock >/dev/null || return 0; sleep 0.25; done; return 1; }
curl -sL -o published.zip https://hushblock.app/download/Hushblock-mac.zip; cp Hushblock-mac.zip fixed.zip
for v in fixed published; do mkdir -p /tmp/p/$v; ditto -x -k $v.zip /tmp/p/$v; say "$v: version $(defaults read /tmp/p/$v/Hushblock.app/Contents/Info CFBundleShortVersionString), $(shasum -a 256 $v.zip | cut -c1-12)"; done
pkill -x Hushblock; gone; cp "$D/data.json" /tmp/with-cards.json 2>/dev/null
N=$(sysctl -n hw.ncpu); for _ in $(seq $((N * 2))); do (while :; do :; done) & done; say "load: $((N * 2)) busy loops on $N processors"
for round in $(seq 24); do
  for v in fixed published; do
    [ $v = published ] && [ $((round % 2)) = 0 ] && continue
    [ -d $A ] && mv $A "/tmp/used/$round-$v.app"; ditto /tmp/p/$v/Hushblock.app $A
    mv "$D" "/tmp/used/data-$round-$v" 2>/dev/null; mkdir -p "$D"; kind=first
    if [ $((round % 3)) = 0 ] && [ -s /tmp/with-cards.json ]; then cp /tmp/with-cards.json "$D/data.json"; kind=cards; fi
    n="$v-$round-$kind"; open --stderr "out/starts/$n.err" $A; for _ in $(seq 60); do pgrep -x Hushblock >/dev/null && break; sleep 0.25; done
    sleep 9; still=$(pgrep -x Hushblock >/dev/null && echo yes || echo NO); [ $still = NO ] || [ $round = 1 ] && screencapture -x "out/starts/$n.png"
    pkill -x Hushblock; gone; say "$n: running after 9 s: $still, error text $(wc -c < out/starts/$n.err | tr -d ' ') bytes"
  done
done
kill $(jobs -p) 2>/dev/null
for v in fixed published; do say "RESULT $v: $(grep -c "^[0-9:]* $v-.*: yes" out/starts.txt) of $(grep -c "^[0-9:]* $v-[0-9]" out/starts.txt) starts stayed up"; done
find out/starts -size 0 -delete; for f in out/starts/*.err; do [ -f "$f" ] && { head -c 2500 "$f" > "$f.txt"; mv "$f" /tmp/used/; }; done
true
