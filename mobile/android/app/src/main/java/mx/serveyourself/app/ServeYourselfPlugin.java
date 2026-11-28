package mx.serveyourself.app;

import android.content.Intent;
import android.os.Build;
import android.net.Uri;
import android.print.PrintManager;
import android.provider.Settings;
import androidx.activity.result.ActivityResult;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.ActivityCallback;
import com.getcapacitor.annotation.CapacitorPlugin;
import java.io.File;
import java.util.concurrent.atomic.AtomicBoolean;

@CapacitorPlugin(name = "ServeYourself")
public class ServeYourselfPlugin extends Plugin {
    private final AtomicBoolean updating = new AtomicBoolean();

    @PluginMethod
    public void installUpdate(PluginCall call) {
        getActivity().runOnUiThread(() -> {
            if (!updating.compareAndSet(false, true)) {
                call.reject("Ya se está preparando una actualización.");
                return;
            }
            try {
                if (canInstallUpdates()) {
                    downloadUpdate(call);
                } else {
                    Intent settings = new Intent(Settings.ACTION_MANAGE_UNKNOWN_APP_SOURCES,
                        Uri.fromParts("package", getContext().getPackageName(), null));
                    startActivityForResult(call, settings, "afterInstallPermission");
                }
            } catch (Exception error) {
                updating.set(false);
                call.reject("No se pudo abrir el permiso de instalación de Android.");
            }
        });
    }

    @ActivityCallback
    private void afterInstallPermission(PluginCall call, ActivityResult result) {
        if (call != null && canInstallUpdates()) {
            downloadUpdate(call);
            return;
        }
        updating.set(false);
        if (call != null) call.reject("Permite que ServeYourself instale aplicaciones para actualizar y vuelve a intentarlo.");
    }

    private boolean canInstallUpdates() {
        return Build.VERSION.SDK_INT < 26 || getContext().getPackageManager().canRequestPackageInstalls();
    }

    private void downloadUpdate(PluginCall call) {
        new Thread(() -> {
            try {
                AppUpdate update = new AppUpdate(getContext(), call.getString("version", ""), call.getString("sha256", ""));
                File apk = update.prepare();
                getActivity().runOnUiThread(() -> {
                    try {
                        getActivity().startActivity(update.installer(apk));
                        call.resolve();
                    } catch (Exception error) {
                        apk.delete();
                        call.reject("No se pudo abrir el instalador de Android.");
                    } finally {
                        updating.set(false);
                    }
                });
            } catch (Exception error) {
                updating.set(false);
                call.reject("No se pudo preparar la actualización. Revisa tu conexión y vuelve a intentarlo.");
            }
        }, "ServeYourselfUpdate").start();
    }

    @PluginMethod
    public void getScheme(PluginCall call) {
        call.resolve(new JSObject().put("scheme", getContext().getPackageName()));
    }

    @PluginMethod
    public void openGoogle(PluginCall call) {
        Uri url = Uri.parse(call.getString("url", ""));
        String callback = url.getQueryParameter("redirect_to");
        String validPrefix = getContext().getPackageName() + "://auth/";
        if (callback == null || !callback.startsWith(validPrefix) ||
                !"s256".equalsIgnoreCase(url.getQueryParameter("code_challenge_method")) ||
                !"https".equals(url.getScheme()) || !"spbgledcjwtqmlqdlpyx.supabase.co".equals(url.getAuthority()) ||
                !"/auth/v1/authorize".equals(url.getPath()) || !"google".equals(url.getQueryParameter("provider"))) {
            call.reject("Enlace de acceso no válido.");
            return;
        }
        try {
            getActivity().startActivity(new Intent(Intent.ACTION_VIEW, url).addCategory(Intent.CATEGORY_BROWSABLE));
            call.resolve();
        } catch (Exception error) {
            call.reject("No se encontró un navegador para iniciar sesión.");
        }
    }

    @PluginMethod
    public void print(PluginCall call) {
        getActivity().runOnUiThread(() -> {
            PrintManager manager = getActivity().getSystemService(PrintManager.class);
            if (manager == null) {
                call.reject("La impresión no está disponible en este dispositivo.");
                return;
            }
            manager.print("ServeYourself", bridge.getWebView().createPrintDocumentAdapter("ServeYourself"), null);
            call.resolve();
        });
    }
}
