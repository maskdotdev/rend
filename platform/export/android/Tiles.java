package org.rend.game;

import android.os.Process;
import java.io.IOException;
import java.io.InputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.util.HashMap;
import java.util.concurrent.RejectedExecutionException;
import java.util.concurrent.SynchronousQueue;
import java.util.concurrent.ThreadPoolExecutor;
import java.util.concurrent.TimeUnit;

/**
 * Brings tiles for platform/pieces/native/fetch_android.c. tools/export/android packs it only into a game that has some.
 * A redirect never leads from HTTPS to HTTP, because the system follows none between the two.
 */
final class Tiles implements Runnable {
    private static native boolean add(long tile, byte[] bytes, int size);
    private static native void end(long tile, int status);

    // The desk asks for no more than 16 at once. Others can still look for a server after their tile was given up, which nothing ends.
    private static final int THREADS = 64;
    private static final HashMap<Integer, Tiles> running = new HashMap<>();
    private static final ThreadPoolExecutor threads =
        new ThreadPoolExecutor(0, THREADS, 10, TimeUnit.SECONDS, new SynchronousQueue<>(), work -> {
            Thread thread = new Thread(work, "tiles");
            thread.setDaemon(true);
            return thread;
        });

    static void start(long tile, int ticket, String address, int seconds, int refusal) {
        Tiles one = new Tiles(tile, ticket, address, seconds, refusal);
        synchronized (running) { running.put(ticket, one); }
        if (!goes(one)) one.finish(0);
    }

    private static boolean goes(Runnable work) {
        try {
            threads.execute(work);
            return true;
        } catch (RejectedExecutionException full) {
            return false;
        }
    }

    static void stop(int ticket) {
        Tiles one;
        synchronized (running) { one = running.get(ticket); }
        if (one != null) one.give();
    }

    static void close() {
        Tiles[] all;
        synchronized (running) { all = running.values().toArray(new Tiles[0]); }
        for (Tiles one : all) one.give();
        boolean interrupted = false;
        synchronized (running) { // One may be just about to tell its end.
            while (!running.isEmpty()) {
                try {
                    running.wait();
                } catch (InterruptedException again) {
                    interrupted = true;
                }
            }
        }
        if (interrupted) Thread.currentThread().interrupt();
    }

    private final int ticket, seconds, refusal;
    private final String address;
    private long tile; // 0 once it ended. A thread that still waits for the network then has nothing left to touch.
    private HttpURLConnection connection;

    private Tiles(long tile, int ticket, String address, int seconds, int refusal) {
        this.tile = tile;
        this.ticket = ticket;
        this.address = address;
        this.seconds = seconds;
        this.refusal = refusal;
    }

    /** False if it had ended before. */
    private boolean finish(int status) {
        long mine;
        synchronized (this) {
            mine = tile;
            tile = 0;
        }
        if (mine == 0) return false;
        end(mine, status);
        synchronized (running) {
            running.remove(ticket);
            running.notifyAll();
        }
        return true;
    }

    /** Ends it from outside. */
    private void give() {
        if (!finish(0)) return;
        HttpURLConnection open;
        synchronized (this) { open = connection; }
        // This wakes the thread that waits for the network. It can take a while, so the game does not do it itself.
        if (open != null) goes(open::disconnect);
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
            int told = 0;
            try (InputStream body = said == 200 ? to.getInputStream() : to.getErrorStream()) {
                for (int size; body != null && (size = body.read(bytes)) >= 0;) {
                    if (System.nanoTime() > until || said == 200 && !keep(bytes, size)) return;
                    if (said != 200 && (told += size) > refusal) break;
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
