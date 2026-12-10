package ph.shopledger.mobile;

import android.os.Bundle;

import com.getcapacitor.BridgeActivity;

import shop.printer.ShopPrinter;
import shop.updater.ShopUpdater;

public class MainActivity extends BridgeActivity {
    @Override
    public void onCreate(Bundle savedInstanceState) {
        registerPlugin(ShopPrinter.class);
        registerPlugin(ShopUpdater.class);
        super.onCreate(savedInstanceState);
    }
}
