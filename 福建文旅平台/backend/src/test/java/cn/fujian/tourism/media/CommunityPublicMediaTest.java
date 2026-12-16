package cn.fujian.tourism.media;

import cn.fujian.tourism.auth.AuthService;
import cn.fujian.tourism.common.Api;
import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import java.io.ByteArrayInputStream;
import java.io.IOException;
import java.nio.ByteBuffer;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.ArrayList;
import java.util.List;
import java.util.Map;
import java.util.UUID;
import javax.imageio.ImageIO;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.condition.EnabledIfSystemProperty;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.autoconfigure.web.servlet.AutoConfigureMockMvc;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.http.MediaType;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.mock.web.MockMultipartFile;
import org.springframework.test.web.servlet.MockMvc;
import org.springframework.transaction.annotation.Transactional;
import static org.junit.jupiter.api.Assertions.*;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.*;

/** Published and private media have separate visibility and representation contracts. */
@SpringBootTest(properties="app.media-cleanup-enabled=false")
@AutoConfigureMockMvc
@EnabledIfSystemProperty(named="database.tests",matches="true")
@Transactional
class CommunityPublicMediaTest {
    @Autowired JdbcTemplate db;
    @Autowired AuthService auth;
    @Autowired MediaService media;
    @Autowired MockMvc mvc;
    @Autowired ObjectMapper json;

    private final List<Path> files = new ArrayList<>();

    @AfterEach void removeUploadedFiles() throws IOException {
        for (Path file : files) Files.deleteIfExists(file);
    }

    @Test void publicAvatarFromPublishedNotePreservesOrientationAndReturnsPrivateOriginalOnlyToOwner() throws Exception {
        long author = user();
        String ownerToken = token(author);
        byte[] source = jpegWithGps();
        String avatar = upload("AVATAR", author, source);
        bindAvatar(author, avatar);
        long note = note(author, "DRAFT");

        mvc.perform(get(accessPath(avatar))).andExpect(status().isNotFound());
        String own = data("/api/v1/me/notes/" + note, ownerToken).path("authorAvatarUrl").asText();
        assertTrue(own.contains("scope=PRIVATE_USER"));
        mvc.perform(get(own)).andExpect(status().isOk()).andExpect(content().bytes(source));

        publish(note);
        String url = renewed(avatar, null);
        assertTrue(url.contains("scope=PUBLIC_AVATAR"));
        String noteAvatar = data("/api/v1/notes/" + note, null).path("authorAvatarUrl").asText();
        assertPublicJpeg(url);
        assertPublicJpeg(noteAvatar);

        db.update("UPDATE app_user SET status='DISABLED' WHERE id=?", author);
        mvc.perform(get(accessPath(avatar))).andExpect(status().isNotFound());
        mvc.perform(get(url)).andExpect(status().isNotFound());
        db.update("UPDATE app_user SET status='ENABLED' WHERE id=?", author);
        assertPublicJpeg(url);

        hide(note);
        mvc.perform(get(accessPath(avatar))).andExpect(status().isNotFound());
        mvc.perform(get(url)).andExpect(status().isNotFound());
        mvc.perform(get(noteAvatar)).andExpect(status().isNotFound());
        mvc.perform(get(accessPath(avatar)).header("Authorization", "Bearer " + token(user())))
            .andExpect(status().isNotFound());
        mvc.perform(get(renewed(avatar, ownerToken))).andExpect(status().isOk()).andExpect(content().bytes(source));
    }

