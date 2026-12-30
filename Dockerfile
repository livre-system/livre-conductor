FROM nginx:alpine
COPY nginx.conf /etc/nginx/nginx.conf
COPY docker/40-livre-demo.sh /docker-entrypoint.d/40-livre-demo.sh
RUN chmod +x /docker-entrypoint.d/40-livre-demo.sh
COPY index.html /usr/share/nginx/html/index.html
COPY manifest.webmanifest /usr/share/nginx/html/manifest.webmanifest
COPY sw.js /usr/share/nginx/html/sw.js
COPY css /usr/share/nginx/html/css
COPY js /usr/share/nginx/html/js
COPY assets /usr/share/nginx/html/assets
EXPOSE 80
