#!/bin/bash
set -euo pipefail
cd "$(dirname "$0")/.."

version=0.5.0
sha256=4d42a48815c44624a5387fd9445685121d4d00202331253c840499d1439fd34c
archive="davros-preview-v${version}-linux-amd64.tar.gz"
url="https://github.com/mnutt/davros-preview/releases/download/v${version}/${archive}"

if [[ "$(uname -s)" != Linux || "$(uname -m)" != x86_64 ]]; then
  echo 'Document previews require Linux amd64; build inside the Sandstorm VM.' >&2
  exit 1
fi
mkdir -p tmp output
stage="$(mktemp -d output/.native-preview-XXXXXX)"
trap 'rm -rf "$stage"' EXIT
verify() {
  printf '%s  %s\n' "$sha256" "$1" | sha256sum --check --status
}
if [[ ! -f "tmp/$archive" ]] || ! verify "tmp/$archive"; then
  curl --fail --location --retry 3 --connect-timeout 30 --max-time 300 \
    --output "$stage/$archive" "$url"
  verify "$stage/$archive"
  mv "$stage/$archive" "tmp/$archive"
fi
# Extract only after verification; keep the old installation until extraction succeeds.
tar --extract --gzip --file "tmp/$archive" --directory "$stage" --no-same-owner
for file in fonts.conf VERSION licenses/DEPENDENCIES.txt licenses/Liberation.txt; do
  test -s "$stage/native-preview/$file"
done
for binary in davros-office-preview davros-inspect-spk davros-inspect-zip; do
  test -s "$stage/native-preview/$binary"
  test -x "$stage/native-preview/$binary"
done
test "$(cat "$stage/native-preview/VERSION")" = "$version"
# Replace the complete bundle, removing obsolete executables.
rm -rf output/native-preview
mv "$stage/native-preview" output/native-preview