    @Test void publicCommentAvatarNeedsPublishedCommentAndParentAndCurrentAvatar() throws Exception {
        long commenter = user();
        long note = note(user(), "PUBLISHED");
        byte[] source = jpegWithGps();
        String avatar = upload("AVATAR", commenter, source);
        bindAvatar(commenter, avatar);
        db.update("INSERT INTO note_comment(note_id,user_id,content,status,created_at,updated_at) VALUES (?,?,'合成评论','PENDING',?,?)",
            note, commenter, Api.now(), Api.now());

        mvc.perform(get(accessPath(avatar))).andExpect(status().isNotFound());
        String own = data("/api/v1/me/comments", token(commenter)).path("items").get(0).path("avatarUrl").asText();
        assertTrue(own.contains("scope=PRIVATE_USER"));
        mvc.perform(get(own)).andExpect(status().isOk()).andExpect(content().bytes(source));

        db.update("UPDATE note_comment SET status='PUBLISHED' WHERE note_id=? AND user_id=?", note, commenter);
        String commentAvatar = data("/api/v1/notes/" + note + "/comments", null).path("items").get(0).path("avatarUrl").asText();
        String renewed = renewed(avatar, null);
        assertPublicJpeg(commentAvatar);
        assertPublicJpeg(renewed);

        String replacement = upload("AVATAR", commenter, source);
        bindAvatar(commenter, replacement);
        mvc.perform(get(accessPath(avatar))).andExpect(status().isNotFound());
        mvc.perform(get(commentAvatar)).andExpect(status().isNotFound());
        String replacementLink = renewed(replacement, null);
        assertPublicJpeg(replacementLink);

        hide(note);
        mvc.perform(get(accessPath(replacement))).andExpect(status().isNotFound());
        mvc.perform(get(replacementLink)).andExpect(status().isNotFound());
    }

    @Test void noteImageLinkCanBeRenewedOnlyForPublishedReference() throws Exception {
        long author = user();
        long note = note(author, "DRAFT");
        byte[] source = jpegWithGps();
        String asset = upload("NOTE_IMAGE", author, source);
        db.update("UPDATE file_asset SET status='ACTIVE' WHERE id=?", asset);
        db.update("INSERT INTO note_image(note_id,asset_id,sort_order,created_at,updated_at) VALUES (?,?,0,?,?)",
            note, asset, Api.now(), Api.now());
        mvc.perform(get(accessPath(asset))).andExpect(status().isNotFound());

        publish(note);
        String url = renewed(asset, null);
        assertTrue(url.contains("scope=PUBLIC_NOTE") && url.contains("ref=" + note + "&"));
        assertPublicJpeg(url);

        hide(note);
        mvc.perform(get(accessPath(asset))).andExpect(status().isNotFound());
        mvc.perform(get(url)).andExpect(status().isNotFound());
        mvc.perform(get(renewed(asset, token(author)))).andExpect(status().isOk()).andExpect(content().bytes(source));
    }

    @Test void publicThumbnailRechecksSignatureAndPublicationEvenAfterCacheHit() throws Exception {
        long author=user(), note=note(author,"DRAFT");
        var photo=new java.awt.image.BufferedImage(1280,720,java.awt.image.BufferedImage.TYPE_INT_RGB);
        var random=new java.util.Random(8);
        for (int y=0;y<720;y++) for (int x=0;x<1280;x++) photo.setRGB(x,y,random.nextInt());
        var bytes=new java.io.ByteArrayOutputStream();
        assertTrue(ImageIO.write(photo,"jpeg",bytes));
        String asset=upload("NOTE_IMAGE",author,bytes.toByteArray());
        db.update("UPDATE file_asset SET status='ACTIVE' WHERE id=?",asset);
        db.update("INSERT INTO note_image(note_id,asset_id,sort_order,created_at,updated_at) VALUES (?,?,0,?,?)",
                note,asset,Api.now(),Api.now());
        String privateUrl=renewed(asset,token(author));
        mvc.perform(get(privateUrl+"&thumbnail=true")).andExpect(status().isOk()).andExpect(content().bytes(bytes.toByteArray()));
        publish(note);
        String url=renewed(asset,null);
        String thumbnail=url+"&thumbnail=true";
        byte[] cover=mvc.perform(get(thumbnail)).andExpect(status().isOk())
            .andExpect(header().string("Cache-Control","no-store")).andReturn().getResponse().getContentAsByteArray();
        var decoded=ImageIO.read(new ByteArrayInputStream(cover));
        assertEquals(640,decoded.getWidth());
        assertEquals(360,decoded.getHeight());
        assertTrue(cover.length < bytes.size());
        mvc.perform(get(thumbnail)).andExpect(status().isOk()).andExpect(content().bytes(cover));
        mvc.perform(get(thumbnail.replace("signature=","signature=0"))).andExpect(status().isForbidden());
        var original=mvc.perform(get(url)).andReturn().getResponse().getContentAsByteArray();
        assertEquals(1280,ImageIO.read(new ByteArrayInputStream(original)).getWidth());
        hide(note);
        mvc.perform(get(thumbnail)).andExpect(status().isNotFound());
    }

