package io.github.arthurbraz1.obdlab;

import android.os.Bundle;
import com.getcapacitor.BridgeActivity;

public class MainActivity extends BridgeActivity {
    @Override
    public void onCreate(Bundle savedInstanceState) {
        registerPlugin(DriveAuthPlugin.class);
        registerPlugin(ObdPlugin.class);
        super.onCreate(savedInstanceState);
    }
}
