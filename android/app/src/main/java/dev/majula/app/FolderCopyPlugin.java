package dev.majula.app;

import android.app.Activity;
import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
import android.net.Uri;
import android.provider.DocumentsContract;
import androidx.activity.result.ActivityResult;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.ActivityCallback;
import com.getcapacitor.annotation.CapacitorPlugin;
import android.database.Cursor;
import java.io.IOException;
import java.io.OutputStream;
import java.nio.charset.StandardCharsets;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;

/**
 * Keeps a copy of the app's data in a folder the user picks once, so another program (a
 * folder-sync app, a USB copy) can take it to the computer. The app only writes this one
 * file there; it never reads the folder's contents and has no network code for this.
 *
 * pick() asks for the folder and keeps the permission across restarts. write() replaces
 * the file. forget() gives the permission back; the last copy stays where it is.
 */
@CapacitorPlugin(name = "FolderCopy")
public class FolderCopyPlugin extends Plugin {

    private static final String KEY = "tree";
    private static final int ACCESS = Intent.FLAG_GRANT_READ_URI_PERMISSION | Intent.FLAG_GRANT_WRITE_URI_PERMISSION;

    // One at a time, in order: two copies must never write the file together.
    private final ExecutorService writer = Executors.newSingleThreadExecutor();

    private SharedPreferences prefs() {
        return getContext().getSharedPreferences("folder_copy", Context.MODE_PRIVATE);
    }

    /** Resolves { picked: false } when the picker is closed. */
    @PluginMethod
    public void pick(PluginCall call) {
        Intent intent = new Intent(Intent.ACTION_OPEN_DOCUMENT_TREE);
        intent.addFlags(ACCESS | Intent.FLAG_GRANT_PERSISTABLE_URI_PERMISSION);
        startActivityForResult(call, intent, "onPicked");
    }

    @ActivityCallback
    private void onPicked(PluginCall call, ActivityResult result) {
        if (call == null) return;
        Intent data = result.getData();
        JSObject answer = new JSObject();
        if (result.getResultCode() != Activity.RESULT_OK || data == null || data.getData() == null) {
            answer.put("picked", false);
            call.resolve(answer);
            return;
        }
        try {
            Uri tree = data.getData();
            getContext().getContentResolver().takePersistableUriPermission(tree, ACCESS);
            prefs().edit().putString(KEY, tree.toString()).apply();
            answer.put("picked", true);
            call.resolve(answer);
        } catch (Exception error) {
            call.reject("could not keep access to the folder", error);
        }
    }

    @PluginMethod
    public void write(PluginCall call) {
        String name = call.getString("name");
        String text = call.getString("text");
        String saved = prefs().getString(KEY, null);
        if (name == null || text == null || saved == null) {
            call.reject(saved == null ? "no folder picked" : "nothing to write");
            return;
        }
        writer.execute(() -> {
            try {
                Uri tree = Uri.parse(saved);
                Uri file = findOrCreate(tree, name);
                // "wt" truncates, so a shorter copy leaves no tail of the longer one.
                try (OutputStream out = getContext().getContentResolver().openOutputStream(file, "wt")) {
                    if (out == null) throw new IOException("could not open " + name);
                    out.write(text.getBytes(StandardCharsets.UTF_8));
                }
                call.resolve();
            } catch (Exception error) {
                call.reject(error.getMessage() == null ? "could not write to the folder" : error.getMessage(), error);
            }
        });
    }

    @PluginMethod
    public void forget(PluginCall call) {
        String saved = prefs().getString(KEY, null);
        prefs().edit().remove(KEY).apply();
        if (saved != null) {
            try {
                getContext().getContentResolver().releasePersistableUriPermission(Uri.parse(saved), ACCESS);
            } catch (SecurityException gone) {
                // Already taken away in Android's settings.
            }
        }
        call.resolve();
    }

    private Uri findOrCreate(Uri tree, String name) throws IOException {
        String folder = DocumentsContract.getTreeDocumentId(tree);
        Uri children = DocumentsContract.buildChildDocumentsUriUsingTree(tree, folder);
        String[] columns = { DocumentsContract.Document.COLUMN_DOCUMENT_ID, DocumentsContract.Document.COLUMN_DISPLAY_NAME };
        try (Cursor cursor = getContext().getContentResolver().query(children, columns, null, null, null)) {
            if (cursor == null) throw new IOException("the folder is not available");
            while (cursor.moveToNext()) {
                if (name.equals(cursor.getString(1))) return DocumentsContract.buildDocumentUriUsingTree(tree, cursor.getString(0));
            }
        }
        Uri created = DocumentsContract.createDocument(getContext().getContentResolver(),
            DocumentsContract.buildDocumentUriUsingTree(tree, folder), "application/json", name);
        if (created == null) throw new IOException("could not create " + name);
        return created;
    }
}
