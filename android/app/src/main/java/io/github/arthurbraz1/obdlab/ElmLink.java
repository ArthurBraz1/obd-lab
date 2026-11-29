package io.github.arthurbraz1.obdlab;

import android.annotation.SuppressLint;
import android.bluetooth.BluetoothAdapter;
import android.bluetooth.BluetoothDevice;
import android.bluetooth.BluetoothSocket;

import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.nio.charset.StandardCharsets;
import java.util.UUID;

/** Classic Bluetooth (SPP/RFCOMM) link to an ELM327 adapter: write a command, read until the '>' prompt. */
public class ElmLink {
    static final UUID SPP = UUID.fromString("00001101-0000-1000-8000-00805f9b34fb");
    private BluetoothSocket socket;
    private InputStream in;
    private OutputStream out;
    private final StringBuilder pending = new StringBuilder();

    @SuppressLint("MissingPermission")
    public void open(String address) throws IOException {
        BluetoothAdapter ad = BluetoothAdapter.getDefaultAdapter();
        if (ad == null) throw new IOException("no Bluetooth on this phone");
        if (!ad.isEnabled()) throw new IOException("Bluetooth is off");
        BluetoothDevice dev = ad.getRemoteDevice(address);
        try { ad.cancelDiscovery(); } catch (Exception ignored) { }
        IOException last = null;
        // secure first, then insecure, then the reflection fallback many clones need (channel 1)
        for (int attempt = 0; attempt < 3; attempt++) {
            try {
                if (attempt == 0) socket = dev.createRfcommSocketToServiceRecord(SPP);
                else if (attempt == 1) socket = dev.createInsecureRfcommSocketToServiceRecord(SPP);
                else socket = (BluetoothSocket) dev.getClass().getMethod("createRfcommSocket", int.class).invoke(dev, 1);
                socket.connect();
                in = socket.getInputStream();
                out = socket.getOutputStream();
                pending.setLength(0);
                return;
            } catch (Exception e) {
                last = e instanceof IOException ? (IOException) e : new IOException(e.getMessage());
                try { if (socket != null) socket.close(); } catch (Exception ignored) { }
            }
        }
        throw last != null ? last : new IOException("could not connect");
    }

    public String kind() { return "Bluetooth"; }

    public void write(String s) throws IOException {
        out.write(s.getBytes(StandardCharsets.US_ASCII));
        out.flush();
    }

    /** Text up to the next '>' (not included), or throws on timeout. */
    public String readUntilPrompt(long timeoutMs) throws IOException {
        long end = System.currentTimeMillis() + timeoutMs;
        byte[] b = new byte[512];
        while (true) {
            int i = pending.indexOf(">");
            if (i >= 0) { String r = pending.substring(0, i); pending.delete(0, i + 1); return r; }
            if (System.currentTimeMillis() > end) throw new IOException("timeout");
            int avail = in.available();
            if (avail > 0) {
                int n = in.read(b, 0, Math.min(b.length, avail));
                if (n < 0) throw new IOException("adapter disconnected");
                pending.append(new String(b, 0, n, StandardCharsets.US_ASCII));
            } else {
                try { Thread.sleep(3); } catch (InterruptedException e) { throw new IOException("stopped"); }
            }
        }
    }

    /** Everything that arrives during ms (used for ATMA bus monitoring). */
    public String collect(long ms) throws IOException {
        long end = System.currentTimeMillis() + ms;
        byte[] b = new byte[2048];
        while (System.currentTimeMillis() < end) {
            int avail = in.available();
            if (avail > 0) { int n = in.read(b, 0, Math.min(b.length, avail)); if (n > 0) pending.append(new String(b, 0, n, StandardCharsets.US_ASCII)); }
            else try { Thread.sleep(5); } catch (InterruptedException e) { throw new IOException("stopped"); }
        }
        String s = pending.toString();
        pending.setLength(0);
        return s;
    }

    public void drop() { pending.setLength(0); }

    public void close() {
        try { if (socket != null) socket.close(); } catch (Exception ignored) { }
        socket = null;
    }
}
