package com.livre.conductor;

import android.Manifest;
import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.app.Service;
import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;
import android.content.IntentFilter;
import android.content.pm.ServiceInfo;
import android.content.pm.PackageManager;
import android.location.Location;
import android.location.LocationListener;
import android.location.LocationManager;
import android.media.AudioAttributes;
import android.net.Uri;
import android.os.Build;
import android.os.IBinder;
import android.os.Looper;
import android.os.PowerManager;
import android.util.Base64;

import com.google.android.gms.location.FusedLocationProviderClient;
import com.google.android.gms.location.LocationCallback;
import com.google.android.gms.location.LocationRequest;
import com.google.android.gms.location.LocationResult;
import com.google.android.gms.location.LocationServices;
import com.google.android.gms.location.Priority;
import com.google.android.gms.location.CurrentLocationRequest;

import android.net.ConnectivityManager;
import android.net.Network;
import android.net.NetworkCapabilities;
import android.net.NetworkRequest;
import org.json.JSONArray;
import org.json.JSONObject;
import java.io.BufferedReader;
import java.io.InputStream;
import java.io.InputStreamReader;
import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.net.UnknownHostException;
import java.nio.charset.StandardCharsets;
import java.util.concurrent.atomic.AtomicBoolean;
import java.net.SocketTimeoutException;
import javax.net.ssl.SSLException;
import java.util.Locale;
import java.util.concurrent.ScheduledExecutorService;
import java.util.concurrent.ScheduledFuture;
import java.util.concurrent.Executors;
import java.util.concurrent.TimeUnit;

public class LocationService extends Service {
    private static final String TAG = "LivreLocation";
    private static final String LOCATION_CHANNEL = "livre_location";
    // v4 intentionally replaces older channels: Android persists channel sound
    // settings and will not repair a channel previously made silent.
    // v5: el sonido de un canal no se puede cambiar una vez creado; el tono nuevo necesita canal nuevo.
    private static final String TRIP_CHANNEL = "livre_trips_v5";
    private static final String OLD_TRIP_CHANNEL = "livre_trips_v4";
    // Chofer "No disponible": los viajes le llegan igual, pero sin sonido ni vibración.
    private static final String TRIP_SILENT_CHANNEL = "livre_trips_silent_v1";
    private static final String CENTRAL_CHANNEL = "livre_central_v1";
    private static final int CENTRAL_ID = 8;
    private static final int BRAND_COLOR = 0xFFF70254;
    private static final long STATUS_CACHE_MS = 20000L;
    private volatile String cachedOperationalStatus = null;
    private volatile long cachedOperationalStatusAt = 0L;
    private static final int FOREGROUND_ID = 7;
    public static final String ACTION_TOKEN_REFRESHED = "com.livre.conductor.TOKEN_REFRESHED";
    /** Sin ubicación nueva durante este tiempo, se reinicia la búsqueda de GPS. */
    private static final long STALE_FIX_MS = 45000L;
    /** El token se renueva cuando le quedan menos de 6 horas. */
    private static final long TOKEN_REFRESH_MARGIN_MS = 6L * 60L * 60L * 1000L;
    private static final long TOKEN_REFRESH_RETRY_MS = 5L * 60L * 1000L;

    private static volatile LocationService instance;
    private PowerManager.WakeLock wakeLock;
    private ScheduledFuture<?> watchdog;
    private volatile long lastFixAt;
    private volatile long lastSentAt;
    private volatile long lastRefreshAttemptAt;
    private volatile boolean refreshing;
    private boolean providerReceiverRegistered;
    private final BroadcastReceiver providerReceiver = new BroadcastReceiver() {
        @Override public void onReceive(Context context, Intent intent) {
            // El chofer volvió a prender la ubicación: retomar sin reabrir la app.
            if (PermissionGate.locationProviderEnabled(LocationService.this)) {
                android.util.Log.i(TAG, "Ubicación del teléfono activada: reanudando GPS");
                requestUpdates();
            }
            updateForegroundNotification();
        }
    };

    static boolean isRunning() { return instance != null; }

    static boolean setVisibleIfRunning(boolean visible) {
        LocationService service = instance;
        if (service == null) return false;
        service.appVisible = visible;
        return true;
    }

    private LocationManager manager;
    private FusedLocationProviderClient fused;
    private boolean fusedCallbackReceived;
    private boolean gpsFallbackRequested;
    private String token;
    private String api;
    private boolean appVisible = false;
    private boolean networkAvailable;
    private long retryNotBefore;
    private long retryDelayMs = 5000L;
    private final ScheduledExecutorService network = Executors.newScheduledThreadPool(1);
    private int pollCount;
    private final AtomicBoolean pollRunning = new AtomicBoolean(false);
    private ConnectivityManager connectivity;
    private ConnectivityManager.NetworkCallback connectivityCallback;
    private ScheduledFuture<?> tripPoll;
    private final LocationListener listener = new LocationListener() {
        @Override public void onLocationChanged(Location location) {
            android.util.Log.i(TAG, "GPS fallback callback provider=" + location.getProvider()
                    + " accuracy_m=" + location.getAccuracy());
            lastFixAt = System.currentTimeMillis();
            sendLocation(location);
        }
    };
    private final LocationCallback fusedCallback = new LocationCallback() {
        @Override public void onLocationResult(LocationResult result) {
            if (result == null || result.getLastLocation() == null) {
                android.util.Log.w(TAG, "Fused callback sin ubicación");
                return;
            }
            fusedCallbackReceived = true;
            lastFixAt = System.currentTimeMillis();
            Location location = result.getLastLocation();
            android.util.Log.i(TAG, "Fused callback provider=" + location.getProvider()
                    + " accuracy_m=" + location.getAccuracy());
            sendLocation(location);
        }
    };

