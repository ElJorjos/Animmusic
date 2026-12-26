package local.animmusic.app;

import android.Manifest;
import android.app.Activity;
import android.app.AlertDialog;
import android.content.ActivityNotFoundException;
import android.content.DialogInterface;
import android.content.Intent;
import android.content.SharedPreferences;
import android.content.pm.PackageManager;
import android.graphics.Bitmap;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.text.InputType;
import android.view.Gravity;
import android.view.View;
import android.view.ViewGroup;
import android.webkit.CookieManager;
import android.webkit.JavascriptInterface;
import android.webkit.RenderProcessGoneDetail;
import android.webkit.WebChromeClient;
import android.webkit.WebResourceError;
import android.webkit.WebResourceRequest;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.widget.Button;
import android.widget.EditText;
import android.widget.FrameLayout;
import android.widget.LinearLayout;
import android.widget.TextView;

/** Muestra animmusic y le pasa a ServicioMusica lo que suena, para que siga con la pantalla apagada. */
public class PantallaPrincipal extends Activity {
    private static PantallaPrincipal actual;

    private WebView web;
    private LinearLayout sinRed;
    private boolean fallo;

    /** Orden que llega de la notificación, los audífonos o la pantalla de bloqueo. */
    static void ordenar(final String accion, final double valor) {
        final PantallaPrincipal p = actual;
        if (p == null) return;
        p.runOnUiThread(new Runnable() {
            @Override public void run() {
                if (p.web != null) p.web.evaluateJavascript("window.ordenNativa && ordenNativa('" + accion + "'," + valor + ")", null);
            }
        });
    }

    @Override protected void onCreate(Bundle estado) {
        super.onCreate(estado);
        actual = this;
        FrameLayout raiz = new FrameLayout(this);
        web = new WebView(this);
        web.setBackgroundColor(getColor(R.color.fondo));
        raiz.addView(web, new FrameLayout.LayoutParams(-1, -1));
        sinRed = crearAvisoSinRed();
        raiz.addView(sinRed, new FrameLayout.LayoutParams(-1, -1));
        setContentView(raiz);

        WebSettings a = web.getSettings();
        a.setJavaScriptEnabled(true);
        a.setDomStorageEnabled(true);
        a.setMediaPlaybackRequiresUserGesture(false);
        a.setAllowFileAccess(false);
        a.setAllowContentAccess(false);
        web.setRendererPriorityPolicy(WebView.RENDERER_PRIORITY_IMPORTANT, false);
        web.addJavascriptInterface(new Puente(), "Nativa");
        web.setWebChromeClient(new WebChromeClient());
        web.setWebViewClient(new Cliente());
        recargar();

        if (Build.VERSION.SDK_INT >= 33 && checkSelfPermission(Manifest.permission.POST_NOTIFICATIONS) != PackageManager.PERMISSION_GRANTED) {
            requestPermissions(new String[] {Manifest.permission.POST_NOTIFICATIONS}, 1);
        }
    }

    private SharedPreferences ajustes() { return getSharedPreferences("animmusic", MODE_PRIVATE); }
    private String servidor() { return ajustes().getString("servidor", getString(R.string.servidor)); }

    private void recargar() {
        if (servidor().isEmpty()) {
            sinRed.setVisibility(View.VISIBLE);
            pedirServidor();
            return;
        }
        fallo = false;
        web.loadUrl(servidor());
    }

    private LinearLayout crearAvisoSinRed() {
        LinearLayout caja = new LinearLayout(this);
        caja.setOrientation(LinearLayout.VERTICAL);
        caja.setGravity(Gravity.CENTER);
        caja.setBackgroundColor(getColor(R.color.fondo));
        int m = (int) (28 * getResources().getDisplayMetrics().density);
        caja.setPadding(m, m, m, m);
        TextView t = new TextView(this);
        t.setText("No pude abrir animmusic.\nRevisa la dirección, la conexión y tu VPN (por ejemplo Tailscale), si usas una.");
        t.setTextSize(17);
        t.setTextColor(0xFFF1ECF5);
        t.setGravity(Gravity.CENTER);
        t.setPadding(0, 0, 0, m);
        caja.addView(t);
        Button reintentar = new Button(this);
        reintentar.setText("Reintentar");
        reintentar.setOnClickListener(new View.OnClickListener() { @Override public void onClick(View v) { recargar(); } });
        caja.addView(reintentar, new LinearLayout.LayoutParams(-1, -2));
        Button cambiar = new Button(this);
        cambiar.setText("Cambiar dirección");
        cambiar.setOnClickListener(new View.OnClickListener() { @Override public void onClick(View v) { pedirServidor(); } });
        caja.addView(cambiar, new LinearLayout.LayoutParams(-1, -2));
        caja.setVisibility(View.GONE);
        return caja;
    }

