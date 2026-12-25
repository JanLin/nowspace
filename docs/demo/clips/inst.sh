#!/bin/bash
# inst.sh N...  one isolated demo app per number on port 814N: own code copy, own config, own vault
H=$(cd "$(dirname "$0")" && pwd); W=$(cd "$H/../../.." && pwd)
for n in "$@"; do d=$H/i$n; rm -rf $d; mkdir -p $d/vault $d/frontend; cp -R $H/seed/. $d/vault/; cp -R $W/backend $d/backend; ln -s $W/frontend/dist $d/frontend/dist
sed -e "s|~/nowspace-staging-vault|$d/vault|g" -e "s|8100|814$n|g" -e "s|./memory/agent|$d/agent|" $W/config.staging.yaml.example > $d/config.yaml
date +%s > $d/epoch; (cd $d; exec env -u NOWSPACE_ADDONS python3 $H/run.py 814$n > app.log 2>&1) & echo $! > $d/pid; done
