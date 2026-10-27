#!/bin/sh
# Stops the always-on control panel and removes everything install-local.sh added.
set -eu
LABEL=com.wabii.control-panel
launchctl bootout "gui/$(id -u)/$LABEL" 2>/dev/null || true
rm -f "$HOME/Library/LaunchAgents/$LABEL.plist"
rm -rf "$HOME/Library/Application Support/Wabii Control Panel"
rm -f "$HOME/Library/Logs/Wabii Control Panel.log"
echo "Control panel removed. (Your Supabase data is untouched.)"
