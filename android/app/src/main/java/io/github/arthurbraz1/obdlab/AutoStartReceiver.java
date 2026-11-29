package io.github.arthurbraz1.obdlab;

import android.bluetooth.BluetoothDevice;
import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;

import androidx.core.content.ContextCompat;

/**
 * Hands-free start: when the phone connects to the car's own Bluetooth (stereo / multimedia) or starts
 * charging, start the drive service. It then looks for the OBD adapter and gives up quietly if the
 * car isn't there. Needs "battery: unrestricted" (that exempts the app from Android's background-start limits).
 */
public class AutoStartReceiver extends BroadcastReceiver {
    @Override
    public void onReceive(Context c, Intent i) {
        SharedPreferences p = ObdService.prefs(c);
        if (ObdService.running || p.getString("adapter", null) == null) return;
        String a = i.getAction();
        boolean go = false;
        if (BluetoothDevice.ACTION_ACL_CONNECTED.equals(a)) {
            BluetoothDevice d = i.getParcelableExtra(BluetoothDevice.EXTRA_DEVICE);
            String trig = p.getString("triggerDevice", null);
            go = d != null && trig != null && trig.equalsIgnoreCase(d.getAddress());
        } else if (Intent.ACTION_POWER_CONNECTED.equals(a)) {
            go = p.getBoolean("triggerCharging", false);
        }
        if (!go) return;
        try {
            ContextCompat.startForegroundService(c, new Intent(c, ObdService.class).setAction(ObdService.ACTION_START).putExtra("auto", true));
        } catch (Exception ignored) { }
    }
}
