#!/bin/bash
# Does a card still lock on time when the live server is replaced while it's on?
#   qa/restart.sh <folder with the version to test>    needs WRANGLER, CLOUDFLARE_ACCOUNT_ID and .env
# Uses a two-minute window, or MINUTES. Deploy the usual way afterwards to put ten minutes back.
dir=$1; url=https://secondkey.pages.dev
put() {
  for try in 1 2 3 4 5; do
    out=$(cd "$dir" && node "$WRANGLER" deploy -c worker/wrangler.jsonc --var WINDOW_MINUTES:${MINUTES:-2} 2>&1)
    if id=$(grep -oE 'Version ID: [0-9a-f-]+' <<< "$out"); then echo "live $(date -u +%T) $id"; return; fi
    sleep 15
  done
  echo 'COULD NOT DEPLOY, so this run proves nothing'; exit 1
}
run() { node --disable-warning=ExperimentalWarning --env-file=.env qa/live.ts $url "$1" 2>&1 | grep -E 'on,|left on|book|itself|now:|Error'; }
put; sleep 5; run wait; began=$(date +%s)
sleep 20; echo "replacing the server while the card is on"; put
sleep 4; curl -s -o /dev/null $url/   # one visitor, somewhere else on the site
while [ $(( $(date +%s) - began )) -lt $(( ${MINUTES:-2} * 60 + 45 )) ]; do sleep 3; done
curl -s "$url/healthz?wakes" > "${DIARY:-/dev/null}"
run check
