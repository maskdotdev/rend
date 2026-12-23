package org.rend.preview;

import org.libsdl.app.SDLActivity;

public final class MainActivity extends SDLActivity {
    // SDL would allow portrait for a resizable window. Keep the manifest's landscape orientation.
    @Override
    public void setOrientationBis(int w, int h, boolean resizable, String hint) {}
}
