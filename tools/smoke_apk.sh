#!/usr/bin/env bash
# Abre las dos APK en el emulador, saca capturas y falla si alguna se cierra.
set -euo pipefail
mkdir -p capturas
shot() { adb exec-out screencap -p > "capturas/$1.png"; }
adb install -r dist/livre-conductor-v24.apk
adb install -r dist/livre-demo-v24.apk
adb shell pm list packages | grep com.livre.conductor
adb logcat -c
for app in com.livre.conductor com.livre.conductor.demo; do
  for permission in ACCESS_FINE_LOCATION ACCESS_COARSE_LOCATION ACCESS_BACKGROUND_LOCATION POST_NOTIFICATIONS RECORD_AUDIO; do
    adb shell pm grant "$app" "android.permission.$permission"
  done
  adb shell am start -W -n "$app/com.livre.conductor.MainActivity"
  sleep 2; shot "$app-1-inicio"
  sleep 20; shot "$app-2-abierta"
  adb shell pidof "$app"
  adb shell am force-stop "$app"
done
adb shell cmd connectivity airplane-mode enable
sleep 4
adb shell pm clear com.livre.conductor.demo
adb shell pm grant com.livre.conductor.demo android.permission.POST_NOTIFICATIONS
adb shell am start -W -n com.livre.conductor.demo/com.livre.conductor.MainActivity
sleep 8; shot demo-3-sin-internet
adb shell cmd connectivity airplane-mode disable
sleep 30; shot demo-4-vuelve-internet
adb shell pidof com.livre.conductor.demo
# Pantalla de inicio con los dos íconos
adb shell input keyevent HOME; sleep 1
adb shell input swipe 540 1900 540 500 300; sleep 3; shot iconos
adb logcat -d > capturas/logcat.txt
if grep -E "FATAL EXCEPTION|ANR in com.livre" capturas/logcat.txt; then exit 1; fi
