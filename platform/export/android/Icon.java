import java.awt.Image;
import java.awt.image.BufferedImage;
import java.io.File;
import java.io.IOException;
import javax.imageio.ImageIO;

/** Build tool. Writes a smaller opaque copy of a square PNG: java Icon.java INPUT OUTPUT PIXELS */
public final class Icon {
    public static void main(String[] args) throws IOException {
        BufferedImage source = ImageIO.read(new File(args[0]));
        if (source == null) throw new IOException("not an image: " + args[0]);
        int size = Integer.parseInt(args[2]);
        BufferedImage icon = new BufferedImage(size, size, BufferedImage.TYPE_INT_RGB);
        Image scaled = source.getScaledInstance(size, size, Image.SCALE_AREA_AVERAGING);
        icon.createGraphics().drawImage(scaled, 0, 0, null);
        ImageIO.write(icon, "png", new File(args[1]));
    }
}
