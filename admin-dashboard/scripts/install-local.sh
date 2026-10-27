#!/bin/sh
# Runs the control panel on this Mac at http://localhost:4300, always on.
#
# Builds the panel, copies it to ~/Library/Application Support (so the
# background server never needs access to Documents), and registers a macOS
# login agent that serves it with the built-in Python. The server only listens
# on this computer (127.0.0.1); nothing on the network can reach it.
#
# Re-run after changing the panel's code to publish the new version.
set -eu

PORT=4300
LABEL=com.wabii.control-panel
DEST="$HOME/Library/Application Support/Wabii Control Panel"
PLIST="$HOME/Library/LaunchAgents/$LABEL.plist"
LOG="$HOME/Library/Logs/Wabii Control Panel.log"
PY=/usr/bin/python3

cd "$(dirname "$0")/.."

echo "Building the panel…"
npm run build >/dev/null

# Swap in the new build in one step, so the server never sees a half-copied folder.
mkdir -p "$DEST"
rm -rf "$DEST/site.new"
cp -R dist "$DEST/site.new"
rm -rf "$DEST/site.old"
[ -d "$DEST/site" ] && mv "$DEST/site" "$DEST/site.old"
mv "$DEST/site.new" "$DEST/site"
rm -rf "$DEST/site.old"

mkdir -p "$HOME/Library/LaunchAgents" "$HOME/Library/Logs"
cat > "$PLIST" <<PLIST
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key><string>$LABEL</string>
  <key>ProgramArguments</key>
  <array>
    <string>$PY</string>
    <string>-m</string>
    <string>http.server</string>
    <string>$PORT</string>
    <string>--bind</string>
    <string>127.0.0.1</string>
    <string>--directory</string>
    <string>$DEST/site</string>
  </array>
  <key>RunAtLoad</key><true/>
  <key>KeepAlive</key><true/>
  <key>ThrottleInterval</key><integer>10</integer>
  <key>StandardOutPath</key><string>$LOG</string>
  <key>StandardErrorPath</key><string>$LOG</string>
</dict>
</plist>
PLIST

# Restart cleanly if it was already installed.
launchctl bootout "gui/$(id -u)/$LABEL" 2>/dev/null || true
launchctl bootstrap "gui/$(id -u)" "$PLIST"

# Wait up to 10 seconds for it to answer.
i=0
until curl -s -o /dev/null "http://127.0.0.1:$PORT/"; do
  i=$((i + 1))
  if [ "$i" -ge 20 ]; then
    echo "The panel didn't start. Last log lines:"; tail -5 "$LOG" 2>/dev/null || true
    exit 1
  fi
  sleep 0.5
done

echo "Control panel is running at http://localhost:$PORT"
echo "It starts by itself when you log in. To remove it: npm run local:uninstall"
