package dev.majula.app;

import android.app.Activity;
import android.content.ContentResolver;
import android.content.Intent;
import android.database.Cursor;
import android.net.Uri;
import android.provider.DocumentsContract;
import androidx.activity.result.ActivityResult;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.ActivityCallback;
import com.getcapacitor.annotation.CapacitorPlugin;
import java.io.File;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;

/**
 * Lets Import read an export the app did not write itself (SPECS §5).
 *
 * Android lets an app read a file in Documents only if that same install created it. After
 * a reinstall, or on a new phone, the export in Documents/Majula belongs to no one this app
 * may read, and a plain read fails with a permission error. A folder the owner picks in the
 * system's own picker can be read with no permission at all.
 *
 * So the owner picks the Majula folder (or Documents, which holds it), and this copies
 * majula-export.json and the pdfs folder beside it into the app's cache, at the same
 * relative paths the export uses. Import then reads them from there, unchanged (backup.ts).
 */
@CapacitorPlugin(name = "BackupFolder")
public class BackupFolderPlugin extends Plugin {

    private static final String FOLDER = "Majula";
    private static final String EXPORT_FILE = "majula-export.json";
    private static final String PDF_FOLDER = "pdfs";
    private static final String DOCUMENTS_AUTHORITY = "com.android.externalstorage.documents";

    /** Ask for the folder, then stage its contents. Resolves `{ staged: false }` on cancel. */
    @PluginMethod
    public void stage(PluginCall call) {
        Intent intent = new Intent(Intent.ACTION_OPEN_DOCUMENT_TREE);
        // Open the picker where Export writes, so the usual case is one tap.
        intent.putExtra(
            DocumentsContract.EXTRA_INITIAL_URI,
            DocumentsContract.buildDocumentUri(DOCUMENTS_AUTHORITY, "primary:Documents/" + FOLDER)
        );
        startActivityForResult(call, intent, "onFolderPicked");
    }

    @ActivityCallback
    private void onFolderPicked(PluginCall call, ActivityResult result) {
        if (call == null) return;
        Intent data = result.getData();
        if (result.getResultCode() != Activity.RESULT_OK || data == null || data.getData() == null) {
            JSObject cancelled = new JSObject();
            cancelled.put("staged", false);
            call.resolve(cancelled);
            return;
        }
        Uri tree = data.getData();
        // A whole export with its PDFs can be large: copy it off the main thread.
        new Thread(() -> {
            try {
                File target = new File(getContext().getCacheDir(), FOLDER);
                deleteRecursively(target);
                int pdfs = copyExport(tree, target);
                JSObject staged = new JSObject();
                staged.put("staged", true);
                staged.put("pdfs", pdfs);
                call.resolve(staged);
            } catch (Exception error) {
                call.reject(error.getMessage() == null ? "could not read the folder" : error.getMessage(), error);
            }
        }).start();
    }

    /** @return the number of PDFs copied. */
    private int copyExport(Uri tree, File target) throws IOException {
        ContentResolver resolver = getContext().getContentResolver();
        String folder = DocumentsContract.getTreeDocumentId(tree);
        String exportFile = findChild(resolver, tree, folder, EXPORT_FILE);
        if (exportFile == null) {
            // The owner picked Documents rather than the Majula folder inside it.
            String inner = findChild(resolver, tree, folder, FOLDER);
            if (inner != null) {
                folder = inner;
                exportFile = findChild(resolver, tree, folder, EXPORT_FILE);
            }
        }
        if (exportFile == null) {
            throw new IOException("no " + EXPORT_FILE + " in the chosen folder");
        }
        if (!target.mkdirs() && !target.isDirectory()) {
            throw new IOException("could not prepare the app's cache");
        }
        copy(resolver, DocumentsContract.buildDocumentUriUsingTree(tree, exportFile), new File(target, EXPORT_FILE));

        String pdfFolder = findChild(resolver, tree, folder, PDF_FOLDER);
        if (pdfFolder == null) return 0;
        File pdfTarget = new File(target, PDF_FOLDER);
        if (!pdfTarget.mkdirs() && !pdfTarget.isDirectory()) {
            throw new IOException("could not prepare the app's cache");
        }
        int count = 0;
        Uri children = DocumentsContract.buildChildDocumentsUriUsingTree(tree, pdfFolder);
        String[] columns = { DocumentsContract.Document.COLUMN_DOCUMENT_ID, DocumentsContract.Document.COLUMN_DISPLAY_NAME };
        try (Cursor cursor = resolver.query(children, columns, null, null, null)) {
            while (cursor != null && cursor.moveToNext()) {
                String name = cursor.getString(1);
                // A name is used as a file name in the cache: nothing that could climb out of it.
                if (name == null || name.contains("/") || name.equals("..") || name.equals(".")) continue;
                copy(resolver, DocumentsContract.buildDocumentUriUsingTree(tree, cursor.getString(0)), new File(pdfTarget, name));
                count += 1;
            }
        }
        return count;
    }

    /** The document id of `name` directly inside `parent`, or null. */
    private String findChild(ContentResolver resolver, Uri tree, String parent, String name) {
        Uri children = DocumentsContract.buildChildDocumentsUriUsingTree(tree, parent);
        String[] columns = { DocumentsContract.Document.COLUMN_DOCUMENT_ID, DocumentsContract.Document.COLUMN_DISPLAY_NAME };
        try (Cursor cursor = resolver.query(children, columns, null, null, null)) {
            while (cursor != null && cursor.moveToNext()) {
                if (name.equals(cursor.getString(1))) return cursor.getString(0);
            }
        }
        return null;
    }

    private void copy(ContentResolver resolver, Uri from, File to) throws IOException {
        try (InputStream in = resolver.openInputStream(from); OutputStream out = new FileOutputStream(to)) {
            if (in == null) throw new IOException("could not open " + to.getName());
            byte[] buffer = new byte[64 * 1024];
            int read;
            while ((read = in.read(buffer)) != -1) {
                out.write(buffer, 0, read);
            }
        }
    }

    private void deleteRecursively(File file) {
        File[] children = file.listFiles();
        if (children != null) {
            for (File child : children) deleteRecursively(child);
        }
        //noinspection ResultOfMethodCallIgnored
        file.delete();
    }
}
