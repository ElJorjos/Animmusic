package local.animmusic.app;

import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.content.BroadcastReceiver;
import android.content.ComponentName;
import android.content.Context;
import android.content.Intent;
import android.content.IntentFilter;
import android.content.SharedPreferences;
import android.content.pm.ApplicationInfo;
import android.content.pm.PackageManager;
import android.graphics.Bitmap;
import android.graphics.BitmapFactory;
import android.graphics.drawable.Icon;
import android.media.AudioManager;
import android.media.MediaDescription;
import android.media.MediaMetadata;
import android.media.browse.MediaBrowser;
import android.media.session.MediaSession;
import android.media.session.PlaybackState;
import android.os.Build;
import android.os.Bundle;
import android.os.Handler;
import android.os.Looper;
import android.os.PowerManager;
import android.service.media.MediaBrowserService;
import android.util.Log;

import java.io.File;
import java.io.FileOutputStream;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.List;

/**
 * Mantiene viva la música en segundo plano y muestra los controles del sistema. Al ser un MediaBrowserService,
 * Android la reconoce como app de música y ofrece retomar la última canción aunque la app se haya cerrado.
 */
public class ServicioMusica extends MediaBrowserService {
    static final String ESTADO = "estado";
    private static final String CANAL = "musica";
    private static final int AVISO = 1;
    private static final long DESCANSO = 3 * 3600 * 1000L;
    private static final String RAIZ = "raiz", VACIA = "vacia";
    private static ServicioMusica vivo;
    private static boolean primerPlano;
    private static int turnos;   // el inicio del servicio tarda: evita que un estado viejo pise a uno nuevo
    private int ultimoTurno;

    private final Handler hilo = new Handler(Looper.getMainLooper());
    private MediaSession sesion;
    private PowerManager.WakeLock despierto;
    private String titulo = "animmusic", artista = "", album = "", portada = "?";
    private Bitmap imagen;
    private boolean sonando;
    private long duracion;

    private final BroadcastReceiver audifonos = new BroadcastReceiver() {
        @Override public void onReceive(Context c, Intent i) { ordenar("pausa", 0); }
    };
    private final Runnable soltar = new Runnable() { @Override public void run() { soltarBloqueos(); } };
    private final Runnable descansar = new Runnable() { @Override public void run() { salirDePrimerPlano(); } };
    private final Runnable rendirse = new Runnable() {   // la página no cargó (sin red o sin sesión)
        @Override public void run() {
            Motor.olvidarPendiente();
            if (!sonando) { soltarBloqueos(); salirDePrimerPlano(); }
        }
    };

    static boolean estaSonando() { return vivo != null && vivo.sonando; }

    /** Estado que manda la página. */
    static void enviar(Context c, Intent i, boolean sonando) {
        i.putExtra("turno", ++turnos);
        if (sonando && !primerPlano && arrancar(c, i)) return;
        if (vivo != null) vivo.recibir(i);
    }

    /** Play cuando la app estaba dormida o cerrada. */
    static void despertar(Context c) { arrancar(c, new Intent(c, ServicioMusica.class).setAction("play")); }

    private static boolean arrancar(Context c, Intent i) {
        try {
            c.startForegroundService(i);
            return true;
        } catch (IllegalStateException e) {   // Android no dejó iniciarlo desde segundo plano
            Log.w("animmusic", "No se pudo iniciar el servicio", e);
            return false;
        }
    }

