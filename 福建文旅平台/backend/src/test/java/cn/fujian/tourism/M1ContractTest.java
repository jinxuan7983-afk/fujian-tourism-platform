package cn.fujian.tourism;

import cn.fujian.tourism.auth.AuthService;
import java.util.*;
import org.junit.jupiter.api.*;
import org.junit.jupiter.api.condition.EnabledIfSystemProperty;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.autoconfigure.web.servlet.AutoConfigureMockMvc;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.http.MediaType;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.dao.DataAccessException;
import org.springframework.test.web.servlet.MockMvc;
import org.springframework.transaction.annotation.Transactional;
import static org.junit.jupiter.api.Assertions.*;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.*;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.*;

@SpringBootTest(properties="app.media-cleanup-enabled=false")
@AutoConfigureMockMvc
@Transactional
@EnabledIfSystemProperty(named="database.tests",matches="true")
class M1ContractTest {
    @Autowired JdbcTemplate db;@Autowired AuthService auth;@Autowired MockMvc mvc;
    @Autowired @org.springframework.beans.factory.annotation.Qualifier("requestMappingHandlerMapping") org.springframework.web.servlet.mvc.method.annotation.RequestMappingHandlerMapping mappings;
    @Autowired com.fasterxml.jackson.databind.ObjectMapper json;
    String prefix,adminToken,userToken;long admin,user;
    @BeforeEach void setup(){
        prefix="m1_"+UUID.randomUUID().toString().substring(0,8);db.update("INSERT INTO admin_user(username,password_hash,display_name,created_at,updated_at) VALUES (?,?,'M1契约回滚夹具',NOW(),NOW())",prefix,auth.hashPassword("FixtureOnly_12345678"));admin=db.queryForObject("SELECT id FROM admin_user WHERE username=?",Long.class,prefix);adminToken=auth.login(prefix,"FixtureOnly_12345678").get("token").toString();
        db.update("INSERT INTO app_user(openid,nickname,created_at,updated_at) VALUES (?,? ,NOW(),NOW())",prefix,prefix);user=db.queryForObject("SELECT id FROM app_user WHERE openid=?",Long.class,prefix);userToken=auth.userSession(user,Map.of("id",Long.toString(user))).get("token").toString();
    }
    @Test void responseEnvelopeAndManualValidationAlwaysIncludeRecoverableDetails()throws Exception{
        mvc.perform(get("/api/v1/categories")).andExpect(status().isOk()).andExpect(jsonPath("$.code").value("OK")).andExpect(jsonPath("$.requestId").value(org.hamcrest.Matchers.matchesPattern("[0-9a-f-]{36}"))).andExpect(jsonPath("$.serverTime").value(org.hamcrest.Matchers.endsWith("+08:00"))).andExpect(jsonPath("$.errorDetails").isEmpty());
        mvc.perform(get("/api/v1/spots?page=0")).andExpect(status().isBadRequest()).andExpect(jsonPath("$.code").value("INVALID_ARGUMENT")).andExpect(jsonPath("$.data").isEmpty()).andExpect(jsonPath("$.errorDetails.fieldErrors[0].field").isString()).andExpect(jsonPath("$.errorDetails.fieldErrors[0].message").isString());
        mvc.perform(post("/api/v1/admin/me/password").header("Authorization","Bearer "+adminToken).contentType(MediaType.APPLICATION_JSON).content("{\"oldPassword\":\"Incorrect1234\",\"newPassword\":\"UpdatedFixture123\"}")).andExpect(status().isBadRequest()).andExpect(jsonPath("$.errorDetails.fieldErrors[0].field").isString());
    }
    @Test void taxonomyPagingPastFiftyAndLiteralSearchWork()throws Exception{
        for(int i=0;i<61;i++)db.update("INSERT INTO scenic_category(name,sort_order,created_at,updated_at) VALUES (?,0,NOW(),NOW())",prefix+String.format("%02d",i));
        db.update("INSERT INTO scenic_category(name,sort_order,created_at,updated_at) VALUES (?,0,NOW(),NOW())",prefix+"%_!");
        mvc.perform(get("/api/v1/admin/categories").param("keyword",prefix).param("page","2").param("size","50").header("Authorization","Bearer "+adminToken)).andExpect(status().isOk()).andExpect(jsonPath("$.data.total").value(62)).andExpect(jsonPath("$.data.items.length()").value(12)).andExpect(jsonPath("$.data.items[0].id").isString());
        mvc.perform(get("/api/v1/admin/categories").param("keyword",prefix+"%_!").header("Authorization","Bearer "+adminToken)).andExpect(status().isOk()).andExpect(jsonPath("$.data.total").value(1));
        mvc.perform(get("/api/v1/admin/categories?page=100001").header("Authorization","Bearer "+adminToken)).andExpect(status().isBadRequest());
    }
    @Test void roleBoundariesAndQueryTokenCannotBypassAuthentication()throws Exception{
        for(String path:List.of("/api/v1/admin/spots","/api/v1/admin/articles","/api/v1/admin/activities","/api/v1/admin/users","/api/v1/admin/categories","/api/v1/admin/tags"))mvc.perform(get(path).header("Authorization","Bearer "+userToken)).andExpect(status().isForbidden()).andExpect(jsonPath("$.code").value("FORBIDDEN"));
        mvc.perform(get("/api/v1/me").header("Authorization","Bearer "+adminToken)).andExpect(status().isForbidden());mvc.perform(get("/api/v1/admin/me").param("token",adminToken)).andExpect(status().isUnauthorized());
        for(String path:List.of("/api/v1/categories","/api/v1/spots","/api/v1/articles","/api/v1/activities"))mvc.perform(get(path).header("Authorization","Bearer invalid")).andExpect(status().isUnauthorized());
    }
    @Test void versionConflictUserHistoryAndReadOnlyAuditHaveExactContract()throws Exception{
        String endpoint="/api/v1/admin/users/"+user+"/status";
        mvc.perform(patch(endpoint).header("Authorization","Bearer "+adminToken).contentType(MediaType.APPLICATION_JSON).content("{\"version\":1,\"status\":\"DISABLED\",\"reason\":\"M1契约验收\"}")).andExpect(status().isOk());
        mvc.perform(patch(endpoint).header("Authorization","Bearer "+adminToken).contentType(MediaType.APPLICATION_JSON).content("{\"version\":1,\"status\":\"ENABLED\"}")).andExpect(status().isConflict()).andExpect(jsonPath("$.code").value("VERSION_CONFLICT")).andExpect(jsonPath("$.errorDetails.currentVersion").value(2));
        mvc.perform(get("/api/v1/admin/users/"+user).header("Authorization","Bearer "+adminToken)).andExpect(status().isOk()).andExpect(jsonPath("$.data.orderCount").value(0)).andExpect(jsonPath("$.data.noteCount").value(0)).andExpect(jsonPath("$.data.openid").doesNotExist());
        assertEquals(1,db.queryForObject("SELECT COUNT(*) FROM auth_session WHERE user_id=?",Integer.class,user));assertEquals(0,db.queryForObject("SELECT COUNT(*) FROM auth_session WHERE user_id=? AND revoked_at IS NULL",Integer.class,user));
        var audit=db.queryForMap("SELECT * FROM operation_log WHERE admin_id=? AND action='USER_STATUS' AND target_id=?",admin,Long.toString(user));assertNotNull(audit.get("request_id"));assertFalse(audit.get("after_summary").toString().contains(userToken));
    }
    @Test void m1SchemaEnforcesStatusesDatesOwnersAndReferences(){
        String storage=UUID.randomUUID()+".png";db.update("INSERT INTO file_asset(owner_type,owner_admin_id,purpose,storage_key,original_name,mime_type,size_bytes,sha256,width,height,created_at,updated_at) VALUES ('ADMIN',?,'RESOURCE_IMAGE',?,'仅数据库约束夹具','image/png',16,?,1,1,NOW(),NOW())",admin,storage,"0".repeat(64));long asset=db.queryForObject("SELECT id FROM file_asset WHERE storage_key=?",Long.class,storage);
        rejects(3819,()->db.update("INSERT INTO article(title,category,summary,cover_asset_id,content,body_asset_ids,author_admin_id,status,created_at,updated_at) VALUES (?,'NEWS','夹具',?,'<p>夹具</p>','[]',?,'DELETED',NOW(),NOW())",prefix,asset,admin));
        rejects(3819,()->db.update("INSERT INTO article(title,category,summary,cover_asset_id,content,body_asset_ids,author_admin_id,created_at,updated_at) VALUES (?,'INVALID','夹具',?,'<p>夹具</p>','[]',?,NOW(),NOW())",prefix,asset,admin));
        rejects(3819,()->db.update("INSERT INTO activity(title,city,location,start_at,end_at,cover_asset_id,content,body_asset_ids,created_at,updated_at) VALUES (?,'福州','虚拟地点',NOW(),NOW(),?,'<p>夹具</p>','[]',NOW(),NOW())",prefix,asset));
        rejects(1452,()->db.update("UPDATE app_user SET avatar_asset_id=9223372036854775807 WHERE id=?",user));
        rejects(3819,()->db.update("UPDATE app_user SET status='UNKNOWN' WHERE id=?",user));
        rejects(3819,()->db.update("INSERT INTO auth_session(token_hash,subject_type,user_id,admin_id,expires_at,created_at,updated_at) VALUES (?,'ADMIN',?,?,DATE_ADD(NOW(),INTERVAL 1 DAY),NOW(),NOW())","a".repeat(64),user,admin));
        assertEquals(0,db.queryForObject("SELECT COUNT(*) FROM article WHERE title=?",Integer.class,prefix));
    }
    private void rejects(int errorCode,org.junit.jupiter.api.function.Executable operation){var error=assertThrows(DataAccessException.class,operation);assertInstanceOf(java.sql.SQLException.class,error.getMostSpecificCause());assertEquals(errorCode,((java.sql.SQLException)error.getMostSpecificCause()).getErrorCode());}
    @Test void authenticationRunsBeforePrivateBodyValidation()throws Exception{
        for(String endpoint:List.of("/api/v1/admin/articles","/api/v1/admin/activities","/api/v1/admin/spots","/api/v1/admin/categories","/api/v1/admin/tags")){
            mvc.perform(post(endpoint).contentType(MediaType.APPLICATION_JSON).content("{}")).andExpect(status().isUnauthorized());
            mvc.perform(post(endpoint).header("Authorization","Bearer "+userToken).contentType(MediaType.APPLICATION_JSON).content("{}")).andExpect(status().isForbidden()).andExpect(jsonPath("$.code").value("FORBIDDEN"));
        }
        mvc.perform(patch("/api/v1/me").contentType(MediaType.APPLICATION_JSON).content("{}")).andExpect(status().isUnauthorized());
        mvc.perform(get("/api/v1/articles?page=not-a-number").header("Authorization","Bearer forged")).andExpect(status().isUnauthorized());
    }
    @Test void spotCreationReusesTheCommittedDraftAndScopesLookupToItsAdministrator()throws Exception{
        db.update("INSERT INTO scenic_category(name,created_at,updated_at) VALUES (?,NOW(),NOW())",prefix);
        long category=db.queryForObject("SELECT id FROM scenic_category WHERE name=?",Long.class,prefix);
        String storage=prefix+".png";
        db.update("INSERT INTO file_asset(owner_type,owner_admin_id,purpose,storage_key,original_name,mime_type,size_bytes,sha256,created_at,updated_at) VALUES ('ADMIN',?,'RESOURCE_IMAGE',?,'隔离景点封面','image/png',16,?,NOW(),NOW())",admin,storage,"0".repeat(64));
        long asset=db.queryForObject("SELECT id FROM file_asset WHERE storage_key=?",Long.class,storage);
        String key=UUID.randomUUID().toString();
        String endpoint="/api/v1/admin/spots";
        var body=new LinkedHashMap<String,Object>();
        body.put("categoryId",Long.toString(category)); body.put("name",prefix+"隔离景点"); body.put("city","福州"); body.put("address","隔离测试地址");
        body.put("latitude",26.08); body.put("longitude",119.30); body.put("summary","隔离摘要"); body.put("description","隔离正文");
        body.put("openHours","隔离开放说明"); body.put("coverAssetId",Long.toString(asset)); body.put("galleryAssetIds",List.of()); body.put("tagIds",List.of());
        var first=mvc.perform(post(endpoint).header("Authorization","Bearer "+adminToken).header("Idempotency-Key",key)
                .contentType(MediaType.APPLICATION_JSON).content(json.writeValueAsBytes(body))).andExpect(status().isCreated()).andReturn();
        String id=json.readTree(first.getResponse().getContentAsByteArray()).path("data").path("id").asText();
        mvc.perform(post(endpoint).header("Authorization","Bearer "+adminToken).header("Idempotency-Key",key.toUpperCase(Locale.ROOT))
                .contentType(MediaType.APPLICATION_JSON).content(json.writeValueAsBytes(body)))
                .andExpect(status().isCreated()).andExpect(jsonPath("$.data.id").value(id)).andExpect(jsonPath("$.data.status").value("DRAFT"));
        mvc.perform(get(endpoint).header("Authorization","Bearer "+adminToken).param("creationKey",key))
                .andExpect(status().isOk()).andExpect(jsonPath("$.data.creationKey").value(key)).andExpect(jsonPath("$.data.total").value(1))
                .andExpect(jsonPath("$.data.items[0].id").value(id));
        assertEquals(1,db.queryForObject("SELECT COUNT(*) FROM scenic_spot WHERE creation_admin_id=? AND creation_key=?",Integer.class,admin,key));
        assertEquals(1,db.queryForObject("SELECT COUNT(*) FROM operation_log WHERE admin_id=? AND action='SPOT_CREATE' AND target_id=?",Integer.class,admin,id));
        body.put("name",prefix+"不一致");
        mvc.perform(post(endpoint).header("Authorization","Bearer "+adminToken).header("Idempotency-Key",key)
                .contentType(MediaType.APPLICATION_JSON).content(json.writeValueAsBytes(body)))
                .andExpect(status().isConflict()).andExpect(jsonPath("$.code").value("IDEMPOTENCY_CONFLICT"));
        String other=prefix+"_other";
        db.update("INSERT INTO admin_user(username,password_hash,display_name,created_at,updated_at) VALUES (?,?,'另一管理员夹具',NOW(),NOW())",other,auth.hashPassword("FixtureOnly_12345678"));
        String otherToken=auth.login(other,"FixtureOnly_12345678").get("token").toString();
        mvc.perform(get(endpoint).header("Authorization","Bearer "+otherToken).param("creationKey",key))
                .andExpect(status().isOk()).andExpect(jsonPath("$.data.total").value(0));
        mvc.perform(get(endpoint).header("Authorization","Bearer "+userToken).param("creationKey",key)).andExpect(status().isForbidden());
    }
    @Test void allFortyThreeM1EndpointsAreRegisteredToBusinessControllers()throws Exception{
        var endpoints=List.of("U01 POST /api/v1/auth/wechat","U02 GET /api/v1/me","U03 PATCH /api/v1/me","U04 POST /api/v1/auth/logout","U05 GET /api/v1/categories","U06 GET /api/v1/spots","U07 GET /api/v1/spots/1","U08 GET /api/v1/articles","U09 GET /api/v1/articles/1","U10 GET /api/v1/activities","U11 GET /api/v1/activities/1","U41 POST /api/v1/behaviors","A01 POST /api/v1/admin/auth/login","A02 GET /api/v1/admin/me","A03 POST /api/v1/admin/auth/logout","A04 POST /api/v1/admin/me/password","A05 GET /api/v1/admin/categories","A06 POST /api/v1/admin/categories","A07 PUT /api/v1/admin/categories/1","A08 GET /api/v1/admin/tags","A09 POST /api/v1/admin/tags","A10 PUT /api/v1/admin/tags/1","A11 GET /api/v1/admin/spots","A12 GET /api/v1/admin/spots/1","A13 POST /api/v1/admin/spots","A14 PUT /api/v1/admin/spots/1","A15 PATCH /api/v1/admin/spots/1/status","A38 GET /api/v1/admin/users","A39 GET /api/v1/admin/users/1","A40 PATCH /api/v1/admin/users/1/status","A41 GET /api/v1/admin/articles","A42 GET /api/v1/admin/articles/1","A43 POST /api/v1/admin/articles","A44 PUT /api/v1/admin/articles/1","A45 PATCH /api/v1/admin/articles/1/status","A46 GET /api/v1/admin/activities","A47 GET /api/v1/admin/activities/1","A48 POST /api/v1/admin/activities","A49 PUT /api/v1/admin/activities/1","A50 PATCH /api/v1/admin/activities/1/status","C01 POST /api/v1/assets","C02 GET /api/v1/assets/1/access","C03 GET /api/v1/media/1");
        var result=new ArrayList<Map<String,Object>>();
        for(String endpoint:endpoints){var parts=endpoint.split(" ");var method=org.springframework.web.bind.annotation.RequestMethod.valueOf(parts[1]);var path=org.springframework.http.server.PathContainer.parsePath(parts[2]);
            var found=mappings.getHandlerMethods().entrySet().stream().filter(entry->entry.getKey().getMethodsCondition().getMethods().contains(method) && entry.getKey().getPathPatternsCondition()!=null && entry.getKey().getPathPatternsCondition().getPatterns().stream().anyMatch(pattern->pattern.matches(path))).toList();assertEquals(1,found.size(),endpoint);
            var handler=found.get(0).getValue();result.add(Map.of("id",parts[0],"method",parts[1],"samplePath",parts[2],"handler",handler.getBeanType().getSimpleName()+"#"+handler.getMethod().getName(),"registered",true));
        }
        assertEquals(43,result.size());var report=Map.of("time",java.time.OffsetDateTime.now().toString(),"scope","仅验证43条M1接口注册，不替代正常、参数及权限业务验收","items",result);java.nio.file.Files.writeString(java.nio.file.Path.of(System.getProperty("contract.report","../验收记录/M1_接口注册矩阵_20261018.json")),json.writerWithDefaultPrettyPrinter().writeValueAsString(report));
    }
}
