package shop.printer;

import com.getcapacitor.JSArray;
import com.getcapacitor.JSObject;
import com.getcapacitor.PermissionState;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import com.getcapacitor.annotation.Permission;
import com.getcapacitor.annotation.PermissionCallback;

import android.Manifest;
import android.annotation.SuppressLint;
import android.app.Activity;
import android.bluetooth.BluetoothAdapter;
import android.bluetooth.BluetoothDevice;
import android.bluetooth.BluetoothManager;
import android.bluetooth.BluetoothSocket;
import android.content.Context;
import android.content.SharedPreferences;
import android.os.Build;
import android.print.PrintAttributes;
import android.print.PrintDocumentAdapter;
import android.print.PrintManager;
import android.security.keystore.KeyGenParameterSpec;
import android.security.keystore.KeyProperties;
import android.util.Base64;
import android.webkit.WebView;
import android.webkit.WebViewClient;

import java.io.OutputStream;
import java.net.InetSocketAddress;
import java.net.Socket;
import java.nio.charset.StandardCharsets;
import java.security.KeyStore;
import java.util.ArrayList;
import java.util.Collections;
import java.util.Comparator;
import java.util.List;
import java.util.Set;
import java.util.UUID;

import javax.crypto.Cipher;
import javax.crypto.KeyGenerator;
import javax.crypto.SecretKey;
import javax.crypto.spec.GCMParameterSpec;

@CapacitorPlugin(
    name = "ShopPrinter",
    permissions = {
        @Permission(strings = { Manifest.permission.BLUETOOTH_CONNECT }, alias = "bluetooth")
    }
)
public class ShopPrinter extends Plugin {
    private static final String KEYSTORE_PROVIDER = "AndroidKeyStore";
    private static final String KEY_ALIAS = "ShopLedgerSecretKey";
    private static final String SECRET_PREFS = "ShopLedgerSecrets";
    private static final UUID SPP_UUID = UUID.fromString("00001101-0000-1000-8000-00805F9B34FB");

    // Keep the WebView alive while the print job is being prepared; a local
    // variable can be garbage-collected and make printing fail on some devices.
    private WebView _printWebView;

