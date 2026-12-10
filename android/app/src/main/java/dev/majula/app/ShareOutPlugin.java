package dev.majula.app;

import android.content.Intent;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;

/**
 * Hands text to Android's share sheet: a note, or every entry under a tag, on its way to
 * the computer by Quick Share, email or a chat with oneself. The counterpart of
 * ShareInboxPlugin, written inside the app for the same reason.
 *
 * Nothing leaves the phone unless the owner picks where it goes; the app itself still has
 * no network, no server and no sync (README, What it deliberately does not do).
 */
@CapacitorPlugin(name = "ShareOut")
public class ShareOutPlugin extends Plugin {

    @PluginMethod
    public void send(PluginCall call) {
        String text = call.getString("text");
        if (text == null || text.isEmpty()) {
            call.reject("nothing to share");
            return;
        }
        Intent intent = new Intent(Intent.ACTION_SEND);
        intent.setType("text/plain");
        intent.putExtra(Intent.EXTRA_TEXT, text);
        String subject = call.getString("subject");
        if (subject != null) intent.putExtra(Intent.EXTRA_SUBJECT, subject);
        Intent chooser = Intent.createChooser(intent, null);
        chooser.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
        getContext().startActivity(chooser);
        call.resolve();
    }
}
