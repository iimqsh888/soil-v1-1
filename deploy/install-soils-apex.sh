#!/usr/bin/env bash
set -euo pipefail

host=soils.cc
origin=192.255.248.41
previous_site=3shape.cc
revision=62c5e456bc767f0fba9123af10c6c4759034f874
repo=https://github.com/iimqsh888/soil-v1-1.git
base=/var/www/soils
webroot="$base/apex"
acme="$base/acme"
managed='# Managed SOILS apex site'
conf="/etc/nginx/sites-available/$host.conf"
enabled="/etc/nginx/sites-enabled/$host.conf"
certificate="/etc/letsencrypt/live/$host"

if [[ $(id -u) != 0 ]]; then
  echo 'Run from the server root terminal.' >&2
  exit 1
fi

for dependency in nginx git curl certbot python3; do
  command -v "$dependency" >/dev/null || { echo "Missing program: $dependency" >&2; exit 1; }
done

python3 - "$host" "$origin" <<'PY'
import json, sys, urllib.parse, urllib.request
host, origin = sys.argv[1:]
def records(kind, number):
    url = 'https://dns.google/resolve?' + urllib.parse.urlencode({'name': host, 'type': kind})
    with urllib.request.urlopen(url, timeout=12) as response:
        result = json.load(response)
    if result['Status'] != 0:
        raise SystemExit(f'{host} DNS is not ready: {kind} lookup status {result["Status"]}')
    return {record['data'] for record in result.get('Answer', []) if record['type'] == number}
ipv4 = records('A', 1)
ipv6 = records('AAAA', 28)
if ipv4 != {origin} or ipv6:
    raise SystemExit(f'Configure {host} with only A {origin} and no AAAA, then retry. Current A={sorted(ipv4)} AAAA={sorted(ipv6)}')
PY

home_status=$(curl -sS --max-time 10 --resolve "$previous_site:443:127.0.0.1" -o /dev/null -w '%{http_code}' "https://$previous_site/")
[[ $home_status == 2* || $home_status == 3* ]] || { echo "Existing homepage returned $home_status" >&2; exit 1; }

nginx_config=$(nginx -T 2>/dev/null)
if ! grep -Eq '^[[:space:]]*include[[:space:]]+/etc/nginx/sites-enabled/\*;' <<< "$nginx_config"; then
  echo 'This script expects /etc/nginx/sites-enabled/* to be included.' >&2
  exit 1
fi
if [[ -e $conf ]] && ! grep -Fxq "$managed" "$conf"; then
  echo "Existing unmanaged configuration: $conf" >&2
  exit 1
fi
if [[ -e $enabled || -L $enabled ]]; then
  [[ $(readlink -f "$enabled") == "$conf" && -f $conf ]] || { echo "Existing unmanaged entry: $enabled" >&2; exit 1; }
elif grep -Eq '^[[:space:]]*server_name[[:space:]]+([^;]*[[:space:]])?soils\.cc([[:space:];]|$)' <<< "$nginx_config"; then
  echo "An active Nginx server already owns $host." >&2
  exit 1
fi

install -d -m 755 "$base" "$acme" "$base/apex-releases"
work=$(mktemp -d)
trap 'rm -rf -- "$work"' EXIT
git -C "$work" init -q
git -C "$work" fetch -q --depth=1 "$repo" "$revision"
git -C "$work" checkout -q --detach FETCH_HEAD
[[ $(git -C "$work" rev-parse HEAD) == "$revision" ]]

release="$base/apex-releases/$revision"
if [[ ! -d $release ]]; then
  stage=$(mktemp -d "$base/apex-releases/.stage.XXXXXX")
  cp -a "$work/site/dist/." "$stage/"
  chmod 755 "$stage"
  chmod -R a+rX "$stage"
  mv -T -- "$stage" "$release"
fi
test -f "$release/index.html"
if [[ -e $webroot && ! -L $webroot ]]; then
  echo "$webroot is in use and is not a symlink." >&2
  exit 1
fi
switch_dir=$(mktemp -d "$base/.apex-switch.XXXXXX")
ln -s "$release" "$switch_dir/root"
mv -Tf -- "$switch_dir/root" "$webroot"
rmdir "$switch_dir"

apply() {
  local new=$1 had_conf=false had_link=false
  if [[ -f $conf ]]; then
    cp -- "$conf" "$work/nginx.previous"
    had_conf=true
  fi
  [[ -L $enabled ]] && had_link=true
  install -m 644 "$new" "$conf"
  if ! $had_link; then ln -s "$conf" "$enabled"; fi
  if ! nginx -t || ! systemctl reload nginx; then
    if $had_conf; then cp -- "$work/nginx.previous" "$conf"; else rm -f -- "$conf"; fi
    if ! $had_link; then rm -f -- "$enabled"; fi
    nginx -t && systemctl reload nginx
    return 1
  fi
}

cat > "$work/http.conf" <<'EOF'
# Managed SOILS apex site
server {
    listen 80;
    server_name soils.cc;
    location ^~ /.well-known/acme-challenge/ {
        root /var/www/soils/acme;
        try_files $uri =404;
    }
    location / {
        return 404;
    }
}
EOF

if [[ ! -s $certificate/fullchain.pem || ! -s $certificate/privkey.pem ]]; then
  apply "$work/http.conf"
  certbot certonly --webroot -w "$acme" --cert-name "$host" -d "$host" --non-interactive --keep-until-expiring --deploy-hook "systemctl reload nginx"
fi

cat > "$work/https.conf" <<'EOF'
# Managed SOILS apex site
server {
    listen 80;
    server_name soils.cc;
    location ^~ /.well-known/acme-challenge/ {
        root /var/www/soils/acme;
        try_files $uri =404;
    }
    location / {
        return 308 https://soils.cc$request_uri;
    }
}
server {
    listen 443 ssl;
    server_name soils.cc;
    ssl_certificate /etc/letsencrypt/live/soils.cc/fullchain.pem;
    ssl_certificate_key /etc/letsencrypt/live/soils.cc/privkey.pem;
    root /var/www/soils/apex;
    index index.html;
    autoindex off;
    location / {
        try_files $uri $uri/ =404;
    }
}
EOF
apply "$work/https.conf"

ready=false
for attempt in {1..10}; do
  if curl -fsS --max-time 5 --resolve "$host:443:127.0.0.1" "https://$host/" -o /dev/null 2>"$work/https-check.err"; then
    ready=true
    break
  fi
  sleep 1
done
if ! $ready; then
  cat "$work/https-check.err" >&2
  echo "Nginx was reloaded, but $host did not pass HTTPS verification." >&2
  exit 1
fi

for route in / /deployment.json /abi/SoilAge.json /skill.md; do
  curl -fsS --max-time 12 --resolve "$host:443:127.0.0.1" "https://$host$route" -o /dev/null
done
after=$(curl -sS --max-time 10 --resolve "$previous_site:443:127.0.0.1" -o /dev/null -w '%{http_code}' "https://$previous_site/")
[[ $after == "$home_status" ]] || { echo "$previous_site changed HTTP status: $home_status -> $after" >&2; exit 1; }
echo "PASS https://$host/ | https://$previous_site/ HTTP $after"
