package org.rend.game;

import org.libsdl.app.SDLActivity;

public final class MainActivity extends SDLActivity {
    // SDL is linked into libmain.so, which finds libgame.so by itself.
    @Override
    protected String[] getLibraries() {
        return new String[] { "main" };
    }

    // SDL would allow portrait for a resizable window. Keep the game's manifest orientation.
    @Override
    public void setOrientationBis(int w, int h, boolean resizable, String hint) {}
}
