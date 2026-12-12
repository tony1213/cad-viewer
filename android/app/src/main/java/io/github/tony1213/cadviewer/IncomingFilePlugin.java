package io.github.tony1213.cadviewer;

import android.app.ActivityManager;
import android.content.ClipData;
import android.content.ContentResolver;
import android.content.Context;
import android.content.Intent;
import android.database.Cursor;
import android.net.Uri;
import android.os.Build;
import android.provider.OpenableColumns;
import android.view.WindowManager;
import com.getcapacitor.JSArray;
import com.getcapacitor.JSObject;
import com.getcapacitor.Logger;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import java.io.File;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.util.ArrayList;
import java.util.List;
import java.util.Locale;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.atomic.AtomicInteger;

/**
 * Files handed over by other apps: 「用其他应用打开」 in WeChat, QQ or a file manager (ACTION_VIEW), or 分享 (ACTION_SEND).
 *
 * Each file is stream-copied from its content:// URI into cacheDir/incoming/, so the page can read it with
 * fetch(Capacitor.convertFileSrc(path)) whenever it likes: the sender's read grant may not outlive the intent, and
 * nothing passes through base64. Memory use is one 1 MB buffer, whatever the file size.
 *
 * Events (the ones that matter on a cold start are retained until the page listens):
 *   incomingFileStart    { names: string[], size: number (-1 = unknown) }
 *   incomingFileProgress { loaded: number, total: number (-1 = unknown) }
 *   incomingFile         { files: [{ path, name, size }] }
 *   incomingFileError    { message: string (Chinese) }
 *
 * Also: the real device memory (navigator.deviceMemory is rounded and capped) and keeping the screen on during
 * long loads.
 */
@CapacitorPlugin(name = "IncomingFile")
public class IncomingFilePlugin extends Plugin {

    private static final String DIR = "incoming";
    private static final int BUFFER = 1 << 20;
    private static final long PROGRESS_EVERY_NS = 200_000_000L;
    /** room to leave on the device after a copy */
    private static final long SPARE_BYTES = 64L << 20;

    private final ExecutorService io = Executors.newSingleThreadExecutor();
    /** every handed-over intent gets a number; a newer one, or cancel(), stops an older copy */
    private final AtomicInteger generation = new AtomicInteger();

    private static final class Source {
        final Uri uri;
        final String name;
        final long size;

        Source(Uri uri, String name, long size) {
            this.uri = uri;
            this.name = name;
            this.size = size;
        }
    }

    @Override
    public void load() {
        // copies from an earlier run are of no use any more
        io.execute(this::clearIncoming);
        // a cold start from 「用其他应用打开」: the page is not listening yet, so the events are retained
        handle(getActivity().getIntent());
    }

    @Override
    protected void handleOnNewIntent(Intent intent) {
        super.handleOnNewIntent(intent);
        handle(intent);
    }

    @Override
    protected void handleOnDestroy() {
        io.shutdownNow();
    }

    private void handle(Intent intent) {
        List<Uri> uris = urisOf(intent);
        if (uris.isEmpty()) return;
        int gen = generation.incrementAndGet();
        io.execute(() -> receive(uris, gen));
    }

    private static List<Uri> urisOf(Intent intent) {
        List<Uri> out = new ArrayList<>();
        if (intent == null || intent.getAction() == null) return out;
        String action = intent.getAction();
        if (Intent.ACTION_VIEW.equals(action)) {
            if (intent.getData() != null) out.add(intent.getData());
        } else if (Intent.ACTION_SEND.equals(action)) {
            Uri u = streamOf(intent);
            if (u != null) out.add(u);
        } else if (Intent.ACTION_SEND_MULTIPLE.equals(action)) {
            List<Uri> list = streamsOf(intent);
            if (list != null) for (Uri u : list) if (u != null) out.add(u);
        } else {
            return out;
        }
        // some senders fill only ClipData
        ClipData clip = intent.getClipData();
        if (out.isEmpty() && clip != null) {
            for (int i = 0; i < clip.getItemCount(); i++) {
                Uri u = clip.getItemAt(i).getUri();
                if (u != null) out.add(u);
            }
        }
        return out;
    }

    @SuppressWarnings("deprecation")
    private static Uri streamOf(Intent intent) {
        if (Build.VERSION.SDK_INT >= 33) return intent.getParcelableExtra(Intent.EXTRA_STREAM, Uri.class);
        return intent.getParcelableExtra(Intent.EXTRA_STREAM);
    }

    @SuppressWarnings("deprecation")
    private static List<Uri> streamsOf(Intent intent) {
        if (Build.VERSION.SDK_INT >= 33) return intent.getParcelableArrayListExtra(Intent.EXTRA_STREAM, Uri.class);
        return intent.getParcelableArrayListExtra(Intent.EXTRA_STREAM);
    }

