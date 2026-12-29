# Starts the new Mac app on a clean Mac and uses it the way a person would.
mkdir -p out; D="$HOME/Library/Application Support/Hushblock"; A=/Applications/Hushblock.app
say() { echo "$(date +%T) $*" | tee -a out/steps.txt; }
shot() { screencapture -x "out/$1.png"; }
keys() { osascript -e "tell application \"System Events\" to keystroke \"$1\"" 2>>out/osascript.txt; }
enter() { osascript -e 'tell application "System Events" to key code 36' 2>>out/osascript.txt; }
front() { osascript -e 'tell application "System Events" to get name of first process whose frontmost is true' 2>>out/osascript.txt; }
click() { cliclick -w 150 "m:$1,$2" "c:$1,$2" >>out/cliclick.txt 2>&1; }  # a real mouse click
runs() { pgrep -x "$1" >/dev/null && echo yes || echo no; }
brew install -q cliclick >out/brew.txt 2>&1; say "cliclick: $(command -v cliclick)"
say "macOS $(sw_vers -productVersion) $(uname -m)"
ditto -x -k Hushblock-mac.zip /Applications
codesign --verify --deep --strict --verbose=4 $A > out/codesign.txt 2>&1; say "codesign --verify exit code: $?"
codesign -dvv $A >> out/codesign.txt 2>&1
say "version in Finder: $(defaults read $A/Contents/Info CFBundleShortVersionString)"
open --stderr out/first.err $A; sleep 12; for _ in $(seq 60); do [ -s "$D/data.json" ] && break; sleep 1; done; say "app runs after the first start: $(runs Hushblock)"; shot 1-first-run
pkill -x Hushblock; for _ in $(seq 40); do pgrep -x Hushblock >/dev/null || break; sleep 0.25; done; sleep 1; ls "$D" | tee -a out/steps.txt
python3 - "$D/data.json" <<'P'
import json, sys
p = sys.argv[1]; d = json.load(open(p)); s = d['settings']
s['onboarded'] = True; s['mode'] = 'always'; s['apps'] = [{'id': 'c1', 'name': 'Calculator', 'match': ['calculator'], 'added': 1}]
s['schedules'] = [{'id': 'b1', 'name': open('book.txt', encoding='utf-8').read(), 'days': [1], 'start': '00:00', 'end': '00:01', 'on': False}]
json.dump(d, open(p, 'w'), ensure_ascii=False)
P
open --stderr out/second.err $A; sleep 9; shot 2-home; say "app runs with cards: $(runs Hushblock)"
open -a Calculator; sleep 6; say "blocked Calculator still open: $(runs Calculator)"; say "in front after the block: $(front)"; shot 3-blocked
# a person would click the answer field
W=$(osascript -e 'tell application "System Events" to tell process "Hushblock" to get {position, size} of window 1' 2>>out/osascript.txt); say "window: $W"
read -r CX CY <<< "$(echo "$W" | tr -d ' ' | awk -F, 'NF==4{printf "%d %d", $1+$3/2, $2+$4/2+34}')"; say "click at: $CX $CY"
click "$CX" "$CY"; sleep 1.5; say "in front after a click on the field: $(front)"; shot 3-clicked
for i in 1 2 3; do keys yes; sleep 1; enter; sleep 1; [ $i = 1 ] && shot 4-right; enter; sleep 1.5; done
shot 5-earned; enter; sleep 2; shot 6-break
say "in front after the break started: $(front)"; open -a Calculator; sleep 6; say "Calculator open during the break: $(runs Calculator)"; shot 7-calculator
python3 - "$D/data.json" <<'P' | tee -a out/steps.txt
import json, sys, time
d = json.load(open(sys.argv[1])); pre = 'hushblock:cards:1:'
for x in d['settings']['schedules']:
    if x['name'].startswith(pre):
        b = json.loads(x['name'][len(pre):]); cards = b['d'][0][10]
        print('cards saved by the app: revision', b['r'], '| answered', sum(len(c) > 5 for c in cards), 'of', len(cards), '| today', b['y'])
print('break ends in', round((d['runtime']['pauseUntil'] / 1000 - time.time()) / 60, 1), 'min')
P
tail -40 "$D/hushblock.log" > out/log.txt; cat out/steps.txt
