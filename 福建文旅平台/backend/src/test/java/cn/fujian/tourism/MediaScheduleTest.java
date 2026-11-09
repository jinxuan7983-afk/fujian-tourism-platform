package cn.fujian.tourism;

import cn.fujian.tourism.auth.AuthService;
import cn.fujian.tourism.common.Api;
import cn.fujian.tourism.media.MediaService;
import java.nio.file.*;
import java.util.*;
import org.junit.jupiter.api.*;
import org.junit.jupiter.api.condition.EnabledIfSystemProperty;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.mock.web.MockMultipartFile;
import org.springframework.test.annotation.DirtiesContext;
import static org.junit.jupiter.api.Assertions.*;

@SpringBootTest(properties={"app.media-cleanup-enabled=true","app.media-cleanup-delay-ms=500","app.media-cleanup-initial-delay-ms=500"})
@DirtiesContext(classMode=DirtiesContext.ClassMode.AFTER_CLASS)
@EnabledIfSystemProperty(named="database.tests",matches="true")
class MediaScheduleTest {
    @Autowired JdbcTemplate db;@Autowired AuthService auth;@Autowired MediaService media;
    @Test void realScheduledWorkerPurgesOldFixtureWithoutCallingSweepDirectly()throws Exception{
        String name="schedule_"+UUID.randomUUID().toString().substring(0,8);db.update("INSERT INTO admin_user(username,password_hash,display_name,created_at,updated_at) VALUES (?,?,'定时调度虚拟夹具',NOW(),NOW())",name,auth.hashPassword("FixtureOnly_12345678"));long admin=db.queryForObject("SELECT id FROM admin_user WHERE username=?",Long.class,name);
        try{
            long id=Long.parseLong(media.upload(new MockMultipartFile("file","scheduler.png","image/png",Files.readAllBytes(Path.of("../tests/fixtures/media/valid.png"))),"RESOURCE_IMAGE",admin).get("id").toString());db.update("UPDATE file_asset SET created_at=? WHERE id=?",Api.now().minusHours(25),id);
            long deadline=System.nanoTime()+java.util.concurrent.TimeUnit.SECONDS.toNanos(8);while(System.nanoTime()<deadline && db.queryForObject("SELECT purged_at FROM file_asset WHERE id=?",Object.class,id)==null)Thread.sleep(100);
            assertEquals("DELETED",db.queryForObject("SELECT status FROM file_asset WHERE id=?",String.class,id));assertNotNull(db.queryForObject("SELECT purged_at FROM file_asset WHERE id=?",Object.class,id));
        }finally{db.update("UPDATE admin_user SET status='DISABLED' WHERE id=?",admin);}
    }
}
