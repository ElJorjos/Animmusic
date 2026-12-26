package local.animmusic.app;

import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;
import android.view.KeyEvent;

/** Recibe el botón de play de los audífonos o del carro cuando la app ya estaba cerrada. */
public class BotonMultimedia extends BroadcastReceiver {
    @Override public void onReceive(Context c, Intent i) {
        if (!Intent.ACTION_MEDIA_BUTTON.equals(i.getAction())) return;
        KeyEvent t = i.getParcelableExtra(Intent.EXTRA_KEY_EVENT);
        if (t == null || t.getAction() != KeyEvent.ACTION_DOWN || t.getRepeatCount() > 0) return;
        switch (t.getKeyCode()) {
            case KeyEvent.KEYCODE_MEDIA_PLAY:
            case KeyEvent.KEYCODE_MEDIA_PLAY_PAUSE:
            case KeyEvent.KEYCODE_HEADSETHOOK:
                ServicioMusica.despertar(c);
                break;
            default:
                break;
        }
    }
}
