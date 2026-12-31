package com.livre.conductor;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertNull;

import android.content.Context;

import org.json.JSONObject;
import org.junit.Before;
import org.junit.Test;
import org.junit.runner.RunWith;
import org.robolectric.RobolectricTestRunner;
import org.robolectric.RuntimeEnvironment;
import org.robolectric.annotation.Config;

@RunWith(RobolectricTestRunner.class)
@Config(sdk = 34)
public class TraceStoreTest {
    private static final long NOW = 1_800_000_000_000L;
    private Context context;

    @Before public void setUp() { context = RuntimeEnvironment.getApplication(); }

    @Test public void sinViajeNoGuarda() {
        TraceStore.add(context, -38.7, -62.2, NOW);
        assertNull(TraceStore.next(context, NOW));
    }

    @Test public void mandaPorViajeEnOrdenYBorraSoloLoConfirmado() throws Exception {
        TraceStore.rememberTrip(context, "10");
        for (int i = 0; i < 301; i++) TraceStore.add(context, -38.7 - i / 1e5, -62.2, NOW + i * 1000L);
        TraceStore.rememberTrip(context, "11");
        TraceStore.add(context, -38.9, -62.3, NOW + 400_000L);
        TraceStore.Batch first = TraceStore.next(context, NOW + 500_000L);
        assertEquals("10", first.tripId);
        assertEquals(300, first.size());
        assertEquals(500_000L, new JSONObject(first.body("equipo-1")).getJSONArray("points").getJSONObject(0).getLong("age_ms"));
        TraceStore.add(context, -38.95, -62.3, NOW + 450_000L);
        TraceStore.remove(context, first);
        TraceStore.Batch second = TraceStore.next(context, NOW + 500_000L);
        assertEquals("10", second.tripId);
        assertEquals(1, second.size());
        TraceStore.remove(context, second);
        TraceStore.Batch third = TraceStore.next(context, NOW + 500_000L);
        assertEquals("11", third.tripId);
        assertEquals(2, third.size());
        TraceStore.remove(context, third);
        assertNull(TraceStore.next(context, NOW + 500_000L));
    }

    @Test public void descartaLoDeHaceMasDeUnDia() {
        TraceStore.rememberTrip(context, "10");
        TraceStore.add(context, -38.7, -62.2, NOW);
        assertNull(TraceStore.next(context, NOW + 24L * 60L * 60L * 1000L));
    }

    @Test public void soloLaWebDeLivreSeAbreAdentro() {
        assertEquals(true, MainActivity.isOwnPage(android.net.Uri.parse(BuildConfig.WEB_ORIGIN + "/?x=1")));
        assertEquals(false, MainActivity.isOwnPage(android.net.Uri.parse("https://maps.google.com/")));
        assertEquals(false, MainActivity.isOwnPage(android.net.Uri.parse("tel:2915550000")));
    }
}
