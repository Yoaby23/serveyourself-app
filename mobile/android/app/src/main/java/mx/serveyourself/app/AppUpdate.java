package mx.serveyourself.app;

import android.content.Context;
import android.content.Intent;
import android.content.pm.PackageInfo;
import android.content.pm.PackageManager;
import android.content.pm.Signature;
import android.os.Build;
import androidx.core.content.FileProvider;
import androidx.core.content.pm.PackageInfoCompat;
import java.io.File;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.URL;
import java.security.MessageDigest;
import java.util.Arrays;
import java.util.concurrent.TimeUnit;
import javax.net.ssl.HttpsURLConnection;

final class AppUpdate {
    private static final String DOWNLOAD_BASE =
        "https://github.com/Yoaby23/serveyourself-app/releases/download/";
    private static final String VERSION = "(0|[1-9]\\d{0,5})\\.(0|[1-9]\\d{0,5})\\.(0|[1-9]\\d{0,5})";
    private static final long MAX_PACKAGE_BYTES = 150L * 1024 * 1024;
    private static final long DOWNLOAD_TIMEOUT = TimeUnit.MINUTES.toNanos(10);

    private final Context context;
    private final String version;
    private final String checksum;

    AppUpdate(Context context, String version, String checksum) {
        if (!version.matches(VERSION) || !checksum.matches("[0-9a-f]{64}")) {
            throw new IllegalArgumentException("La información de la actualización no es válida.");
        }
        this.context = context;
        this.version = version;
        this.checksum = checksum;
    }

    File prepare() throws Exception {
        File directory = new File(context.getCacheDir(), "updates");
        if (!directory.isDirectory() && !directory.mkdirs()) {
            throw new IOException("No se pudo preparar espacio para la actualización.");
        }
        File[] oldDownloads = directory.listFiles();
        if (oldDownloads != null) {
            for (File old : oldDownloads) {
                if (old.isFile() && old.lastModified() < System.currentTimeMillis() - TimeUnit.DAYS.toMillis(1)) old.delete();
            }
        }
        File apk = File.createTempFile("release-", ".apk", directory);
        boolean ready = false;
        try {
            download(apk);
            verifyPackage(apk);
            ready = true;
            return apk;
        } finally {
            if (!ready) apk.delete();
        }
    }

    private void download(File apk) throws Exception {
        URL url = new URL(DOWNLOAD_BASE + "android-v" + version + "/ServeYourself-Android-" + version + ".apk");
        long started = System.nanoTime();
        for (int redirect = 0; redirect < 5; redirect++) {
            HttpsURLConnection connection = (HttpsURLConnection) url.openConnection();
            connection.setConnectTimeout(15000);
            connection.setReadTimeout(15000);
            connection.setInstanceFollowRedirects(false);
            try {
                int status = connection.getResponseCode();
                if (status == 301 || status == 302 || status == 303 || status == 307 || status == 308) {
                    String destination = connection.getHeaderField("Location");
                    if (destination == null) throw new IOException("No se encontró la descarga.");
                    url = new URL(url, destination);
                    if (!"https".equals(url.getProtocol()) || url.getUserInfo() != null || url.getPort() != -1 ||
                        !("release-assets.githubusercontent.com".equals(url.getHost()) ||
                          "objects.githubusercontent.com".equals(url.getHost()))) {
                        throw new IOException("El destino de la descarga no es válido.");
                    }
                    continue;
                }
                if (status != 200) throw new IOException("No se pudo descargar el APK de ServeYourself.");
                try (InputStream input = connection.getInputStream(); OutputStream output = new FileOutputStream(apk)) {
                    MessageDigest digest = MessageDigest.getInstance("SHA-256");
                    byte[] buffer = new byte[64 * 1024];
                    int read;
                    long received = 0;
                    while ((read = input.read(buffer)) >= 0) {
                        received += read;
                        if (received > MAX_PACKAGE_BYTES || System.nanoTime() - started > DOWNLOAD_TIMEOUT) {
                            throw new IOException("La descarga excedió el límite de tamaño o tiempo.");
                        }
                        output.write(buffer, 0, read);
                        digest.update(buffer, 0, read);
                    }
                    byte[] expected = new byte[32];
                    for (int index = 0; index < expected.length; index++) {
                        expected[index] = (byte) Integer.parseInt(checksum.substring(index * 2, index * 2 + 2), 16);
                    }
                    if (!MessageDigest.isEqual(digest.digest(), expected)) {
                        throw new IOException("La descarga no pasó la comprobación de integridad.");
                    }
                }
                return;
            } finally {
                connection.disconnect();
            }
        }
        throw new IOException("No se pudo llegar a la descarga de ServeYourself.");
    }

    @SuppressWarnings("deprecation")
    private void verifyPackage(File apk) throws PackageManager.NameNotFoundException, IOException {
        PackageManager manager = context.getPackageManager();
        int flags = Build.VERSION.SDK_INT >= 28 ? PackageManager.GET_SIGNING_CERTIFICATES : PackageManager.GET_SIGNATURES;
        PackageInfo current = manager.getPackageInfo(context.getPackageName(), flags);
        PackageInfo update = manager.getPackageArchiveInfo(apk.getAbsolutePath(), flags);
        if (update == null || !context.getPackageName().equals(update.packageName) || !version.equals(update.versionName) ||
            PackageInfoCompat.getLongVersionCode(update) <= PackageInfoCompat.getLongVersionCode(current)) {
            throw new IOException("El archivo no corresponde a una versión nueva de ServeYourself.");
        }
        Signature[] installedSigners = signatures(current);
        if (installedSigners == null || installedSigners.length == 0 || !Arrays.equals(installedSigners, signatures(update))) {
            throw new IOException("La firma de la actualización no coincide con la instalación actual.");
        }
    }

    @SuppressWarnings("deprecation")
    private Signature[] signatures(PackageInfo info) {
        if (Build.VERSION.SDK_INT < 28) return info.signatures;
        return info.signingInfo == null ? null : info.signingInfo.getApkContentsSigners();
    }

    Intent installer(File apk) {
        return new Intent(Intent.ACTION_VIEW)
            .setDataAndType(FileProvider.getUriForFile(context, context.getPackageName() + ".fileprovider", apk),
                "application/vnd.android.package-archive")
            .addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION);
    }
}
