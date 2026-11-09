package cn.fujian.tourism;

import cn.fujian.tourism.auth.*;
import cn.fujian.tourism.common.*;
import cn.fujian.tourism.media.MediaService;
import cn.fujian.tourism.users.AdminUserService;
import com.fasterxml.jackson.databind.*;
import java.nio.file.*;
import java.util.*;
import java.util.concurrent.*;
import org.junit.jupiter.api.*;
import org.junit.jupiter.api.condition.EnabledIfSystemProperty;
import org.slf4j.MDC;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.autoconfigure.web.servlet.AutoConfigureMockMvc;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.http.MediaType;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.mock.web.*;
import org.springframework.test.context.bean.override.mockito.*;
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
class AdminUserTest {
    @Autowired JdbcTemplate db;@Autowired AuthService auth;@Autowired WechatUserService wechat;@Autowired AdminUserService users;@Autowired MediaService media;@Autowired MockMvc mvc;@Autowired ObjectMapper json;@Autowired TransactionTemplate tx;
    @MockitoBean WechatGateway gateway;@MockitoSpyBean Audit audit;
    String prefix;long adminId;Map<String,Object> admin;
    @BeforeEach void setup(){
        prefix="um_"+UUID.randomUUID().toString().substring(0,8)+"_";
        when(gateway.exchange(anyString())).thenAnswer(call->prefix+call.getArgument(0));
        db.update("INSERT INTO admin_user(username,password_hash,display_name,created_at,updated_at) VALUES (?,?,'用户管理测试',NOW(),NOW())",prefix+"admin",auth.hashPassword("FixtureOnly_12345678"));
        adminId=db.queryForObject("SELECT id FROM admin_user WHERE username=?",Long.class,prefix+"admin");admin=auth.login(prefix+"admin","FixtureOnly_12345678");
        MDC.put("requestId",UUID.randomUUID().toString());
    }
    @AfterEach void cleanup(){
        db.update("UPDATE auth_session s JOIN app_user u ON u.id=s.user_id SET s.revoked_at=NOW() WHERE LEFT(u.openid,?)=? AND s.revoked_at IS NULL",prefix.length(),prefix);
        db.update("UPDATE app_user SET status='DISABLED' WHERE LEFT(openid,?)=?",prefix.length(),prefix);
        db.update("UPDATE admin_user SET status='DISABLED' WHERE id=?",adminId);db.update("UPDATE auth_session SET revoked_at=NOW() WHERE admin_id=?",adminId);MDC.clear();
    }
    @SuppressWarnings("unchecked") long id(Map<String,Object> session){return Long.parseLong(((Map<String,Object>)session.get("profile")).get("id").toString());}
    String bearer(Map<String,Object> session){return "Bearer "+session.get("token");}
    MockHttpServletRequest request(Map<String,Object> session){var r=new MockHttpServletRequest();r.addHeader("Authorization",bearer(session));return r;}
    int version(long id){return db.queryForObject("SELECT version FROM app_user WHERE id=?",Integer.class,id);}
    int valid(long id){return db.queryForObject("SELECT COUNT(*) FROM auth_session WHERE user_id=? AND revoked_at IS NULL AND expires_at>NOW()",Integer.class,id);}
    int logs(long id){return db.queryForObject("SELECT COUNT(*) FROM operation_log WHERE action='USER_STATUS' AND target_id=?",Integer.class,Long.toString(id));}
    ResultActions writeStatus(long id,int version,String state,String reason)throws Exception{return mvc.perform(patch("/api/v1/admin/users/"+id+"/status").header("Authorization",bearer(admin)).contentType(MediaType.APPLICATION_JSON).content(json.writeValueAsString(Map.of("version",version,"status",state,"reason",reason))));}

