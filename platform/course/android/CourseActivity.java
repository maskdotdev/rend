package org.rend.course;

import android.app.Activity;
import android.content.Intent;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.provider.Settings;
import android.view.WindowManager;
import android.widget.TextView;
import java.io.File;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.net.InetAddress;
import java.net.URL;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.StandardCopyOption;

/**
 * Plays the course once and says on the screen how it went. A link such as rend-course-foxfire:http://192.168.1.5:8499/ also
 * sends the result to the computer that waits there.
 */
public final class CourseActivity extends Activity {
    static { System.loadLibrary("course"); }

    /** One at a time, or a second start would slow down the first. */
    private static synchronized native String[] play(String course, String art);

    private TextView text;

    @Override
    protected void onCreate(Bundle state) {
        super.onCreate(state);
        text = new TextView(this);
        text.setTextSize(20);
        text.setTextColor(0xffffedcc);
        text.setBackgroundColor(0xff050912);
        int space = Math.round(24 * getResources().getDisplayMetrics().density);
        text.setPadding(space, space, space, space);
        text.setOnApplyWindowInsetsListener((view, insets) -> {
            view.setPadding(space + insets.getSystemWindowInsetLeft(), space + insets.getSystemWindowInsetTop(), space + insets.getSystemWindowInsetRight(), space);
            return insets;
        });
        setContentView(text);
        getWindow().addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON); // A phone that locks stops the app.
        start(getIntent());
    }

    @Override
    protected void onNewIntent(Intent intent) {
        super.onNewIntent(intent);
        start(intent);
    }

    private void start(Intent intent) {
        Uri link = intent.getData();
        say("It is playing. Keep the app open.");
        // As much stack as a program has on a computer.
        new Thread(null, () -> run(link == null ? null : link.getSchemeSpecificPart()), "course", 8 << 20).start();
    }

    private void run(String address) {
        String said;
        try {
            String[] result = play(copied("course.bin"), copied("art.bin"));
            said = result[1];
            if (address != null) {
                say(said + "\n\nIt is sending the result.");
                said += "\n\n" + sent(address, result[0]);
            }
        } catch (IOException error) {
            said = "It could not play the course. " + error.getMessage();
        }
        say(said);
    }

    private void say(String words) {
        runOnUiThread(() -> text.setText(getString(R.string.title) + "\n\n" + words));
    }

    /** The course reads files, and the parts of an app are not files. */
    private String copied(String name) throws IOException {
        File file = new File(getCacheDir(), name);
        try (InputStream in = getAssets().open(name)) {
            Files.copy(in, file.toPath(), StandardCopyOption.REPLACE_EXISTING);
        }
        return file.getPath();
    }

    private String sent(String address, String result) {
        try {
            URL page = new URL(address);
            if (!page.getProtocol().equals("http") || !isPrivate(page.getHost())) return "It sends results only to a private address, such as http://192.168.1.5:8499/.";
            if (page.getPath().length() < 2) page = new URL(page, "/any/");
            // The computer tells phones apart by the visit. This ID belongs to the signing key and names no person.
            String visit = Settings.Secure.getString(getContentResolver(), Settings.Secure.ANDROID_ID);
            byte[] body = (result.substring(0, result.lastIndexOf('}')) + ",\"visit\":\"" + visit + "\"}").getBytes(StandardCharsets.UTF_8);
            HttpURLConnection connection = (HttpURLConnection) new URL(page, getString(R.string.game) + "/result").openConnection();
            connection.setConnectTimeout(10000);
            connection.setReadTimeout(30000);
            connection.setInstanceFollowRedirects(false);
            connection.setRequestProperty("Content-Type", "application/json");
            connection.setRequestProperty("User-Agent", "Rend course app, " + Build.MODEL + ", Android " + Build.VERSION.RELEASE);
            connection.setDoOutput(true);
            try (OutputStream out = connection.getOutputStream()) {
                out.write(body);
            }
            return connection.getResponseCode() == 200 ? "The computer has the result." : "The computer did not take the result.";
        } catch (IOException error) {
            return "The computer did not answer. " + error.getMessage();
        }
    }

    /** Only numbers, so that nothing is looked up. The last range is the one that private networks such as Tailscale use. */
    private static boolean isPrivate(String host) throws IOException {
        if (!host.matches("\\d{1,3}(\\.\\d{1,3}){3}")) return false;
        InetAddress address = InetAddress.getByName(host);
        byte[] part = address.getAddress();
        return address.isLoopbackAddress() || address.isSiteLocalAddress() || address.isLinkLocalAddress() || part[0] == 100 && (part[1] & 0xc0) == 64;
    }
}
