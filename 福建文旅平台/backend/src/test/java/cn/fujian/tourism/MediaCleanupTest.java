package cn.fujian.tourism;

import cn.fujian.tourism.auth.AuthService;
import cn.fujian.tourism.catalog.CatalogService;
import cn.fujian.tourism.common.Api;
import cn.fujian.tourism.common.Problem;
import cn.fujian.tourism.media.MediaCleanupService;
import cn.fujian.tourism.media.MediaService;
import java.awt.image.BufferedImage;
import java.io.ByteArrayOutputStream;
import java.math.BigDecimal;
import java.nio.file.*;
import java.util.*;
import java.util.concurrent.*;
import javax.imageio.ImageIO;
import org.junit.jupiter.api.*;
import org.junit.jupiter.api.condition.EnabledIfSystemProperty;
import org.slf4j.MDC;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.mock.web.MockMultipartFile;
import org.springframework.transaction.support.TransactionTemplate;
import static org.junit.jupiter.api.Assertions.*;

@SpringBootTest(webEnvironment=SpringBootTest.WebEnvironment.NONE,properties="app.media-cleanup-enabled=false")
@EnabledIfSystemProperty(named="database.tests",matches="true")
class MediaCleanupTest {
    @Autowired MediaService media;
    @Autowired MediaCleanupService cleanup;
    @Autowired CatalogService catalog;
    @Autowired AuthService auth;
    @Autowired JdbcTemplate db;
    @Autowired TransactionTemplate tx;
    @Value("${app.media-dir}") String mediaDir;
    long admin;

    @BeforeEach void prepare() {
        String name="media_tx_"+UUID.randomUUID().toString().substring(0,8);
        db.update("INSERT INTO admin_user(username,password_hash,display_name,status,created_at,updated_at) VALUES (?,?,'清理事务夹具','ENABLED',NOW(),NOW())",name,auth.hashPassword("FixtureOnly_12345678"));
        admin=db.queryForObject("SELECT id FROM admin_user WHERE username=?",Long.class,name);
        MDC.put("requestId",UUID.randomUUID().toString());
    }
    @AfterEach void finish() {
        db.update("UPDATE admin_user SET status='DISABLED' WHERE id=?",admin);
        db.update("UPDATE auth_session SET revoked_at=NOW() WHERE admin_id=? AND revoked_at IS NULL",admin);
        MDC.remove("requestId");
    }
    long asset() throws Exception {
        var output=new ByteArrayOutputStream();var image=new BufferedImage(16,12,BufferedImage.TYPE_INT_RGB);ImageIO.write(image,"png",output);image.flush();
        return Long.parseLong(media.upload(new MockMultipartFile("file","cleanup-fixture.png","image/png",output.toByteArray()),"RESOURCE_IMAGE",admin).get("id").toString());
    }
    void age(long id) { db.update("UPDATE file_asset SET created_at=? WHERE id=?",Api.now().minusHours(25),id); }
    Path file(long id) { return Path.of(mediaDir).toAbsolutePath().resolve(db.queryForObject("SELECT storage_key FROM file_asset WHERE id=?",String.class,id)); }
    CatalogService.SpotWrite spot(long cover,List<String> gallery) {
        String category=db.queryForObject("SELECT id FROM scenic_category ORDER BY id LIMIT 1",Long.class).toString();
        return new CatalogService.SpotWrite(category,"图片清理事务夹具"+UUID.randomUUID().toString().substring(0,8),"福州","虚构地址，不用于导航",new BigDecimal("26"),new BigDecimal("119"),"仅作图片引用验收","原创像素测试夹具","测试数据","",Long.toString(cover),gallery,List.of(),null);
    }

    @Test void oldUnusedTempIsPurgedIdempotently() throws Exception {
        long id=asset();age(id);Path path=file(id);
        assertTrue(cleanup.cleanOne(id,Api.now().minusHours(24)));
        assertEquals("DELETED",db.queryForObject("SELECT status FROM file_asset WHERE id=?",String.class,id));
        assertNotNull(db.queryForObject("SELECT purged_at FROM file_asset WHERE id=?",Object.class,id));
        assertFalse(Files.exists(path));assertFalse(cleanup.cleanOne(id,Api.now().minusHours(24)));
        assertEquals(404,assertThrows(Problem.class,()->media.access(id,admin)).status);
    }

    @Test void youngTempAndOldActiveAreProtected() throws Exception {
        long id=asset();Path path=file(id);
        assertFalse(cleanup.cleanOne(id,Api.now().minusHours(24)));assertTrue(Files.exists(path));
        age(id);db.update("UPDATE file_asset SET status='ACTIVE' WHERE id=?",id);
        assertFalse(cleanup.cleanOne(id,Api.now().minusHours(24)));assertTrue(Files.exists(path));
    }

