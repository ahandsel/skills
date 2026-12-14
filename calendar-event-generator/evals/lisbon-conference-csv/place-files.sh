#!/usr/bin/env bash
# place-files.sh notes
# General notes:
# * Purpose: Scaffold script for one calendar-event-generator eval case.
# * The eval runner calls it (case.yaml sets context.scaffold_script) in the empty working folder of a run.
# * It copies the case's files/ folder into the current folder, so the prompt can name the input files.
# * It is POSIX shell, so it runs under bash, zsh, or sh.
# Usage:
#   bash <skill-dir>/evals/<case>/place-files.sh
#   bash <skill-dir>/evals/<case>/place-files.sh --help
# Output:
# * The case's input files in the current folder, and a ✅ line on success.
# Version history:
# * v1.1 - 2026-12-14 - Add notes, --help, and a status line.
# * v1.0 - 2026-11-26 - Initial release.
set -eu

case "${1:-}" in
  -h | --help)
    echo "Usage: bash <skill-dir>/evals/<case>/place-files.sh"
    echo "Copies the case's files/ folder into the current folder for one eval run."
    exit 0
    ;;
esac

cp -R "$(dirname "$0")/files/." .
echo "✅ Placed the eval input files in $(pwd)"
