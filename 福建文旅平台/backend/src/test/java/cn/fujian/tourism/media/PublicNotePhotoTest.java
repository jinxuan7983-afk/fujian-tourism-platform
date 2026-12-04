package cn.fujian.tourism.media;

import java.io.ByteArrayInputStream;
import java.io.IOException;
import java.nio.ByteBuffer;
import java.nio.ByteOrder;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.Arrays;
import java.util.zip.CRC32;
import javax.imageio.ImageIO;
import org.junit.jupiter.api.Test;
import static org.junit.jupiter.api.Assertions.*;

class PublicNotePhotoTest {
    private static final byte[] PRIVATE_TEXT = "PRIVATE_DEVICE_INFO".getBytes(StandardCharsets.US_ASCII);

    private static byte[] fixture(String name) throws IOException {
        return Files.readAllBytes(Path.of("../tests/fixtures/media/valid." + name));
    }

    private static byte[] exif(ByteOrder order, int orientation, boolean withGps) {
        var result = ByteBuffer.allocate(withGps ? 44 : 26).order(order);
        result.putShort((short)(order == ByteOrder.BIG_ENDIAN ? 0x4d4d : 0x4949));
        result.putShort((short)42).putInt(8).putShort((short)(withGps ? 2 : 1));
        result.putShort((short)0x0112).putShort((short)3).putInt(1).putShort((short)orientation).putShort((short)0);
        if (withGps) result.putShort((short)0x8825).putShort((short)4).putInt(1).putInt(38);
        result.putInt(0);
        if (withGps) result.putShort((short)0).putInt(0);
        return result.array();
    }

    private static byte[] join(byte[]... parts) {
        int size = Arrays.stream(parts).mapToInt(part -> part.length).sum();
        var result = ByteBuffer.allocate(size);
        for (byte[] part : parts) result.put(part);
        return result.array();
    }

    private static byte[] jpegSegment(int marker, byte[] data) {
        return ByteBuffer.allocate(data.length + 4).put((byte)0xff).put((byte)marker)
            .putShort((short)(data.length + 2)).put(data).array();
    }

    private static byte[] pngChunk(String name, byte[] data) {
        byte[] type = name.getBytes(StandardCharsets.US_ASCII);
        CRC32 crc = new CRC32();
        crc.update(type);
        crc.update(data);
        return ByteBuffer.allocate(data.length + 12).putInt(data.length).put(type).put(data).putInt((int)crc.getValue()).array();
    }

    private static byte[] webpChunk(String name, byte[] data) {
        return ByteBuffer.allocate(8 + data.length + (data.length & 1)).order(ByteOrder.LITTLE_ENDIAN)
            .put(name.getBytes(StandardCharsets.US_ASCII)).putInt(data.length).put(data).array();
    }

    private static byte[] riff(byte[] chunks) {
        return ByteBuffer.allocate(12 + chunks.length).order(ByteOrder.LITTLE_ENDIAN)
            .put("RIFF".getBytes(StandardCharsets.US_ASCII)).putInt(chunks.length + 4)
            .put("WEBP".getBytes(StandardCharsets.US_ASCII)).put(chunks).array();
    }

    private static void pixelsMatch(byte[] expected, byte[] rendered) throws IOException {
        var original = ImageIO.read(new ByteArrayInputStream(expected));
        var actual = ImageIO.read(new ByteArrayInputStream(rendered));
        assertNotNull(actual);
        int width = original.getWidth(), height = original.getHeight();
        assertEquals(width, actual.getWidth());
        assertEquals(height, actual.getHeight());
        assertArrayEquals(original.getRGB(0, 0, width, height, null, 0, width),
            actual.getRGB(0, 0, width, height, null, 0, width));
    }

    @Test void jpegKeepsOrientationAndPixelDataButDropsGpsCommentsAndTrailer() throws Exception {
        byte[] source = fixture("jpg"), prefix = Arrays.copyOf(source, 2);
        byte[] rest = Arrays.copyOfRange(source, 2, source.length);
        byte[] exifHeader = new byte[]{'E', 'x', 'i', 'f', 0, 0};
        byte[] image = join(prefix, jpegSegment(0xe1, join(exifHeader, exif(ByteOrder.LITTLE_ENDIAN, 6, true))),
            jpegSegment(0xfe, PRIVATE_TEXT), rest, PRIVATE_TEXT);
        byte[] rendered = PublicNotePhoto.render(image, "image/jpeg");
        byte[] clean = PublicNotePhoto.render(source, "image/jpeg");
        byte[] expected = join(prefix, jpegSegment(0xe1, join(exifHeader, exif(ByteOrder.BIG_ENDIAN, 6, false))),
            Arrays.copyOfRange(clean, 2, clean.length));
        assertArrayEquals(expected, rendered);
        pixelsMatch(source, rendered);
    }

    @Test void demoPhotosWithColorProfilesKeepTheirOriginalColors() throws Exception {
        for (String name : new String[]{"dajinhu.jpg", "gulangyu.jpg"}) {
            byte[] source = Files.readAllBytes(Path.of("../data/demo_catalog/photos", name));
            pixelsMatch(source, PublicNotePhoto.render(source, "image/jpeg"));
        }
    }

    @Test void pngKeepsOrientationAndPixelsButRemovesTextAndGps() throws Exception {
        byte[] source = fixture("png"), header = Arrays.copyOf(source, 33);
        byte[] rest = Arrays.copyOfRange(source, 33, source.length);
        byte[] image = join(header, pngChunk("eXIf", exif(ByteOrder.LITTLE_ENDIAN, 8, true)),
            pngChunk("tEXt", join(new byte[]{'k', 0}, PRIVATE_TEXT)), rest, PRIVATE_TEXT);
        byte[] rendered = PublicNotePhoto.render(image, "image/png");
        byte[] clean = PublicNotePhoto.render(source, "image/png");
        assertArrayEquals(join(Arrays.copyOf(clean, 33), pngChunk("eXIf", exif(ByteOrder.BIG_ENDIAN, 8, false)),
            Arrays.copyOfRange(clean, 33, clean.length)), rendered);
        pixelsMatch(source, rendered);
    }

    @Test void webpDropsGpsAndXmpAndRetainsOrientationAndPixels() throws Exception {
        byte[] source = fixture("webp");
        byte[] pixels = Arrays.copyOfRange(source, 12, source.length);
        byte[] extended = new byte[]{0x0c,0,0,0,15,0,0,11,0,0}; // 16 by 12, EXIF and XMP
        byte[] image = riff(join(webpChunk("VP8X", extended), pixels,
            webpChunk("EXIF", exif(ByteOrder.LITTLE_ENDIAN, 3, true)), webpChunk("XMP ", PRIVATE_TEXT)));
        byte[] rendered = PublicNotePhoto.render(image, "image/webp");
        extended[0] = 0x08;
        assertArrayEquals(riff(join(webpChunk("VP8X", extended), pixels,
            webpChunk("EXIF", exif(ByteOrder.BIG_ENDIAN, 3, false)))), rendered);
        pixelsMatch(source, rendered);
    }

    @Test void truncatedJpegFailsClosed() throws Exception {
        byte[] source = fixture("jpg");
        assertThrows(IOException.class, () -> PublicNotePhoto.render(Arrays.copyOf(source, source.length - 2), "image/jpeg"));
    }
}
