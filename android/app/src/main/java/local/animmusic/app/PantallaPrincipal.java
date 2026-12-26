package local.animmusic.app;

import android.Manifest;
import android.app.Activity;
import android.app.AlertDialog;
import android.content.DialogInterface;
import android.content.pm.PackageManager;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.text.InputType;
import android.view.Gravity;
import android.view.View;
import android.webkit.CookieManager;
import android.webkit.WebView;
import android.widget.Button;
import android.widget.EditText;
import android.widget.FrameLayout;
import android.widget.LinearLayout;
import android.widget.TextView;

/** Muestra el reproductor. Al cerrarse, Motor y ServicioMusica pueden seguir sonando sin ella. */
public class PantallaPrincipal extends Activity {
    private FrameLayout raiz;
    private LinearLayout aviso;

    @Override protected void onCreate(Bundle estado) {
        super.onCreate(estado);
        raiz = new FrameLayout(this);
        aviso = crearAviso();
        raiz.addView(aviso, new FrameLayout.LayoutParams(-1, -1));
        setContentView(raiz);
        if (Build.VERSION.SDK_INT >= 33 && checkSelfPermission(Manifest.permission.POST_NOTIFICATIONS) != PackageManager.PERMISSION_GRANTED) {
            requestPermissions(new String[] {Manifest.permission.POST_NOTIFICATIONS}, 1);
        }
    }

    @Override protected void onStart() {
        super.onStart();
        if (Motor.pantalla != this || !Motor.existe()) ponerWeb();
    }

    void ponerWeb() {
        Motor.mostrarEn(this, raiz);
        boolean sinDireccion = Motor.servidor(this).isEmpty();
        mostrarAviso(sinDireccion || Motor.fallo);
        if (sinDireccion) pedirServidor();
    }

    void mostrarAviso(boolean si) { aviso.setVisibility(si ? View.VISIBLE : View.GONE); }

    private LinearLayout crearAviso() {
        LinearLayout caja = new LinearLayout(this);
        caja.setOrientation(LinearLayout.VERTICAL);
        caja.setGravity(Gravity.CENTER);
        caja.setClickable(true);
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
        reintentar.setOnClickListener(new View.OnClickListener() {
            @Override public void onClick(View v) {
                if (Motor.servidor(PantallaPrincipal.this).isEmpty()) pedirServidor(); else Motor.cargar();
            }
        });
        caja.addView(reintentar, new LinearLayout.LayoutParams(-1, -2));
        Button cambiar = new Button(this);
        cambiar.setText("Cambiar dirección");
        cambiar.setOnClickListener(new View.OnClickListener() { @Override public void onClick(View v) { pedirServidor(); } });
        caja.addView(cambiar, new LinearLayout.LayoutParams(-1, -2));
        caja.setVisibility(View.GONE);
        return caja;
    }

    void pedirServidor() {
        if (isFinishing()) return;
        final EditText campo = new EditText(this);
        campo.setInputType(InputType.TYPE_CLASS_TEXT | InputType.TYPE_TEXT_VARIATION_URI);
        campo.setHint("https://…");
        campo.setText(Motor.servidor(this));
        new AlertDialog.Builder(this).setTitle("Dirección de animmusic").setView(campo)
            .setNegativeButton("Cancelar", null)
            .setPositiveButton("Guardar", new DialogInterface.OnClickListener() {
                @Override public void onClick(DialogInterface d, int cual) {
                    String u = campo.getText().toString().trim();
                    if (!u.startsWith("http://") && !u.startsWith("https://")) u = "https://" + u;
                    if (Uri.parse(u).getHost() == null) return;
                    getSharedPreferences("animmusic", MODE_PRIVATE).edit().putString("servidor", u).apply();
                    Motor.cargar();
                }
            }).show();
    }

    @Override public void onBackPressed() {
        WebView web = Motor.obtener(this);
        if (web.canGoBack() && aviso.getVisibility() != View.VISIBLE) web.goBack();
        else moveTaskToBack(true);   // no cierra: la música sigue
    }

    @Override protected void onPause() {
        super.onPause();
        CookieManager.getInstance().flush();   // no se pausa el WebView, para que siga sonando
    }

    @Override protected void onDestroy() {
        Motor.ocultarDe(this);
        super.onDestroy();
    }
}
