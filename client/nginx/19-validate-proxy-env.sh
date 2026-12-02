#!/bin/sh
set -eu

fail() {
  printf '%s\n' "$1" >&2
  exit 1
}

case "${PORT:-}" in
  ''|0*|*[!0-9]*) fail 'PORT must be an integer from 1 to 65535' ;;
esac
[ "${#PORT}" -le 5 ] && [ "$PORT" -le 65535 ] || fail 'PORT must be an integer from 1 to 65535'

# An origin only. Keep paths, user info and configuration syntax out of the template.
printf '%s\n' "${API_UPSTREAM:-}" | LC_ALL=C awk '
  NR == 1 && /^http:\/\/([[:alnum:]]([[:alnum:].-]*[[:alnum:]])?|\[[[:xdigit:]:.]+\])(:[0-9]{1,5})?$/ {
    valid = 1
    if (match($0, /:[0-9]+$/)) {
      port = substr($0, RSTART + 1) + 0
      if (port < 1 || port > 65535) invalid = 1
    }
    next
  }
  { invalid = 1 }
  END { exit !(valid && !invalid) }
' ||
  fail 'API_UPSTREAM must be an HTTP origin, such as http://api:4000'

case "${TRUST_RAILWAY_PROXY:-}" in
  true|false) ;;
  *) fail 'TRUST_RAILWAY_PROXY must be true or false' ;;
esac
