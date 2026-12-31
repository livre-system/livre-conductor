package com.livre.conductor;

import android.Manifest;
import android.app.Activity;
import android.app.AlertDialog;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;
import android.content.IntentFilter;
import android.content.pm.PackageManager;
import android.graphics.Bitmap;
import android.location.LocationManager;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.provider.Settings;
import android.media.AudioAttributes;
import android.media.AudioDeviceInfo;
import android.media.AudioFocusRequest;
import android.media.AudioManager;
import android.media.MediaPlayer;
import android.os.PowerManager;

import android.webkit.GeolocationPermissions;
import android.webkit.JavascriptInterface;
import android.webkit.WebChromeClient;
import android.webkit.PermissionRequest;
import android.webkit.RenderProcessGoneDetail;
import android.webkit.WebResourceRequest;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.view.View;
import org.json.JSONObject;

public class MainActivity extends Activity {
    public static final String ACTION_LOCATION_STATUS = "com.livre.conductor.LOCATION_STATUS";
    public static final String ACTION_SESSION_INVALIDATED = "com.livre.conductor.SESSION_INVALIDATED";
    private static final String TRIPS_NOTIFICATION_CHANNEL = "livre_trips_v5";
    private static final String WEB_ORIGIN = BuildConfig.WEB_ORIGIN;
    private static final String WEB_URL = WEB_ORIGIN + "/";
    private static final int LOCATION_REQUEST = 41;
    private static final int BACKGROUND_LOCATION_REQUEST = 42;
    private static final int NOTIFICATION_REQUEST = 43;
    private static final int AUDIO_REQUEST = 44;
    private WebView webView;
    private AppShell shell;
    private boolean loadFailed;
    private boolean pendingCentralChat;
    private boolean backgroundSettingsOpened;
    private boolean notificationWarningShown;
    private boolean permissionDialogShown;
    private boolean serviceOperational;
    private boolean notificationPermissionRequestInFlight;
    private PermissionRequest pendingAudioRequest;
    private String pendingToken;
    private String pendingTripId;
    private boolean batteryPromptShown;
    private boolean voiceAudioActive;
    private int savedAudioMode = AudioManager.MODE_NORMAL;
    private int savedCallVolume = -1;
    private int savedMusicVolume = -1;
    private AudioFocusRequest voiceFocusRequest;

    private enum PermissionState {
        SESSION_INVALID,
        PRECISE_LOCATION_MISSING,
        BACKGROUND_LOCATION_MISSING,
        NOTIFICATIONS_MISSING,
        GPS_DISABLED,
        READY
    }
    private PermissionGate.State lastPermissionState;
    private final BroadcastReceiver sessionReceiver = new BroadcastReceiver() {
        @Override public void onReceive(Context context, Intent intent) {
            if (LocationService.ACTION_TOKEN_REFRESHED.equals(intent.getAction())) {
                String newToken = intent.getStringExtra("token");
                if (newToken != null && !newToken.isEmpty()) pendingToken = newToken;
                if (webView != null && newToken != null) {
                    webView.evaluateJavascript("window.onNativeTokenRefreshed && window.onNativeTokenRefreshed(" + JSONObject.quote(newToken) + ")", null);
                }
                return;
            }
            if (ACTION_LOCATION_STATUS.equals(intent.getAction())) {
                if (webView != null) {
                    String status = JSONObject.quote(intent.getStringExtra("status"));
                    double latitude = intent.getDoubleExtra("latitude", Double.NaN);
                    double longitude = intent.getDoubleExtra("longitude", Double.NaN);
                    webView.evaluateJavascript("window.onNativeLocationStatus && window.onNativeLocationStatus(" + status + "," + latitude + "," + longitude + ")", null);
                }
                return;
            }
            clearSession();
            if (webView != null) webView.evaluateJavascript("window.onNativeSessionExpired && window.onNativeSessionExpired()", null);
        }
    };

