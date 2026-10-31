package com.youngsing.karaoke;

import android.Manifest;
import android.content.Intent;
import android.net.Uri;
import android.provider.Settings;
import com.getcapacitor.JSObject;
import com.getcapacitor.PermissionState;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import com.getcapacitor.annotation.Permission;
import com.getcapacitor.annotation.PermissionCallback;

/**
 * Microphone permission for Practice mode.
 * The WebView only shows Android's consent dialog while the permission is still askable; once
 * Android remembers a refusal it fails silently. This lets the page check/ask explicitly and,
 * when blocked, open the app's settings page so the user can switch the microphone back on.
 */
@CapacitorPlugin(
    name = "MicPermission",
    permissions = { @Permission(alias = "microphone", strings = { Manifest.permission.RECORD_AUDIO }) }
)
public class MicPermissionPlugin extends Plugin {

    @PluginMethod
    public void check(PluginCall call) {
        JSObject r = new JSObject();
        r.put("state", getPermissionState("microphone").toString());
        call.resolve(r);
    }

    @PluginMethod
    public void request(PluginCall call) {
        if (getPermissionState("microphone") == PermissionState.GRANTED) {
            check(call);
            return;
        }
        requestPermissionForAlias("microphone", call, "afterRequest");
    }

    @PermissionCallback
    private void afterRequest(PluginCall call) {
        check(call);
    }

    @PluginMethod
    public void openSettings(PluginCall call) {
        Intent i = new Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS, Uri.fromParts("package", getContext().getPackageName(), null));
        i.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
        getContext().startActivity(i);
        call.resolve();
    }
}
