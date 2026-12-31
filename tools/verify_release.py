import pathlib
import re
import sys
import zipfile

ROOT = pathlib.Path(__file__).resolve().parents[1]


def text(path):
    return (ROOT / path).read_text(encoding="utf-8")


def main():
    build = text("android/app/build.gradle")
    manifest = text("android/app/src/main/AndroidManifest.xml")
    workflow = text(".github/workflows/android-apk.yml")
    service = text("android/app/src/main/java/com/livre/conductor/LocationService.java")
    notification_store = text("android/app/src/main/java/com/livre/conductor/TripNotificationStore.java")
    activity = text("android/app/src/main/java/com/livre/conductor/MainActivity.java")
    js = text("js/app.js")

    assert "applicationId 'com.livre.conductor'" in build
    assert "versionCode 15" in build and "versionName '2.5.0-v24'" in build
    assert "applicationIdSuffix '.demo'" in build
    oficial, demo = build.split("        demo {")
    assert 'https://livre-conductor-production.up.railway.app"' in oficial and 'livre-demo' not in oficial
    assert 'https://livre-demo-conductor-production.up.railway.app"' in demo and 'livre-conductor-production' not in demo
    assert 'railway.app' not in activity + service, "la dirección sale del flavor"
    assert 'TraceStore.add' in service and '/trace' in service
    assert "signingConfig signingConfigs.release" in build
    assert 'TRIP_SILENT_CHANNEL' in service and '/mobility/driver/operational-status' in service
    assert "silent_unavailable" in js
    assert 'android.permission.POST_NOTIFICATIONS' in manifest
    assert 'android.permission.RECORD_AUDIO' in manifest
    assert 'android.permission.ACCESS_BACKGROUND_LOCATION' in manifest
    assert 'android.permission.FOREGROUND_SERVICE_LOCATION' in manifest
    assert 'android:foregroundServiceType="location"' in manifest
    assert 'livre_viaje' in service and 'livre_trips_v5' in service
    assert 'playSound' in activity and 'livre_mensaje' in activity and 'playNativeSound' in js
    assert 'notified_trip_ids' in notification_store
    assert 'trip_id' in service and 'trip_id' in activity
    assert 'PermissionRequest.RESOURCE_AUDIO_CAPTURE' in activity
    assert 'BuildConfig.WEB_ORIGIN' in activity
    assert 'android.permission.RECORD_AUDIO' in manifest
    assert 'WebSettings.LOAD_DEFAULT' in activity
    assert not (ROOT / 'android/app/src/main/assets').exists()
    assert not (ROOT / 'android/app/src/main/assets/web').exists()
    assert 'setAppVisible' in activity and 'clearSession' in activity
    assert 'setVoiceActive' in activity and 'MODE_IN_COMMUNICATION' in activity
    assert '/auth/driver/refresh' in service and 'watchdogTick' in service
    assert 'android.permission.REQUEST_IGNORE_BATTERY_OPTIMIZATIONS' in manifest
    assert '/auth/driver/refresh' in js and 'setVoiceActive' in js
    assert 'ANDROID_KEYSTORE_BASE64' in workflow
    assert 'assembleOficialRelease' in workflow and 'assembleDemoRelease' in workflow and 'apksigner' in workflow
    assert 'sha256sum' in workflow
    assert 'const NATIVE_SHELL' in js
    assert 'window.AndroidGps.clearSession' in js
    assert 'window.AndroidGps.setAppVisible' in js
    raw = ROOT / 'android/app/src/main/res/raw/livre_viaje.mp3'
    assert raw.exists() and raw.stat().st_size > 1000

    if len(sys.argv) == 1:
        print("verified source; APK not checked")
        return
    apk = pathlib.Path(sys.argv[1]).resolve()
    assert apk.is_file() and apk.stat().st_size > 100_000
    print(f"verified source and APK exists: {apk}")


if __name__ == '__main__':
    main()
