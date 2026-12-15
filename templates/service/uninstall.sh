#!/bin/sh
# Volumio runs this with sh (dash) as root: POSIX sh only, no pipefail.
set -eu
rm -f /etc/systemd/system/{{id}}.service
systemctl daemon-reload
echo "pluginuninstallend"
