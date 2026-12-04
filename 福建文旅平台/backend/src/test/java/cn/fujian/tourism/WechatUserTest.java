package cn.fujian.tourism;

import cn.fujian.tourism.auth.*;
import cn.fujian.tourism.common.*;
import cn.fujian.tourism.media.MediaService;
import com.fasterxml.jackson.databind.*;
import java.nio.charset.StandardCharsets;
import java.nio.file.*;
import java.util.*;
import java.util.concurrent.*;
import org.junit.jupiter.api.*;
import org.junit.jupiter.api.condition.EnabledIfSystemProperty;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.autoconfigure.web.servlet.AutoConfigureMockMvc;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.http.MediaType;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.mock.web.*;
import org.springframework.test.context.bean.override.mockito.MockitoBean;
import org.springframework.test.web.servlet.*;
import org.springframework.transaction.support.TransactionTemplate;
import static org.junit.jupiter.api.Assertions.*;
import static org.mockito.ArgumentMatchers.*;
import static org.mockito.Mockito.*;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.*;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.*;

@SpringBootTest(properties="app.media-cleanup-enabled=false")
@AutoConfigureMockMvc
@EnabledIfSystemProperty(named="database.tests",matches="true")
class WechatUserTest {
    @Autowired JdbcTemplate db;@Autowired WechatUserService users;@Autowired AuthService auth;@Autowired MediaService media;@Autowired MockMvc mvc;@Autowired ObjectMapper json;@Autowired TransactionTemplate tx;
    @MockitoBean WechatGateway gateway;
    String prefix;Long adminId;
    @BeforeEach void setup(){prefix="wx_test_"+UUID.randomUUID().toString().substring(0,8)+"_";when(gateway.exchange(anyString())).thenAnswer(call->{assertFalse(org.springframework.transaction.support.TransactionSynchronizationManager.isActualTransactionActive());return prefix+call.getArgument(0);});}
    @AfterEach void cleanup(){db.update("UPDATE auth_session s JOIN app_user u ON u.id=s.user_id SET s.revoked_at=NOW() WHERE LEFT(u.openid,?)=? AND s.revoked_at IS NULL",prefix.length(),prefix);db.update("UPDATE app_user SET status='DISABLED' WHERE LEFT(openid,?)=?",prefix.length(),prefix);if(adminId!=null){db.update("UPDATE admin_user SET status='DISABLED' WHERE id=?",adminId);db.update("UPDATE auth_session SET revoked_at=NOW() WHERE admin_id=?",adminId);}}
    @SuppressWarnings("unchecked") Map<String,Object> profile(Map<String,Object> session){return (Map<String,Object>)session.get("profile");}
    MockHttpServletRequest request(Map<String,Object> session){var r=new MockHttpServletRequest();r.addHeader("Authorization","Bearer "+session.get("token"));return r;}
    String bearer(Map<String,Object> session){return "Bearer "+session.get("token");}
    long id(Map<String,Object> session){return Long.parseLong(profile(session).get("id").toString());}
    Map<String,Object> admin(){String name=prefix+"admin";db.update("INSERT INTO admin_user(username,password_hash,display_name,created_at,updated_at) VALUES (?,?,'微信测试管理员',NOW(),NOW())",name,auth.hashPassword("FixtureOnly_12345678"));adminId=db.queryForObject("SELECT id FROM admin_user WHERE username=?",Long.class,name);return auth.login(name,"FixtureOnly_12345678");}
    Map<String,Object> upload(Map<String,Object> session,String purpose)throws Exception{byte[] png=Files.readAllBytes(Path.of("../tests/fixtures/media/valid.png"));return media.upload(new MockMultipartFile("file","avatar.png","image/png",png),purpose,"USER",id(session));}

