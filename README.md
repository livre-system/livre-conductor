# Livre — App del Conductor

App de los choferes de **Viaja Livre**: reciben los viajes, los aceptan, siguen la ruta y
avisan cada paso. Funciona en el navegador y como APK de Android.

- Producción web: https://livre-conductor-production.up.railway.app
- Stack: HTML + JavaScript sin frameworks · Leaflet (mapa) · Nginx (Docker) · Railway
- APK Android: WebView en `android/` (última versión: v24, oficial y demo)
- Habla solo con Livre Cloud (`livre-cloud`)
- Desarrollado por Estudio HASH

## Cómo la usa el chofer

1. **Permisos** (la primera vez): ubicación "todo el tiempo", micrófono, notificaciones y batería sin restricciones.
2. **Ingresar** con usuario y contraseña.
3. Tocar **Disponible** para recibir viajes (también hay "No disponible" y "Fuera de servicio").
4. Cuando **suena un viaje**: ver origen, destino, servicio y precio → **Aceptar viaje**.
5. Seguir la ruta y tocar **Llegué, estoy afuera**.
6. Con el pasajero arriba, **Iniciar viaje**; al llegar, **Finalizar viaje**.
7. **Livi manos libres**: tocar el botón de Livi y hablarle (le da los datos del viaje, le manda mensajes al pasajero, etc.).

Hay un video tutorial vertical de 40 segundos con estos pasos.

## Archivos

| Archivo | Para qué |
|---|---|
| `index.html` | Pantalla única de la app |
| `js/app.js` | Login, viajes, estados, mapa, GPS, chat con el pasajero, Livi |
| `js/livre-sound.js` | Bocina y sonidos |
| `assets/audio/` | Bocinas: `livre-viaje.mp3` (Livre), auto, colectivo, camión |
| `css/` | Estilos |
| `sw.js` | Service worker (caché) |
| `android/` | Proyecto de la APK (WebView, GPS nativo, sonido nativo) |
| `tools/verify_release.py` | Verificación de la APK en GitHub Actions |
| `.github/workflows/` | `android-apk.yml` (build de la APK) y `verify.yml` |
| `tests/` | Tests de estados, permisos, turno y pantalla |

## Correr en local

```bash
python3 -m http.server 4174
```

Abrir http://localhost:4174 (con `?api=https://...` se cambia el servidor).

## Tests

```bash
node --test tests/*.test.js
```

## APK

- No generar una APK por cada cambio: la web se actualiza sola dentro de la APK.
- Tocar `android/`, `tools/verify_release.py` o el workflow dispara un build en GitHub Actions; evitarlo salvo que se pida una APK.
- Para una APK nueva: subir `versionCode` y `versionName` en `android/app/build.gradle`.

## Al cambiar archivos

Subir la versión de caché: el `?v=` en `index.html` y `CACHE_NAME` en `sw.js`.

## Publicar

Rama desde `main` → pull request → merge. Railway publica solo al mergear a `main`.

## Reglas del producto

- Pasajeros con el primer nombre solamente.
- Livi saluda "Hola {nombre}, ¿qué problema estás teniendo?" y responde corto.
- El chofer ve el mismo precio que el pasajero, sin descuentos.

## Diseño

El diseño vigente está en `css/livre-ui.css`, que se carga último. Los cambios visuales van ahí. El auto del mapa sale de `LivreScene.mapCar` (`assets/livre-scene.js`), con el color real del vehículo.