    @Override public void onCreate(Bundle state) {
        super.onCreate(state);
        webView = new WebView(this);
        WebSettings settings = webView.getSettings();
        settings.setJavaScriptEnabled(true);
        settings.setDomStorageEnabled(true);
        settings.setGeolocationEnabled(true);
        settings.setDatabaseEnabled(true);
        settings.setMediaPlaybackRequiresUserGesture(false);
        // La web publicada es la única fuente. El servidor marca todo como no-store
        // salvo las librerías 3D versionadas: así se bajan una sola vez y no en cada apertura.
        settings.setCacheMode(WebSettings.LOAD_DEFAULT);
        settings.setTextZoom(100);
        settings.setAllowFileAccess(false);
        settings.setAllowContentAccess(false);
        webView.setOverScrollMode(View.OVER_SCROLL_NEVER);
        webView.setWebViewClient(new ResilientWebViewClient());
        webView.setWebChromeClient(new WebChromeClient() {
            /** Sin esto Android dibuja un botón de play gigante mientras carga un video. */
            @Override public Bitmap getDefaultVideoPoster() { return Bitmap.createBitmap(1, 1, Bitmap.Config.ARGB_8888); }

            @Override public void onGeolocationPermissionsShowPrompt(String origin, GeolocationPermissions.Callback callback) {
                boolean trustedOrigin = WEB_ORIGIN.equals(origin.replaceAll("/+$", ""));
                boolean preciseLocation = Build.VERSION.SDK_INT < 23
                        || checkSelfPermission(Manifest.permission.ACCESS_FINE_LOCATION) == PackageManager.PERMISSION_GRANTED;
                boolean locationEnabled = PermissionGate.locationProviderEnabled(MainActivity.this);
                callback.invoke(origin, trustedOrigin && preciseLocation && locationEnabled, false);
            }
            @Override public void onPermissionRequest(PermissionRequest request) {
                runOnUiThread(() -> {
                    String requestOrigin = request.getOrigin().toString().replaceAll("/+$", "");
                    boolean sameTrustedOrigin = WEB_ORIGIN.equals(requestOrigin);
                    boolean audioRequested = false;
                    for (String resource : request.getResources()) {
                        if (PermissionRequest.RESOURCE_AUDIO_CAPTURE.equals(resource)) {
                            audioRequested = true;
                            break;
                        }
                    }
                    if (!sameTrustedOrigin || !audioRequested) {
                        android.util.Log.e("LivreMicrophone", "Denied origin=" + requestOrigin + " audio=" + audioRequested);
                        request.deny();
                        return;
                    }
                    if (Build.VERSION.SDK_INT < 23 || checkSelfPermission(Manifest.permission.RECORD_AUDIO) == PackageManager.PERMISSION_GRANTED) {
                        request.grant(new String[]{PermissionRequest.RESOURCE_AUDIO_CAPTURE});
                    } else {
                        pendingAudioRequest = request;
                        requestPermissions(new String[]{Manifest.permission.RECORD_AUDIO}, AUDIO_REQUEST);
                    }
                });
            }
        });
        webView.addJavascriptInterface(new AndroidBridge(), "AndroidGps");
        shell = new AppShell(this, webView, this::reloadWeb);
        setContentView(shell);
        shell.applyTheme(this, SessionStore.isDarkTheme(this));
        IntentFilter sessionFilter = new IntentFilter(ACTION_SESSION_INVALIDATED);
        sessionFilter.addAction(ACTION_LOCATION_STATUS);
        sessionFilter.addAction(LocationService.ACTION_TOKEN_REFRESHED);
        if (Build.VERSION.SDK_INT >= 33) {
            registerReceiver(sessionReceiver, sessionFilter, Context.RECEIVER_NOT_EXPORTED);
        } else {
            registerReceiver(sessionReceiver, sessionFilter);
        }
        if (Build.VERSION.SDK_INT >= 33 && checkSelfPermission(Manifest.permission.POST_NOTIFICATIONS) != PackageManager.PERMISSION_GRANTED) {
            notificationPermissionRequestInFlight = true;
            requestPermissions(new String[]{Manifest.permission.POST_NOTIFICATIONS}, NOTIFICATION_REQUEST);
        }
        handleIntent(getIntent());
        webView.loadUrl(WEB_URL);
    }

    @Override protected void onNewIntent(Intent intent) {
        super.onNewIntent(intent);
        setIntent(intent);
        handleIntent(intent);
    }

