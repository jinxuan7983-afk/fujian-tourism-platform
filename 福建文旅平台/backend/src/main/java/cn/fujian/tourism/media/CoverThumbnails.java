package cn.fujian.tourism.media;

import cn.fujian.tourism.auth.AuthService;
import java.awt.RenderingHints;
import java.awt.image.BufferedImage;
import java.io.ByteArrayInputStream;
import java.io.ByteArrayOutputStream;
import java.io.IOException;
import java.util.LinkedHashMap;
import java.util.Set;
import java.util.concurrent.Semaphore;
import javax.imageio.ImageIO;
import javax.imageio.stream.MemoryCacheImageInputStream;
import org.springframework.core.io.ByteArrayResource;
import org.springframework.core.io.Resource;
import org.springframework.http.CacheControl;
import org.springframework.http.MediaType;
import org.springframework.http.ResponseEntity;

/** 公开封面按内容去重，最多缓存 128 张、16 MiB。缓存没有独立访问入口。 */
final class CoverThumbnails {
    private static final int SIDE = 640;
    private static final int MAX_SOURCE = 5 * 1024 * 1024;
    private static final Set<String> SCOPES = Set.of("PUBLIC","PUBLIC_NOTE","PUBLIC_HOTEL",
        "PUBLIC_ROOM","PUBLIC_ACTIVITY","PUBLIC_ARTICLE");
    private final LinkedHashMap<String,byte[]> cache = new LinkedHashMap<>(32,0.75f,true);
    private final Semaphore permits = new Semaphore(2);
    private int bytes;

    private synchronized byte[] cached(String key) { return cache.get(key); }

    private synchronized void remember(String key, byte[] image) {
        if (cache.putIfAbsent(key,image) != null) return;
        bytes += image.length;
        var oldest = cache.values().iterator();
        while (cache.size() > 128 || bytes > 16 * 1024 * 1024) {
            bytes -= oldest.next().length;
            oldest.remove();
        }
    }

    ResponseEntity<Resource> render(ResponseEntity<Resource> source, String scope) {
        var body = source.getBody();
        var mime = source.getHeaders().getContentType();
        if (!SCOPES.contains(scope) || body == null || mime == null || !mime.getType().equals("image")
                || !source.getStatusCode().is2xxSuccessful() || !permits.tryAcquire()) return source;
        try {
            if (body.contentLength() > MAX_SOURCE) return source;
            byte[] raw;
            try (var in = body.getInputStream()) { raw = in.readNBytes(MAX_SOURCE+1); }
            if (raw.length > MAX_SOURCE) return source;
            String key = AuthService.sha(raw);
            byte[] thumb = cached(key);
            if (thumb == null) {
                thumb = resize(raw,mime.toString());
                if (thumb == null || thumb.length >= raw.length) return source;
                remember(key,thumb);
            }
            var type = thumb[0] == (byte)0x89 ? MediaType.IMAGE_PNG : MediaType.IMAGE_JPEG;
            return ResponseEntity.ok().contentType(type).contentLength(thumb.length)
                    .cacheControl(CacheControl.noStore()).body(new ByteArrayResource(thumb));
        } catch (IOException | RuntimeException unsupported) {
            return source;
        } finally {
            permits.release();
        }
    }

    private static byte[] resize(byte[] raw,String mime) throws IOException {
        // 清洗后仍带方向标签的照片沿用原图，让微信正确处理旋转。
        byte[] image = PublicNotePhoto.render(raw,mime);
        for (int i=0;i+3<image.length;i++) {
            if ((image[i]=='E' || image[i]=='e') && (image[i+1]=='x' || image[i+1]=='X')
                    && (image[i+2]=='i' || image[i+2]=='I') && (image[i+3]=='f' || image[i+3]=='F')) return null;
        }
        try (var input = new MemoryCacheImageInputStream(new ByteArrayInputStream(image))) {
            var readers = ImageIO.getImageReaders(input);
            if (!readers.hasNext()) return null;
            var reader = readers.next();
            try {
                reader.setInput(input,true,true);
                int width = reader.getWidth(0), height = reader.getHeight(0);
                int edge = Math.max(width,height);
                if (edge <= SIDE || edge > 8000 || Math.min(width,height) < 1) return null;
                var options = reader.getDefaultReadParam();
                int step = Math.max(1,edge/SIDE);
                options.setSourceSubsampling(step,step,0,0);
                var decoded = reader.read(0,options);
                boolean alpha = decoded.getColorModel().hasAlpha();
                var scaled = new BufferedImage(Math.max(1,Math.round((float)width*SIDE/edge)),
                    Math.max(1,Math.round((float)height*SIDE/edge)),
                    alpha ? BufferedImage.TYPE_INT_ARGB : BufferedImage.TYPE_INT_RGB);
                var graphics = scaled.createGraphics();
                try {
                    graphics.setRenderingHint(RenderingHints.KEY_INTERPOLATION,RenderingHints.VALUE_INTERPOLATION_BILINEAR);
                    graphics.drawImage(decoded,0,0,scaled.getWidth(),scaled.getHeight(),null);
                } finally { graphics.dispose(); decoded.flush(); }
                var out = new ByteArrayOutputStream();
                try { return ImageIO.write(scaled,alpha ? "png" : "jpeg",out) ? out.toByteArray() : null; }
                finally { scaled.flush(); }
            } finally { reader.dispose(); }
        }
    }
}