    private long user() {
        String openId = "community-media-" + UUID.randomUUID();
        db.update("INSERT INTO app_user(openid,nickname,status,created_at,updated_at) VALUES (?,'合成游客','ENABLED',?,?)",
            openId, Api.now(), Api.now());
        return db.queryForObject("SELECT id FROM app_user WHERE openid=?", Long.class, openId);
    }

    private long note(long author, String status) {
        String title = UUID.randomUUID().toString();
        db.update("INSERT INTO travel_note(user_id,title,content,status,created_at,updated_at) VALUES (?,?,'合成游记正文',?,?,?)",
            author, title, status, Api.now(), Api.now());
        return db.queryForObject("SELECT id FROM travel_note WHERE user_id=? AND title=?", Long.class, author, title);
    }

    private void publish(long note) {
        db.update("UPDATE travel_note SET status='PUBLISHED',published_at=? WHERE id=?", Api.now(), note);
    }

    private void hide(long note) {
        db.update("UPDATE travel_note SET status='HIDDEN' WHERE id=?", note);
    }

    private void bindAvatar(long owner, String avatar) {
        db.update("UPDATE file_asset SET status='ACTIVE' WHERE id=?", avatar);
        db.update("UPDATE app_user SET avatar_asset_id=? WHERE id=?", avatar, owner);
    }

    private String upload(String purpose, long owner, byte[] bytes) throws IOException {
        String asset = media.upload(new MockMultipartFile("file", "synthetic.jpg", "image/jpeg", bytes),
            purpose, "USER", owner).get("id").toString();
        String key = db.queryForObject("SELECT storage_key FROM file_asset WHERE id=?", String.class, asset);
        files.add(media.storagePath(key));
        return asset;
    }

    private String token(long owner) {
        return auth.userSession(owner, Map.of()).get("token").toString();
    }

    private String accessPath(String asset) {
        return "/api/v1/assets/" + asset + "/access";
    }

    private String renewed(String asset, String token) throws Exception {
        JsonNode data = data(accessPath(asset), token);
        assertEquals(asset, data.path("assetId").asText());
        return data.path("url").asText();
    }

    private JsonNode data(String url, String token) throws Exception {
        var request = get(url);
        if (token != null) request.header("Authorization", "Bearer " + token);
        byte[] response = mvc.perform(request).andExpect(status().isOk()).andReturn().getResponse().getContentAsByteArray();
        return json.readTree(response).path("data");
    }

    private static byte[] exif(boolean gps) {
        var bytes = ByteBuffer.allocate(gps ? 50 : 32)
            .put("Exif\0\0".getBytes(StandardCharsets.US_ASCII)).putShort((short)0x4d4d)
            .putShort((short)42).putInt(8).putShort((short)(gps ? 2 : 1))
            .putShort((short)0x0112).putShort((short)3).putInt(1).putShort((short)6).putShort((short)0);
        if (gps) bytes.putShort((short)0x8825).putShort((short)4).putInt(1).putInt(38);
        bytes.putInt(0);
        if (gps) bytes.putShort((short)0).putInt(0);
        return bytes.array();
    }

    private static byte[] jpegWithGps() throws IOException {
        byte[] jpeg = Files.readAllBytes(Path.of("../tests/fixtures/media/valid.jpg"));
        byte[] exif = exif(true);
        return ByteBuffer.allocate(jpeg.length + exif.length + 4).put(jpeg, 0, 2)
            .put((byte)0xff).put((byte)0xe1).putShort((short)(exif.length + 2)).put(exif)
            .put(jpeg, 2, jpeg.length - 2).array();
    }

    private void assertPublicJpeg(String url) throws Exception {
        byte[] bytes = mvc.perform(get(url)).andExpect(status().isOk())
            .andExpect(content().contentType(MediaType.IMAGE_JPEG)).andReturn().getResponse().getContentAsByteArray();
        byte[] exif = exif(false);
        var encoded = ByteBuffer.wrap(bytes);
        assertEquals((short)0xffd8, encoded.getShort());
        assertEquals((short)0xffe1, encoded.getShort());
        assertEquals(exif.length + 2, Short.toUnsignedInt(encoded.getShort()));
        byte[] payload = new byte[exif.length];
        encoded.get(payload);
        assertArrayEquals(exif, payload);
        assertNotNull(ImageIO.read(new ByteArrayInputStream(bytes)));
    }
}