    private void handleIntent(Intent intent) {
        if (intent == null) return;
        if (intent.getBooleanExtra("open_central_chat", false)) {
            intent.removeExtra("open_central_chat");
            pendingCentralChat = true;
            deliverCentralChat();
        }
        String tripId = intent.getStringExtra("trip_id");
        if (tripId != null && !tripId.isEmpty()) {
            pendingTripId = tripId;
            deliverPendingTrip();
        }
    }

    private void deliverPendingTrip() {
        if (webView == null || pendingTripId == null) return;
        final String trip = pendingTripId;
        webView.postDelayed(() -> webView.evaluateJavascript(
                "window.onNativeTripNotification && window.onNativeTripNotification(" + JSONObject.quote(trip) + ")",
                value -> { if ("true".equals(value)) pendingTripId = null; }), 350);
    }

    /** El aviso de la central abre directo su chat; si la web no terminó de cargar, se reintenta al cargar. */
    private void deliverCentralChat() {
        if (webView == null || !pendingCentralChat) return;
        webView.postDelayed(() -> webView.evaluateJavascript(
                "window.onNativeCentralNotification ? window.onNativeCentralNotification() : false",
                value -> { if ("true".equals(value)) pendingCentralChat = false; }), 350);
    }

    private void reloadWeb() {
        loadFailed = false;
        shell.showLoading();
        webView.loadUrl(WEB_URL);
    }

    private boolean areTripNotificationsEnabled() {
        NotificationManager manager = getSystemService(NotificationManager.class);
        if (manager == null) return false;
        if (Build.VERSION.SDK_INT >= 24 && !manager.areNotificationsEnabled()) return false;
        if (Build.VERSION.SDK_INT >= 26) {
            NotificationChannel channel = manager.getNotificationChannel(TRIPS_NOTIFICATION_CHANNEL);
            return channel == null || channel.getImportance() != NotificationManager.IMPORTANCE_NONE;
        }
        return true;
    }

    private void requestLocationAndStart() {
        PermissionGate.State state = PermissionGate.evaluate(this);
        if (state == PermissionGate.State.NEED_PRECISE_LOCATION) {
            requestPermissions(new String[]{Manifest.permission.ACCESS_FINE_LOCATION, Manifest.permission.ACCESS_COARSE_LOCATION}, LOCATION_REQUEST);
            return;
        }
        // Con ubicación precisa ya alcanza para mandar GPS: se arranca enseguida
        // y recién después se piden los permisos que faltan.
        startLocationService();
        if (state == PermissionGate.State.NEED_BACKGROUND_LOCATION) {
            requestBackgroundLocation();
            return;
        }
        if (state == PermissionGate.State.NEED_NOTIFICATIONS) {
            if (Build.VERSION.SDK_INT >= 33) {
                notificationPermissionRequestInFlight = true;
                requestPermissions(new String[]{Manifest.permission.POST_NOTIFICATIONS}, NOTIFICATION_REQUEST);
            } else {
                warnIfTripNotificationsDisabled();
            }
            return;
        }
        if (state == PermissionGate.State.LOCATION_DISABLED) {
            showLocationDisabledWarning();
            return;
        }
        askToIgnoreBatteryOptimizations();
    }

    /**
     * El ahorro de batería de Samsung, Xiaomi, Motorola, etc. frena la app con la
     * pantalla apagada y corta el GPS. Se pide una vez por apertura quitar esa restricción.
     */
    private void askToIgnoreBatteryOptimizations() {
        if (Build.VERSION.SDK_INT < 23 || batteryPromptShown) return;
        PowerManager power = (PowerManager) getSystemService(Context.POWER_SERVICE);
        if (power == null || power.isIgnoringBatteryOptimizations(getPackageName())) return;
        batteryPromptShown = true;
        new AlertDialog.Builder(this)
                .setTitle("Que el GPS no se corte")
                .setMessage("Para que tu ubicación se siga enviando con la pantalla apagada, permití que Livre funcione sin restricciones de batería.")
                .setPositiveButton("Permitir", (dialog, which) -> {
                    try {
                        startActivity(new Intent(Settings.ACTION_REQUEST_IGNORE_BATTERY_OPTIMIZATIONS, Uri.parse("package:" + getPackageName())));
                    } catch (RuntimeException error) {
                        try { startActivity(new Intent(Settings.ACTION_IGNORE_BATTERY_OPTIMIZATION_SETTINGS)); } catch (RuntimeException ignored) {}
                    }
                })
                .setNegativeButton("Ahora no", null)
                .show();
    }

