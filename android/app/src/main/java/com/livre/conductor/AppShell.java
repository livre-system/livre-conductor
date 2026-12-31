package com.livre.conductor;

import android.app.Activity;
import android.content.Context;
import android.graphics.Color;
import android.graphics.Typeface;
import android.graphics.drawable.GradientDrawable;
import android.graphics.drawable.RippleDrawable;
import android.content.res.ColorStateList;
import android.net.ConnectivityManager;
import android.net.Network;
import android.net.NetworkCapabilities;
import android.net.NetworkRequest;
import android.os.Build;
import android.view.Gravity;
import android.view.View;
import android.view.Window;
import android.view.WindowInsets;
import android.view.WindowInsetsController;
import android.widget.Button;
import android.widget.FrameLayout;
import android.widget.ImageView;
import android.widget.LinearLayout;
import android.widget.ProgressBar;
import android.widget.TextView;

/** Marco de la app: la web adentro, y encima la pantalla de carga o la de "sin conexión". */
final class AppShell extends FrameLayout {
    private static final int DARK = 0xFF07080A;
    private static final int LIGHT = 0xFFF4F5F7;
    private static final int BRAND = 0xFFF70254;

    private final LinearLayout cover;
    private final ProgressBar progress;
    private final TextView title;
    private final TextView detail;
    private final Button retry;
    private final Runnable reload;
    private final View web;
    private final ConnectivityManager connectivity;
    private ConnectivityManager.NetworkCallback callback;
    private boolean offline;

    AppShell(Context context, View web, Runnable reload) {
        super(context);
        this.reload = reload;
        this.web = web;
        addView(web, new LayoutParams(LayoutParams.MATCH_PARENT, LayoutParams.MATCH_PARENT));

        cover = new LinearLayout(context);
        cover.setOrientation(LinearLayout.VERTICAL);
        cover.setGravity(Gravity.CENTER);
        cover.setPadding(dp(32), dp(32), dp(32), dp(32));
        cover.setClickable(true);

        ImageView logo = new ImageView(context);
        logo.setImageResource(R.drawable.livre_logo);
        logo.setContentDescription(getResources().getString(R.string.app_name));
        cover.addView(logo, new LinearLayout.LayoutParams(dp(150), dp(100)));

        progress = new ProgressBar(context);
        progress.setIndeterminateTintList(ColorStateList.valueOf(BRAND));
        cover.addView(progress, margins(dp(32), dp(32), dp(28)));

        title = new TextView(context);
        title.setText("Sin conexión");
        title.setTextSize(22);
        title.setTypeface(Typeface.create("sans-serif-medium", Typeface.NORMAL));
        title.setGravity(Gravity.CENTER);
        cover.addView(title, margins(LayoutParams.WRAP_CONTENT, LayoutParams.WRAP_CONTENT, dp(28)));

        detail = new TextView(context);
        detail.setText("Revisá los datos o el wifi. Apenas vuelva internet, la app se abre sola.");
        detail.setTextSize(15);
        detail.setGravity(Gravity.CENTER);
        cover.addView(detail, margins(LayoutParams.WRAP_CONTENT, LayoutParams.WRAP_CONTENT, dp(8)));

        retry = new Button(context);
        retry.setText("Reintentar");
        retry.setAllCaps(false);
        retry.setTextColor(Color.WHITE);
        retry.setTextSize(16);
        GradientDrawable shape = new GradientDrawable();
        shape.setColor(BRAND);
        shape.setCornerRadius(dp(16));
        retry.setBackground(new RippleDrawable(ColorStateList.valueOf(0x40FFFFFF), shape, null));
        retry.setStateListAnimator(null);
        retry.setOnClickListener(view -> reload.run());
        cover.addView(retry, margins(dp(220), dp(52), dp(24)));

        addView(cover, new LayoutParams(LayoutParams.MATCH_PARENT, LayoutParams.MATCH_PARENT));
        showLoading();

        // Android 15 dibuja la app debajo de las barras y del teclado: se deja el lugar justo.
        setOnApplyWindowInsetsListener((view, insets) -> {
            if (Build.VERSION.SDK_INT < 30) return view.onApplyWindowInsets(insets);
            android.graphics.Insets bars = insets.getInsets(WindowInsets.Type.systemBars()
                    | WindowInsets.Type.displayCutout() | WindowInsets.Type.ime());
            setPadding(bars.left, bars.top, bars.right, bars.bottom);
            return WindowInsets.CONSUMED;
        });

        connectivity = (ConnectivityManager) context.getSystemService(Context.CONNECTIVITY_SERVICE);
        watchConnection();
    }