    @Override public void onCreate() {
        super.onCreate();
        createChannels();
        manager = (LocationManager) getSystemService(LOCATION_SERVICE);
        fused = LocationServices.getFusedLocationProviderClient(this);
        connectivity = (ConnectivityManager) getSystemService(CONNECTIVITY_SERVICE);
        instance = this;
        acquireWakeLock();
        try {
            IntentFilter filter = new IntentFilter(LocationManager.PROVIDERS_CHANGED_ACTION);
            if (Build.VERSION.SDK_INT >= 33) registerReceiver(providerReceiver, filter, Context.RECEIVER_NOT_EXPORTED);
            else registerReceiver(providerReceiver, filter);
            providerReceiverRegistered = true;
        } catch (RuntimeException ignored) {}
    }

    /** Mantiene la CPU despierta para que los envíos no se frenen con la pantalla apagada. */
    private void acquireWakeLock() {
        try {
            PowerManager power = (PowerManager) getSystemService(POWER_SERVICE);
            if (power == null) return;
            if (wakeLock == null) {
                wakeLock = power.newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "Livre:Ubicacion");
                wakeLock.setReferenceCounted(false);
            }
            wakeLock.acquire(2L * 60L * 60L * 1000L);
        } catch (RuntimeException error) {
            android.util.Log.w(TAG, "WakeLock no disponible: " + error.getClass().getSimpleName());
        }
    }

    /**
     * Android exige llamar startForeground cada vez que se usa startForegroundService.
     * Antes solo se llamaba la primera vez y en algunos casos el sistema cerraba la app.
     */
    private boolean enterForeground() {
        try {
            if (Build.VERSION.SDK_INT >= 29) {
                startForeground(FOREGROUND_ID, notification(), ServiceInfo.FOREGROUND_SERVICE_TYPE_LOCATION);
            } else {
                startForeground(FOREGROUND_ID, notification());
            }
            return true;
        } catch (RuntimeException error) {
            android.util.Log.e(TAG, "No se pudo iniciar el servicio en primer plano: " + error.getClass().getSimpleName());
            return false;
        }
    }

    private void updateForegroundNotification() {
        NotificationManager nm = getSystemService(NotificationManager.class);
        if (nm != null) {
            try { nm.notify(FOREGROUND_ID, notification()); } catch (RuntimeException ignored) {}
        }
    }

    @Override public int onStartCommand(Intent intent, int flags, int startId) {
        String fallbackTripId = null;
        JSONObject fallbackTrip = null;
        if (intent != null) {
            if (intent.hasExtra("token")) token = intent.getStringExtra("token");
            if (intent.hasExtra("api")) api = intent.getStringExtra("api");
            if (intent.hasExtra("app_visible")) appVisible = intent.getBooleanExtra("app_visible", true);
            fallbackTripId = intent.getStringExtra("fallback_trip_id");
            if (fallbackTripId != null && !fallbackTripId.isEmpty()) {
                fallbackTrip = new JSONObject();
                try {
                    fallbackTrip.put("id", fallbackTripId);
                    fallbackTrip.put("status", "assigned");
                    fallbackTrip.put("origin", intent.getStringExtra("fallback_origin"));
                    fallbackTrip.put("destination", intent.getStringExtra("fallback_destination"));
                } catch (Exception ignored) { fallbackTrip = null; }
            }
        }
        boolean foreground = enterForeground();
        SessionStore.Session session = SessionStore.read(this);
        if (!foreground || session == null || !PermissionGate.canTrack(this)) {
            token = null;
            api = null;
            stopForegroundCompat();
            stopSelf();
            return START_NOT_STICKY;
        }
        token = session.token;
        api = session.api;
        acquireWakeLock();

        if (tripPoll == null) {
            networkAvailable = hasValidatedNetwork();
            registerConnectivityCallback();
            tripPoll = network.scheduleWithFixedDelay(this::pollTripsIfBackground, 2, 5, TimeUnit.SECONDS);
        }
        if (watchdog == null) {
            watchdog = network.scheduleWithFixedDelay(this::watchdogTick, 30, 30, TimeUnit.SECONDS);
        }
        requestUpdates();
        if (fallbackTripId != null && fallbackTrip != null) {
            final String id = fallbackTripId;
            final JSONObject trip = fallbackTrip;
            network.execute(() -> {
                if (!tripNotificationsEnabled() || !TripNotificationStore.reserve(this, id, System.currentTimeMillis())) return;
                try {
                    notifyTrip(id, trip);
                    TripNotificationStore.markNotified(this, id, System.currentTimeMillis());
                } catch (RuntimeException ignored) {
                    // Leave the reservation pending so the normal poll can retry it.
                }
            });
        }
        return START_STICKY;
    }

    private void requestUpdates() {
        if (manager == null || fused == null || token == null || api == null || !PermissionGate.canTrack(this)) {
            android.util.Log.w(TAG, "Solicitud omitida: sesión/permisos no operativos");
            return;
        }
        if (Build.VERSION.SDK_INT >= 23 && checkSelfPermission(Manifest.permission.ACCESS_FINE_LOCATION) != PackageManager.PERMISSION_GRANTED) {
            android.util.Log.e(TAG, "Solicitud rechazada: ACCESS_FINE_LOCATION no concedido");
            return;
        }
        fusedCallbackReceived = false;
        if (gpsFallbackRequested) {
            try { manager.removeUpdates(listener); } catch (RuntimeException ignored) {}
        }
        gpsFallbackRequested = false;
        android.util.Log.i(TAG, "Solicitando Fused PRIORITY_HIGH_ACCURACY intervalo_ms=15000");
        try {
            LocationRequest request = new LocationRequest.Builder(Priority.PRIORITY_HIGH_ACCURACY, 15000L)
                    .setMinUpdateIntervalMillis(10000L)
                    // El envío debe ocurrir también con el vehículo detenido.
                    // La frecuencia la gobierna el intervalo; no exigir distancia.
                    .setMinUpdateDistanceMeters(0f)
                    .build();
            fused.requestLocationUpdates(request, fusedCallback, Looper.getMainLooper())
                    .addOnSuccessListener(unused -> {
                        android.util.Log.i(TAG, "Solicitud Fused aceptada");
                        network.schedule(this::requestGpsFallbackIfNeeded, 20, TimeUnit.SECONDS);
                    })
                    .addOnFailureListener(error -> {
                        android.util.Log.e(TAG, "Error solicitando Fused: " + error.getClass().getSimpleName());
                        requestGpsFallback();
                    });
        } catch (SecurityException error) {
            android.util.Log.e(TAG, "Error de permisos al solicitar Fused: SecurityException");
            requestGpsFallback();
        } catch (RuntimeException error) {
            android.util.Log.e(TAG, "Error del proveedor Fused: " + error.getClass().getSimpleName());
            requestGpsFallback();
        }
    }

    private void requestGpsFallbackIfNeeded() {
        if (!fusedCallbackReceived) requestGpsFallback();
    }

    private void requestGpsFallback() {
        if (gpsFallbackRequested || manager == null) return;
        gpsFallbackRequested = true;
        try {
            if (manager.isProviderEnabled(LocationManager.GPS_PROVIDER)) {
                android.util.Log.w(TAG, "Fused sin callback: activando GPS_PROVIDER como fallback");
                manager.requestLocationUpdates(LocationManager.GPS_PROVIDER, 15000L, 0f, listener, Looper.getMainLooper());
            } else if (manager.isProviderEnabled(LocationManager.NETWORK_PROVIDER)) {
                android.util.Log.w(TAG, "GPS_PROVIDER no disponible: activando NETWORK_PROVIDER fallback");
                manager.requestLocationUpdates(LocationManager.NETWORK_PROVIDER, 15000L, 0f, listener, Looper.getMainLooper());
            } else {
                android.util.Log.e(TAG, "Sin proveedor GPS/NETWORK habilitado");
            }
        } catch (SecurityException error) {
            android.util.Log.e(TAG, "Error de permisos en fallback: SecurityException");
        } catch (RuntimeException error) {
            android.util.Log.e(TAG, "Error del proveedor GPS fallback: " + error.getClass().getSimpleName());
        }
    }

    private void sendLocation(Location location) {
        if (location == null) return;
        if (!PermissionGate.canTrack(this)) { stopSelf(); return; }
        if (BuildConfig.DEMO && farFromDemoCity(location)) return;
        final long takenAt = System.currentTimeMillis();
        network.execute(() -> {
            // Siempre la sesión vigente: si el token se renovó, se usa el nuevo.
            SessionStore.Session session = SessionStore.read(this);
            if (session == null) return;
            token = session.token;
            api = session.api;
            final String currentToken = session.token;
            final String currentApi = session.api;

            String activeTripId = null;
            try {
                if (!SessionStore.hasCurrentSession(this, currentToken, currentApi)) return;
                postLocation(currentApi, currentToken, sessionDeviceId(), "/mobility/driver/location", location);
                lastSentAt = System.currentTimeMillis();
                sendBroadcast(new Intent(MainActivity.ACTION_LOCATION_STATUS)
                        .setPackage(getPackageName())
                        .putExtra("status", "updated")
                        .putExtra("latitude", location.getLatitude())
                        .putExtra("longitude", location.getLongitude()));
                if (!SessionStore.hasCurrentSession(this, currentToken, currentApi)) return;
                JSONArray trips = getTrips(currentApi, currentToken);
                if (trips != null) {
                    activeTripId = findActiveTripId(trips);
                    TraceStore.rememberTrip(this, activeTripId);
                    if (!appVisible) notifyNewAssignedTrips(trips);
                }
                if (activeTripId != null && SessionStore.hasCurrentSession(this, currentToken, currentApi)) {
                    postLocation(currentApi, currentToken, sessionDeviceId(), "/mobility/driver/trips/" + encodePath(activeTripId) + "/location", location);
                }
                flushTrace(currentApi, currentToken);
            } catch (RequestFailure e) {
                // Sin señal con un viaje en curso: el punto se guarda y se manda al volver internet.
                // Con la app a la vista ya lo guarda la web.
                if (e.isConnectivity() && !appVisible) TraceStore.add(this, location.getLatitude(), location.getLongitude(), takenAt);
                android.util.Log.e(TAG, "POST " + "/mobility/driver/location" + " rechazado: " + e.kind);
                handleRequestFailure(e);
            } catch (Exception error) {
                android.util.Log.e(TAG, "Error enviando ubicación: " + error.getClass().getSimpleName());
            }
        });
    }



    private void pollTripsIfBackground() {
        if (!PermissionGate.canTrack(this) || !SessionStore.isValid(this)) {
            android.util.Log.w(TAG, "Trip poll detenido: permisos o sesión no operativos");
            stopSelf();
            return;
        }
        SessionStore.Session fresh = SessionStore.read(this);
        if (fresh != null) { token = fresh.token; api = fresh.api; }
        if (appVisible || token == null || api == null || !networkAvailable
                || !SessionStore.hasCurrentSession(this, token, api)) {
            android.util.Log.d(TAG, "Trip poll omitido visible=" + appVisible + " network=" + networkAvailable);
            return;
        }
        if (System.currentTimeMillis() < retryNotBefore) return;
        if (!pollRunning.compareAndSet(false, true)) return;
        try {
            final String currentToken = token;
            final String currentApi = api;
            if (!SessionStore.hasCurrentSession(this, currentToken, currentApi)) return;
            JSONArray trips = getTrips(currentApi, currentToken);
            if (trips != null) {
                android.util.Log.i(TAG, "Trip poll OK count=" + trips.length());
                TraceStore.rememberTrip(this, findActiveTripId(trips));
                notifyNewAssignedTrips(trips);
                resetRetryBackoff();
                if (pollCount++ % 2 == 0) notifyCentralMessages(currentApi, currentToken);
                flushTrace(currentApi, currentToken);
            }
        } catch (RequestFailure e) {
            handleRequestFailure(e);
        } catch (Exception e) {
            android.util.Log.e(TAG, "Trip poll error=" + e.getClass().getSimpleName(), e);
            scheduleRetry();
        } finally {
            pollRunning.set(false);
        }
    }

    /** La demo está armada en Bahía Blanca: desde otra ciudad se usa el auto de prueba de la web. */
    private static boolean farFromDemoCity(Location location) {
        float[] distance = new float[1];
        Location.distanceBetween(-38.7183, -62.2663, location.getLatitude(), location.getLongitude(), distance);
        return distance[0] > 60000f;
    }

    /** Manda los puntos guardados sin señal. Lo que el servidor confirma se borra; el resto queda. */
    private void flushTrace(String currentApi, String currentToken) throws RequestFailure {
        TraceStore.Batch batch;
        while ((batch = TraceStore.next(this, System.currentTimeMillis())) != null) {
            int status = post(currentApi, currentToken, "/mobility/driver/trips/" + encodePath(batch.tripId) + "/trace", batch.body(sessionDeviceId()));
            if (status == 401) throw new RequestFailure(RequestFailure.Kind.UNAUTHORIZED);
            // 404 y 422: el viaje no es de este chofer o el lote no sirve; reintentar no lo arregla.
            boolean done = (status >= 200 && status < 300) || status == 404 || status == 422;
            if (!done) return;
            TraceStore.remove(this, batch);
            android.util.Log.i(TAG, "Recorrido guardado enviado puntos=" + batch.size() + " HTTP " + status);
        }
    }

    /** Mensajes de la central con la app detrás o la pantalla apagada. */
    private void notifyCentralMessages(String currentApi, String currentToken) {
        long seen = SessionStore.centralSeen(this);
        HttpURLConnection connection = null;
        try {
            connection = (HttpURLConnection) new URL(trimApi(currentApi) + "/mobility/driver/central/messages?after=" + seen).openConnection();
            connection.setConnectTimeout(4500);
            connection.setReadTimeout(4500);
            connection.setRequestProperty("Authorization", "Bearer " + currentToken);
            if (connection.getResponseCode() != 200) return;
            JSONArray messages = new JSONArray(readBody(connection.getInputStream()));
            StringBuilder text = new StringBuilder();
            long last = seen;
            for (int i = 0; i < messages.length(); i++) {
                JSONObject message = messages.getJSONObject(i);
                last = Math.max(last, message.getLong("id"));
                if (!"central".equals(message.optString("sender_role")) || !message.isNull("read_at")) continue;
                if (text.length() > 0) text.append('\n');
                text.append(message.optString("body"));
            }
            if (text.length() > 0 && !appVisible) {
                if (!PermissionGate.notificationsEnabled(this)) return;
                postCentralNotification(text.toString());
            }
            SessionStore.setCentralSeen(this, last);
        } catch (Exception error) {
            android.util.Log.w(TAG, "Mensajes de la central: " + error.getClass().getSimpleName());
        } finally {
            if (connection != null) connection.disconnect();
        }
    }

    private void postCentralNotification(String text) {
        Intent open = new Intent(this, MainActivity.class)
                .putExtra("open_central_chat", true)
                .setData(Uri.parse("livre://central"))
                .setFlags(Intent.FLAG_ACTIVITY_CLEAR_TOP | Intent.FLAG_ACTIVITY_SINGLE_TOP);
        PendingIntent pending = PendingIntent.getActivity(this, CENTRAL_ID, open, PendingIntent.FLAG_IMMUTABLE | PendingIntent.FLAG_UPDATE_CURRENT);
        Notification.Builder builder = Build.VERSION.SDK_INT >= 26 ? new Notification.Builder(this, CENTRAL_CHANNEL) : new Notification.Builder(this);
        builder.setContentTitle("Mensaje de la central")
                .setContentText(text)
                .setStyle(new Notification.BigTextStyle().bigText(text))
                .setSmallIcon(R.drawable.ic_notification)
                .setColor(BRAND_COLOR)
                .setCategory(Notification.CATEGORY_MESSAGE)
                .setPriority(Notification.PRIORITY_HIGH)
                .setSound(Uri.parse("android.resource://" + getPackageName() + "/" + R.raw.livre_mensaje))
                .setContentIntent(pending)
                .setAutoCancel(true);
        getSystemService(NotificationManager.class).notify(CENTRAL_ID, builder.build());
    }

    private void pollImmediately() {
        if (networkAvailable && !appVisible && token != null && api != null) {
            retryNotBefore = 0L;
            network.execute(this::pollTripsIfBackground);
        }
    }

    private void resetRetryBackoff() {
        retryDelayMs = 5000L;
        retryNotBefore = 0L;
    }

    private void scheduleRetry() {
        retryNotBefore = System.currentTimeMillis() + retryDelayMs;
        retryDelayMs = Math.min(retryDelayMs * 2L, 60000L);
    }

    private void handleRequestFailure(RequestFailure failure) {
        switch (failure.kind) {
            case UNAUTHORIZED:
                // Token vencido: renovarlo antes de cortar el GPS.
                if (!refreshToken(true)) clearCredentialsAndStop();
                break;
            case FORBIDDEN:
                clearCredentialsAndStop();
                break;
            case TIMEOUT:
            case DNS_TLS:
            case SERVER:
                scheduleRetry();
                break;
            default:
                break;
        }
    }

    private boolean hasValidatedNetwork() {
        if (connectivity == null) return false;
        Network active = connectivity.getActiveNetwork();
        if (active == null) return false;
        NetworkCapabilities capabilities = connectivity.getNetworkCapabilities(active);
        return capabilities != null && capabilities.hasCapability(NetworkCapabilities.NET_CAPABILITY_INTERNET)
                && capabilities.hasCapability(NetworkCapabilities.NET_CAPABILITY_VALIDATED);
    }

    private void registerConnectivityCallback() {
        if (connectivity == null || Build.VERSION.SDK_INT < 21) return;
        connectivityCallback = new ConnectivityManager.NetworkCallback() {
            @Override public void onAvailable(Network network) {
                boolean wasAvailable = networkAvailable;
                networkAvailable = hasValidatedNetwork();
                if (!wasAvailable && networkAvailable) pollImmediately();
            }

            @Override public void onCapabilitiesChanged(Network network, NetworkCapabilities capabilities) {
                boolean validated = capabilities.hasCapability(NetworkCapabilities.NET_CAPABILITY_INTERNET)
                        && capabilities.hasCapability(NetworkCapabilities.NET_CAPABILITY_VALIDATED);
                boolean wasAvailable = networkAvailable;
                networkAvailable = validated;
                if (!wasAvailable && validated) pollImmediately();
            }

            @Override public void onLost(Network network) {
                networkAvailable = hasValidatedNetwork();
            }
        };
        try {
            if (Build.VERSION.SDK_INT >= 24) {
                connectivity.registerDefaultNetworkCallback(connectivityCallback);
            } else {
                NetworkRequest request = new NetworkRequest.Builder()
                        .addCapability(NetworkCapabilities.NET_CAPABILITY_INTERNET)
                        .build();
                connectivity.registerNetworkCallback(request, connectivityCallback);
            }
        } catch (RuntimeException ignored) {
            connectivityCallback = null;
        }
    }

    /** Cada 30 s: renueva el token si hace falta y reactiva el GPS si dejó de llegar. */
    private void watchdogTick() {
        try {
            acquireWakeLock();
            if (SessionStore.read(this) == null) return;
            maybeRefreshToken();
            long now = System.currentTimeMillis();
            long since = now - Math.max(lastFixAt, lastSentAt);
            if (since > STALE_FIX_MS && PermissionGate.canTrack(this)
                    && PermissionGate.locationProviderEnabled(this)) {
                android.util.Log.w(TAG, "Sin ubicación hace " + (since / 1000) + " s: reactivando GPS");
                new android.os.Handler(Looper.getMainLooper()).post(() -> {
                    requestUpdates();
                    requestGpsFallback();
                    requestOneShotFix();
                });
            }
        } catch (RuntimeException error) {
            android.util.Log.e(TAG, "Watchdog error=" + error.getClass().getSimpleName());
        }
    }

    private void requestOneShotFix() {
        if (fused == null || !PermissionGate.canTrack(this)) return;
        try {
            CurrentLocationRequest request = new CurrentLocationRequest.Builder()
                    .setPriority(Priority.PRIORITY_HIGH_ACCURACY)
                    .setMaxUpdateAgeMillis(20000L)
                    .setDurationMillis(20000L)
                    .build();
            fused.getCurrentLocation(request, null).addOnSuccessListener(location -> {
                if (location != null) {
                    lastFixAt = System.currentTimeMillis();
                    sendLocation(location);
                }
            });
        } catch (SecurityException | IllegalStateException error) {
            android.util.Log.w(TAG, "Ubicación puntual no disponible: " + error.getClass().getSimpleName());
        }
    }

    private void maybeRefreshToken() {
        SessionStore.Session session = SessionStore.read(this);
        if (session == null) return;
        long expiresAt = tokenExpiresAt(session.token);
        if (expiresAt <= 0 || expiresAt - System.currentTimeMillis() > TOKEN_REFRESH_MARGIN_MS) return;
        if (System.currentTimeMillis() - lastRefreshAttemptAt < TOKEN_REFRESH_RETRY_MS) return;
        refreshToken(false);
    }

    /**
     * Pide un token nuevo al servidor. Devuelve false solo si el servidor confirma
     * que la sesión ya no sirve; ante falta de señal se considera "reintentar luego".
     */
    private synchronized boolean refreshToken(boolean afterUnauthorized) {
        SessionStore.Session session = SessionStore.read(this);
        if (session == null) return false;
        if (refreshing) return true;
        refreshing = true;
        lastRefreshAttemptAt = System.currentTimeMillis();
        HttpURLConnection connection = null;
        try {
            URL url = new URL(trimApi(session.api) + "/auth/driver/refresh");
            connection = (HttpURLConnection) url.openConnection();
            connection.setRequestMethod("POST");
            connection.setConnectTimeout(10000);
            connection.setReadTimeout(10000);
            connection.setDoOutput(true);
            connection.setRequestProperty("Authorization", "Bearer " + session.token);
            connection.setRequestProperty("Content-Type", "application/json");
            try (OutputStream out = connection.getOutputStream()) { out.write("{}".getBytes(StandardCharsets.UTF_8)); }
            int status = connection.getResponseCode();
            android.util.Log.i(TAG, "POST /auth/driver/refresh HTTP " + status);
            if (status == 401 || status == 403) return false;
            // 404: servidor viejo sin renovación. Si el token ya fue rechazado, no hay salida.
            if (status == 404) return !afterUnauthorized;
            if (status < 200 || status >= 300) return true;
            String newToken = new JSONObject(readBody(connection.getInputStream())).optString("token", "");
            if (newToken.isEmpty() || !SessionStore.save(this, newToken, session.api)) return true;
            token = newToken;
            api = session.api;
            sendBroadcast(new Intent(ACTION_TOKEN_REFRESHED).setPackage(getPackageName()).putExtra("token", newToken));
            return true;
        } catch (Exception error) {
            android.util.Log.w(TAG, "Renovación de sesión pendiente: " + error.getClass().getSimpleName());
            return true;
        } finally {
            if (connection != null) connection.disconnect();
            refreshing = false;
        }
    }

    static long tokenExpiresAt(String jwt) {
        try {
            String[] parts = jwt.split("\\.");
            if (parts.length < 2) return 0L;
            byte[] decoded = Base64.decode(parts[1], Base64.URL_SAFE | Base64.NO_PADDING | Base64.NO_WRAP);
            return new JSONObject(new String(decoded, StandardCharsets.UTF_8)).optLong("exp", 0L) * 1000L;
        } catch (Exception ignored) {
            return 0L;
        }
    }

    private JSONArray getTrips(String currentApi, String currentToken) throws RequestFailure {
        HttpURLConnection connection = null;
        try {
            URL url = new URL(trimApi(currentApi) + "/mobility/driver/trips?_=" + System.currentTimeMillis());
            connection = (HttpURLConnection) url.openConnection();
            connection.setRequestMethod("GET");
            connection.setConnectTimeout(4500);
            connection.setReadTimeout(4500);
            connection.setRequestProperty("Authorization", "Bearer " + currentToken);
            int status = connection.getResponseCode();
            android.util.Log.i(TAG, "GET /mobility/driver/trips HTTP " + status);
            if (status == 401) throw new RequestFailure(RequestFailure.Kind.UNAUTHORIZED);
            if (status == 403) throw new RequestFailure(RequestFailure.Kind.FORBIDDEN);
            if (status == 408) throw new RequestFailure(RequestFailure.Kind.TIMEOUT);
            if (status >= 500 && status < 600) throw new RequestFailure(RequestFailure.Kind.SERVER);
            if (status < 200 || status >= 300) throw new RequestFailure(RequestFailure.Kind.OTHER);
            return new JSONArray(readBody(connection.getInputStream()));
        } catch (SocketTimeoutException e) {
            throw new RequestFailure(RequestFailure.Kind.TIMEOUT, e);
        } catch (UnknownHostException | SSLException e) {
            throw new RequestFailure(RequestFailure.Kind.DNS_TLS, e);
        } catch (RequestFailure e) {
            throw e;
        } catch (Exception e) {
            throw new RequestFailure(RequestFailure.Kind.OTHER, e);
        } finally { if (connection != null) connection.disconnect(); }
    }

    private String sessionDeviceId() {
        return SessionStore.getDeviceId(this);
    }

    private static int post(String currentApi, String currentToken, String path, String body) throws RequestFailure {
        HttpURLConnection connection = null;
        try {
            connection = (HttpURLConnection) new URL(trimApi(currentApi) + path).openConnection();
            connection.setRequestMethod("POST");
            connection.setConnectTimeout(10000);
            connection.setReadTimeout(10000);
            connection.setDoOutput(true);
            connection.setRequestProperty("Authorization", "Bearer " + currentToken);
            connection.setRequestProperty("Content-Type", "application/json");
            try (OutputStream out = connection.getOutputStream()) { out.write(body.getBytes(StandardCharsets.UTF_8)); }
            return connection.getResponseCode();
        } catch (Exception e) {
            throw new RequestFailure(RequestFailure.Kind.OTHER, e);
        } finally { if (connection != null) connection.disconnect(); }
    }

    private void postLocation(String currentApi, String currentToken, String deviceId, String path, Location location) throws RequestFailure {
        HttpURLConnection connection = null;
        try {
            URL url = new URL(trimApi(currentApi) + path);
            connection = (HttpURLConnection) url.openConnection();
            connection.setRequestMethod("POST");
            connection.setConnectTimeout(10000);
            connection.setReadTimeout(10000);
            connection.setDoOutput(true);
            connection.setRequestProperty("Authorization", "Bearer " + currentToken);
            connection.setRequestProperty("Content-Type", "application/json");
            String body = String.format(Locale.US, "{\"latitude\":%.7f,\"longitude\":%.7f,\"accuracy\":%.2f,\"device_id\":\"%s\"}", location.getLatitude(), location.getLongitude(), location.getAccuracy(), deviceId);
            try (OutputStream out = connection.getOutputStream()) { out.write(body.getBytes(StandardCharsets.UTF_8)); }
            int status = connection.getResponseCode();
            android.util.Log.i(TAG, "POST " + path + " HTTP " + status);
            if (status == 401) throw new RequestFailure(RequestFailure.Kind.UNAUTHORIZED);
            if (status == 403) throw new RequestFailure(RequestFailure.Kind.FORBIDDEN);
            if (status >= 500 && status < 600) throw new RequestFailure(RequestFailure.Kind.SERVER);
            if (status < 200 || status >= 300) throw new RequestFailure(RequestFailure.Kind.OTHER);
        } catch (SocketTimeoutException e) {
            throw new RequestFailure(RequestFailure.Kind.TIMEOUT, e);
        } catch (UnknownHostException | SSLException e) {
            throw new RequestFailure(RequestFailure.Kind.DNS_TLS, e);
        } catch (RequestFailure e) {
            throw e;
        } catch (Exception e) {
            throw new RequestFailure(RequestFailure.Kind.OTHER, e);
        } finally { if (connection != null) connection.disconnect(); }
    }

    private void notifyNewAssignedTrips(JSONArray trips) {
        if (!tripNotificationsEnabled()) return;
        long now = System.currentTimeMillis();
        NotificationManager manager = getSystemService(NotificationManager.class);
        java.util.HashSet<String> openOfferIds = new java.util.HashSet<>();
        for (int i = 0; i < trips.length(); i++) {
            JSONObject trip = trips.optJSONObject(i);
            String status = trip == null ? "" : trip.optString("status");
            String id = trip == null ? "" : trip.optString("id", "");
            if (id.isEmpty()) continue;
            if ("searching".equals(status) || "assigned".equals(status)) {
                openOfferIds.add(id);
                if (TripNotificationStore.reserve(this, id, now)) {
                    try { notifyTrip(id, trip); TripNotificationStore.markNotified(this, id, now); }
                    catch (RuntimeException e) { android.util.Log.e(TAG, "Trip notification error=" + e.getClass().getSimpleName(), e); }
                }
            } else if (manager != null) {
                manager.cancel(id.hashCode());
                TripNotificationStore.remove(this, id);
            }
        }
        // Cancelar ofertas locales que ya no aparecen como searching/assigned.
        for (String staleId : TripNotificationStore.ids(this)) {
            if (!openOfferIds.contains(staleId)) {
                if (manager != null) manager.cancel(staleId.hashCode());
                TripNotificationStore.remove(this, staleId);
            }
        }
    }

    private boolean tripNotificationsEnabled() {
        NotificationManager manager = getSystemService(NotificationManager.class);
        if (manager == null) {
            android.util.Log.e(TAG, "Trip notification disabled: NotificationManager unavailable");
            return false;
        }
        if (Build.VERSION.SDK_INT >= 24 && !manager.areNotificationsEnabled()) {
            android.util.Log.w(TAG, "Trip notification disabled by Android");
            return false;
        }
        if (Build.VERSION.SDK_INT >= 26) {
            NotificationChannel channel = manager.getNotificationChannel(TRIP_CHANNEL);
            boolean enabled = channel != null && channel.getImportance() != NotificationManager.IMPORTANCE_NONE;
            android.util.Log.i(TAG, "Trip channel exists=" + (channel != null)
                    + " importance=" + (channel == null ? -1 : channel.getImportance()) + " enabled=" + enabled);
            return enabled;
        }
        return true;
    }

    private String findActiveTripId(JSONArray trips) {
        for (int i = 0; i < trips.length(); i++) {
            JSONObject trip = trips.optJSONObject(i);
            if (trip == null) continue;
            String status = trip.optString("status");
            if ("arriving".equals(status) || "in_progress".equals(status)) return trip.optString("id", null);
        }
        return null;
    }

    private void notifyTrip(String id, JSONObject trip) {
        Intent open = new Intent(this, MainActivity.class)
                .putExtra("trip_id", id)
                .setData(Uri.parse("livre://trip/" + Uri.encode(id)))
                .setFlags(Intent.FLAG_ACTIVITY_CLEAR_TOP | Intent.FLAG_ACTIVITY_SINGLE_TOP);
        int requestCode = id.hashCode();
        PendingIntent pending = PendingIntent.getActivity(this, requestCode, open, PendingIntent.FLAG_IMMUTABLE | PendingIntent.FLAG_UPDATE_CURRENT);
        boolean silent = "unavailable".equals(currentOperationalStatus());
        String channel = silent ? TRIP_SILENT_CHANNEL : TRIP_CHANNEL;
        Notification.Builder builder = Build.VERSION.SDK_INT >= 26 ? new Notification.Builder(this, channel) : new Notification.Builder(this);
        String origin = trip.optString("origin", "Origen disponible");
        String destination = trip.optString("destination", "Destino disponible");
        builder.setContentTitle(silent ? "Nuevo viaje (estás No disponible)" : "Nuevo viaje disponible")
                .setContentText(origin + " → " + destination)
                .setStyle(new Notification.BigTextStyle().bigText("Desde: " + origin + "\nHasta: " + destination))
                .setColor(BRAND_COLOR)
                .setVisibility(Notification.VISIBILITY_PUBLIC)
                .setSmallIcon(R.drawable.ic_notification)
                .setContentIntent(pending)
                .setAutoCancel(true);
        if (silent) {
            builder.setPriority(Notification.PRIORITY_LOW).setSound(null).setVibrate(null).setOnlyAlertOnce(true);
        } else {
            builder.setCategory(Notification.CATEGORY_CALL)
                    .setPriority(Notification.PRIORITY_HIGH)
                    .setVibrate(new long[]{0, 350, 180, 700})
                    .setSound(Uri.parse("android.resource://" + getPackageName() + "/" + R.raw.livre_viaje));
        }
        getSystemService(NotificationManager.class).notify(requestCode, builder.build());
        android.util.Log.i(TAG, "Trip notification posted channel=" + channel);
    }

    /** Estado operativo del chofer (lo puede cambiar él o la base). Se consulta cada 20 s como máximo. */
    private String currentOperationalStatus() {
        long now = System.currentTimeMillis();
        if (cachedOperationalStatus != null && now - cachedOperationalStatusAt < STATUS_CACHE_MS) return cachedOperationalStatus;
        SessionStore.Session session = SessionStore.read(this);
        if (session == null) return cachedOperationalStatus;
        HttpURLConnection connection = null;
        try {
            URL url = new URL(trimApi(session.api) + "/mobility/driver/operational-status");
            connection = (HttpURLConnection) url.openConnection();
            connection.setRequestMethod("GET");
            connection.setConnectTimeout(4000);
            connection.setReadTimeout(4000);
            connection.setRequestProperty("Authorization", "Bearer " + session.token);
            if (connection.getResponseCode() == 200) {
                String status = new JSONObject(readBody(connection.getInputStream())).optString("status", "");
                if (!status.isEmpty()) {
                    cachedOperationalStatus = status;
                    cachedOperationalStatusAt = now;
                }
            }
        } catch (Exception error) {
            android.util.Log.w(TAG, "Estado operativo no disponible: " + error.getClass().getSimpleName());
        } finally {
            if (connection != null) connection.disconnect();
        }
        return cachedOperationalStatus;
    }

    private void createChannels() {
        if (Build.VERSION.SDK_INT < 26) return;
        NotificationManager manager = getSystemService(NotificationManager.class);
        NotificationChannel location = new NotificationChannel(LOCATION_CHANNEL, "Ubicación de Livre", NotificationManager.IMPORTANCE_LOW);
        location.setDescription("Mantiene activa la ubicación del conductor");
        manager.createNotificationChannel(location);
        manager.deleteNotificationChannel(OLD_TRIP_CHANNEL);
        Uri sound = Uri.parse("android.resource://" + getPackageName() + "/" + R.raw.livre_viaje);
        AudioAttributes audio = new AudioAttributes.Builder().setUsage(AudioAttributes.USAGE_ALARM).setContentType(AudioAttributes.CONTENT_TYPE_SONIFICATION).build();
        NotificationChannel trips = new NotificationChannel(TRIP_CHANNEL, "Nuevos viajes", NotificationManager.IMPORTANCE_HIGH);
        trips.setDescription("Avisa cuando hay un viaje nuevo asignado");
        trips.enableVibration(true);
        trips.setVibrationPattern(new long[]{0, 350, 180, 700});
        trips.setSound(sound, audio);
        manager.createNotificationChannel(trips);
        NotificationChannel silentTrips = new NotificationChannel(TRIP_SILENT_CHANNEL, "Viajes sin sonido (No disponible)", NotificationManager.IMPORTANCE_LOW);
        silentTrips.setDescription("Viajes nuevos mientras estás No disponible");
        silentTrips.setSound(null, null);
        silentTrips.enableVibration(false);
        manager.createNotificationChannel(silentTrips);
        NotificationChannel central = new NotificationChannel(CENTRAL_CHANNEL, "Mensajes de la central", NotificationManager.IMPORTANCE_HIGH);
        central.setDescription("Avisa cuando te escribe la central");
        central.enableVibration(true);
        central.setSound(Uri.parse("android.resource://" + getPackageName() + "/" + R.raw.livre_mensaje),
                new AudioAttributes.Builder().setUsage(AudioAttributes.USAGE_NOTIFICATION).setContentType(AudioAttributes.CONTENT_TYPE_SONIFICATION).build());
        manager.createNotificationChannel(central);
    }

    private Notification notification() {
        Intent open = new Intent(this, MainActivity.class);
        PendingIntent pending = PendingIntent.getActivity(this, 0, open, PendingIntent.FLAG_IMMUTABLE | PendingIntent.FLAG_UPDATE_CURRENT);
        Notification.Builder builder = Build.VERSION.SDK_INT >= 26 ? new Notification.Builder(this, LOCATION_CHANNEL) : new Notification.Builder(this);
        boolean enabled = PermissionGate.locationProviderEnabled(this);
        return builder.setContentTitle(enabled ? "Livre: ubicación activa" : "Livre: ubicación apagada")
                .setContentText(enabled ? "La ubicación se comparte para seguridad, incluso en segundo plano." : "Activá la ubicación del teléfono para seguir recibiendo viajes.").setSmallIcon(R.drawable.ic_notification).setColor(BRAND_COLOR).setContentIntent(pending).setOngoing(true).build();
    }

    private void clearCredentialsAndStop() {
        SessionStore.invalidate(this);
        token = null;
        api = null;
        sendBroadcast(new Intent(MainActivity.ACTION_SESSION_INVALIDATED)
                .setPackage(getPackageName()));
        stopSelf();
    }

    private static String trimApi(String value) { return value.replaceAll("/$", ""); }
    private static String encodePath(String value) { return value.replace("/", "%2F"); }
    private static String readBody(InputStream input) throws Exception {
        StringBuilder result = new StringBuilder();
        try (BufferedReader reader = new BufferedReader(new InputStreamReader(input, StandardCharsets.UTF_8))) {
            String line; while ((line = reader.readLine()) != null) result.append(line);
        }
        return result.toString();
    }
    private static class RequestFailure extends Exception {
        enum Kind { UNAUTHORIZED, FORBIDDEN, TIMEOUT, DNS_TLS, SERVER, OTHER }
        final Kind kind;

        /** Falló la conexión (y no un rechazo del servidor). */
        boolean isConnectivity() { return getCause() != null || kind == Kind.SERVER; }

        RequestFailure(Kind kind) {
            this.kind = kind;
        }

        RequestFailure(Kind kind, Throwable cause) {
            super(cause);
            this.kind = kind;
        }
    }

    private void stopForegroundCompat() {
        try {
            if (Build.VERSION.SDK_INT >= 24) stopForeground(STOP_FOREGROUND_REMOVE); else stopForeground(true);
        } catch (RuntimeException ignored) {}
    }

    @Override public void onDestroy() {
        if (instance == this) instance = null;
        if (watchdog != null) watchdog.cancel(true);
        if (providerReceiverRegistered) {
            try { unregisterReceiver(providerReceiver); } catch (RuntimeException ignored) {}
            providerReceiverRegistered = false;
        }
        if (wakeLock != null && wakeLock.isHeld()) {
            try { wakeLock.release(); } catch (RuntimeException ignored) {}
        }
        if (manager != null) manager.removeUpdates(listener);
        if (fused != null) {
            try { fused.removeLocationUpdates(fusedCallback); } catch (RuntimeException ignored) {}
        }
        if (tripPoll != null) tripPoll.cancel(true);
        if (connectivity != null && connectivityCallback != null && Build.VERSION.SDK_INT >= 21) {
            try { connectivity.unregisterNetworkCallback(connectivityCallback); } catch (RuntimeException ignored) {}
        }
        network.shutdownNow();
        super.onDestroy();
    }
    @Override public IBinder onBind(Intent intent) { return null; }
}