    private void requestBackgroundLocation() {
        if (Build.VERSION.SDK_INT == 29) {
            requestPermissions(new String[]{Manifest.permission.ACCESS_BACKGROUND_LOCATION}, BACKGROUND_LOCATION_REQUEST);
            return;
        }
        if (!backgroundSettingsOpened) {
            backgroundSettingsOpened = true;
            new AlertDialog.Builder(this)
                    .setTitle("Ubicación siempre activa")
                    .setMessage("Para compartir tu ubicación aunque la app quede en segundo plano, abrí Permisos, elegí Ubicación y seleccioná ‘Permitir todo el tiempo’.")
                    .setPositiveButton("Abrir permisos", (dialog, which) -> {
                        Intent settings = new Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS, Uri.parse("package:" + getPackageName()));
                        startActivity(settings);
                    })
                    .setNegativeButton("Ahora no", null)
                    .show();
        }
    }

    private void startLocationService() {
        SessionStore.Session session = SessionStore.read(this);
        if (session == null || !PermissionGate.canTrack(this)) {
            stopService(new Intent(this, LocationService.class));
            publishPermissionState();
            return;
        }
        Intent intent = new Intent(this, LocationService.class);
        intent.putExtra("token", session.token);
        intent.putExtra("api", session.api);
        intent.putExtra("app_visible", true);
        if (Build.VERSION.SDK_INT >= 26) startForegroundService(intent); else startService(intent);
        serviceOperational = true;
        webView.postDelayed(this::warnIfTripNotificationsDisabled, 300);
    }

    private void setServiceAppVisible(boolean visible) {
        if (!SessionStore.isValid(this) || !PermissionGate.canTrack(this)) {
            stopService(new Intent(this, LocationService.class));
            publishPermissionState();
            return;
        }
        // Si ya está andando no se reinicia: solo se le avisa si la app está a la vista.
        if (LocationService.setVisibleIfRunning(visible)) return;
        Intent intent = new Intent(this, LocationService.class);
        intent.putExtra("app_visible", visible);
        if (Build.VERSION.SDK_INT >= 26) startForegroundService(intent); else startService(intent);
    }

    /*
     * Audio de Livi. La v18 forzaba el modo "normal" del teléfono: eso apagaba la
     * cancelación de eco, Livi se escuchaba a sí misma, se cortaba y entendía mal
     * al chofer. Ahora, mientras Livi está abierta, se usa el modo de llamada (con
     * cancelación de eco) pero por el parlante y con volumen alto; al cerrar Livi
     * se deja todo como estaba. Con auriculares o Bluetooth no se fuerza el parlante.
     */
    private void startVoiceAudio() {
        AudioManager audio = (AudioManager) getSystemService(Context.AUDIO_SERVICE);
        if (audio == null || voiceAudioActive) return;
        voiceAudioActive = true;
        savedAudioMode = audio.getMode();
        try {
            if (Build.VERSION.SDK_INT >= 26) {
                AudioAttributes attributes = new AudioAttributes.Builder()
                        .setUsage(AudioAttributes.USAGE_VOICE_COMMUNICATION)
                        .setContentType(AudioAttributes.CONTENT_TYPE_SPEECH)
                        .build();
                voiceFocusRequest = new AudioFocusRequest.Builder(AudioManager.AUDIOFOCUS_GAIN_TRANSIENT)
                        .setAudioAttributes(attributes)
                        .build();
                audio.requestAudioFocus(voiceFocusRequest);
            } else {
                audio.requestAudioFocus(null, AudioManager.STREAM_VOICE_CALL, AudioManager.AUDIOFOCUS_GAIN_TRANSIENT);
            }
            audio.setMode(AudioManager.MODE_IN_COMMUNICATION);
            if (!hasPersonalAudioDevice(audio)) routeToSpeaker(audio, true);
            savedCallVolume = raiseVolume(audio, AudioManager.STREAM_VOICE_CALL);
            savedMusicVolume = raiseVolume(audio, AudioManager.STREAM_MUSIC);
            setVolumeControlStream(AudioManager.STREAM_VOICE_CALL);
        } catch (RuntimeException error) {
            android.util.Log.w("LivreVoice", "No se pudo preparar el audio: " + error.getClass().getSimpleName());
        }
    }

    private void stopVoiceAudio() {
        AudioManager audio = (AudioManager) getSystemService(Context.AUDIO_SERVICE);
        if (audio == null || !voiceAudioActive) return;
        voiceAudioActive = false;
        try {
            routeToSpeaker(audio, false);
            if (savedCallVolume >= 0) audio.setStreamVolume(AudioManager.STREAM_VOICE_CALL, savedCallVolume, 0);
            if (savedMusicVolume >= 0) audio.setStreamVolume(AudioManager.STREAM_MUSIC, savedMusicVolume, 0);
            audio.setMode(savedAudioMode == AudioManager.MODE_IN_COMMUNICATION ? AudioManager.MODE_NORMAL : savedAudioMode);
            if (Build.VERSION.SDK_INT >= 26 && voiceFocusRequest != null) audio.abandonAudioFocusRequest(voiceFocusRequest);
            else audio.abandonAudioFocus(null);
        } catch (RuntimeException error) {
            android.util.Log.w("LivreVoice", "No se pudo restaurar el audio: " + error.getClass().getSimpleName());
        } finally {
            savedCallVolume = -1;
            savedMusicVolume = -1;
            voiceFocusRequest = null;
            setVolumeControlStream(AudioManager.USE_DEFAULT_STREAM_TYPE);
        }
    }

    /** Sube el volumen a ~80 % si está más bajo. Devuelve el valor anterior o -1. */
    private int raiseVolume(AudioManager audio, int stream) {
        int max = audio.getStreamMaxVolume(stream);
        int current = audio.getStreamVolume(stream);
        int target = Math.max(1, Math.round(max * 0.8f));
        if (current >= target) return -1;
        audio.setStreamVolume(stream, target, 0);
        return current;
    }

    private boolean hasPersonalAudioDevice(AudioManager audio) {
        if (Build.VERSION.SDK_INT < 23) return audio.isWiredHeadsetOn() || audio.isBluetoothA2dpOn();
        for (AudioDeviceInfo device : audio.getDevices(AudioManager.GET_DEVICES_OUTPUTS)) {
            int type = device.getType();
            if (type == AudioDeviceInfo.TYPE_WIRED_HEADSET || type == AudioDeviceInfo.TYPE_WIRED_HEADPHONES
                    || type == AudioDeviceInfo.TYPE_BLUETOOTH_SCO || type == AudioDeviceInfo.TYPE_BLUETOOTH_A2DP
                    || type == AudioDeviceInfo.TYPE_USB_HEADSET
                    || (Build.VERSION.SDK_INT >= 31 && type == AudioDeviceInfo.TYPE_BLE_HEADSET)) {
                return true;
            }
        }
        return false;
    }

    private void routeToSpeaker(AudioManager audio, boolean on) {
        if (Build.VERSION.SDK_INT >= 31) {
            if (!on) { audio.clearCommunicationDevice(); return; }
            for (AudioDeviceInfo device : audio.getAvailableCommunicationDevices()) {
                if (device.getType() == AudioDeviceInfo.TYPE_BUILTIN_SPEAKER) {
                    audio.setCommunicationDevice(device);
                    return;
                }
            }
        }
        audio.setSpeakerphoneOn(on);
    }

    @Override protected void onResume() {
        super.onResume();
        warnIfTripNotificationsDisabled();
        reviewPermissionState();
        deliverPendingTrip();
        deliverCentralChat();
        if (webView != null) {
            webView.evaluateJavascript("window.onNativeAppResume && window.onNativeAppResume()", null);
        }
    }

    @Override protected void onPause() {
        if (pendingToken != null) setServiceAppVisible(false);
        super.onPause();
    }

    @Override public void onRequestPermissionsResult(int request, String[] permissions, int[] results) {
        super.onRequestPermissionsResult(request, permissions, results);
        if (request == NOTIFICATION_REQUEST) notificationPermissionRequestInFlight = false;
        if (request == AUDIO_REQUEST && pendingAudioRequest != null) {
            if (results.length > 0 && results[0] == PackageManager.PERMISSION_GRANTED) {
                pendingAudioRequest.grant(new String[]{PermissionRequest.RESOURCE_AUDIO_CAPTURE});
            } else {
                pendingAudioRequest.deny();
            }
            pendingAudioRequest = null;
        }
        if (request == NOTIFICATION_REQUEST) warnIfTripNotificationsDisabled();
        if ((request == LOCATION_REQUEST || request == BACKGROUND_LOCATION_REQUEST || request == NOTIFICATION_REQUEST) && pendingToken != null) requestLocationAndStart();
        publishPermissionState();
    }

    @Override public void onBackPressed() {
        // Atrás no cierra la app: queda abierta detrás, como cualquier app de viajes.
        if (webView.canGoBack()) webView.goBack(); else moveTaskToBack(true);
    }

    private void clearSession() {
        pendingToken = null;
        pendingTripId = null;
        serviceOperational = false;
        stopService(new Intent(MainActivity.this, LocationService.class));
        SessionStore.clear(this);
    }

    private void warnIfTripNotificationsDisabled() {
        if (notificationPermissionRequestInFlight || notificationWarningShown || areTripNotificationsEnabled()) return;
        notificationWarningShown = true;
        new AlertDialog.Builder(this)
                .setTitle("Notificaciones desactivadas")
                .setMessage("Activá las notificaciones de Livre para recibir nuevos viajes mientras la app está en segundo plano.")
                .setPositiveButton("Abrir ajustes", (dialog, which) -> {
                    Intent settings = new Intent(Settings.ACTION_APP_NOTIFICATION_SETTINGS)
                            .putExtra(Settings.EXTRA_APP_PACKAGE, getPackageName());
                    startActivity(settings);
                })
                .setNegativeButton("Ahora no", null)
                .show();
    }

    private void reviewPermissionState() {
        PermissionGate.State state = PermissionGate.evaluate(this);
        boolean changed = state != lastPermissionState;
        lastPermissionState = state;
        publishPermissionState();
        if (!PermissionGate.canTrack(this)) {
            stopService(new Intent(this, LocationService.class));
            if (pendingToken != null && changed) showPermissionState(state);
            return;
        }
        if (state != PermissionGate.State.READY) {
            // Falta algo opcional (notificaciones, "todo el tiempo", GPS apagado):
            // se avisa, pero el envío de ubicación sigue andando.
            if (pendingToken != null && changed) showPermissionState(state);
        } else {
            backgroundSettingsOpened = false;
        }
        if (pendingToken != null) startLocationService();
    }

    private void publishPermissionState() {
        if (webView == null) return;
        String state = PermissionGate.evaluate(this).name();
        webView.evaluateJavascript(
                "window.onNativePermissionState && window.onNativePermissionState(" + JSONObject.quote(state) + ")",
                null);
    }

    private void showPermissionState(PermissionGate.State state) {
        if (state == PermissionGate.State.NEED_NOTIFICATIONS) {
            warnIfTripNotificationsDisabled();
            return;
        }
        if (state == PermissionGate.State.NEED_BACKGROUND_LOCATION) {
            new AlertDialog.Builder(this)
                    .setTitle("Ubicación en segundo plano deshabilitada")
                    .setMessage("Livre necesita ‘Permitir todo el tiempo’ para compartir GPS y recibir viajes con la app cerrada.")
                    .setPositiveButton("Abrir permisos", (dialog, which) -> requestBackgroundLocation())
                    .setNegativeButton("Ahora no", null)
                    .show();
            return;
        }
        if (state == PermissionGate.State.NEED_PRECISE_LOCATION) {
            new AlertDialog.Builder(this)
                    .setTitle("Ubicación precisa deshabilitada")
                    .setMessage("Livre necesita ubicación precisa para compartir correctamente la posición del conductor.")
                    .setPositiveButton("Conceder permiso", (dialog, which) -> requestLocationAndStart())
                    .setNegativeButton("Ahora no", null)
                    .show();
            return;
        }
        showLocationDisabledWarning();
    }

    private void showLocationDisabledWarning() {
        new AlertDialog.Builder(this)
                .setTitle("GPS deshabilitado")
                .setMessage("Activá la ubicación del dispositivo para que Livre pueda compartir tu posición.")
                .setPositiveButton("Abrir ajustes", (dialog, which) -> startActivity(new Intent(Settings.ACTION_LOCATION_SOURCE_SETTINGS)))
                .setNegativeButton("Ahora no", null)
                .show();
    }

    public class AndroidBridge {
        @JavascriptInterface public String getDeviceId() {
            return SessionStore.getDeviceId(MainActivity.this);
        }
        @JavascriptInterface public void startLocation(String token, String api) {
            if (!SessionStore.save(MainActivity.this, token, api)) return;
            pendingToken = token;
            runOnUiThread(() -> requestLocationAndStart());
        }
        @JavascriptInterface public void stopLocation() {
            serviceOperational = false;
            stopService(new Intent(MainActivity.this, LocationService.class));
        }
        @JavascriptInterface public void clearSession() {
            // Clear the native token before the WebView reloads. The explicit
            // qualifier avoids recursively calling this bridge method.
            SessionStore.clear(MainActivity.this);
            runOnUiThread(() -> MainActivity.this.clearSession());
        }
        @JavascriptInterface public void setAppVisible(boolean visible) {
            runOnUiThread(() -> setServiceAppVisible(visible));
        }
        @JavascriptInterface public void notifyTripFallback(String tripId, String origin, String destination, String tone) {
            if (tripId == null || tripId.isEmpty()) return;
            Intent intent = new Intent(MainActivity.this, LocationService.class)
                    .putExtra("fallback_trip_id", tripId)
                    .putExtra("fallback_origin", origin == null ? "" : origin)
                    .putExtra("fallback_destination", destination == null ? "" : destination)
                    .putExtra("fallback_tone", tone == null ? "livre" : tone);
            if (Build.VERSION.SDK_INT >= 26) startForegroundService(intent); else startService(intent);
        }
        @JavascriptInterface public boolean areTripNotificationsEnabled() { return MainActivity.this.areTripNotificationsEnabled(); }
        @JavascriptInterface public String getNativePermissionState() { return PermissionGate.evaluate(MainActivity.this).name(); }
        @JavascriptInterface public boolean consumeSessionInvalidation() { return SessionStore.consumeInvalidation(MainActivity.this); }
        @JavascriptInterface public void confirmTripOpened(String tripId) {
            runOnUiThread(() -> { if (tripId != null && tripId.equals(pendingTripId)) pendingTripId = null; });
        }
        @JavascriptInterface public void confirmTripUnavailable(String tripId) {
            runOnUiThread(() -> { if (tripId != null && tripId.equals(pendingTripId)) pendingTripId = null; });
        }
        /** Sonidos del sistema: el viaje usa el volumen de alarma, así suena aunque el multimedia esté bajo. */
        @JavascriptInterface public boolean playSound(String name) {
            final int res;
            final int usage;
            if ("trip_livre".equals(name)) { res = R.raw.livre_viaje; usage = AudioAttributes.USAGE_ALARM; }
            else if ("trip_car_horn".equals(name)) { res = R.raw.car_horn; usage = AudioAttributes.USAGE_ALARM; }
            else if ("trip_bus_horn".equals(name)) { res = R.raw.bus_horn; usage = AudioAttributes.USAGE_ALARM; }
            else if ("trip_truck_horn".equals(name)) { res = R.raw.truck_horn; usage = AudioAttributes.USAGE_ALARM; }
            else if ("message".equals(name)) { res = R.raw.livre_mensaje; usage = AudioAttributes.USAGE_NOTIFICATION; }
            else return false;
            try {
                AudioAttributes attributes = new AudioAttributes.Builder()
                        .setUsage(usage)
                        .setContentType(AudioAttributes.CONTENT_TYPE_SONIFICATION)
                        .build();
                AudioManager audio = (AudioManager) getSystemService(AUDIO_SERVICE);
                int session = audio == null ? AudioManager.AUDIO_SESSION_ID_GENERATE : audio.generateAudioSessionId();
                MediaPlayer player = MediaPlayer.create(MainActivity.this, res, attributes, session);
                if (player == null) return false;
                player.setOnCompletionListener(MediaPlayer::release);
                player.setOnErrorListener((mp, what, extra) -> { mp.release(); return true; });
                player.start();
                return true;
            } catch (RuntimeException error) {
                android.util.Log.w("LivreSound", "No se pudo reproducir " + name + ": " + error.getClass().getSimpleName());
                return false;
            }
        }
        @JavascriptInterface public void setVoiceActive(boolean active) {
            runOnUiThread(() -> { if (active) startVoiceAudio(); else stopVoiceAudio(); });
        }
        @JavascriptInterface public void retryWebView() { runOnUiThread(() -> reloadWeb()); }
        /** La web avisa si está en tema claro u oscuro para pintar igual las barras del teléfono. */
        @JavascriptInterface public void setTheme(String theme) {
            boolean dark = !"light".equals(theme);
            SessionStore.setDarkTheme(MainActivity.this, dark);
            runOnUiThread(() -> shell.applyTheme(MainActivity.this, dark));
        }
        /** Último mensaje de la central ya avisado en pantalla: no se repite como notificación. */
        @JavascriptInterface public void centralAnnounced(String messageId) {
            try { SessionStore.setCentralSeen(MainActivity.this, Long.parseLong(messageId)); } catch (NumberFormatException ignored) {}
        }
        @JavascriptInterface public String getAppVersion() { return BuildConfig.VERSION_NAME; }
    }

    private class ResilientWebViewClient extends WebViewClient {
        /** Sólo la app de Livre se abre acá adentro; teléfono, mapas y otras páginas van a su app. */
        @Override public boolean shouldOverrideUrlLoading(WebView view, WebResourceRequest request) {
            if (!request.isForMainFrame()) return false;
            Uri uri = request.getUrl();
            if (isOwnPage(uri)) return false;
            openOutside(uri);
            return true;
        }
        @SuppressWarnings("deprecation")
        @Override public boolean shouldOverrideUrlLoading(WebView view, String url) {
            Uri uri = Uri.parse(url);
            if (isOwnPage(uri)) return false;
            openOutside(uri);
            return true;
        }
        @Override public void onPageFinished(WebView view, String url) {
            super.onPageFinished(view, url);
            if (loadFailed) return;
            shell.showApp();
            deliverPendingTrip();
            deliverCentralChat();
        }
        @Override public void onReceivedError(WebView view, WebResourceRequest request, android.webkit.WebResourceError error) {
            if (request.isForMainFrame()) showWebError();
        }
        @Override public void onReceivedHttpError(WebView view, WebResourceRequest request, android.webkit.WebResourceResponse errorResponse) {
            if (request.isForMainFrame() && errorResponse.getStatusCode() >= 400) showWebError();
        }
        /** Si Android cierra el visor web por falta de memoria, se vuelve a abrir en lugar de caerse la app. */
        @Override public boolean onRenderProcessGone(WebView view, RenderProcessGoneDetail detail) {
            android.util.Log.e("LivreWeb", "El visor web se cerró; se vuelve a abrir");
            stopVoiceAudio();
            WebView gone = webView;
            webView = null;
            shell.removeView(gone);
            gone.destroy();
            recreate();
            return true;
        }
    }

    static boolean isOwnPage(Uri uri) {
        return "https".equalsIgnoreCase(uri.getScheme())
                && Uri.parse(WEB_ORIGIN).getHost().equalsIgnoreCase(uri.getHost());
    }

    private void openOutside(Uri uri) {
        String scheme = uri.getScheme() == null ? "" : uri.getScheme().toLowerCase(java.util.Locale.ROOT);
        final String action;
        if ("tel".equals(scheme)) action = Intent.ACTION_DIAL;
        else if ("https".equals(scheme) || "http".equals(scheme) || "geo".equals(scheme)
                || "mailto".equals(scheme) || "whatsapp".equals(scheme)) action = Intent.ACTION_VIEW;
        else return;
        try {
            startActivity(new Intent(action, uri));
        } catch (RuntimeException error) {
            android.util.Log.w("LivreWeb", "No hay una app para abrir " + scheme);
        }
    }

    private void showWebError() {
        loadFailed = true;
        shell.showOffline();
    }

    @Override protected void onDestroy() {
        stopVoiceAudio();
        if (shell != null) shell.release();
        try { unregisterReceiver(sessionReceiver); } catch (IllegalArgumentException ignored) {}
        if (webView != null) {
            shell.removeView(webView);
            webView.destroy();
            webView = null;
        }
        super.onDestroy();
    }
}
