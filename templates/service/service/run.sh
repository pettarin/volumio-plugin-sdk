#!/bin/sh
set -eu
printf '%s\n' "{{id}}: $(cat "$1")"
exec sleep infinity
