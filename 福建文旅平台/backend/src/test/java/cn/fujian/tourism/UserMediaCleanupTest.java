package cn.fujian.tourism;

import cn.fujian.tourism.auth.*;
import cn.fujian.tourism.common.*;
import cn.fujian.tourism.media.*;
import java.nio.file.*;
import java.util.*;
import org.junit.jupiter.api.*;
import org.junit.jupiter.api.condition.EnabledIfSystemProperty;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.mock.web.*;
import org.springframework.test.context.bean.override.mockito.MockitoBean;
import static org.junit.jupiter.api.Assertions.*;
import static org.mockito.ArgumentMatchers.*;
import static org.mockito.Mockito.*;

@SpringBootTest(properties="app.media-cleanup-enabled=false")
@EnabledIfSystemProperty(named="database.tests",matches="true")
class UserMediaCleanupTest {
    @Autowired JdbcTemplate db;@Autowired MediaService media;@Autowired MediaCleanupService cleanup;@Autowired WechatUserService users;
    @MockitoBean WechatGateway gateway;
    Map<String,Object> session;long user;
    @BeforeEach @SuppressWarnings("unchecked") void setup(){String openid="clean_user_"+UUID.randomUUID();when(gateway.exchange(anyString())).thenReturn(openid);session=users.login("fixture");user=Long.parseLong(((Map<String,Object>)session.get("profile")).get("id").toString());}
    @AfterEach void finish(){db.update("UPDATE app_user SET status='DISABLED',nickname='虚拟清理验收夹具' WHERE id=?",user);db.update("UPDATE auth_session SET revoked_at=NOW() WHERE user_id=?",user);}
    long upload(String purpose)throws Exception{return Long.parseLong(media.upload(new MockMultipartFile("file","fixture.png","image/png",Files.readAllBytes(Path.of("../tests/fixtures/media/valid.png"))),purpose,"USER",user).get("id").toString());}
    void age(long id){db.update("UPDATE file_asset SET created_at=? WHERE id=?",Api.now().minusHours(25),id);}
    @Test void oldUnusedAvatarAndNoteImagesArePurgedButYoungFilesRemain()throws Exception{
        for(String purpose:List.of("AVATAR","NOTE_IMAGE")){long id=upload(purpose);assertFalse(cleanup.cleanOne(id,Api.now().minusHours(24)));age(id);assertTrue(cleanup.cleanOne(id,Api.now().minusHours(24)));assertEquals("DELETED",db.queryForObject("SELECT status FROM file_asset WHERE id=?",String.class,id));assertNotNull(db.queryForObject("SELECT purged_at FROM file_asset WHERE id=?",Object.class,id));assertFalse(cleanup.cleanOne(id,Api.now().minusHours(24)));}
    }
    @Test void currentAvatarReferenceProtectsFileEvenIfTemporarilyMarkedTemp()throws Exception{
        long id=upload("AVATAR");var request=new MockHttpServletRequest();request.addHeader("Authorization","Bearer "+session.get("token"));users.update(request,"头像清理引用验收",Long.toString(id));age(id);db.update("UPDATE file_asset SET status='TEMP' WHERE id=?",id);assertFalse(cleanup.cleanOne(id,Api.now().minusHours(24)));assertEquals(id,db.queryForObject("SELECT avatar_asset_id FROM app_user WHERE id=?",Long.class,user));
    }
    @Test void expiredDeletedUserFileCanResumePurge()throws Exception{
        long id=upload("NOTE_IMAGE");age(id);db.update("UPDATE file_asset SET status='DELETED' WHERE id=?",id);assertTrue(cleanup.cleanOne(id,Api.now().minusHours(24)));assertNotNull(db.queryForObject("SELECT purged_at FROM file_asset WHERE id=?",Object.class,id));
    }
}
