# Starts the new and the published version many times and keeps what they print when they stop.
D="$HOME/Library/Application Support/Hushblock"; A=/Applications/Hushblock.app; mkdir -p out/starts
say() { echo "$(date +%T) $*" | tee -a out/starts.txt; }
gone() { for _ in $(seq 40); do pgrep -x Hushblock >/dev/null || return 0; sleep 0.25; done; return 1; }
curl -sL -o old.zip https://hushblock.app/download/Hushblock-mac.zip
for v in new old; do
  pkill -x Hushblock; gone; [ $v = new ] && Z=Hushblock-mac.zip || Z=old.zip
  mv $A "/tmp/before-$v.app" 2>/dev/null; ditto -x -k $Z /Applications
  say "== $v: version $(defaults read $A/Contents/Info CFBundleShortVersionString)"
  ok=0
  for i in $(seq 12); do
    open --stdout "out/starts/$v-$i.out" --stderr "out/starts/$v-$i.err" $A; r=$?
    up=no; for _ in $(seq 24); do pgrep -x Hushblock >/dev/null && { up=yes; break; }; sleep 0.25; done
    sleep 5; still=$(pgrep -x Hushblock >/dev/null && echo yes || echo no)
    [ $still = yes ] && ok=$((ok+1)) || { screencapture -x "out/starts/$v-$i.png"; }
    pkill -x Hushblock; t0=$(python3 -c 'import time;print(time.time())'); gone; w=$(python3 -c "import time;print(round(time.time()-$t0,2))")
    say "$v start $i: open exit $r, came up $up, running after 5 s $still, stopped in ${w}s, stderr $(wc -c < out/starts/$v-$i.err | tr -d ' ') bytes"
  done
  say "$v: $ok of 12 starts stayed up"
done
ls -la ~/Library/Logs/DiagnosticReports 2>/dev/null | tee -a out/starts.txt
cp ~/Library/Logs/DiagnosticReports/*ushblock* out/starts/ 2>/dev/null
find out/starts -size 0 -delete
true
