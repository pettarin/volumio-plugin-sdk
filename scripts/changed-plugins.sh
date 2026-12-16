#!/usr/bin/env bash
# Lists, as a JSON array, the plugin folders of a repository that holds one plugin per top-level
# folder (volumio-plugins-sources-bookworm): the folders that have a package.json or a volumio-plugin.json and
# that changed between two commits, or every one with "all". Between two commits it fails when a changed
# plugin folder is not named after the plugin id, or commits node_modules. Run it from the repository root, with
# the history of both commits fetched. Usage: scripts/changed-plugins.sh <base> <head> | scripts/changed-plugins.sh all
set -euo pipefail

if [ "${1:-}" = all ] && [ $# -eq 1 ]; then
  folders=$(git ls-tree -d --name-only HEAD)
elif [ $# -eq 2 ]; then
  # --no-renames: a file moved out of a plugin lists the folder it left too. Changes at the root
  # (README, .github) have no slash: -s drops them.
  folders=$(git diff --name-only --no-renames "$1...$2" | cut -d/ -f1 -s | sort -u)
else
  echo "Usage: $0 <base> <head> | $0 all" >&2
  exit 2
fi

# A folder the change deleted has no manifest any more: nothing to build.
plugins=$(while IFS= read -r folder; do
  if [ -n "$folder" ] && { [ -f "$folder/package.json" ] || [ -f "$folder/volumio-plugin.json" ]; }; then printf '%s\n' "$folder"; fi
done <<< "$folders")

if [ $# -eq 2 ]; then
  failed=0
  while IFS= read -r folder; do
    [ -n "$folder" ] || continue
    if [ -f "$folder/volumio-plugin.json" ]; then
      id=$(jq -r '.id // empty' "$folder/volumio-plugin.json" 2>/dev/null || true)
    else
      id=$(jq -r '.name // empty' "$folder/package.json" 2>/dev/null || true)
    fi
    if [ -z "$id" ]; then
      echo "$folder: the plugin id cannot be read" >&2
      failed=1
    elif [ "$id" != "$folder" ]; then
      echo "$folder: name the folder $id, the plugin id" >&2
      failed=1
    fi
    if [ -n "$(git ls-tree -r --name-only "$2" -- "$folder/node_modules/")" ]; then
      echo "$folder: node_modules is committed. Remove it with git rm -r --cached $folder/node_modules: the CI installs the dependencies" >&2
      failed=1
    fi
  done <<< "$plugins"
  [ "$failed" -eq 0 ] || exit 1
fi

printf '%s\n' "$plugins" | jq -Rnc '[inputs | select(length > 0)]'