    @Test void loginReturnsSevenDayOpaqueSessionAndOnlyPublicProfile()throws Exception {
        var first=users.login("alice");var second=users.login("alice");assertEquals(id(first),id(second));assertNotEquals(first.get("token"),second.get("token"));assertEquals("USER",first.get("subjectType"));assertEquals(43,first.get("token").toString().length());
        assertEquals(Set.of("id","nickname","avatarUrl","status"),profile(first).keySet());assertNull(profile(first).get("avatarUrl"));
        assertEquals(1,db.queryForObject("SELECT COUNT(*) FROM app_user WHERE openid=?",Integer.class,prefix+"alice"));
        String hash=AuthService.sha(first.get("token").toString().getBytes(StandardCharsets.UTF_8));assertEquals(1,db.queryForObject("SELECT COUNT(*) FROM auth_session WHERE token_hash=? AND subject_type='USER' AND TIMESTAMPDIFF(SECOND,created_at,expires_at)=604800",Integer.class,hash));
        mvc.perform(get("/api/v1/me").header("Authorization",bearer(first))).andExpect(status().isOk()).andExpect(jsonPath("$.data.id").value(Long.toString(id(first)))).andExpect(jsonPath("$.data.openid").doesNotExist());
    }
    @Test void concurrentFirstLoginCreatesExactlyOneUser()throws Exception {
        var pool=Executors.newFixedThreadPool(4);var gate=new CountDownLatch(1);
        try {var jobs=new ArrayList<Future<Map<String,Object>>>();for(int i=0;i<4;i++)jobs.add(pool.submit(()->{gate.await();return users.login("concurrent");}));gate.countDown();Set<Long> ids=new HashSet<>();Set<Object> tokens=new HashSet<>();for(var job:jobs){var s=job.get(20,TimeUnit.SECONDS);ids.add(id(s));tokens.add(s.get("token"));}assertEquals(1,ids.size());assertEquals(4,tokens.size());assertEquals(1,db.queryForObject("SELECT COUNT(*) FROM app_user WHERE openid=?",Integer.class,prefix+"concurrent"));}finally{pool.shutdownNow();}
    }
    @Test void openidCaseRemainsDistinct(){assertNotEquals(id(users.login("case")),id(users.login("CASE")));}
    @Test void logoutRevokesOnlyCurrentSessionAndReplaySucceeds()throws Exception {
        var a=users.login("alice");var b=users.login("alice");for(int i=0;i<2;i++)mvc.perform(post("/api/v1/auth/logout").header("Authorization",bearer(a))).andExpect(status().isOk());
        mvc.perform(get("/api/v1/me").header("Authorization",bearer(a))).andExpect(status().isUnauthorized());assertEquals(id(b),Long.parseLong(users.me(request(b)).get("id").toString()));
    }
    @Test void roleBoundaryAndOptionalAuthenticationAreEnforced()throws Exception {
        var user=users.login("alice");var admin=admin();mvc.perform(get("/api/v1/admin/me").header("Authorization",bearer(user))).andExpect(status().isForbidden());mvc.perform(get("/api/v1/me").header("Authorization",bearer(admin))).andExpect(status().isForbidden());
        mvc.perform(post("/api/v1/admin/auth/logout").header("Authorization",bearer(user))).andExpect(status().isForbidden());mvc.perform(post("/api/v1/auth/logout").header("Authorization",bearer(admin))).andExpect(status().isForbidden());
        mvc.perform(get("/api/v1/categories").header("Authorization",bearer(user))).andExpect(status().isOk());mvc.perform(get("/api/v1/categories").header("Authorization","Bearer invalid")).andExpect(status().isUnauthorized());
        mvc.perform(post("/api/v1/admin/me/password").header("Authorization",bearer(user)).contentType(MediaType.APPLICATION_JSON).content("{\"oldPassword\":\"FixtureOnly_12345678\",\"newPassword\":\"Different123\"}")).andExpect(status().isForbidden());
    }
    @Test void invalidInputsNeverCallWechatOrChangeProfile()throws Exception {
        for(String body:new String[]{"{}","{\"code\":\" \"}","{\"code\":\""+"x".repeat(257)+"\"}","{\"code\":\"x\",\"openid\":\"forged\"}"})mvc.perform(post("/api/v1/auth/wechat").contentType(MediaType.APPLICATION_JSON).content(body)).andExpect(status().isBadRequest());verifyNoInteractions(gateway);
        var user=users.login("alice");for(String body:new String[]{"{}","{\"nickname\":\" \"}","{\"nickname\":\""+"字".repeat(33)+"\"}","{\"avatarAssetId\":\"-1\"}","{\"nickname\":\"ok\",\"status\":\"ENABLED\"}"})mvc.perform(patch("/api/v1/me").header("Authorization",bearer(user)).contentType(MediaType.APPLICATION_JSON).content(body)).andExpect(status().isBadRequest());assertEquals("游客",users.me(request(user)).get("nickname"));
        mvc.perform(patch("/api/v1/me").header("Authorization",bearer(user)).contentType(MediaType.APPLICATION_JSON).content(json.writeValueAsString(Map.of("nickname","字".repeat(32))))).andExpect(status().isOk());
    }
    @Test void disabledExpiredAndForgedSessionsAreRejected()throws Exception {
        var user=users.login("alice");db.update("UPDATE auth_session SET expires_at=NOW()-INTERVAL 1 SECOND WHERE user_id=?",id(user));mvc.perform(get("/api/v1/me").header("Authorization",bearer(user))).andExpect(status().isUnauthorized());
        var current=users.login("alice");db.update("UPDATE app_user SET status='DISABLED' WHERE id=?",id(current));mvc.perform(get("/api/v1/me").header("Authorization",bearer(current))).andExpect(status().isForbidden());var error=assertThrows(Problem.class,()->users.login("alice"));assertEquals(403,error.status);assertEquals(2,db.queryForObject("SELECT COUNT(*) FROM auth_session WHERE user_id=?",Integer.class,id(user)));
        mvc.perform(get("/api/v1/me")).andExpect(status().isUnauthorized());mvc.perform(get("/api/v1/me").header("Authorization","Bearer forged")).andExpect(status().isUnauthorized());
    }
    @Test void avatarMustBeOwnedAndPurposeCorrectAndFailureIsAtomic()throws Exception {
        var alice=users.login("alice");var bob=users.login("bob");var avatar=upload(alice,"AVATAR");var note=upload(alice,"NOTE_IMAGE");var foreign=upload(bob,"AVATAR");
        for(Object invalid:new Object[]{foreign.get("id"),note.get("id")}){assertThrows(Problem.class,()->users.update(request(alice),"不得保存",invalid.toString()));assertEquals("游客",users.me(request(alice)).get("nickname"));}
        var profile=users.update(request(alice),"山海旅人",avatar.get("id").toString());assertEquals("山海旅人",profile.get("nickname"));assertTrue(profile.get("avatarUrl").toString().contains("scope=PRIVATE_USER"));assertEquals("ACTIVE",db.queryForObject("SELECT status FROM file_asset WHERE id=?",String.class,avatar.get("id")));
        users.update(request(alice),"只改昵称",null);assertNotNull(users.me(request(alice)).get("avatarUrl"));assertNotNull(users.login("alice").get("profile"));
        db.update("UPDATE file_asset SET status='DELETED' WHERE id=?",foreign.get("id"));assertEquals(404,assertThrows(Problem.class,()->users.update(request(bob),null,foreign.get("id").toString())).status);
    }
    @Test void userUploadAccessAndSignedScopeCannotCrossOwnersOrRoles()throws Exception {
        var alice=users.login("alice");var bob=users.login("bob");var image=upload(alice,"AVATAR");long asset=Long.parseLong(image.get("id").toString());
        mvc.perform(get(image.get("previewUrl").toString())).andExpect(status().isOk()).andExpect(header().string("Cache-Control","no-store"));
        mvc.perform(get("/api/v1/assets/"+asset+"/access").header("Authorization",bearer(alice))).andExpect(status().isOk());mvc.perform(get("/api/v1/assets/"+asset+"/access").header("Authorization",bearer(bob))).andExpect(status().isNotFound());mvc.perform(get("/api/v1/assets/"+asset+"/access")).andExpect(status().isNotFound());
        mvc.perform(get(media.link(asset,"PRIVATE_USER",id(bob),0))).andExpect(status().isNotFound());mvc.perform(get(image.get("previewUrl").toString().replace("PRIVATE_USER","PRIVATE"))).andExpect(status().isForbidden());
        var admin=admin();mvc.perform(get("/api/v1/assets/"+asset+"/access").header("Authorization",bearer(admin))).andExpect(status().isOk());
        byte[] png=Files.readAllBytes(Path.of("../tests/fixtures/media/valid.png"));mvc.perform(multipart("/api/v1/assets").file(new MockMultipartFile("file","x.png","image/png",png)).param("purpose","RESOURCE_IMAGE").header("Authorization",bearer(alice))).andExpect(status().isForbidden());
        db.update("UPDATE app_user SET status='DISABLED' WHERE id=?",id(alice));mvc.perform(get(image.get("previewUrl").toString())).andExpect(status().isNotFound());
    }
    @Test void upstreamFailureCreatesNeitherUserNorSession()throws Exception {
        when(gateway.exchange("unavailable")).thenThrow(new Problem(503,"UPSTREAM_UNAVAILABLE","微信登录暂不可用"));mvc.perform(post("/api/v1/auth/wechat").contentType(MediaType.APPLICATION_JSON).content("{\"code\":\"unavailable\"}")).andExpect(status().isServiceUnavailable());assertEquals(0,db.queryForObject("SELECT COUNT(*) FROM app_user WHERE LEFT(openid,?)=?",Integer.class,prefix.length(),prefix));
    }
    @Test void replacingAvatarRetiresOnlyThePreviousFile()throws Exception {
        var user=users.login("replace-avatar");
        String old=upload(user,"AVATAR").get("id").toString();
        String current=upload(user,"AVATAR").get("id").toString();
        users.update(request(user),null,old);
        users.update(request(user),null,current);
        users.update(request(user),"同一张头像",current);
        assertEquals("DELETED",db.queryForObject("SELECT status FROM file_asset WHERE id=?",String.class,old));
        assertEquals("ACTIVE",db.queryForObject("SELECT status FROM file_asset WHERE id=?",String.class,current));
        assertEquals(current,db.queryForObject("SELECT avatar_asset_id FROM app_user WHERE id=?",String.class,id(user)));
    }

