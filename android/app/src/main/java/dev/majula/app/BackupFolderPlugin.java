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
import java.io.FileInputStream;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;

/**
 * Lets Import read, and Export write, an export the app did not write itself (SPECS §5).
 *
 * Android lets an app read a file in Documents only if that same install created it. After
 * a reinstall, or on a new phone, the export in Documents/Majula belongs to no one this app
 * may read, and a plain read fails with a permission error. A folder the owner picks in the
 * system's own picker can be read with no permission at all.
 *
 * So the owner picks the Majula folder (or Documents, which holds it), and this copies
 * majula-export.json and the pdfs folder beside it into the app's cache, at the same
 * relative paths the export uses. Import then reads them from there, unchanged (backup.ts).
 *
 * Export is the same in reverse: it writes into the cache, and `publish` copies that into
 * the folder the owner picks, replacing the export there whichever install wrote it.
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
        startActivityForResult(call, folderPicker(), "onFolderPicked");
    }

    /** Ask for a folder, then copy the staged export into it. Resolves `{ published: false }` on cancel. */
    @PluginMethod
    public void publish(PluginCall call) {
        startActivityForResult(call, folderPicker(), "onPublishFolderPicked");
    }

    /** Empty the staging area, so an export carries nothing left from an earlier one. */
    @PluginMethod
    public void clear(PluginCall call) {
        deleteRecursively(new File(getContext().getCacheDir(), FOLDER));
        call.resolve();
    }

    private Intent folderPicker() {
        Intent intent = new Intent(Intent.ACTION_OPEN_DOCUMENT_TREE);
        // Open the picker where the export lives, so the usual case is one tap.
        intent.putExtra(
            DocumentsContract.EXTRA_INITIAL_URI,
            DocumentsContract.buildDocumentUri(DOCUMENTS_AUTHORITY, "primary:Documents/" + FOLDER)
        );
        return intent;
    }

    @ActivityCallback
    private void onPublishFolderPicked(PluginCall call, ActivityResult result) {
        if (call == null) return;
        Intent data = result.getData();
        if (result.getResultCode() != Activity.RESULT_OK || data == null || data.getData() == null) {
            JSObject cancelled = new JSObject();
            cancelled.put("published", false);
            call.resolve(cancelled);
            return;
        }
        Uri tree = data.getData();
        new Thread(() -> {
            try {
                File source = new File(getContext().getCacheDir(), FOLDER);
                String folder = publishExport(tree, source);
                deleteRecursively(source);
                JSObject published = new JSObject();
                published.put("published", true);
                published.put("folder", folder);
                call.resolve(published);
            } catch (Exception error) {
                call.reject(error.getMessage() == null ? "could not write to the folder" : error.getMessage(), error);
            }
        }).start();
    }

    /** @return the name of the folder the export went into. */
    private String publishExport(Uri tree, File source) throws IOException {
        File exportFile = new File(source, EXPORT_FILE);
        if (!exportFile.isFile()) throw new IOException("nothing was exported");
        ContentResolver resolver = getContext().getContentResolver();
        String folder = DocumentsContract.getTreeDocumentId(tree);
        String folderName = displayName(resolver, DocumentsContract.buildDocumentUriUsingTree(tree, folder));
        // The owner picked Documents, or anywhere else, rather than a Majula folder: make one.
        if (!FOLDER.equals(folderName)) {
            folder = findOrCreate(resolver, tree, folder, FOLDER, DocumentsContract.Document.MIME_TYPE_DIR);
            folderName = FOLDER;
        }
        String exportDocument = findOrCreate(resolver, tree, folder, EXPORT_FILE, "application/json");
        copyOut(resolver, exportFile, DocumentsContract.buildDocumentUriUsingTree(tree, exportDocument));

        File[] pdfs = new File(source, PDF_FOLDER).listFiles();
        String pdfFolder = findOrCreate(resolver, tree, folder, PDF_FOLDER, DocumentsContract.Document.MIME_TYPE_DIR);
        if (pdfs != null) {
            for (File pdf : pdfs) {
                String document = findOrCreate(resolver, tree, pdfFolder, pdf.getName(), "application/pdf");
                copyOut(resolver, pdf, DocumentsContract.buildDocumentUriUsingTree(tree, document));
            }
        }
        return folderName;
    }

    private String displayName(ContentResolver resolver, Uri document) {
        String[] columns = { DocumentsContract.Document.COLUMN_DISPLAY_NAME };
        try (Cursor cursor = resolver.query(document, columns, null, null, null)) {
            if (cursor != null && cursor.moveToFirst()) return cursor.getString(0);
        }
        return null;
    }

    private String findOrCreate(ContentResolver resolver, Uri tree, String parent, String name, String mimeType)
        throws IOException {
        String existing = findChild(resolver, tree, parent, name);
        if (existing != null) return existing;
        Uri created = DocumentsContract.createDocument(
            resolver,
            DocumentsContract.buildDocumentUriUsingTree(tree, parent),
            mimeType,
            name
        );
        if (created == null) throw new IOException("could not create " + name);
        return DocumentsContract.getDocumentId(created);
    }

    /** Replace the document's contents: "wt" truncates, so a shorter export leaves no tail. */
    private void copyOut(ContentResolver resolver, File from, Uri to) throws IOException {
        try (InputStream in = new FileInputStream(from); OutputStream out = resolver.openOutputStream(to, "wt")) {
            if (out == null) throw new IOException("could not write " + from.getName());
            byte[] buffer = new byte[64 * 1024];
            int read;
            while ((read = in.read(buffer)) != -1) {
                out.write(buffer, 0, read);
            }
        }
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