    @Override public void onCreate() {
        super.onCreate();
        vivo = this;
        recordar();
        NotificationChannel canal = new NotificationChannel(CANAL, "Música", NotificationManager.IMPORTANCE_LOW);
        canal.setShowBadge(false);
        getSystemService(NotificationManager.class).createNotificationChannel(canal);
        sesion = new MediaSession(this, "animmusic");
        sesion.setCallback(new MediaSession.Callback() {
            @Override public void onPlay() { if (primerPlano) ordenar("play", 0); else despertar(ServicioMusica.this); }
            @Override public void onPause() { ordenar("pausa", 0); }
            @Override public void onStop() { ordenar("pausa", 0); }
            @Override public void onSkipToNext() { ordenar("siguiente", 0); }
            @Override public void onSkipToPrevious() { ordenar("anterior", 0); }
            @Override public void onSeekTo(long ms) { ordenar("saltar", ms / 1000.0); }
        });
        sesion.setSessionActivity(abrirApp());
        ComponentName boton = new ComponentName(this, BotonMultimedia.class);
        if (Build.VERSION.SDK_INT >= 31) sesion.setMediaButtonBroadcastReceiver(boton);
        else sesion.setMediaButtonReceiver(PendingIntent.getBroadcast(this, 0, new Intent(Intent.ACTION_MEDIA_BUTTON).setComponent(boton), 0));
        setSessionToken(sesion.getSessionToken());
        ponerEstado(0);
        ponerDatos();
        sesion.setActive(true);
        despierto = getSystemService(PowerManager.class).newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "animmusic:musica");
        despierto.setReferenceCounted(false);
        registerReceiver(audifonos, new IntentFilter(AudioManager.ACTION_AUDIO_BECOMING_NOISY));
    }

    @Override public int onStartCommand(Intent i, int flags, int id) {
        if (i != null && ESTADO.equals(i.getAction())) {
            if (i.getIntExtra("turno", 0) > ultimoTurno) recibir(i);
            if (!primerPlano) {   // Android exige pasar a primer plano aunque ya se haya pausado
                irAPrimerPlano();
                hilo.postDelayed(descansar, DESCANSO);
            }
            return START_NOT_STICKY;
        }
        irAPrimerPlano();
        if (i == null || i.getAction() == null) { salirDePrimerPlano(); stopSelf(); return START_NOT_STICKY; }
        hilo.removeCallbacks(descansar);
        if (Motor.estaListo()) {
            if (!sonando) hilo.postDelayed(descansar, DESCANSO);
        } else {
            hilo.removeCallbacks(rendirse);
            hilo.postDelayed(rendirse, 45 * 1000L);
        }
        ordenar(i.getAction(), 0);
        return START_NOT_STICKY;
    }

    private void ordenar(String accion, double valor) {
        // sin esto el procesador puede volver a dormirse antes de que la música arranque
        if (!sonando && !"pausa".equals(accion)) {
            despierto.acquire(60 * 1000L);
            hilo.removeCallbacks(soltar);
            hilo.postDelayed(soltar, 60 * 1000L);
        }
        Motor.ordenar(this, accion, valor);
    }

    private void recibir(Intent i) {
        ultimoTurno = i.getIntExtra("turno", 0);
        titulo = i.getStringExtra("titulo");
        artista = i.getStringExtra("artista");
        album = i.getStringExtra("album");
        sonando = i.getBooleanExtra("sonando", false);
        duracion = i.getLongExtra("duracion", 0);
        String nueva = i.getStringExtra("portada");
        if (!nueva.equals(portada)) { portada = nueva; imagen = null; cargarPortada(nueva, i.getStringExtra("cookie")); }
        guardar();
        ponerEstado(i.getLongExtra("posicion", 0));
        ponerDatos();

        hilo.removeCallbacks(soltar);
        hilo.removeCallbacks(descansar);
        if (sonando) {
            hilo.removeCallbacks(rendirse);
            despierto.acquire(2 * 3600 * 1000L);   // se renueva con cada canción
            irAPrimerPlano();
        } else if (primerPlano) {   // tras una pausa corta debe seguir al instante: se espera antes de soltar
            hilo.postDelayed(soltar, 5 * 60 * 1000L);
            hilo.postDelayed(descansar, DESCANSO);
            avisar();
        }
    }

    private void irAPrimerPlano() {
        try {
            startForeground(AVISO, aviso());
            primerPlano = true;
        } catch (IllegalStateException e) {
            Log.w("animmusic", "Sin primer plano", e);
            avisar();
        }
    }

    /** Deja el aviso visible, pero permite que Android cierre la app si necesita memoria. */
    private void salirDePrimerPlano() {
        primerPlano = false;
        stopForeground(STOP_FOREGROUND_DETACH);
        avisar();
    }

    private void ponerEstado(long posicion) {
        sesion.setPlaybackState(new PlaybackState.Builder()
            .setActions(PlaybackState.ACTION_PLAY | PlaybackState.ACTION_PAUSE | PlaybackState.ACTION_PLAY_PAUSE | PlaybackState.ACTION_STOP
                | PlaybackState.ACTION_SKIP_TO_NEXT | PlaybackState.ACTION_SKIP_TO_PREVIOUS | PlaybackState.ACTION_SEEK_TO)
            .setState(sonando ? PlaybackState.STATE_PLAYING : PlaybackState.STATE_PAUSED, posicion, sonando ? 1f : 0f)
            .build());
    }

    // ---- última canción, para ofrecer retomarla
    private SharedPreferences ultima() { return getSharedPreferences("ultima", MODE_PRIVATE); }
    private File archivoPortada() { return new File(getFilesDir(), "portada.jpg"); }

    private void guardar() {
        ultima().edit().putString("titulo", titulo).putString("artista", artista).putString("album", album).putLong("duracion", duracion).apply();
    }
    private void recordar() {
        SharedPreferences u = ultima();
        titulo = u.getString("titulo", "animmusic");
        artista = u.getString("artista", "");
        album = u.getString("album", "");
        duracion = u.getLong("duracion", 0);
        imagen = BitmapFactory.decodeFile(archivoPortada().getPath());
    }

    @Override public BrowserRoot onGetRoot(String paquete, int uid, Bundle pistas) {
        if (!esDelSistema(paquete, uid)) return null;
        if (!ultima().contains("titulo")) return new BrowserRoot(VACIA, null);
        Bundle extra = new Bundle();
        if (pistas != null && pistas.getBoolean(BrowserRoot.EXTRA_RECENT)) extra.putBoolean(BrowserRoot.EXTRA_RECENT, true);
        return new BrowserRoot(RAIZ, extra);
    }

    @Override public void onLoadChildren(String padre, Result<List<MediaBrowser.MediaItem>> r) {
        List<MediaBrowser.MediaItem> lista = new ArrayList<>();
        if (RAIZ.equals(padre)) {
            lista.add(new MediaBrowser.MediaItem(new MediaDescription.Builder().setMediaId("ultima")
                .setTitle(titulo).setSubtitle(artista.isEmpty() ? "animmusic" : artista).setIconBitmap(imagen).build(), MediaBrowser.MediaItem.FLAG_PLAYABLE));
        }
        r.sendResult(lista);
    }

    /** Solo el propio sistema (pantalla de bloqueo, Bluetooth) puede ver la última canción. */
    private boolean esDelSistema(String paquete, int uid) {
        PackageManager pm = getPackageManager();
        String[] suyos = pm.getPackagesForUid(uid);
        if (suyos == null || !Arrays.asList(suyos).contains(paquete)) return false;
        if (paquete.equals(getPackageName())) return true;
        try {
            return (pm.getApplicationInfo(paquete, 0).flags & ApplicationInfo.FLAG_SYSTEM) != 0;
        } catch (PackageManager.NameNotFoundException e) {
            return false;
        }
    }

    /**
     * Se deslizó la app fuera de recientes. Aunque esté en pausa se conserva la sesión: si se cierra, Android
     * le manda el play de los audífonos a la siguiente app de música que siga abierta.
     */
    @Override public void onTaskRemoved(Intent i) {
        if (sonando) return;
        irAPrimerPlano();
        hilo.removeCallbacks(descansar);
        hilo.postDelayed(descansar, DESCANSO);
    }

    private void ponerDatos() {
        MediaMetadata.Builder m = new MediaMetadata.Builder()
            .putString(MediaMetadata.METADATA_KEY_TITLE, titulo)
            .putString(MediaMetadata.METADATA_KEY_ARTIST, artista)
            .putString(MediaMetadata.METADATA_KEY_ALBUM, album)
            .putLong(MediaMetadata.METADATA_KEY_DURATION, duracion);
        if (imagen != null) m.putBitmap(MediaMetadata.METADATA_KEY_ALBUM_ART, imagen);
        sesion.setMetadata(m.build());
    }

    private void cargarPortada(final String url, final String cookie) {
        if (url.isEmpty()) return;
        new Thread(new Runnable() {
            @Override public void run() {
                try {
                    HttpURLConnection c = (HttpURLConnection) new URL(url).openConnection();
                    c.setConnectTimeout(8000);
                    c.setReadTimeout(8000);
                    c.setInstanceFollowRedirects(false);
                    if (cookie != null) c.setRequestProperty("Cookie", cookie);
                    final Bitmap b;
                    try (InputStream e = c.getInputStream()) { b = BitmapFactory.decodeStream(e); } finally { c.disconnect(); }
                    if (b == null) return;
                    try (OutputStream o = new FileOutputStream(archivoPortada())) { b.compress(Bitmap.CompressFormat.JPEG, 88, o); }
                    hilo.post(new Runnable() {
                        @Override public void run() {
                            if (vivo != ServicioMusica.this || !url.equals(portada)) return;
                            imagen = b;
                            ponerDatos();
                            avisar();
                        }
                    });
                } catch (Exception e) {
                    Log.w("animmusic", "Sin portada", e);
                }
            }
        }).start();
    }

    private void avisar() { getSystemService(NotificationManager.class).notify(AVISO, aviso()); }

    private PendingIntent abrirApp() {
        return PendingIntent.getActivity(this, 0, new Intent(this, PantallaPrincipal.class), PendingIntent.FLAG_IMMUTABLE);
    }

    private Notification.Action boton(int icono, String texto, String accion) {
        PendingIntent p = PendingIntent.getForegroundService(this, 0, new Intent(this, ServicioMusica.class).setAction(accion), PendingIntent.FLAG_IMMUTABLE);
        return new Notification.Action.Builder(Icon.createWithResource(this, icono), texto, p).build();
    }

    private Notification aviso() {
        return new Notification.Builder(this, CANAL)
            .setSmallIcon(R.drawable.ic_nota)
            .setContentTitle(titulo).setContentText(artista).setLargeIcon(imagen)
            .setContentIntent(abrirApp())
            .setVisibility(Notification.VISIBILITY_PUBLIC)
            .setOngoing(sonando)
            .setShowWhen(false)
            .addAction(boton(R.drawable.ic_ant, "Anterior", "anterior"))
            .addAction(sonando ? boton(R.drawable.ic_pausa, "Pausar", "pausa") : boton(R.drawable.ic_play, "Reproducir", "play"))
            .addAction(boton(R.drawable.ic_sig, "Siguiente", "siguiente"))
            .setStyle(new Notification.MediaStyle().setMediaSession(sesion.getSessionToken()).setShowActionsInCompactView(0, 1, 2))
            .build();
    }

    private void soltarBloqueos() {
        if (despierto.isHeld()) despierto.release();
    }

    @Override public void onDestroy() {
        vivo = null;
        primerPlano = false;
        hilo.removeCallbacksAndMessages(null);
        soltarBloqueos();
        unregisterReceiver(audifonos);
        sesion.release();
        super.onDestroy();
    }
}