    private void pedirServidor() {
        final EditText campo = new EditText(this);
        campo.setInputType(InputType.TYPE_CLASS_TEXT | InputType.TYPE_TEXT_VARIATION_URI);
        campo.setHint("https://…");
        campo.setText(servidor());
        new AlertDialog.Builder(this).setTitle("Dirección de animmusic").setView(campo)
            .setNegativeButton("Cancelar", null)
            .setPositiveButton("Guardar", new DialogInterface.OnClickListener() {
                @Override public void onClick(DialogInterface d, int cual) {
                    String u = campo.getText().toString().trim();
                    if (!u.startsWith("http://") && !u.startsWith("https://")) u = "https://" + u;
                    if (Uri.parse(u).getHost() == null) return;
                    ajustes().edit().putString("servidor", u).apply();
                    recargar();
                }
            }).show();
    }

    @Override public void onBackPressed() {
        if (web.canGoBack() && sinRed.getVisibility() != View.VISIBLE) web.goBack();
        else moveTaskToBack(true);   // no cierra: la música sigue
    }

    @Override protected void onPause() {
        super.onPause();
        CookieManager.getInstance().flush();   // no se pausa el WebView, para que siga sonando
    }

    @Override protected void onDestroy() {
        if (actual == this) actual = null;
        stopService(new Intent(this, ServicioMusica.class));
        ((ViewGroup) web.getParent()).removeView(web);
        web.destroy();
        web = null;
        super.onDestroy();
    }

    private class Cliente extends WebViewClient {
        @Override public boolean shouldOverrideUrlLoading(WebView v, WebResourceRequest r) {
            Uri u = r.getUrl();
            if (!r.isForMainFrame() || String.valueOf(u.getHost()).equals(Uri.parse(servidor()).getHost())) return false;
            if ("http".equals(u.getScheme()) || "https".equals(u.getScheme())) {
                try { startActivity(new Intent(Intent.ACTION_VIEW, u)); } catch (ActivityNotFoundException e) { /* sin navegador */ }
            }
            return true;
        }
        @Override public void onPageStarted(WebView v, String url, Bitmap icono) { fallo = false; }
        @Override public void onReceivedError(WebView v, WebResourceRequest r, WebResourceError e) {
            if (r.isForMainFrame()) { fallo = true; sinRed.setVisibility(View.VISIBLE); }
        }
        @Override public void onPageFinished(WebView v, String url) { if (!fallo) sinRed.setVisibility(View.GONE); }
        @Override public boolean onRenderProcessGone(WebView v, RenderProcessGoneDetail d) {
            recreate();   // Android cerró el motor web por memoria: se abre de nuevo en vez de caerse
            return true;
        }
    }

    /** Lo que la página puede pedirle a la app (window.Nativa). */
    private class Puente {
        @JavascriptInterface public void estado(String titulo, String artista, String album, String portada,
                                                boolean sonando, double posicion, double duracion) {
            String base = servidor();
            String host = Uri.parse(portada).getHost();
            boolean propia = host != null && host.equals(Uri.parse(base).getHost());   // la cookie solo va al servidor propio
            Intent i = new Intent(PantallaPrincipal.this, ServicioMusica.class).setAction(ServicioMusica.ESTADO)
                .putExtra("titulo", titulo).putExtra("artista", artista).putExtra("album", album)
                .putExtra("portada", propia ? portada : "").putExtra("cookie", propia ? CookieManager.getInstance().getCookie(portada) : "")
                .putExtra("sonando", sonando).putExtra("posicion", (long) (posicion * 1000)).putExtra("duracion", (long) (duracion * 1000));
            ServicioMusica.enviar(PantallaPrincipal.this, i, sonando);
        }
        @JavascriptInterface public void cambiarServidor() {
            runOnUiThread(new Runnable() { @Override public void run() { pedirServidor(); } });
        }
    }
}