    @Test void avatarUploadAndProfileBindingWorkThroughHttpRoutes()throws Exception {
        var user=users.login("http-avatar");byte[] png=Files.readAllBytes(Path.of("../tests/fixtures/media/valid.png"));
        var response=mvc.perform(multipart("/api/v1/assets").file(new MockMultipartFile("file","avatar.png","image/png",png)).param("purpose","AVATAR").header("Authorization",bearer(user))).andExpect(status().isCreated()).andExpect(jsonPath("$.data.purpose").value("AVATAR")).andReturn().getResponse();
        String asset=json.readTree(response.getContentAsString()).path("data").path("id").asText();
        var updated=mvc.perform(patch("/api/v1/me").header("Authorization",bearer(user)).contentType(MediaType.APPLICATION_JSON).content(json.writeValueAsString(Map.of("nickname","头像接口夹具","avatarAssetId",asset)))).andExpect(status().isOk()).andExpect(jsonPath("$.data.nickname").value("头像接口夹具")).andReturn().getResponse();
        String url=json.readTree(updated.getContentAsString()).path("data").path("avatarUrl").asText();assertTrue(url.contains("PRIVATE_USER"));mvc.perform(get(url)).andExpect(status().isOk()).andExpect(content().contentType("image/png"));
    }
}
