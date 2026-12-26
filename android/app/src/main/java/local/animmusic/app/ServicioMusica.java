package local.animmusic.app;

import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.app.Service;
import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;
import android.content.IntentFilter;
import android.graphics.Bitmap;
import android.graphics.BitmapFactory;
import android.graphics.drawable.Icon;
import android.media.AudioManager;
import android.media.MediaMetadata;
import android.media.session.MediaSession;
import android.media.session.PlaybackState;
import android.net.wifi.WifiManager;
import android.os.Handler;
import android.os.IBinder;
import android.os.Looper;
import android.os.PowerManager;
import android.util.Log;

import java.io.InputStream;
import java.net.HttpURLConnection;
import java.net.URL;

/** Mantiene viva la música en segundo plano y muestra los controles del sistema. */
public class ServicioMusica extends Service {
    static final String ESTADO = "estado";
    private static final String CANAL = "musica";
    private static final int AVISO = 1;
    private static boolean vivo;

    private final Handler hilo = new Handler(Looper.getMainLooper());
    private MediaSession sesion;
    private PowerManager.WakeLock despierto;
    private WifiManager.WifiLock wifi;
    private String titulo = "animmusic", artista = "", album = "", portada = "";
    private Bitmap imagen;
    private boolean sonando;
    private long duracion;

    private final BroadcastReceiver audifonos = new BroadcastReceiver() {
        @Override public void onReceive(Context c, Intent i) { PantallaPrincipal.ordenar("pausa", 0); }
    };
    private final Runnable soltar = new Runnable() { @Override public void run() { soltarBloqueos(); } };
    private final Runnable descansar = new Runnable() { @Override public void run() { stopForeground(STOP_FOREGROUND_DETACH); } };

    static void enviar(Context c, Intent i, boolean sonando) {
        try {
            if (vivo) c.startService(i);
            else if (sonando) c.startForegroundService(i);
        } catch (IllegalStateException e) {   // Android no dejó iniciarlo desde segundo plano
            Log.w("animmusic", "No se pudo iniciar el servicio", e);
        }
    }

    @Override public void onCreate() {
        super.onCreate();
        vivo = true;
        NotificationChannel canal = new NotificationChannel(CANAL, "Música", NotificationManager.IMPORTANCE_LOW);
        canal.setShowBadge(false);
        getSystemService(NotificationManager.class).createNotificationChannel(canal);
        sesion = new MediaSession(this, "animmusic");
        sesion.setCallback(new MediaSession.Callback() {
            @Override public void onPlay() { PantallaPrincipal.ordenar("play", 0); }
            @Override public void onPause() { PantallaPrincipal.ordenar("pausa", 0); }
            @Override public void onStop() { PantallaPrincipal.ordenar("pausa", 0); }
            @Override public void onSkipToNext() { PantallaPrincipal.ordenar("siguiente", 0); }
            @Override public void onSkipToPrevious() { PantallaPrincipal.ordenar("anterior", 0); }
            @Override public void onSeekTo(long ms) { PantallaPrincipal.ordenar("saltar", ms / 1000.0); }
        });
        sesion.setSessionActivity(abrirApp());
        sesion.setActive(true);
        despierto = getSystemService(PowerManager.class).newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "animmusic:musica");
        despierto.setReferenceCounted(false);
        wifi = ((WifiManager) getApplicationContext().getSystemService(WIFI_SERVICE)).createWifiLock(WifiManager.WIFI_MODE_FULL_HIGH_PERF, "animmusic:musica");
        wifi.setReferenceCounted(false);
        registerReceiver(audifonos, new IntentFilter(AudioManager.ACTION_AUDIO_BECOMING_NOISY));
    }

    @Override public int onStartCommand(Intent i, int flags, int id) {
        if (i == null) { stopSelf(); return START_NOT_STICKY; }
        String accion = i.getAction();
        if (!ESTADO.equals(accion)) {   // botones de la notificación
            PantallaPrincipal.ordenar(accion, 0);
            return START_NOT_STICKY;
        }
        titulo = i.getStringExtra("titulo");
        artista = i.getStringExtra("artista");
        album = i.getStringExtra("album");
        sonando = i.getBooleanExtra("sonando", false);
        duracion = i.getLongExtra("duracion", 0);
        String nueva = i.getStringExtra("portada");
        if (!nueva.equals(portada)) { portada = nueva; imagen = null; cargarPortada(nueva, i.getStringExtra("cookie")); }

        sesion.setPlaybackState(new PlaybackState.Builder()
            .setActions(PlaybackState.ACTION_PLAY | PlaybackState.ACTION_PAUSE | PlaybackState.ACTION_PLAY_PAUSE | PlaybackState.ACTION_STOP
                | PlaybackState.ACTION_SKIP_TO_NEXT | PlaybackState.ACTION_SKIP_TO_PREVIOUS | PlaybackState.ACTION_SEEK_TO)
            .setState(sonando ? PlaybackState.STATE_PLAYING : PlaybackState.STATE_PAUSED, i.getLongExtra("posicion", 0), sonando ? 1f : 0f)
            .build());
        ponerDatos();

        hilo.removeCallbacks(soltar);
        hilo.removeCallbacks(descansar);
        if (sonando) {
            despierto.acquire(6 * 3600 * 1000L);
            wifi.acquire();
        } else {   // entre canción y canción hay pausas cortas: se espera antes de soltar
            hilo.postDelayed(soltar, 30 * 1000L);
            hilo.postDelayed(descansar, 10 * 60 * 1000L);
        }
        try {
            startForeground(AVISO, aviso());
        } catch (IllegalStateException e) {
            Log.w("animmusic", "Sin primer plano", e);
            avisar();
        }
        return START_NOT_STICKY;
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
                    hilo.post(new Runnable() {
                        @Override public void run() {
                            if (!vivo || b == null || !url.equals(portada)) return;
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
        PendingIntent p = PendingIntent.getService(this, 0, new Intent(this, ServicioMusica.class).setAction(accion), PendingIntent.FLAG_IMMUTABLE);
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
        if (wifi.isHeld()) wifi.release();
    }

    @Override public void onDestroy() {
        vivo = false;
        hilo.removeCallbacksAndMessages(null);
        soltarBloqueos();
        unregisterReceiver(audifonos);
        sesion.release();
        getSystemService(NotificationManager.class).cancel(AVISO);
        super.onDestroy();
    }

    @Override public IBinder onBind(Intent i) { return null; }
}
