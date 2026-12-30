package org.rend.game;

import android.os.Process;
import java.io.IOException;
import java.io.InputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.util.HashMap;
import java.util.concurrent.LinkedBlockingQueue;
import java.util.concurrent.ThreadPoolExecutor;
import java.util.concurrent.TimeUnit;

/**
 * Brings tiles for platform/pieces/native/fetch_android.c. tools/export/android packs it only into a game that has some.
 * A redirect never leads from HTTPS to HTTP, because the system follows none between the two.
 */
final class Tiles implements Runnable {
    private static native boolean add(long tile, byte[] bytes, int size);
    private static native void end(long tile, int status);

    private static final int LOADS = 16; // The desk asks for no more at once.
    private static final HashMap<Integer, Tiles> running = new HashMap<>();
    private static final ThreadPoolExecutor threads =
        new ThreadPoolExecutor(LOADS, LOADS, 10, TimeUnit.SECONDS, new LinkedBlockingQueue<>(), work -> {
            Thread thread = new Thread(work, "tiles");
            thread.setDaemon(true);
            return thread;
        });
    static { threads.allowCoreThreadTimeOut(true); }

    static void start(long tile, int ticket, String address, int seconds) {
        Tiles one = new Tiles(tile, ticket, address, seconds);
        synchronized (running) { running.put(ticket, one); }
        threads.execute(one);
    }

    static void stop(int ticket) {
        Tiles one;
        synchronized (running) { one = running.get(ticket); }
        if (one != null) one.finish(0);
    }

    static void close() {
        Tiles[] all;
        synchronized (running) { all = running.values().toArray(new Tiles[0]); }
        for (Tiles one : all) one.finish(0);
    }

    private final int ticket, seconds;
    private final String address;
    private long tile; // 0 once it ended. A thread that still waits for the network then has nothing left to touch.
    private HttpURLConnection connection;

    private Tiles(long tile, int ticket, String address, int seconds) {
        this.tile = tile;
        this.ticket = ticket;
        this.address = address;
        this.seconds = seconds;
    }

    private void finish(int status) {
        HttpURLConnection open;
        synchronized (this) {
            if (tile == 0) return;
            end(tile, status);
            tile = 0;
            open = connection;
        }
        synchronized (running) { running.remove(ticket); }
        // This wakes the thread that waits for the network. It can take a while, so the game does not do it itself.
        if (open != null && status == 0) new Thread(open::disconnect, "tiles").start();
    }

    private synchronized boolean keep(byte[] bytes, int size) { return tile != 0 && add(tile, bytes, size); }

    private synchronized boolean begins(HttpURLConnection to) {
        connection = to;
        return tile != 0;
    }

    @Override
    public void run() {
        int status = 0;
        try {
            Process.setThreadPriority(5); // The game and its painters go first.
            long until = System.nanoTime() + TimeUnit.SECONDS.toNanos(seconds);
            HttpURLConnection to = (HttpURLConnection) new URL(address).openConnection();
            to.setConnectTimeout(seconds * 1000);
            to.setReadTimeout(seconds * 1000);
            to.setUseCaches(false);
            if (!begins(to)) return;
            int said = to.getResponseCode();
            byte[] bytes = new byte[16384];
            // Reading a refusal to its end too leaves the connection to the next tile.
            try (InputStream body = said == 200 ? to.getInputStream() : to.getErrorStream()) {
                for (int size; body != null && (size = body.read(bytes)) >= 0;) {
                    if (System.nanoTime() > until || said == 200 && !keep(bytes, size)) return;
                }
            }
            status = said;
        } catch (IOException | RuntimeException error) {
            status = 0; // The desk tries again.
        } finally {
            finish(status);
        }
    }
}
