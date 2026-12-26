package local.animmusic.app;

import android.annotation.SuppressLint;
import android.content.ActivityNotFoundException;
import android.content.Context;
import android.content.Intent;
import android.content.MutableContextWrapper;
import android.graphics.Bitmap;
import android.net.Uri;
import android.os.Handler;
import android.os.Looper;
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

/**
 * El WebView donde vive el reproductor. No pertenece a la pantalla: así puede sonar aunque la pantalla
 * no exista, por ejemplo al pulsar play en los audífonos horas después. Todo se usa desde el hilo principal.
 */
final class Motor {
    private static final Handler HILO = new Handler(Looper.getMainLooper());
    private static Context app;
    private static MutableContextWrapper contexto;
    private static WebView web;
    private static boolean listo;       // la página ya cargó su cola y avisó qué canción tiene
    private static String pendiente;    // orden que espera a que la página esté lista
    static boolean fallo;
    static PantallaPrincipal pantalla;

    private Motor() { }

    static String servidor(Context c) {
        return c.getSharedPreferences("animmusic", Context.MODE_PRIVATE).getString("servidor", c.getString(R.string.servidor));
    }

    static boolean existe() { return web != null; }
    static boolean estaListo() { return web != null && listo; }

    @SuppressLint("SetJavaScriptEnabled")
    static WebView obtener(Context c) {
        if (web != null) return web;
        app = c.getApplicationContext();
        contexto = new MutableContextWrapper(app);
        web = new WebView(contexto);
        web.setBackgroundColor(app.getColor(R.color.fondo));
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
        cargar();
        return web;
    }

    static void cargar() {
        listo = false;
        fallo = false;
        String s = servidor(app);
        if (!s.isEmpty()) web.loadUrl(s);
    }

    static void mostrarEn(PantallaPrincipal p, ViewGroup caja) {
        obtener(p);
        soltarDePadre();
        contexto.setBaseContext(p);   // los diálogos de la página necesitan una pantalla
        pantalla = p;
        caja.addView(web, 0, new ViewGroup.LayoutParams(-1, -1));
    }

    static void ocultarDe(PantallaPrincipal p) {
        if (pantalla != p) return;
        pantalla = null;
        soltarDePadre();
        if (contexto != null) contexto.setBaseContext(app);
    }

    private static void soltarDePadre() {
        if (web != null && web.getParent() != null) ((ViewGroup) web.getParent()).removeView(web);
    }

    static void destruir() {
        listo = false;
        pendiente = null;
        if (web == null) return;
        soltarDePadre();
        web.destroy();
        web = null;
    }

    /** Orden de la notificación, los audífonos, el carro o la pantalla de bloqueo. */
    static void ordenar(Context c, String accion, double valor) {
        obtener(c);
        if (listo) {
            web.evaluateJavascript("window.ordenNativa && ordenNativa('" + accion + "'," + valor + ")", null);
        } else if (!"pausa".equals(accion)) {
            pendiente = accion;
            if (fallo) cargar();   // antes no había red: se intenta de nuevo
        } else {
            pendiente = null;
        }
    }

    static void olvidarPendiente() { pendiente = null; }

    private static void quedoListo() {
        listo = true;
        if (pendiente == null) return;
        String accion = pendiente;
        pendiente = null;
        ordenar(app, accion, 0);
    }

    private static class Cliente extends WebViewClient {
        @Override public boolean shouldOverrideUrlLoading(WebView v, WebResourceRequest r) {
            Uri u = r.getUrl();
            if (!r.isForMainFrame() || String.valueOf(u.getHost()).equals(Uri.parse(servidor(app)).getHost())) return false;
            if ("http".equals(u.getScheme()) || "https".equals(u.getScheme())) {
                try { app.startActivity(new Intent(Intent.ACTION_VIEW, u).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)); }
                catch (ActivityNotFoundException e) { /* sin navegador */ }
            }
            return true;
        }
        @Override public void onPageStarted(WebView v, String url, Bitmap icono) { fallo = false; listo = false; }
        @Override public void onReceivedError(WebView v, WebResourceRequest r, WebResourceError e) {
            if (!r.isForMainFrame()) return;
            fallo = true;
            if (pantalla != null) pantalla.mostrarAviso(true);
        }
        @Override public void onPageFinished(WebView v, String url) {
            if (!fallo && pantalla != null) pantalla.mostrarAviso(false);
        }
        @Override public boolean onRenderProcessGone(WebView v, RenderProcessGoneDetail d) {
            if (v != web) return true;
            PantallaPrincipal p = pantalla;   // Android cerró el motor web por memoria: se abre otro
            boolean seguia = ServicioMusica.estaSonando();
            destruir();
            if (p != null) p.ponerWeb();
            if (seguia) ordenar(app, "play", 0);
            return true;
        }
    }

    /** Lo que la página puede pedirle a la app (window.Nativa). Llega por otro hilo. */
    private static class Puente {
        @JavascriptInterface public void estado(final String titulo, final String artista, final String album, final String portada,
                                                final boolean sonando, final double posicion, final double duracion) {
            HILO.post(new Runnable() {
                @Override public void run() {
                    if (web == null) return;
                    String host = Uri.parse(portada).getHost();
                    boolean propia = host != null && host.equals(Uri.parse(servidor(app)).getHost());   // la cookie solo va al servidor propio
                    ServicioMusica.enviar(app, new Intent(app, ServicioMusica.class).setAction(ServicioMusica.ESTADO)
                        .putExtra("titulo", titulo).putExtra("artista", artista).putExtra("album", album)
                        .putExtra("portada", propia ? portada : "").putExtra("cookie", propia ? CookieManager.getInstance().getCookie(portada) : "")
                        .putExtra("sonando", sonando).putExtra("posicion", (long) (posicion * 1000)).putExtra("duracion", (long) (duracion * 1000)), sonando);
                    if (!listo) quedoListo();
                }
            });
        }
        @JavascriptInterface public void cambiarServidor() {
            HILO.post(new Runnable() { @Override public void run() { if (pantalla != null) pantalla.pedirServidor(); } });
        }
    }
}
