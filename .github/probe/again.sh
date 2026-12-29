bad=0
[ "$SCRIPT" = save ] && node .github/probe/cannot.mjs "$LOAD"
if [ "$LOAD" = old-app ]; then mv apps/web/dist dist-new; mv dist-old apps/web/dist; fi
[ "$SCRIPT" = leave ] && node .github/probe/leave.mjs && for i in $(seq ${LOAD:-0}); do node --input-type=module -e "for (;;) if (Date.now() % 1000 < 5) await new Promise((r) => setTimeout(r, 5))" & done
[ "$SCRIPT" = keys ] && sed -i 's|import { chromium } from "playwright-core"|import playwright from "playwright-core"|; s|await chromium.launch(.*|await playwright[process.env.BROWSER].launch()|; s|newContext({ viewport: { width: 1280|newContext({ serviceWorkers: process.env.BROWSER === "webkit" ? "block" : "allow", viewport: { width: 1280|' scripts/e2e-keys.mjs && grep -n "launch()" scripts/e2e-keys.mjs
export FERMATE_VAULT=.run/demo-vault FERMATE_WEB_DIR=apps/web/dist PORT=4747
for i in $(seq $TIMES); do
  code=0
  if [ "$SCRIPT" = save ]; then timeout 240 node scripts/e2e-save.mjs ${SERVER:-TypeScript} > out.txt 2>&1 || code=$?
  else
    pnpm demo --reset --from demo-vault > /dev/null
    node packages/cli/dist/fermate.js serve > server.txt 2>&1 & server=$!
    curl -sSf --retry 60 --retry-delay 1 --retry-connrefused http://127.0.0.1:4747/api/health > /dev/null
    if [ "$SCRIPT" = keys ]; then file=scripts/e2e-keys.mjs; else file=scripts/e2e.mjs; fi
    timeout 900 node $file .run/demo-vault > out.txt 2>&1 || code=$?
    kill $server; wait $server || true
  fi
  echo "RUN $SCRIPT $BROWSER $i exit $code, $(grep -c '^ok' out.txt) checks"
  grep "^DIAG" out.txt | cut -c1-900 | head -120
  [ $code = 0 ] || { bad=1; grep -vE "^(ok|DIAG)" out.txt | cut -c1-600 | head -30; }
done
exit $bad