    void showLoading() {
        offline = false;
        cover.animate().cancel();
        cover.setAlpha(1f);
        cover.setVisibility(VISIBLE);
        progress.setVisibility(VISIBLE);
        setOfflineVisible(GONE);
    }

    void showApp() {
        offline = false;
        cover.animate().alpha(0f).setDuration(260).withEndAction(() -> cover.setVisibility(GONE)).start();
    }

    void showOffline() {
        showLoading();
        offline = true;
        progress.setVisibility(GONE);
        setOfflineVisible(VISIBLE);
    }

    boolean isOffline() { return offline; }

    private void setOfflineVisible(int visibility) {
        title.setVisibility(visibility);
        detail.setVisibility(visibility);
        retry.setVisibility(visibility);
    }

    @SuppressWarnings("deprecation")
    void applyTheme(Activity activity, boolean dark) {
        int background = dark ? DARK : LIGHT;
        setBackgroundColor(background);
        web.setBackgroundColor(background);
        cover.setBackgroundColor(background);
        title.setTextColor(dark ? Color.WHITE : 0xFF14161A);
        detail.setTextColor(dark ? 0xFFA6ABB5 : 0xFF5B616C);
        Window window = activity.getWindow();
        window.setStatusBarColor(background);
        // Antes de Android 8 los botones de abajo son siempre blancos.
        window.setNavigationBarColor(dark || Build.VERSION.SDK_INT < 26 ? DARK : LIGHT);
        if (Build.VERSION.SDK_INT >= 30) {
            WindowInsetsController controller = window.getInsetsController();
            int mask = WindowInsetsController.APPEARANCE_LIGHT_STATUS_BARS | WindowInsetsController.APPEARANCE_LIGHT_NAVIGATION_BARS;
            if (controller != null) controller.setSystemBarsAppearance(dark ? 0 : mask, mask);
        } else {
            int flags = dark ? 0 : View.SYSTEM_UI_FLAG_LIGHT_STATUS_BAR;
            if (!dark && Build.VERSION.SDK_INT >= 26) flags |= View.SYSTEM_UI_FLAG_LIGHT_NAVIGATION_BAR;
            window.getDecorView().setSystemUiVisibility(flags);
        }
    }

    private void watchConnection() {
        if (connectivity == null) return;
        callback = new ConnectivityManager.NetworkCallback() {
            @Override public void onAvailable(Network network) {
                postDelayed(() -> { if (offline) reload.run(); }, 1200);
            }
        };
        try {
            connectivity.registerNetworkCallback(new NetworkRequest.Builder()
                    .addCapability(NetworkCapabilities.NET_CAPABILITY_INTERNET).build(), callback);
        } catch (RuntimeException error) { callback = null; }
    }

    void release() {
        offline = false;
        if (callback == null) return;
        try { connectivity.unregisterNetworkCallback(callback); } catch (RuntimeException ignored) {}
        callback = null;
    }

    private LinearLayout.LayoutParams margins(int width, int height, int top) {
        LinearLayout.LayoutParams params = new LinearLayout.LayoutParams(width, height);
        params.topMargin = top;
        return params;
    }

    private int dp(int value) { return Math.round(value * getResources().getDisplayMetrics().density); }
}
