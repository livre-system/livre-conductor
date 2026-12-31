package com.livre.conductor;

import android.content.Context;
import android.content.SharedPreferences;

import org.json.JSONArray;
import org.json.JSONException;
import org.json.JSONObject;

/**
 * Puntos del recorrido tomados sin internet con la app en segundo plano.
 * Se guardan en el teléfono y se borran recién cuando el servidor los confirma,
 * igual que js/trace-queue.js con la app a la vista.
 */
final class TraceStore {
    static final int BATCH = 300;
    private static final int MAX_POINTS = 6000;
    private static final long MAX_AGE_MS = 24L * 60L * 60L * 1000L - 60_000L;
    private static final String POINTS = "points";
    private static final String TRIP = "trip";

    private TraceStore() {}

    /** Viaje en curso según el servidor; null cuando no hay. */
    static synchronized void rememberTrip(Context context, String tripId) {
        SharedPreferences prefs = prefs(context);
        if (tripId == null) prefs.edit().remove(TRIP).apply();
        else if (!tripId.equals(prefs.getString(TRIP, null))) prefs.edit().putString(TRIP, tripId).apply();
    }

    /** Sin viaje en curso no se guarda nada. */
    static synchronized void add(Context context, double latitude, double longitude, long at) {
        String trip = prefs(context).getString(TRIP, null);
        if (trip == null) return;
        JSONArray points = read(context);
        try {
            points.put(new JSONArray().put(trip).put(latitude).put(longitude).put(at));
        } catch (JSONException ignored) { return; }
        while (points.length() > MAX_POINTS) points.remove(0);
        write(context, points);
    }

    /** Próximo lote, todo del mismo viaje, o null si no queda nada. */
    static synchronized Batch next(Context context, long now) {
        JSONArray points = read(context);
        boolean expired = false;
        while (points.length() > 0 && now - points.optJSONArray(0).optLong(3) >= MAX_AGE_MS) {
            points.remove(0);
            expired = true;
        }
        if (expired) write(context, points);
        if (points.length() == 0) return null;
        String trip = points.optJSONArray(0).optString(0);
        JSONArray batch = new JSONArray();
        for (int i = 0; i < points.length() && i < BATCH; i++) {
            JSONArray point = points.optJSONArray(i);
            if (!trip.equals(point.optString(0))) break;
            batch.put(point);
        }
        return new Batch(trip, batch, now);
    }

    /** Los lotes salen del principio de la lista y los puntos nuevos entran al final. */
    static synchronized void remove(Context context, Batch batch) {
        JSONArray points = read(context);
        for (int i = 0; i < batch.size() && points.length() > 0; i++) {
            if (!points.optJSONArray(0).toString().equals(batch.points.optJSONArray(i).toString())) break;
            points.remove(0);
        }
        write(context, points);
    }

    static synchronized int size(Context context) { return read(context).length(); }

    private static JSONArray read(Context context) {
        try { return new JSONArray(prefs(context).getString(POINTS, "[]")); } catch (JSONException error) { return new JSONArray(); }
    }

    private static void write(Context context, JSONArray points) {
        prefs(context).edit().putString(POINTS, points.toString()).commit();
    }

    private static SharedPreferences prefs(Context context) {
        return context.getSharedPreferences("livre_trace", Context.MODE_PRIVATE);
    }

    static final class Batch {
        final String tripId;
        private final JSONArray points;
        private final long now;

        private Batch(String tripId, JSONArray points, long now) {
            this.tripId = tripId;
            this.points = points;
            this.now = now;
        }

        int size() { return points.length(); }

        /** El servidor recibe la antigüedad y no la hora: el reloj del teléfono puede estar mal. */
        String body(String deviceId) {
            JSONArray list = new JSONArray();
            try {
                for (int i = 0; i < points.length(); i++) {
                    JSONArray point = points.getJSONArray(i);
                    list.put(new JSONObject().put("latitude", point.getDouble(1)).put("longitude", point.getDouble(2))
                            .put("age_ms", Math.max(0L, now - point.getLong(3))));
                }
                return new JSONObject().put("device_id", deviceId).put("points", list).toString();
            } catch (JSONException error) {
                return "{}";
            }
        }
    }
}