    private synchronized SecretKey getOrCreateSecretKey() throws Exception {
        KeyStore ks = KeyStore.getInstance(KEYSTORE_PROVIDER);
        ks.load(null);
        if (ks.containsAlias(KEY_ALIAS)) {
            KeyStore.Entry entry = ks.getEntry(KEY_ALIAS, null);
            if (entry instanceof KeyStore.SecretKeyEntry) {
                return ((KeyStore.SecretKeyEntry) entry).getSecretKey();
            }
        }
        KeyGenerator kg = KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES, KEYSTORE_PROVIDER);
        kg.init(new KeyGenParameterSpec.Builder(
                KEY_ALIAS,
                KeyProperties.PURPOSE_ENCRYPT | KeyProperties.PURPOSE_DECRYPT)
                .setBlockModes(KeyProperties.BLOCK_MODE_GCM)
                .setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE)
                .setKeySize(256)
                .build());
        return kg.generateKey();
    }

    @PluginMethod
    public void setSecret(PluginCall call) {
        String key = call.getString("key");
        String value = call.getString("value");
        if (key == null || key.isEmpty() || value == null) {
            call.reject("key and value required");
            return;
        }
        try {
            SecretKey sk = getOrCreateSecretKey();
            Cipher cipher = Cipher.getInstance("AES/GCM/NoPadding");
            cipher.init(Cipher.ENCRYPT_MODE, sk);
            byte[] iv = cipher.getIV();
            byte[] encrypted = cipher.doFinal(value.getBytes(StandardCharsets.UTF_8));
            String packed = Base64.encodeToString(iv, Base64.NO_WRAP) + ":" + Base64.encodeToString(encrypted, Base64.NO_WRAP);
            SharedPreferences prefs = getContext().getSharedPreferences(SECRET_PREFS, Context.MODE_PRIVATE);
            if (!prefs.edit().putString(key, packed).commit()) {
                call.reject("Could not persist secret");
                return;
            }
            JSObject ret = new JSObject();
            ret.put("success", true);
            call.resolve(ret);
        } catch (Exception e) {
            call.reject(e.getMessage() != null ? e.getMessage() : "Keystore save failed");
        }
    }

    @PluginMethod
    public void getSecret(PluginCall call) {
        String key = call.getString("key");
        if (key == null || key.isEmpty()) {
            call.reject("key required");
            return;
        }
        try {
            SharedPreferences prefs = getContext().getSharedPreferences(SECRET_PREFS, Context.MODE_PRIVATE);
            String packed = prefs.getString(key, null);
            JSObject ret = new JSObject();
            if (packed == null || packed.isEmpty()) {
                ret.put("found", false);
                ret.put("value", JSObject.NULL);
                call.resolve(ret);
                return;
            }
            int sep = packed.indexOf(':');
            if (sep <= 0) {
                call.reject("Corrupted secret entry");
                return;
            }
            byte[] iv = Base64.decode(packed.substring(0, sep), Base64.NO_WRAP);
            byte[] ct = Base64.decode(packed.substring(sep + 1), Base64.NO_WRAP);
            SecretKey sk = getOrCreateSecretKey();
            Cipher cipher = Cipher.getInstance("AES/GCM/NoPadding");
            cipher.init(Cipher.DECRYPT_MODE, sk, new GCMParameterSpec(128, iv));
            String plaintext = new String(cipher.doFinal(ct), StandardCharsets.UTF_8);
            ret.put("found", true);
            ret.put("value", plaintext);
            call.resolve(ret);
        } catch (Exception e) {
            call.reject(e.getMessage() != null ? e.getMessage() : "Keystore read failed");
        }
    }

    @PluginMethod
    public void removeSecret(PluginCall call) {
        String key = call.getString("key");
        if (key == null || key.isEmpty()) {
            call.reject("key required");
            return;
        }
        try {
            SharedPreferences prefs = getContext().getSharedPreferences(SECRET_PREFS, Context.MODE_PRIVATE);
            prefs.edit().remove(key).commit();
            JSObject ret = new JSObject();
            ret.put("success", true);
            call.resolve(ret);
        } catch (Exception e) {
            call.reject(e.getMessage() != null ? e.getMessage() : "Keystore remove failed");
        }
    }

    private BluetoothAdapter getBtAdapter() {
        Context ctx = getContext();
        if (ctx == null) return null;
        BluetoothManager bm = (BluetoothManager) ctx.getSystemService(Context.BLUETOOTH_SERVICE);
        if (bm != null && bm.getAdapter() != null) return bm.getAdapter();
        return BluetoothAdapter.getDefaultAdapter();
    }

    private boolean hasBtConnectPermission() {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.S) return true;
        return getPermissionState("bluetooth") == PermissionState.GRANTED;
    }

    @PluginMethod
    public void listBluetoothPrinters(PluginCall call) {
        if (!hasBtConnectPermission()) {
            requestPermissionForAlias("bluetooth", call, "btListPermCallback");
            return;
        }
        doListBluetoothPrinters(call);
    }

    @PermissionCallback
    private void btListPermCallback(PluginCall call) {
        if (hasBtConnectPermission()) {
            doListBluetoothPrinters(call);
        } else {
            call.reject("Bluetooth permission is required to list paired printers");
        }
    }

    @SuppressLint("MissingPermission")
    private void doListBluetoothPrinters(PluginCall call) {
        try {
            BluetoothAdapter adapter = getBtAdapter();
            if (adapter == null) {
                call.reject("Bluetooth is not available on this device");
                return;
            }
            if (!adapter.isEnabled()) {
                call.reject("Turn on Bluetooth in Android Settings first");
                return;
            }
            Set<BluetoothDevice> bonded = adapter.getBondedDevices();
            List<BluetoothDevice> sorted = new ArrayList<>();
            if (bonded != null) sorted.addAll(bonded);
            Collections.sort(sorted, new Comparator<BluetoothDevice>() {
                @Override
                public int compare(BluetoothDevice a, BluetoothDevice b) {
                    String na = a.getName() != null ? a.getName() : "";
                    String nb = b.getName() != null ? b.getName() : "";
                    return na.compareToIgnoreCase(nb);
                }
            });
            JSArray arr = new JSArray();
            for (BluetoothDevice d : sorted) {
                JSObject item = new JSObject();
                item.put("name", d.getName() != null ? d.getName() : d.getAddress());
                item.put("address", d.getAddress());
                arr.put(item);
            }
            JSObject ret = new JSObject();
            ret.put("printers", arr);
            call.resolve(ret);
        } catch (Exception e) {
            call.reject(e.getMessage() != null ? e.getMessage() : "Could not list Bluetooth printers");
        }
    }

    @PluginMethod
    public void sendBluetooth(PluginCall call) {
        if (!hasBtConnectPermission()) {
            requestPermissionForAlias("bluetooth", call, "btSendPermCallback");
            return;
        }
        doSendBluetooth(call);
    }

    @PermissionCallback
    private void btSendPermCallback(PluginCall call) {
        if (hasBtConnectPermission()) {
            doSendBluetooth(call);
        } else {
            call.reject("Bluetooth permission is required to print");
        }
    }

    @SuppressLint("MissingPermission")
    private void doSendBluetooth(PluginCall call) {
        String address = call.getString("address");
        String data = call.getString("data");
        if (address == null || address.isEmpty() || data == null) {
            call.reject("address and data required");
            return;
        }
        final BluetoothAdapter adapter = getBtAdapter();
        if (adapter == null) {
            call.reject("Bluetooth is not available on this device");
            return;
        }
        if (!adapter.isEnabled()) {
            call.reject("Turn on Bluetooth first");
            return;
        }
        if (!BluetoothAdapter.checkBluetoothAddress(address)) {
            call.reject("Invalid Bluetooth printer address");
            return;
        }
        final byte[] bytes;
        try {
            bytes = Base64.decode(data, Base64.DEFAULT);
        } catch (Exception e) {
            call.reject("bad data");
            return;
        }
        new Thread(() -> {
            BluetoothSocket sock = null;
            try {
                BluetoothDevice device = adapter.getRemoteDevice(address);
                sock = device.createRfcommSocketToServiceRecord(SPP_UUID);
                sock.connect();
                OutputStream os = sock.getOutputStream();
                int offset = 0;
                int chunk = 1024;
                while (offset < bytes.length) {
                    int len = Math.min(chunk, bytes.length - offset);
                    os.write(bytes, offset, len);
                    os.flush();
                    offset += len;
                    if (offset < bytes.length) Thread.sleep(15);
                }
                Thread.sleep(300);
                JSObject ret = new JSObject();
                ret.put("success", true);
                call.resolve(ret);
            } catch (Exception e) {
                call.reject(e.getMessage() != null ? e.getMessage() : "Bluetooth print failed");
            } finally {
                if (sock != null) {
                    try { sock.close(); } catch (Exception ignored) {}
                }
            }
        }).start();
    }

    @PluginMethod
    public void send(PluginCall call) {
        String host = call.getString("host");
        int port = call.getInt("port", 9100);
        String data = call.getString("data");
        if (host == null || host.isEmpty() || data == null) {
            call.reject("host and data required");
            return;
        }
        final byte[] bytes;
        try {
            bytes = Base64.decode(data, Base64.DEFAULT);
        } catch (Exception e) {
            call.reject("bad data");
            return;
        }
        new Thread(() -> {
            try (Socket sock = new Socket()) {
                sock.connect(new InetSocketAddress(host, port), 10000);
                sock.getOutputStream().write(bytes);
                sock.getOutputStream().flush();
                Thread.sleep(300);
                JSObject ret = new JSObject();
                ret.put("success", true);
                call.resolve(ret);
            } catch (Exception e) {
                call.reject(e.getMessage() != null ? e.getMessage() : "Print failed");
            }
        }).start();
    }

    @PluginMethod
    public void printHtml(PluginCall call) {
        String html = call.getString("html");
        if (html == null || html.isEmpty()) {
            call.reject("html required");
            return;
        }
        String jobName = call.getString("jobName", "Shop Ledger Receipt");
        // Seed the system print dialog with the paper and orientation chosen
        // in the app preview. The user can still change them in the dialog.
        // Older cached pages do not send these fields; leave the dialog on
        // its defaults for them.
        String paperSize = call.getString("paperSize");
        String orientation = call.getString("orientation", "portrait");
        final PrintAttributes.MediaSize mediaSize;
        if (paperSize == null || paperSize.isEmpty()) {
            mediaSize = null;
        } else {
            PrintAttributes.MediaSize media;
            if ("Legal".equalsIgnoreCase(paperSize)) media = PrintAttributes.MediaSize.NA_LEGAL;
            else if ("Letter".equalsIgnoreCase(paperSize)) media = PrintAttributes.MediaSize.NA_LETTER;
            else media = PrintAttributes.MediaSize.ISO_A4;
            mediaSize = "landscape".equalsIgnoreCase(orientation) ? media.asLandscape() : media.asPortrait();
        }
        android.content.Context ctx = getContext();
        while (!(ctx instanceof Activity) && ctx instanceof android.content.ContextWrapper) {
            ctx = ((android.content.ContextWrapper) ctx).getBaseContext();
        }
        final Activity activity = (ctx instanceof Activity) ? (Activity) ctx : null;
        if (activity == null) {
            call.reject("No activity available");
            return;
        }
        activity.runOnUiThread(() -> {
            try {
                final WebView webView = new WebView(activity);
                _printWebView = webView;
                final boolean[] settled = { false };
                webView.setWebViewClient(new WebViewClient() {
                    @Override
                    public void onPageFinished(WebView view, String url) {
                        if (settled[0]) return;
                        settled[0] = true;
                        try {
                            PrintManager printManager = (PrintManager) activity.getSystemService(Context.PRINT_SERVICE);
                            if (printManager == null) {
                                call.reject("No print service on this device");
                                return;
                            }
                            PrintDocumentAdapter adapter = view.createPrintDocumentAdapter(jobName);
                            PrintAttributes.Builder builder = new PrintAttributes.Builder();
                            if (mediaSize != null) {
                                builder.setMediaSize(mediaSize).setMinMargins(PrintAttributes.Margins.NO_MARGINS);
                            }
                            printManager.print(jobName, adapter, builder.build());
                            JSObject ret = new JSObject();
                            ret.put("success", true);
                            call.resolve(ret);
                        } catch (Exception e) {
                            call.reject(e.getMessage() != null ? e.getMessage() : "Print failed");
                        }
                    }
                });
                webView.loadDataWithBaseURL(null, html, "text/html", "UTF-8", null);
            } catch (Exception e) {
                call.reject(e.getMessage() != null ? e.getMessage() : "Print failed");
            }
        });
    }
}