    /** Runs on the io thread. */
    private void receive(List<Uri> uris, int gen) {
        ContentResolver resolver = getContext().getContentResolver();
        List<Source> sources = new ArrayList<>();
        JSArray names = new JSArray();
        long total = 0;
        for (Uri u : uris) {
            Source s = describe(resolver, u);
            sources.add(s);
            names.put(s.name);
            total = (total < 0 || s.size < 0) ? -1 : total + s.size;
        }
        JSObject start = new JSObject();
        start.put("names", names);
        start.put("size", total);
        notifyListeners("incomingFileStart", start, true);

        clearIncoming();
        File cache = getContext().getCacheDir();
        if (total > 0 && total + SPARE_BYTES > cache.getUsableSpace()) {
            fail(String.format(Locale.ROOT, "手机存储空间不足：接收这个文件需要约 %d MB 的空闲空间。", (total + SPARE_BYTES) >> 20));
            return;
        }
        File dir = new File(new File(cache, DIR), String.valueOf(System.currentTimeMillis()));
        if (!dir.mkdirs()) {
            fail("无法在手机上保存收到的文件（无法创建缓存目录）。");
            return;
        }

        JSArray files = new JSArray();
        long loaded = 0;
        long lastProgress = System.nanoTime();
        for (Source s : sources) {
            File out = new File(dir, s.name);
            try (InputStream in = resolver.openInputStream(s.uri); OutputStream os = new FileOutputStream(out)) {
                if (in == null) throw new IOException("no stream");
                byte[] buf = new byte[BUFFER];
                int n;
                while ((n = in.read(buf)) > 0) {
                    if (generation.get() != gen) {
                        // cancelled, or another file arrived
                        deleteTree(dir);
                        return;
                    }
                    os.write(buf, 0, n);
                    loaded += n;
                    long now = System.nanoTime();
                    if (now - lastProgress > PROGRESS_EVERY_NS) {
                        lastProgress = now;
                        JSObject p = new JSObject();
                        p.put("loaded", loaded);
                        p.put("total", total);
                        notifyListeners("incomingFileProgress", p);
                    }
                }
            } catch (SecurityException e) {
                Logger.error("IncomingFile", "no permission for " + s.uri, e);
                deleteTree(dir);
                fail("无法读取「" + s.name + "」：发送的应用没有允许本应用读取它。请先把文件保存到手机，再从「打开文件」选择。");
                return;
            } catch (IOException e) {
                Logger.error("IncomingFile", "copy failed for " + s.uri, e);
                deleteTree(dir);
                boolean full = e.getMessage() != null && e.getMessage().contains("ENOSPC");
                fail(full ? "手机存储空间不足，无法接收这个文件。" : "接收「" + s.name + "」失败：" + e.getMessage());
                return;
            }
            JSObject f = new JSObject();
            f.put("path", out.getAbsolutePath());
            f.put("name", s.name);
            f.put("size", out.length());
            files.put(f);
        }
        if (generation.get() != gen) {
            deleteTree(dir);
            return;
        }
        JSObject done = new JSObject();
        done.put("files", files);
        notifyListeners("incomingFile", done, true);
    }

    private void fail(String message) {
        JSObject e = new JSObject();
        e.put("message", message);
        notifyListeners("incomingFileError", e, true);
    }

    private static Source describe(ContentResolver resolver, Uri uri) {
        String name = null;
        long size = -1;
        if (ContentResolver.SCHEME_CONTENT.equals(uri.getScheme())) {
            try (Cursor c = resolver.query(uri, new String[] { OpenableColumns.DISPLAY_NAME, OpenableColumns.SIZE }, null, null, null)) {
                if (c != null && c.moveToFirst()) {
                    int ni = c.getColumnIndex(OpenableColumns.DISPLAY_NAME);
                    int si = c.getColumnIndex(OpenableColumns.SIZE);
                    if (ni >= 0 && !c.isNull(ni)) name = c.getString(ni);
                    if (si >= 0 && !c.isNull(si)) size = c.getLong(si);
                }
            } catch (Exception e) {
                // some providers answer no queries: fall back to the URI
                Logger.warn("IncomingFile", "query failed for " + uri + ": " + e);
            }
        } else if (ContentResolver.SCHEME_FILE.equals(uri.getScheme()) && uri.getPath() != null) {
            File f = new File(uri.getPath());
            name = f.getName();
            size = f.length();
        }
        if (name == null || name.trim().isEmpty()) name = uri.getLastPathSegment();
        return new Source(uri, safeName(name), size);
    }

    /** A file name that is safe inside our cache directory, keeping the extension (it tells the format). */
    static String safeName(String name) {
        if (name == null) return "model";
        String s = name.replaceAll("[\\\\/:*?\"<>|\\p{Cntrl}]", "_").trim();
        while (s.startsWith(".")) s = s.substring(1);
        if (s.isEmpty()) return "model";
        if (s.length() > 120) {
            int dot = s.lastIndexOf('.');
            String ext = dot > 0 && s.length() - dot <= 10 ? s.substring(dot) : "";
            s = s.substring(0, 120 - ext.length()) + ext;
        }
        return s;
    }

    private void clearIncoming() {
        deleteTree(new File(getContext().getCacheDir(), DIR));
    }

    private static void deleteTree(File f) {
        File[] children = f.listFiles();
        if (children != null) for (File c : children) deleteTree(c);
        //noinspection ResultOfMethodCallIgnored
        f.delete();
    }

    @PluginMethod
    public void cancel(PluginCall call) {
        generation.incrementAndGet();
        call.resolve();
    }

    /** Total and available memory of the device, in bytes. */
    @PluginMethod
    public void deviceMemory(PluginCall call) {
        ActivityManager am = (ActivityManager) getContext().getSystemService(Context.ACTIVITY_SERVICE);
        ActivityManager.MemoryInfo mi = new ActivityManager.MemoryInfo();
        am.getMemoryInfo(mi);
        JSObject ret = new JSObject();
        ret.put("totalBytes", mi.totalMem);
        ret.put("availBytes", mi.availMem);
        ret.put("lowMemory", mi.lowMemory);
        call.resolve(ret);
    }

    /** Keeps the screen on ({ on: true }) while a long load runs; phones otherwise lock after 30 s or so. */
    @PluginMethod
    public void keepAwake(PluginCall call) {
        boolean on = Boolean.TRUE.equals(call.getBoolean("on", true));
        getActivity()
            .runOnUiThread(() -> {
                if (on) getActivity().getWindow().addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);
                else getActivity().getWindow().clearFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);
                call.resolve();
            });
    }
}