    @Test void listAndDetailArePaginatedFilteredAndDoNotExposeIdentitySecrets()throws Exception {
        var user=wechat.login("a");long id=id(user);db.update("UPDATE app_user SET nickname=? WHERE id=?",prefix+"甲",id);
        var second=wechat.login("b");db.update("UPDATE app_user SET nickname=?,status='DISABLED',last_login_at=NULL WHERE id=?",prefix+"乙",id(second));
        var response=mvc.perform(get("/api/v1/admin/users").param("keyword",prefix).param("size","1").header("Authorization",bearer(admin))).andExpect(status().isOk()).andExpect(jsonPath("$.data.total").value(2)).andExpect(jsonPath("$.data.items.length()").value(1)).andExpect(jsonPath("$.data.items[0].id").isString()).andReturn().getResponse();
        var first=json.readTree(response.getContentAsString()).path("data").path("items").get(0);assertEquals(Long.toString(id(second)),first.path("id").asText());assertTrue(first.path("lastLoginAt").isNull());
        var filtered=users.list(adminId,1,10,prefix,"ENABLED");assertEquals(1L,filtered.get("total"));
        var detail=mvc.perform(get("/api/v1/admin/users/"+id).header("Authorization",bearer(admin))).andExpect(status().isOk()).andExpect(jsonPath("$.data.orderCount").value(0)).andExpect(jsonPath("$.data.noteCount").value(0)).andExpect(jsonPath("$.data.createdAt").value(org.hamcrest.Matchers.endsWith("+08:00"))).andReturn().getResponse();
        JsonNode data=json.readTree(detail.getContentAsString()).path("data");Set<String> keys=new HashSet<>();data.fieldNames().forEachRemaining(keys::add);assertEquals(Set.of("id","nickname","avatarUrl","status","createdAt","lastLoginAt","version","orderCount","noteCount"),keys);
        assertFalse(response.getContentAsString().contains("openid"));assertFalse(detail.getContentAsString().contains("token"));
    }
    @Test void nicknameWildcardCharactersAreLiteralAndPaginationIsStable(){
        long a=id(wechat.login("literal")),b=id(wechat.login("ordinary"));db.update("UPDATE app_user SET nickname=? WHERE id=?",prefix+"%_!",a);db.update("UPDATE app_user SET nickname=? WHERE id=?",prefix+"abc",b);
        assertEquals(1L,users.list(adminId,1,10,prefix+"%_!","").get("total"));assertEquals(2L,users.list(adminId,1,10,prefix,"").get("total"));
        assertEquals(List.of(),users.list(adminId,2,10,prefix,"").get("items"));
    }
    @Test void endpointsRejectMissingWrongRoleAndExpiredAuthentication()throws Exception {
        var user=wechat.login("alice");long id=id(user);
        mvc.perform(get("/api/v1/admin/users")).andExpect(status().isUnauthorized());mvc.perform(get("/api/v1/admin/users/"+id).header("Authorization",bearer(user))).andExpect(status().isForbidden());
        mvc.perform(patch("/api/v1/admin/users/"+id+"/status").header("Authorization",bearer(user)).contentType(MediaType.APPLICATION_JSON).content("{\"version\":2,\"status\":\"DISABLED\",\"reason\":\"测试\"}")).andExpect(status().isForbidden());
        db.update("UPDATE auth_session SET expires_at=NOW()-INTERVAL 1 SECOND WHERE admin_id=?",adminId);mvc.perform(get("/api/v1/admin/users").header("Authorization",bearer(admin))).andExpect(status().isUnauthorized());assertEquals("ENABLED",db.queryForObject("SELECT status FROM app_user WHERE id=?",String.class,id));
    }
    @Test void invalidFiltersIdsAndWritesCannotMutateUser()throws Exception {
        long id=id(wechat.login("alice"));int version=version(id);
        for(String query:List.of("page=0","page=100001","size=0","size=51","status=DELETED","keyword="+"x".repeat(51),"page=oops"))mvc.perform(get("/api/v1/admin/users?"+query).header("Authorization",bearer(admin))).andExpect(status().isBadRequest());
        for(String key:List.of("0","-1","bad","999999999999999999999"))mvc.perform(get("/api/v1/admin/users/"+key).header("Authorization",bearer(admin))).andExpect(status().isBadRequest());
        mvc.perform(get("/api/v1/admin/users/9223372036854775807").header("Authorization",bearer(admin))).andExpect(status().isNotFound());
        for(String body:List.of("{}","{\"version\":0,\"status\":\"DISABLED\"}","{\"version\":2,\"status\":\"ADMIN\"}",json.writeValueAsString(Map.of("version",version,"status","DISABLED","reason"," ")),json.writeValueAsString(Map.of("version",version,"status","DISABLED","reason","x".repeat(256))),json.writeValueAsString(Map.of("version",version,"status","DISABLED","reason","测试","openid","forged"))))mvc.perform(patch("/api/v1/admin/users/"+id+"/status").header("Authorization",bearer(admin)).contentType(MediaType.APPLICATION_JSON).content(body)).andExpect(status().isBadRequest());
        assertEquals(version,version(id));assertEquals(0,logs(id));assertEquals(1,valid(id));
    }
    @Test void disableRevokesEveryUserSessionPreservesHistoryAndRecordsAudit()throws Exception {
        var first=wechat.login("alice");var second=wechat.login("alice");long id=id(first);var other=wechat.login("bob");
        db.update("INSERT INTO user_behavior(event_id,user_id,target_type,target_id,created_at) VALUES (?,?,'SPOT',1,NOW())",UUID.randomUUID().toString(),id);
        var response=writeStatus(id,version(id),"DISABLED","  验收禁用  ").andExpect(status().isOk()).andExpect(jsonPath("$.data.status").value("DISABLED")).andReturn().getResponse();
        assertEquals(0,valid(id));assertEquals(1,valid(id(other)));assertEquals(1,db.queryForObject("SELECT COUNT(*) FROM user_behavior WHERE user_id=?",Integer.class,id));assertEquals(2,db.queryForObject("SELECT COUNT(*) FROM auth_session WHERE user_id=?",Integer.class,id));
        for(var s:List.of(first,second))mvc.perform(get("/api/v1/me").header("Authorization",bearer(s))).andExpect(status().isForbidden()).andExpect(jsonPath("$.code").value("ACCOUNT_DISABLED"));
        assertEquals(403,assertThrows(Problem.class,()->wechat.login("alice")).status);
        var log=db.queryForMap("SELECT * FROM operation_log WHERE action='USER_STATUS' AND target_id=?",Long.toString(id));assertEquals(adminId,((Number)log.get("admin_id")).longValue());assertEquals("验收禁用",log.get("reason"));assertEquals(json.readTree(response.getContentAsString()).path("requestId").asText(),log.get("request_id"));
        assertEquals(2,json.readTree(log.get("after_summary").toString()).path("sessionsRevoked").asInt());assertFalse(log.get("after_summary").toString().contains("openid"));mvc.perform(get("/api/v1/categories")).andExpect(status().isOk());
    }
    @Test void enableRequiresNewLoginAndNeverResurrectsRevokedSessions()throws Exception {
        var old=wechat.login("alice");long id=id(old);writeStatus(id,version(id),"DISABLED","验收").andExpect(status().isOk());writeStatus(id,version(id),"ENABLED","").andExpect(status().isOk());
        assertEquals(0,valid(id));mvc.perform(get("/api/v1/me").header("Authorization",bearer(old))).andExpect(status().isUnauthorized());var fresh=wechat.login("alice");assertEquals(id,id(fresh));assertEquals(1,valid(id));assertEquals(2,logs(id));
    }
    @Test void staleVersionAndSameStateDoNotCreateDuplicateAudits()throws Exception {
        long id=id(wechat.login("alice"));int version=version(id);
        writeStatus(id,version,"ENABLED","").andExpect(status().isOk());assertEquals(version,version(id));assertEquals(0,logs(id));
        writeStatus(id,version,"DISABLED","验收").andExpect(status().isOk());writeStatus(id,version,"ENABLED","旧版").andExpect(status().isConflict()).andExpect(jsonPath("$.code").value("VERSION_CONFLICT"));assertEquals(1,logs(id));assertEquals("DISABLED",db.queryForObject("SELECT status FROM app_user WHERE id=?",String.class,id));
    }
    @Test void auditFailureRollsBackStatusVersionAndAllSessions()throws Exception {
        long id=id(wechat.login("alice"));wechat.login("alice");int version=version(id);
        doThrow(new IllegalStateException("injected audit failure")).when(audit).write(anyLong(),eq("USER_STATUS"),anyString(),anyString(),any(),any(),any());
        writeStatus(id,version,"DISABLED","回滚验收").andExpect(status().isInternalServerError());assertEquals("ENABLED",db.queryForObject("SELECT status FROM app_user WHERE id=?",String.class,id));assertEquals(version,version(id));assertEquals(2,valid(id));assertEquals(0,logs(id));
    }
    @Test void adminCanPreviewAvatarAfterDisableWithoutDeletingUserFiles()throws Exception {
        var user=wechat.login("avatar");long id=id(user);var asset=media.upload(new MockMultipartFile("file","avatar.png","image/png",Files.readAllBytes(Path.of("../tests/fixtures/media/valid.png"))),"AVATAR","USER",id);
        wechat.update(request(user),"头像留存验收",asset.get("id").toString());String userUrl=wechat.me(request(user)).get("avatarUrl").toString();writeStatus(id,version(id),"DISABLED","保留关联").andExpect(status().isOk());
        String adminUrl=users.detail(Long.toString(id),adminId).get("avatarUrl").toString();assertTrue(adminUrl.contains("scope=PRIVATE&"));mvc.perform(get(adminUrl)).andExpect(status().isOk()).andExpect(content().contentType("image/png"));mvc.perform(get(userUrl)).andExpect(status().isNotFound());assertEquals("ACTIVE",db.queryForObject("SELECT status FROM file_asset WHERE id=?",String.class,asset.get("id")));
    }
    @Test void disableSerializesConcurrentLoginAndProfileWrite()throws Exception {
        var user=wechat.login("race");long id=id(user);int version=version(id);var locked=new CountDownLatch(1);var commit=new CountDownLatch(1);var exchanged=new CountDownLatch(1);var profileStarted=new CountDownLatch(1);var pool=Executors.newFixedThreadPool(3);
        when(gateway.exchange("race")).thenAnswer(call->{exchanged.countDown();return prefix+"race";});
        try {
            var disable=pool.submit(()->{MDC.put("requestId",UUID.randomUUID().toString());try{return tx.execute(s->{var result=users.status(Long.toString(id),new AdminUserService.StatusWrite(version,"DISABLED","并发验收"),adminId);locked.countDown();try{if(!commit.await(10,TimeUnit.SECONDS))throw new IllegalStateException("commit timeout");}catch(InterruptedException e){throw new RuntimeException(e);}return result;});}finally{MDC.clear();}});
            assertTrue(locked.await(10,TimeUnit.SECONDS));
            var login=pool.submit(()->assertThrows(Problem.class,()->wechat.login("race")));
            var profile=pool.submit(()->{profileStarted.countDown();return assertThrows(Problem.class,()->wechat.update(request(user),"不得保存",null));});
            assertTrue(exchanged.await(10,TimeUnit.SECONDS));assertTrue(profileStarted.await(10,TimeUnit.SECONDS));commit.countDown();disable.get(15,TimeUnit.SECONDS);assertEquals(403,login.get(15,TimeUnit.SECONDS).status);assertTrue(Set.of(401,403).contains(profile.get(15,TimeUnit.SECONDS).status));
            assertEquals(0,valid(id));assertEquals("游客",db.queryForObject("SELECT nickname FROM app_user WHERE id=?",String.class,id));assertEquals(1,logs(id));
        } finally {commit.countDown();pool.shutdownNow();}
    }
}
