#!/usr/bin/env bash
set -euo pipefail

revision=${1:-}
repo=https://github.com/iimqsh888/soil-v1-1.git
base=/var/www/soils
releases="$base/apex-releases"
webroot="$base/apex"

if [[ ! $revision =~ ^[0-9a-f]{40}$ ]]; then
  echo 'Usage: bash update-soils-site.sh <full GitHub commit SHA>' >&2
  exit 1
fi
if [[ $(id -u) != 0 || ! -L $webroot ]]; then
  echo 'Run from the server root terminal after the first soils.cc deployment.' >&2
  exit 1
fi
previous=$(readlink -f "$webroot")
if [[ $previous != "$releases/"* || ! -f $previous/index.html ]]; then
  echo 'The active SOILS document root does not match the managed deployment.' >&2
  exit 1
fi

work=$(mktemp -d)
stage=
cleanup() {
  if [[ -n $stage && -d $stage ]]; then rm -rf -- "$stage"; fi
  rm -rf -- "$work"
}
trap cleanup EXIT
git -C "$work" init -q
git -C "$work" fetch -q --depth=1 "$repo" "$revision"
git -C "$work" checkout -q --detach FETCH_HEAD
[[ $(git -C "$work" rev-parse HEAD) == "$revision" ]]

release="$releases/$revision"
if [[ ! -d $release ]]; then
  stage=$(mktemp -d "$releases/.stage.XXXXXX")
  cp -a "$work/site/dist/." "$stage/"
  chmod 755 "$stage"
  chmod -R a+rX "$stage"
  mv -T -- "$stage" "$release"
fi
for file in index.html en.html skill.html skill-en.html copy.js language.js deployment.json abi/SoilAge.json; do
  test -s "$release/$file"
done

get() {
  local host=$1 route=$2
  curl -fsS --max-time 12 --resolve "$host:443:127.0.0.1" "https://$host$route"
}
switch_release() {
  local dir
  dir=$(mktemp -d "$base/.apex-switch.XXXXXX")
  ln -s "$1" "$dir/root"
  mv -Tf -- "$dir/root" "$webroot"
  rmdir "$dir"
}

check_file() {
  local route=$1 expected=$2
  if ! get soils.cc "$route" > "$work/response"; then
    echo "Live check failed: could not fetch soils.cc$route" >&2
    return 1
  fi
  if ! cmp -s "$release/$expected" "$work/response"; then
    echo "Live check failed: soils.cc$route does not match release file $expected" >&2
    return 1
  fi
}

check_other_site() {
  if ! get 3shape.cc / > "$work/current-home" ||
     ! cmp -s "$work/previous-home" "$work/current-home"; then
    echo 'Live check failed: 3shape.cc homepage could not be verified.' >&2
    return 1
  fi
}

get 3shape.cc / > "$work/previous-home"
switch_release "$release"
if ! {
  check_file / index.html &&
  check_file /en.html en.html &&
  check_file /skill.html skill.html &&
  check_file /skill-en.html skill-en.html &&
  check_file /deployment.json deployment.json &&
  check_file /abi/SoilAge.json abi/SoilAge.json &&
  check_other_site
}; then
  switch_release "$previous"
  echo 'Live checks failed. The previous SOILS release was restored.' >&2
  exit 1
fi
echo 'PASS https://soils.cc/ and https://soils.cc/en.html'
