#!/bin/sh
# Volumio runs this with sh (dash) as root: POSIX sh only, no pipefail.
set -eu
cp /data/plugins/{{type}}/{{id}}/service/plugin.service /etc/systemd/system/{{id}}.service
systemctl daemon-reload
echo "plugininstallend"