    @Test void draftAndHiddenReferencesProtectCoverAndGallery() throws Exception {
        long cover=asset(),gallery=asset();
        var saved=catalog.save(null,spot(cover,List.of(Long.toString(gallery))),admin);
        age(cover);age(gallery);
        // 模拟遗留TEMP引用，验证不能仅凭status或是否公开判断可删除性。
        db.update("UPDATE file_asset SET status='TEMP' WHERE id IN (?,?)",cover,gallery);
        for(String state:List.of("DRAFT","HIDDEN")) {
            db.update("UPDATE scenic_spot SET status=? WHERE id=?",state,saved.get("id"));
            assertFalse(cleanup.cleanOne(cover,Api.now().minusHours(24)));
            assertFalse(cleanup.cleanOne(gallery,Api.now().minusHours(24)));
            assertTrue(Files.exists(file(cover)));assertTrue(Files.exists(file(gallery)));
        }
    }

    @Test void unsupportedPurposeAndUnsafePathAreSkipped() throws Exception {
        long id=asset();age(id);Path original=file(id);String originalKey=original.getFileName().toString();
        db.update("UPDATE file_asset SET purpose='AVATAR' WHERE id=?",id);
        assertFalse(cleanup.cleanOne(id,Api.now().minusHours(24)));assertTrue(Files.exists(original));
        Path sentinel=original.getParent().getParent().resolve("media-sentinel-"+UUID.randomUUID()+".txt");
        Files.writeString(sentinel,"isolated test sentinel");
        try {
            db.update("UPDATE file_asset SET purpose='RESOURCE_IMAGE',storage_key=? WHERE id=?","../"+sentinel.getFileName(),id);
            assertFalse(cleanup.cleanOne(id,Api.now().minusHours(24)));
            assertEquals("isolated test sentinel",Files.readString(sentinel));assertTrue(Files.exists(original));
        } finally {
            db.update("UPDATE file_asset SET storage_key=? WHERE id=?",originalKey,id);
            Files.deleteIfExists(sentinel);cleanup.cleanOne(id,Api.now().minusHours(24));
        }
    }

    @Test void unfinishedDeletionCanResumeAfterRestart() throws Exception {
        long id=asset();age(id);Path path=file(id);
        db.update("UPDATE file_asset SET status='DELETED' WHERE id=?",id);
        assertTrue(cleanup.cleanOne(id,Api.now().minusHours(24)));assertFalse(Files.exists(path));
        assertNotNull(db.queryForObject("SELECT purged_at FROM file_asset WHERE id=?",Object.class,id));
        assertFalse(cleanup.cleanOne(id,Api.now().minusHours(24)));
    }

    @Test void bindingHoldsAssetLockUntilReferenceCommits() throws Exception {
        long id=asset();age(id);var input=spot(id,List.of());
        var locked=new CountDownLatch(1);var release=new CountDownLatch(1);var cleanerStarted=new CountDownLatch(1);
        var pool=Executors.newFixedThreadPool(2);
        try {
            var binding=pool.submit(()->{
                MDC.put("requestId",UUID.randomUUID().toString());
                try { return tx.execute(status->{
                    media.checkOwned(id,admin);locked.countDown();
                    try { if(!release.await(5,TimeUnit.SECONDS))throw new IllegalStateException("test latch timeout"); }
                    catch(InterruptedException e) { Thread.currentThread().interrupt();throw new IllegalStateException(e); }
                    return catalog.save(null,input,admin);
                }); } finally { MDC.remove("requestId"); }
            });
            assertTrue(locked.await(5,TimeUnit.SECONDS));
            var cleaning=pool.submit(()->{cleanerStarted.countDown();return cleanup.cleanOne(id,Api.now().minusHours(24));});
            assertTrue(cleanerStarted.await(5,TimeUnit.SECONDS));
            assertThrows(TimeoutException.class,()->cleaning.get(200,TimeUnit.MILLISECONDS));
            release.countDown();assertNotNull(binding.get(10,TimeUnit.SECONDS));assertFalse(cleaning.get(10,TimeUnit.SECONDS));
            assertEquals("ACTIVE",db.queryForObject("SELECT status FROM file_asset WHERE id=?",String.class,id));assertTrue(Files.exists(file(id)));
        } finally { release.countDown();pool.shutdownNow(); }
    }

    @Test void cleanupCommitCannotBeUndoneByOuterRollback() throws Exception {
        long id=asset();age(id);Path path=file(id);
        tx.execute(status->{assertTrue(cleanup.cleanOne(id,Api.now().minusHours(24)));status.setRollbackOnly();return null;});
        assertEquals("DELETED",db.queryForObject("SELECT status FROM file_asset WHERE id=?",String.class,id));
        assertNotNull(db.queryForObject("SELECT purged_at FROM file_asset WHERE id=?",Object.class,id));assertFalse(Files.exists(path));
        assertEquals(404,assertThrows(Problem.class,()->catalog.save(null,spot(id,List.of()),admin)).status);
    }
}
