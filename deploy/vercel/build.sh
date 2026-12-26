set -eu
npm install --prefix backend --ignore-scripts --omit=dev --no-audit
scratch=$(mktemp -d)
npm install --prefix "$scratch" node-linux-x64@22.16.0 --ignore-scripts --no-audit
gzip -c "$scratch/node_modules/node-linux-x64/bin/node" > backend/node.gz
tar czf backend/modules.tgz -C backend node_modules
mv backend/node_modules "$scratch/analyzers"
curl -fsSL --retry 2 https://github.com/pmd/pmd/releases/download/pmd_releases%2F7.17.0/pmd-dist-7.17.0-bin.zip -o /tmp/pmd.zip
echo "440f6855769c1a651cebd735133cba188df077881af31bd923766b869482bebd  /tmp/pmd.zip" | sha256sum -c -
unzip -q /tmp/pmd.zip 'pmd-bin-7.17.0/lib/*' -d backend
npm --prefix frontend run build
mv frontend/node_modules "$scratch/ui"
