#!/bin/sh
# Sólo para la suite de demostración: con LIVRE_DEMO_API la app habla con el servidor de la demo
# y muestra un cartel de datos ficticios. En producción la variable no existe y no cambia nada.
[ -n "$LIVRE_DEMO_API" ] || exit 0
root="${LIVRE_HTML_ROOT:-/usr/share/nginx/html}"
badge='<style>[data-firebase-provider],#emailLinkPassenger{display:none!important}</style><div style="position:fixed;z-index:99999;left:50%;top:2px;transform:translateX(-50%);padding:1px 10px;border-radius:99px;background:#f2b705;color:#111;font:700 11px/16px system-ui,sans-serif;pointer-events:none;white-space:nowrap">DEMO · datos ficticios</div></body>'
find "$root" -type f \( -name '*.js' -o -name '*.html' \) -exec sed -i \
  -e "s|https://livre-cloud-production.up.railway.app|$LIVRE_DEMO_API|g" \
  -e "s|5492915650870|5492910000099|g" -e "s|2915 65-0870|291 000-0099|g" \
  -e "s|</body>|$badge|" {} +
if find "$root" -type f \( -name '*.js' -o -name '*.html' \) -exec grep -l "livre-cloud-production" {} + | grep -q .; then
  echo "demo: quedó una dirección de producción" >&2; exit 1
fi
